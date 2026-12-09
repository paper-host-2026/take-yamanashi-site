// 見出しの順番（h2 → h4 のような飛び）を、見た目を変えずに直す
// 1. 飛んでいる見出しの番号だけを付け直す（h4 → h3）。元の番号は class="seo-h4" で残す
// 2. 元の番号（h4）に効いていた CSS を、新しい番号（h3.seo-h4）にもそのまま効くように書き足す
// 3. ブラウザで直す前と後を開き、全部の要素の位置と見た目を比べる
//    ずれた見出しは、直す前の値で上書きして合わせる。それでも合わなければ失敗（→ 元に戻す）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import postcss from 'postcss';

const H = 'h1,h2,h3,h4,h5,h6';

// どの見出しを何番にするか（飛びをつめる。飛んでいない見出しは変えない）
export function planHeadings(html) {
  const $ = cheerio.load(html);
  const stack = [], plan = [];
  $(H).each((idx, e) => {
    const n = Number(e.tagName[1]);
    while (stack.length && stack[stack.length - 1].orig >= n) stack.pop();
    const to = stack.length ? Math.min(n, stack[stack.length - 1].to + 1) : n;
    if (to !== n) plan.push({ idx, from: n, to, text: $(e).text().replace(/\s+/g, ' ').trim().slice(0, 24) });
    stack.push({ orig: n, to });
  });
  return plan;
}

// script・コメントなどの中は数えない（ブラウザが見出しとして扱わないため）
const SKIP = /<script\b[\s\S]*?<\/script>|<!--[\s\S]*?-->|<style\b[\s\S]*?<\/style>|<textarea\b[\s\S]*?<\/textarea>|<template\b[\s\S]*?<\/template>/gi;
export function renameHeadings(html, plan, marks = new Set()) {
  const want = new Map(plan.map(p => [p.idx, p]));
  let idx = -1, open = null, out = '', last = 0;
  const segs = [];
  for (const m of html.matchAll(SKIP)) { segs.push([last, m.index, true]); segs.push([m.index, m.index + m[0].length, false]); last = m.index + m[0].length; }
  segs.push([last, html.length, true]);
  for (const [a, b, live] of segs) {
    let part = html.slice(a, b);
    if (live) part = part.replace(/<(\/?)h([1-6])\b([^>]*)>/gi, (all, close, n, attrs) => {
      if (!close) {
        idx++;
        const p = want.get(idx);
        if (!p) { open = null; return all; }
        open = p;
        const add = `seo-h${p.from}${marks.has(idx) ? ` seo-hx${idx}` : ''}`;
        const cls = /\sclass\s*=\s*"([^"]*)"/i.test(attrs) ? attrs.replace(/(\sclass\s*=\s*")([^"]*)"/i, (_, x, v) => `${x}${v} ${add}"`) : `${attrs} class="${add}"`;
        return `<h${p.to}${cls}>`;
      }
      if (open && Number(n) === open.from) { const t = open.to; open = null; return `</h${t}>`; }
      return all;
    });
    out += part;
  }
  // 確認：直したあとの番号の並びが、計画どおりか
  const before = cheerio.load(html)(H).map((_, e) => Number(e.tagName[1])).get();
  const after = cheerio.load(out)(H).map((_, e) => Number(e.tagName[1])).get();
  const expect = before.map((n, i) => want.get(i)?.to ?? n);
  if (after.join() !== expect.join()) throw Object.assign(new Error('見出しの付け直しが計画と合いませんでした'), { code: 'E-202' });
  return out;
}

// 元の番号に効いていた CSS を、新しい番号にも効かせる
export function carryCss(ctx, rel, html, plan) {
  const pairs = [...new Set(plan.map(p => `${p.from}>${p.to}`))].map(s => s.split('>').map(Number));
  const $ = cheerio.load(html);
  const sources = [];
  $('link[rel~=stylesheet][href],style').each((_, e) => {
    if ($(e).attr('data-seo') === 'headings') return;
    if (e.tagName === 'style') sources.push($(e).text());
    else {
      const href = $(e).attr('href');
      if (/^(https?:|\/\/|data:)/.test(href)) return;
      const f = path.normalize(path.join(path.dirname(rel), href.split(/[?#]/)[0])).split(path.sep).join('/');
      if (ctx.exists(f)) sources.push(ctx.read(f));
    }
  });
  const out = postcss.root();
  for (const css of sources) {
    let root; try { root = postcss.parse(css); } catch { continue; }
    root.walkRules(rule => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return;
      const sels = [];
      for (const s of rule.selectors) for (const [from, to] of pairs) {
        const re = new RegExp(`(^|[\\s>+~(,])h${from}(?![\\w-])`, 'gi');
        if (re.test(s)) sels.push(s.replace(re, `$1h${to}.seo-h${from}`));
      }
      if (!sels.length) return;
      let node = rule.clone({ selectors: [...new Set(sels)] });
      for (let p = rule.parent; p && p.type === 'atrule'; p = p.parent) node = p.clone({ nodes: [] }).append(node);
      out.append(node);
    });
  }
  return out.toString();
}

// ===== ブラウザで見た目を比べる =====
const PROPS = ['font-size', 'font-weight', 'font-style', 'font-family', 'line-height', 'letter-spacing', 'color', 'text-align', 'text-transform', 'text-decoration-line', 'display', 'margin-top', 'margin-bottom', 'margin-left', 'margin-right', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'background-color', 'border-top-width', 'border-bottom-width'];
const WIDTHS = [390, 1280];
let browserP = null;
export async function getBrowser() {
  if (browserP) return browserP;
  browserP = (async () => {
    let pw;
    try { pw = await import('playwright'); } catch { throw Object.assign(new Error('見た目を確かめる部品（playwright）がありません'), { code: 'E-206' }); }
    const launch = () => pw.chromium.launch({ executablePath: process.env.SEO_CHROMIUM || undefined });
    try { return await launch(); } catch (e) {
      if (!process.env.GITHUB_ACTIONS) throw Object.assign(new Error('見た目を確かめるブラウザを起動できません：' + e.message.split('\n')[0]), { code: 'E-206' });
      try { execFileSync('npx', ['playwright', 'install', '--with-deps', 'chromium'], { cwd: path.dirname(new URL(import.meta.url).pathname), stdio: 'inherit', timeout: 600000 }); return await launch(); }
      catch (e2) { throw Object.assign(new Error('見た目を確かめるブラウザを用意できませんでした'), { code: 'E-206' }); }
    }
  })();
  browserP.catch(() => { browserP = null; });
  return browserP;
}
export async function closeBrowser() { if (browserP) { try { (await browserP).close(); } catch {} browserP = null; } }

async function snapshot(file, width) {
  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  try {
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load', timeout: 45000 });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await page.waitForTimeout(400);
    return await page.evaluate(props => {
      const els = [...document.body.querySelectorAll('*')].filter(e => !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(e.tagName));
      const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')];
      return {
        els: els.map(e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { r: [r.x, r.y + scrollY, r.width, r.height].map(v => Math.round(v * 2) / 2), s: props.map(p => cs.getPropertyValue(p)), h: hs.indexOf(e) }; }),
      };
    }, PROPS);
  } finally { await page.close(); }
}
const same = (a, b) => a.r.every((v, i) => Math.abs(v - b.r[i]) <= 0.5) && a.s.every((v, i) => v === b.s[i]);
function diff(A, B, noise) {
  if (A.els.length !== B.els.length) return [{ i: -1 }];
  const out = [];
  A.els.forEach((a, i) => { if (!noise.has(i) && !same(a, B.els[i])) out.push({ i, a, b: B.els[i] }); });
  return out;
}

// 直して、見た目が同じかを確かめる。だめなら例外（呼び出し元が元に戻す）
export async function fixHeadings(ctx, rel, { log = () => {} } = {}) {
  const orig = ctx.read(rel);
  const plan = planHeadings(orig);
  if (!plan.length) return [rel];
  const file = ctx.abs(rel);
  // 直す前（2回測って、毎回変わる部分＝動きのある部分は比べない）
  const before = {}, noise = {};
  for (const w of WIDTHS) {
    before[w] = await snapshot(file, w);
    const again = await snapshot(file, w);
    noise[w] = new Set(before[w].els.map((e, i) => (again.els[i] && same(e, again.els[i])) ? -1 : i).filter(i => i >= 0));
  }
  const css = carryCss(ctx, rel, orig, plan);
  const write = (extra, marks) => {
    const block = `<style data-seo="headings">\n/* 見出しの番号を直したときに、見た目を変えないための指定（tools/seo が自動で作成） */\n${css}${extra ? '\n' + extra : ''}\n</style>`;
    let h = renameHeadings(orig, plan, marks).replace(/<style data-seo="headings">[\s\S]*?<\/style>\n?/, '');
    h = h.replace(/<\/body>(?![\s\S]*<\/body>)/, () => `${block}\n</body>`);
    ctx.write(rel, h);
  };
  write('');
  // 比べて、ずれた見出しを直す前の値で合わせる
  const patch = new Map(); // hIndex → { prop: value }
  let bad = [];
  for (let round = 0; round < 2; round++) {
    bad = [];
    for (const w of WIDTHS) {
      const now = await snapshot(file, w);
      for (const d of diff(before[w], now, noise[w])) {
        if (d.i < 0) { bad.push('要素の数が変わりました'); continue; }
        if (d.a.h < 0 || !plan.some(p => p.idx === d.a.h)) continue; // 見出し以外は、見出しを合わせれば直る
        PROPS.forEach((p, k) => {
          if (d.a.s[k] === d.b.s[k]) return;
          const cur = patch.get(d.a.h) || {}; (cur[p] = cur[p] || {})[w] = { v: d.a.s[k], fs: parseFloat(d.a.s[0]) }; patch.set(d.a.h, cur);
        });
      }
    }
    if (!patch.size || round === 1) break;
    // 幅によって値が違うときは、文字の大きさに対する比（em）で合わせる
    const rules = [];
    for (const [hi, props] of patch) {
      const decl = [];
      for (const [p, byW] of Object.entries(props)) {
        const vals = WIDTHS.map(w => byW[w]).filter(Boolean);
        if (vals.every(x => x.v === vals[0].v)) decl.push(`${p}:${vals[0].v}!important`);
        else if (vals.every(x => /px$/.test(x.v)) && p !== 'font-size') {
          const r = vals.map(x => parseFloat(x.v) / x.fs);
          if (r.every(x => Math.abs(x - r[0]) < 0.01)) decl.push(`${p}:${+r[0].toFixed(4)}em!important`); else bad.push(`${p} を合わせられません`);
        } else bad.push(`${p} を合わせられません`);
      }
      const pl = plan.find(p => p.idx === hi);
      if (decl.length) rules.push(`h${pl.to}.seo-h${pl.from}.seo-hx${hi}{${decl.join(';')}}`);
    }
    if (bad.length) break;
    write(rules.join('\n'), new Set(patch.keys()));
  }
  // 最後の確認：全部の要素が直す前と同じ
  for (const w of WIDTHS) {
    const now = await snapshot(file, w);
    const d = diff(before[w], now, noise[w]);
    if (d.length || bad.length) throw Object.assign(new Error(`見た目が変わってしまうため、元に戻しました（${w}px幅で${d.length}か所${bad.length ? '・' + bad[0] : ''}）`), { code: 'E-205' });
  }
  log(`見出し ${plan.length}個の番号を直しました（見た目は同じ）`);
  return [rel];
}

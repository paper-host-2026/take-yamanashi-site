// SEO・MEO 点検の本体（点検・自動修正・修正案・承認された修正の適用・検証）
// どのサイトでも使えるよう、サイトごとの違いは config.json に寄せています。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';
import { imageSize } from 'image-size';
import { codeFor, forApp } from './codes.mjs';
import { planHeadings, fixHeadings, closeBrowser } from './headings.mjs';

export const VERSION = '1.3.0';
export const TOOL_DIR = path.dirname(new URL(import.meta.url).pathname);

// ================= 準備 =================
export function createContext({ root, configPath } = {}) {
  root = path.resolve(root || path.join(TOOL_DIR, '../..'));
  const cfgFile = configPath || path.join(root, 'tools/seo/config.json');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { throw Object.assign(new Error(`config.json を読めません：${e.message}`), { code: 'E-402' }); }
  for (const k of ['baseUrl', 'org']) if (!cfg[k]) throw Object.assign(new Error(`config.json に ${k} がありません`), { code: 'E-401' });
  if (!cfg.baseUrl.endsWith('/')) cfg.baseUrl += '/';
  cfg.exclude = cfg.exclude || [];
  cfg.noindexOk = cfg.noindexOk || [];
  cfg.pages = cfg.pages || {};
  cfg.gbpPosts = cfg.gbpPosts || [];
  const decisionsFile = path.join(path.dirname(cfgFile), 'decisions.json');
  const ctx = {
    root, cfg, cfgFile, decisionsFile, BASE: cfg.baseUrl, ORG_ID: cfg.baseUrl + '#org',
    brand: cfg.brand || cfg.org.name,
    read: rel => fs.readFileSync(path.join(root, rel), 'utf8'),
    write: (rel, s) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), s); },
    exists: rel => fs.existsSync(path.join(root, rel)),
    abs: rel => path.join(root, rel),
  };
  ctx.urlOf = rel => ctx.BASE + rel.replace(/(^|\/)index\.html$/, '$1');
  ctx.pageCfg = rel => {
    if (cfg.pages[rel]) return cfg.pages[rel];
    const hit = Object.entries(cfg.pages).find(([k]) => k.endsWith('*') && rel.startsWith(k.slice(0, -1)));
    return hit ? hit[1] : {};
  };
  ctx.pages = () => walk(ctx, root).sort();
  ctx.isNoindex = rel => /noindex/i.test(cheerio.load(ctx.read(rel))('meta[name=robots]').attr('content') || '');
  ctx.noindexOk = rel => cfg.noindexOk.some(x => rel === x || (x.endsWith('/') && rel.startsWith(x)));
  ctx.indexable = () => ctx.pages().filter(r => !ctx.isNoindex(r) && r !== cfg.searchConsoleFile && r !== '404.html');
  return ctx;
}

function walk(ctx, dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.relative(ctx.root, path.join(dir, f.name)).split(path.sep).join('/');
    if (f.name.startsWith('.') || f.name === 'node_modules' || ctx.cfg.exclude.some(x => rel === x || rel.startsWith(x))) continue;
    if (f.isDirectory()) walk(ctx, path.join(dir, f.name), out);
    else if (f.name.endsWith('.html')) out.push(rel);
  }
  return out;
}

export function loadDecisions(ctx) {
  try { return JSON.parse(fs.readFileSync(ctx.decisionsFile, 'utf8')); } catch { return { approved: {}, rejected: {} }; }
}
export function saveDecisions(ctx, d) { fs.writeFileSync(ctx.decisionsFile, JSON.stringify(d, null, 2) + '\n'); }

const jlen = s => [...String(s || '')].length;
const sha = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cut = (s, n) => { const a = [...s]; if (a.length <= n) return s; const t = a.slice(0, n).join(''); const i = Math.max(t.lastIndexOf('。'), t.lastIndexOf('、')); return (i > n * 0.6 ? t.slice(0, i + 1) : t.slice(0, n - 1) + '…'); };

// ================= 検証（壊れていないか） =================
export function validateHtml(html) {
  const errors = [];
  if (!/<\/html>\s*$/i.test(html.trim())) errors.push('</html> で終わっていません');
  if ((html.match(/<head[\s>]/gi) || []).length !== 1) errors.push('<head> が1つではありません');
  if ((html.match(/<body[\s>]/gi) || []).length !== 1) errors.push('<body> が1つではありません');
  if ((html.match(/<\/body>/gi) || []).length !== 1) errors.push('</body> が1つではありません');
  if ((html.match(/<\/head>/gi) || []).length !== 1) errors.push('</head> が1つではありません');
  const $ = cheerio.load(html);
  $('script[type="application/ld+json"]').each((_, e) => { try { JSON.parse($(e).text()); } catch { errors.push('構造化データの書き方が壊れています'); } });
  if ($('title').length > 1) errors.push('<title> が2つ以上あります');
  return errors;
}

// ================= 自動修正（安全な項目だけ・毎回） =================
function setTag(html, re, tag) { return re.test(html) ? html.replace(re, () => tag) : html.replace('</head>', () => `${tag}\n</head>`); }

function managedJsonLd(ctx, rel, $) {
  const pc = ctx.pageCfg(rel);
  if (pc.sample) return null;
  const o = ctx.cfg.org, BASE = ctx.BASE, graph = [];
  const org = { '@type': o.type || 'Organization', '@id': ctx.ORG_ID, name: o.name, alternateName: o.alternateName, description: o.description, url: BASE, image: o.image ? BASE + o.image : undefined, areaServed: o.areaServed ? { '@type': 'AdministrativeArea', name: o.areaServed } : undefined, address: o.address ? { '@type': 'PostalAddress', ...o.address } : undefined, telephone: o.telephone, priceRange: o.priceRange, sameAs: o.sameAs };
  graph.push(pc.schema === 'org' ? org : { '@type': org['@type'], '@id': ctx.ORG_ID, name: o.name, url: BASE });
  if (pc.service) graph.push({ '@type': 'Service', '@id': ctx.urlOf(rel) + '#service', name: pc.service.name, description: pc.service.description, provider: { '@id': ctx.ORG_ID }, areaServed: org.areaServed, url: ctx.urlOf(rel), offers: pc.service.price ? { '@type': 'Offer', priceCurrency: 'JPY', price: pc.service.price } : undefined });
  if (pc.breadcrumb) graph.push({ '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'トップ', item: BASE }, { '@type': 'ListItem', position: 2, name: pc.breadcrumb, item: ctx.urlOf(rel) }] });
  for (const s of ctx.cfg.shops || []) if (s.page === rel) graph.push(shopSchema(ctx, s));
  const qa = [];
  $('.qa details, [data-faq] details').each((_, d) => {
    const q = $(d).find('summary').first().text().trim();
    const a = $(d).clone().children('summary').remove().end().text().replace(/\s+/g, ' ').trim();
    if (q && a) qa.push({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } });
  });
  if (qa.length) graph.push({ '@type': 'FAQPage', '@id': ctx.urlOf(rel) + '#faq', mainEntity: qa });
  return JSON.parse(JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })); // undefined を落とす
}
function shopSchema(ctx, s) {
  return { '@type': s.type || 'LocalBusiness', '@id': ctx.urlOf(s.page) + '#shop', name: s.name, telephone: s.telephone, url: ctx.urlOf(s.page), image: s.image ? ctx.BASE + s.image : undefined,
    address: { '@type': 'PostalAddress', streetAddress: s.streetAddress, addressLocality: s.addressLocality, addressRegion: s.addressRegion, postalCode: s.postalCode, addressCountry: 'JP' },
    geo: s.lat ? { '@type': 'GeoCoordinates', latitude: s.lat, longitude: s.lng } : undefined, openingHours: s.openingHours, priceRange: s.priceRange, servesCuisine: s.servesCuisine, sameAs: s.sameAs };
}

export function autoFix(ctx) {
  const fixes = [];
  const indexable = ctx.indexable();
  for (const rel of indexable) {
    let html = ctx.read(rel);
    const orig = html;
    const $ = cheerio.load(html);
    const url = ctx.urlOf(rel);
    if ($('link[rel=canonical]').attr('href') !== url) { html = setTag(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${url}">`); fixes.push(`${rel}：canonical を正しいURLに`); }
    if ($('meta[property="og:url"]').length && $('meta[property="og:url"]').attr('content') !== url) { html = html.replace(/<meta property="og:url"[^>]*>/, () => `<meta property="og:url" content="${url}">`); fixes.push(`${rel}：og:url を正しいURLに`); }
    const ld = managedJsonLd(ctx, rel, $);
    if (ld) {
      const block = `<script type="application/ld+json" data-seo="managed">\n${JSON.stringify(ld, null, 2)}\n</script>`;
      const before = html;
      html = html.replace(/<script type="application\/ld\+json">\s*\{\s*"@context":\s*"https:\/\/schema\.org",\s*"@type":\s*"(ProfessionalService|Organization|LocalBusiness)"[\s\S]*?<\/script>\n?/g, '');
      if (before !== html) fixes.push(`${rel}：手書きの構造化データを自動管理に切り替え`);
      const m = html.match(/<script type="application\/ld\+json" data-seo="managed">[\s\S]*?<\/script>/);
      if (m) { if (m[0] !== block) { html = html.replace(m[0], () => block); fixes.push(`${rel}：構造化データを最新の内容に更新`); } }
      else { html = html.replace('</head>', () => `${block}\n</head>`); fixes.push(`${rel}：構造化データを追加`); }
    }
    if (!/<link rel="icon"/.test(html) && ctx.exists('favicon.svg')) {
      const up = '../'.repeat(rel.split('/').length - 1);
      html = html.replace('</head>', () => `<link rel="icon" href="${up}favicon.svg" type="image/svg+xml">\n</head>`);
      fixes.push(`${rel}：ファビコンを設定`);
    }
    html = html.replace(/<img\b[^>]*>/g, tag => {
      if (/\swidth=/.test(tag) && /\sheight=/.test(tag)) return tag;
      const src = (tag.match(/\ssrc="([^"]+)"/) || [])[1];
      if (!src || /^(https?:|data:)/.test(src)) return tag;
      const f = path.join(ctx.root, path.dirname(rel), src.split('?')[0]);
      if (!fs.existsSync(f)) return tag;
      try { const { width, height } = imageSize(fs.readFileSync(f)); fixes.push(`${rel}：画像 ${src} に幅と高さを追加`); return tag.replace(/\s(width|height)="[^"]*"/g, '').replace(/<img\b/, `<img width="${width}" height="${height}"`); } catch { return tag; }
    });
    html = html.replace(/<a\b[^>]*target="_blank"[^>]*>/g, tag => {
      if (/\srel="[^"]*noopener/.test(tag)) return tag;
      fixes.push(`${rel}：外部リンクに rel="noopener" を追加`);
      return /\srel="/.test(tag) ? tag.replace(/\srel="([^"]*)"/, ' rel="$1 noopener"') : tag.replace(/<a\b/, '<a rel="noopener"');
    });
    if (html !== orig) {
      if (validateHtml(html).length) { fixes.push(`${rel}：自動修正をやめました（確認で問題が見つかったため、元のまま）`); continue; }
      ctx.write(rel, html);
    }
  }
  // サイトマップと robots
  const today = new Date().toISOString().slice(0, 10);
  const gitDate = rel => { try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', rel], { cwd: ctx.root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; } catch { return null; } };
  const body = indexable.map(rel => `  <url>\n    <loc>${ctx.urlOf(rel)}</loc>\n    <lastmod>${gitDate(rel) || today}</lastmod>\n    <priority>${rel === 'index.html' ? '1.0' : rel.split('/').length === 2 ? '0.8' : '0.5'}</priority>\n  </url>`).join('\n');
  const sm = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- このファイルは tools/seo が自動で作り直します。手で直さないでください -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  const cur = ctx.exists('sitemap.xml') ? ctx.read('sitemap.xml') : '';
  const strip = s => s.replace(/<lastmod>.*?<\/lastmod>/g, '');
  if (!cur || strip(cur) !== strip(sm)) { ctx.write('sitemap.xml', sm); fixes.push(`sitemap.xml を全${indexable.length}ページで作り直し`); }
  const robots = `# このファイルは tools/seo が自動で管理します\nUser-agent: *\nAllow: /\n\nSitemap: ${ctx.BASE}sitemap.xml\n`;
  if ((ctx.exists('robots.txt') ? ctx.read('robots.txt') : '').replace(/Disallow:.*\n/g, '') !== robots) {
    const keep = (ctx.exists('robots.txt') ? ctx.read('robots.txt') : '').match(/^Disallow:.*$/gm) || [];
    const next = robots.replace('Allow: /\n', `Allow: /\n${keep.map(k => k + '\n').join('')}`);
    if (next !== (ctx.exists('robots.txt') ? ctx.read('robots.txt') : '')) { ctx.write('robots.txt', next); fixes.push('robots.txt を整理'); }
  }
  // AI検索向けの案内（llms.txt）
  const L = [`# ${ctx.brand}`, '', `> ${ctx.cfg.org.description || ''}`, '', '## ページ', ''];
  for (const rel of indexable) { const $ = cheerio.load(ctx.read(rel)); L.push(`- [${$('title').first().text().trim()}](${ctx.urlOf(rel)})：${($('meta[name=description]').attr('content') || '').trim()}`); }
  if ((ctx.cfg.org.sameAs || []).length) L.push('', '## つながり', '', ...ctx.cfg.org.sameAs.map(u => `- ${u}`));
  const llms = L.join('\n') + '\n';
  if ((ctx.exists('llms.txt') ? ctx.read('llms.txt') : '') !== llms) { ctx.write('llms.txt', llms); fixes.push('llms.txt（AI検索向けの案内）を更新'); }
  return fixes;
}

// ================= 修正案（承認で直せるもの） =================
function nearestHeading($, el) {
  let cur = $(el);
  for (let i = 0; i < 8 && cur.length; i++) {
    const h = cur.prevAll('h1,h2,h3').first();
    if (h.length) return h.text().replace(/\s+/g, '').slice(0, 20);
    const inner = cur.parent().find('h1,h2,h3').first();
    if (inner.length) return inner.text().replace(/\s+/g, '').slice(0, 20);
    cur = cur.parent();
  }
  return '';
}
function titleCore(ctx, title) { return String(title || '').split(/[｜|]/)[0].trim(); }
function proposeTitle(ctx, rel, $) {
  const pc = ctx.pageCfg(rel);
  if (pc.titleIdea) return pc.titleIdea;
  const kws = pc.keywords || [];
  let core = titleCore(ctx, $('title').first().text()) || $('h1').first().text().replace(/\s+/g, '').slice(0, 20);
  const missing = kws.filter(k => !core.includes(k));
  if (missing.length) core = `${missing.slice(0, 2).join('の')}の${core}`.replace(/のの/g, 'の');
  let t = `${core}｜${ctx.brand}`;
  if (jlen(t) > 40) t = `${core}｜${ctx.cfg.brandShort || ctx.brand.split(' ')[0]}`;
  if (jlen(t) > 40) t = cut(core, 38);
  return t;
}
function proposeDesc(ctx, rel, $) {
  const pc = ctx.pageCfg(rel);
  if (pc.descriptionIdea) return pc.descriptionIdea;
  const kws = pc.keywords || [];
  const clean = s => String(s || '').replace(/\s+/g, '').trim();
  const cur = clean($('meta[name=description]').attr('content'));
  const area = ctx.cfg.org.areaServed || '';
  const parts = [jlen(cur) >= 20 ? cur : '', `${area && !clean($('h1').first().text()).includes(area) ? area + 'の' : ''}${ctx.brand}「${clean($('h1').first().text())}」のページです`, clean($('main p, p').first().text()), clean(ctx.cfg.org.description), 'くわしい内容やお問い合わせ方法は、このページでご案内しています'].filter(Boolean);
  let base = '';
  for (const p of [...new Set(parts)]) { if (jlen(base) >= 80) break; if (base.includes(p)) continue; base += (base && !/[。！？]$/.test(base) ? '。' : '') + p; }
  const missing = kws.filter(k => !base.includes(k));
  if (missing.length) base = `${missing.join('・')}｜${base}`;
  if (!/[。！？]$/.test(base) && jlen(base) < 118) base += '。';
  return cut(base, 120);
}

// ================= 点検（正誤判定）＋ 修正案 =================
export async function audit(ctx, { online = false } = {}) {
  const items = [];
  const decisions = loadDecisions(ctx);
  const add = (cat, level, page, msg, how = '', fix = null, kind = null) => {
    const it = { cat, level, page, msg, how };
    if (level === 'manual') {
      it.kind = kind || 'info';
      it.mid = sha(`manual|${cat}|${page}|${String(msg).replace(/[（(][^）)]*[）)]/g, '')}`);
      if (it.kind === 'once' && decisions.done?.[it.mid]) { it.level = 'done'; it.doneAt = decisions.done[it.mid].at; }
    }
    if (fix) {
      fix.id = sha(`${fix.type}|${fix.page || page}|${fix.key || ''}`);
      it.fix = fix;
      if (decisions.rejected?.[fix.id]) { it.origLevel = it.level; it.level = 'skipped'; it.rejectedAt = decisions.rejected[fix.id].at; }
      const ap = decisions.approved?.[fix.id];
      if (ap && ap.status === 'failed') it.lastAttempt = ap;
    }
    items.push(it);
  };
  const { cfg, BASE } = ctx;
  const pages = ctx.pages();
  const indexable = new Set(ctx.indexable());
  const sitemapUrls = new Set(ctx.exists('sitemap.xml') ? [...ctx.read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]) : []);
  const titles = {}, descs = {}, metrics = {};
  const heavyFiles = new Map();
  const st = { h1s: {}, phones: new Map(), ext: new Map(), ogImages: new Map(), forms: [], linkedTo: new Set(), gbpLinked: false, about: false, area: localArea(ctx) };

  for (const rel of pages) {
    if (rel === cfg.searchConsoleFile) continue;
    const html = ctx.read(rel);
    const $ = cheerio.load(html);
    const pc = ctx.pageCfg(rel);
    const url = ctx.urlOf(rel);
    const S = (l, m, h, f) => add('SEO', l, rel, m, h, f), T = (l, m, h, f) => add('技術', l, rel, m, h, f);
    if (ctx.isNoindex(rel)) {
      if (ctx.noindexOk(rel) || rel === '404.html') T('ok', '検索に出さない設定（意図どおり）');
      else T('warn', '検索に出さない設定（noindex）になっています', '検索に出したいページなら、承認で noindex を外せます', { type: 'remove-noindex', page: rel, label: 'noindex を外して検索に出す', before: $('meta[name=robots]').attr('content'), after: '（削除）' });
      continue;
    }
    const lang = $('html').attr('lang') || '';
    lang.startsWith('ja') ? T('ok', '言語が日本語に設定されています') : T('fail', 'html の lang が日本語になっていません', '承認で lang="ja" を設定します', { type: 'set-lang', page: rel, label: 'lang="ja" にする', before: lang || '（なし）', after: 'ja' });
    $('meta[name=viewport]').length ? T('ok', 'スマホ表示の設定があります') : T('fail', 'スマホ表示の設定（viewport）がありません', '承認で追加します', { type: 'add-viewport', page: rel, label: 'スマホ表示の設定を追加', before: '（なし）', after: 'width=device-width, initial-scale=1' });
    $('link[rel~=icon]').length ? T('ok', 'ファビコンがあります') : T('warn', 'ファビコン（タブのアイコン）がありません', ctx.exists('favicon.svg') ? '次の自動修正で設定されます' : '承認で、仮のアイコンを作って設定します（あとで差し替え可）', ctx.exists('favicon.svg') ? null : { type: 'make-favicon', page: 'サイト全体', key: 'favicon', label: '仮のファビコンを作る', before: '（なし）', after: 'favicon.svg' });

    const title = $('title').first().text().trim();
    const tFix = () => ({ type: 'set-title', page: rel, label: 'タイトルを書き換える', before: title || '（なし）', after: proposeTitle(ctx, rel, $) });
    if (!title) S('fail', 'タイトルがありません', '承認で、案のタイトルを設定します', tFix());
    else {
      (titles[title] = titles[title] || []).push(rel);
      const n = jlen(title);
      if (n > 40) S('warn', `タイトルが長め（${n}文字）`, '30〜35文字くらいが検索結果に表示されやすいです', tFix());
      else if (n < 12) S('warn', `タイトルが短め（${n}文字）`, '地域名とサービス名を入れると見つけてもらいやすくなります', tFix());
      else S('ok', `タイトルの長さは適切（${n}文字）`);
    }
    const desc = ($('meta[name=description]').attr('content') || '').trim();
    const dFix = () => ({ type: 'set-description', page: rel, label: '説明文を書き換える', before: desc || '（なし）', after: proposeDesc(ctx, rel, $) });
    if (!desc) S('fail', '説明文（meta description）がありません', '承認で、案の説明文を設定します', dFix());
    else {
      (descs[desc] = descs[desc] || []).push(rel);
      const n = jlen(desc);
      if (n < 50) S('warn', `説明文が短め（${n}文字）`, '80〜120文字くらいで、だれ向けに何ができるかを書きます', dFix());
      else if (n > 140) S('warn', `説明文が長め（${n}文字）`, '120文字くらいまでにすると途中で切れにくいです', dFix());
      else S('ok', `説明文の長さは適切（${n}文字）`);
    }
    const h1 = $('h1');
    h1.length === 1 ? S('ok', '一番大きな見出し（h1）が1つあります') : S(h1.length ? 'warn' : 'fail', `h1 が${h1.length}個あります`, '見た目に関わるため手で直します（ページの主題を表す h1 を1つに）');
    if (pc.keywords?.length && !pc.sample) {
      for (const k of pc.keywords) {
        const where = { タイトル: title, h1: h1.first().text(), 説明文: desc };
        const inn = Object.entries(where).filter(([, v]) => v.includes(k)).map(([w]) => w);
        const fix = !title.includes(k) ? tFix() : !desc.includes(k) ? dFix() : null;
        if (inn.length >= 2) S('ok', `狙う言葉「${k}」が${inn.join('・')}に入っています`);
        else S(inn.length ? 'warn' : 'fail', inn.length ? `狙う言葉「${k}」が${inn[0]}にしか入っていません` : `狙う言葉「${k}」がタイトル・h1・説明文のどれにも入っていません`, fix ? `承認で、「${k}」を入れた${fix.type === 'set-title' ? 'タイトル' : '説明文'}にします` : `h1 に「${k}」を入れるかは手で判断します`, fix);
      }
    }
    const can = $('link[rel=canonical]').attr('href');
    can === url ? T('ok', 'canonical（正規URL）が正しい') : T('warn', 'canonical（正規URL）がずれています', '次の自動修正で直ります');
    const ogMissing = ['og:title', 'og:description', 'og:image'].filter(p => !$(`meta[property="${p}"]`).length);
    if (ogMissing.length) {
      const firstImg = $('img[src]').filter((_, e) => !/^data:/.test($(e).attr('src'))).first().attr('src');
      const imgUrl = cfg.org.image ? BASE + cfg.org.image : firstImg ? new URL(firstImg, url).href : '';
      const canFix = ogMissing.filter(p => p !== 'og:image' || imgUrl);
      S('warn', `SNSで共有されたときの情報（${ogMissing.join('・')}）がありません`, canFix.length ? '承認で、タイトル・説明文・画像から作ります' : '使える画像がないため、config.json の org.image に共有用の画像を指定します', canFix.length ? { type: 'add-og', page: rel, label: 'SNS共有の情報を追加', before: '（なし）', after: canFix.map(p => `${p}：${p === 'og:title' ? title : p === 'og:description' ? desc : imgUrl}`).join('\n'), params: { image: imgUrl } } : null);
    } else S('ok', 'SNSで共有されたときの情報（OGP）がそろっています');
    // 画像
    const imgs = $('img');
    const noAlt = [];
    imgs.each((_, e) => { if ($(e).attr('alt') === undefined) { const deco = $(e).closest('[aria-hidden="true"]').length > 0; noAlt.push({ src: $(e).attr('src'), alt: deco ? '' : `${nearestHeading($, e) || titleCore(ctx, title)}の画像` }); } });
    noAlt.length ? S('fail', `代替テキスト（alt）のない画像が${noAlt.length}枚あります`, '承認で、近くの見出しから説明を付けます（飾りの画像は空にします）', { type: 'add-alt', page: rel, label: '画像の説明（alt）を付ける', before: noAlt.map(x => `${x.src}：（なし）`).join('\n'), after: noAlt.map(x => `${x.src}：${x.alt || '（飾りのため空）'}`).join('\n'), params: { list: noAlt } })
      : imgs.length && S('ok', `全${imgs.length}枚の画像に alt があります`);
    const noSize = imgs.filter((_, e) => !$(e).attr('width') || !$(e).attr('height')).length;
    noSize ? T('warn', `幅・高さの指定がない画像が${noSize}枚`, '次の自動修正で直ります') : imgs.length && T('ok', '画像の幅・高さが指定されています');
    let heavyHere = [];
    imgs.each((_, e) => {
      const src = $(e).attr('src');
      if (!src || /^(https?:|data:)/.test(src)) return;
      const f = path.normalize(path.join(path.dirname(rel), src.split('?')[0])).split(path.sep).join('/');
      if (ctx.exists(f) && /\.(jpe?g|png)$/i.test(f) && fs.statSync(ctx.abs(f)).size > (cfg.heavyKB || 450) * 1024) { heavyHere.push(f); heavyFiles.set(f, fs.statSync(ctx.abs(f)).size); }
    });
    heavyHere = [...new Set(heavyHere)];
    heavyHere.length ? add('速さ', 'warn', rel, `重い画像が${heavyHere.length}枚：${heavyHere.slice(0, 3).join('、')}${heavyHere.length > 3 ? ' ほか' : ''}`, '承認で、見た目をほぼ変えずに軽くします（幅1600px・画質80）', { type: 'compress-images', page: 'サイト全体', key: 'images', label: '重い画像を軽くする', params: {} })
      : add('速さ', 'ok', rel, '重すぎる画像はありません');
    // リンク
    const ids = new Set($('[id]').map((_, e) => $(e).attr('id')).get());
    const broken = [];
    $('a[href]').each((_, e) => {
      const h = $(e).attr('href');
      if (/^(https?:|mailto:|tel:|javascript:|data:)/.test(h) || h.includes('${')) return;
      const sug = checkLink(ctx, rel, h, ids);
      if (sug !== true) broken.push({ href: h, to: sug });
    });
    const uniq = [...new Map(broken.map(b => [b.href, b])).values()];
    const fixable = uniq.filter(b => b.to);
    if (uniq.length) T('fail', `リンク切れ ${uniq.length}件：${uniq.slice(0, 5).map(b => b.href).join('、')}`, fixable.length ? `承認で、${fixable.length}件を正しいリンク先に直します` + (uniq.length > fixable.length ? `（残り${uniq.length - fixable.length}件は手で確認）` : '') : 'リンク先が見つからないため、手で確認します',
      fixable.length ? { type: 'fix-links', page: rel, label: 'リンク切れを直す', before: fixable.map(b => b.href).join('\n'), after: fixable.map(b => b.to).join('\n'), params: { list: fixable } } : null);
    else T('ok', 'サイト内のリンク切れはありません');
    // 構造化データ
    let types = [], bad = 0;
    $('script[type="application/ld+json"]').each((_, e) => { try { const j = JSON.parse($(e).text()); types.push(...(j['@graph'] || [j]).map(x => x['@type'])); } catch { bad++; } });
    if (bad) S('fail', '構造化データの書き方に誤りがあります', '次の自動修正で作り直します');
    if (!pc.sample) {
      types.length ? S('ok', `構造化データ：${[...new Set(types)].join('・')}`) : S('warn', '構造化データがありません', '次の自動修正で追加されます');
      if ($('.qa details').length && !types.includes('FAQPage')) S('warn', 'よくある質問の構造化データがありません', '次の自動修正で追加されます');
    }
    indexable.has(rel) && sitemapUrls.has(url) ? T('ok', 'サイトマップに載っています') : T('warn', 'サイトマップに載っていません', '次の自動修正で直ります');
    extraPage({ ctx, rel, $, html, pc, title, desc, h1, add, st });
    if (pc.sample) add('MEO', 'manual', rel, '見本ページのため、店舗情報の構造化データは入れていません', '実際のお店は config.json の shops に住所・電話・営業時間を入れると自動で入ります');
  }
  // サイト全体
  const site = (l, m, h, f) => add('技術', l, 'サイト全体', m, h, f);
  sitemapUrls.size ? site('ok', `サイトマップがあります（${sitemapUrls.size}ページ）`) : site('warn', 'サイトマップがありません', '次の自動修正で作られます');
  for (const u of sitemapUrls) if (![...indexable].some(r => ctx.urlOf(r) === u)) site('warn', `サイトマップに存在しないページがあります：${u}`, '次の自動修正で直ります');
  (ctx.exists('robots.txt') && ctx.read('robots.txt').includes(`Sitemap: ${BASE}sitemap.xml`)) ? site('ok', 'robots.txt にサイトマップの場所が書かれています') : site('warn', 'robots.txt にサイトマップの場所がありません', '次の自動修正で直ります');
  if (cfg.searchConsoleFile) ctx.exists(cfg.searchConsoleFile) ? site('ok', 'Search Console の確認ファイルがあります') : site('warn', 'Search Console の確認ファイルが見つかりません', 'Search Console に登録すると、検索での表示回数や問題が分かります');
  ctx.exists('404.html') ? site('ok', '404ページがあります') : site('warn', '404ページがありません', '承認で、トップとお問い合わせへ戻れる404ページを作ります', { type: 'make-404', page: 'サイト全体', key: '404', label: '404ページを作る', before: '（なし）', after: '404.html' });
  if (/github\.io\/[^/]+\//.test(BASE)) add('技術', 'manual', 'サイト全体', 'Search Console にサイトマップを送信する（github.io の中の1フォルダのサイトなので、robots.txt は検索エンジンに読まれません）', 'Search Console の「サイトマップ」に sitemap.xml と入れて送信。1回やれば完了です', null, 'once');
  for (const [t, ps] of Object.entries(titles)) if (ps.length > 1) for (const rel of ps.slice(1)) { const $ = cheerio.load(ctx.read(rel)); add('SEO', 'fail', rel, `ほかのページと同じタイトル：「${t}」`, '承認で、このページ用のタイトル案に変えます', { type: 'set-title', page: rel, label: 'タイトルを書き換える', before: t, after: proposeTitle(ctx, rel, $), key: 'dup' }); }
  for (const [d, ps] of Object.entries(descs)) if (ps.length > 1) for (const rel of ps.slice(1)) { const $ = cheerio.load(ctx.read(rel)); add('SEO', 'warn', rel, 'ほかのページと同じ説明文です', '承認で、このページ用の説明文案に変えます', { type: 'set-description', page: rel, label: '説明文を書き換える', before: d, after: proposeDesc(ctx, rel, $), key: 'dup' }); }
  // compress-images の修正案に対象をまとめる
  const comp = items.filter(i => i.fix?.type === 'compress-images');
  const files = [...heavyFiles.keys()];
  for (const i of comp) { i.fix.params = { files }; i.fix.before = files.map(f => `${f}（${Math.round(heavyFiles.get(f) / 1024)}KB）`).join('\n'); i.fix.after = '幅1600px以下・画質80で保存し直し（見た目はほぼ同じ）'; }
  // MEO
  const o = cfg.org;
  add('MEO', o.sameAs?.length ? 'ok' : 'warn', '会社情報', `SNS・LINEなどのつながり（sameAs）：${o.sameAs?.length || 0}件`, 'config.json の org.sameAs に足します');
  const gbp = (o.sameAs || []).some(u => /google\.(com|co\.jp)\/maps|g\.page|maps\.app\.goo\.gl|share\.google|kgmid=/.test(u));
  add('MEO', gbp ? 'ok' : 'warn', '会社情報', gbp ? 'Googleビジネスプロフィールとつながっています' : 'Googleビジネスプロフィールのリンクがありません', 'プロフィールのURLを config.json の org.sameAs に足してください');
  for (const s of cfg.shops || []) {
    const miss = ['name', 'streetAddress', 'addressLocality', 'telephone', 'openingHours'].filter(k => !s[k]);
    add('MEO', miss.length ? 'fail' : 'ok', s.name || '（お店）', miss.length ? `店舗情報が足りません：${miss.join('、')}` : '名前・住所・電話・営業時間がそろっています（NAP）', 'Googleビジネスプロフィールと一字一句同じ表記にします');
  }
  for (const m of cfg.manualTasks || ['Googleビジネスプロフィールで、写真を追加（月4枚が目安）', '口コミに3日以内に返信（お礼＋ひとこと）', 'プロフィールのカテゴリ・営業時間・サービス内容が最新か確認', 'このレポートの「今週の投稿文」を1件投稿']) add('MEO', 'manual', '今週やること', m, 'Googleの規約上、口コミへの返信や投稿は本人が行うのが安全です', null, 'weekly');
  extraSite({ ctx, add, st, indexable });
  if (online) { await auditOnline(ctx, [...indexable], add, metrics); await extraOnline({ ctx, add, st }); }

  // コード（調べると対応方法が出る）
  for (const i of items) i.code = codeFor(i) || '?';
  // 同じ修正案は1つにまとめて表示（同じIDの2件目以降は fix を外す）
  const seen = new Set();
  for (const i of items) if (i.fix) { if (seen.has(i.fix.id)) { i.fixRef = i.fix.id; delete i.fix; } else seen.add(i.fix.id); }
  // 点数
  const cats = ['SEO', 'MEO', '技術', '速さ'];
  const score = {};
  for (const c of cats) {
    const xs = items.filter(i => i.cat === c && !['manual', 'done'].includes(i.level));
    const lv = i => i.level === 'skipped' ? i.origLevel : i.level; // 見送っても点数はごまかさない
    const pts = xs.reduce((a, i) => a + (lv(i) === 'ok' ? 1 : lv(i) === 'warn' ? 0.5 : 0), 0);
    score[c] = xs.length ? Math.round(pts / xs.length * 100) : null;
  }
  const vals = Object.values(score).filter(v => v != null);
  const total = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  const week = Math.floor(Date.now() / (7 * 86400000));
  const post = cfg.gbpPosts[week % (cfg.gbpPosts.length || 1)];
  const count = l => items.filter(i => i.level === l).length;
  return {
    version: VERSION, at: new Date().toISOString(), baseUrl: BASE, repo: process.env.GITHUB_REPOSITORY || cfg.repo || '', total, score, metrics,
    counts: { ok: count('ok'), warn: count('warn'), fail: count('fail'), manual: count('manual'), skipped: count('skipped'), done: count('done') },
    week: isoWeek(new Date()),
    approvable: items.filter(i => i.fix && !['ok', 'skipped'].includes(i.level)).length,
    gbpPost: post ? { ...post, link: /^https?:/.test(post.link || '') ? post.link : BASE + (post.link || '') } : null,
    items,
  };
}

function checkLink(ctx, rel, h, ids) {
  if (h.startsWith('/') && !h.startsWith('//')) { // /take-yamanashi-site/web/ のようなサイト内の絶対パス
    const bp = new URL(ctx.BASE).pathname;
    if (!h.startsWith(bp)) return true;
    const [p, frag] = h.slice(bp.length).split('#');
    h = (path.relative(path.dirname(rel), p || '.').split(path.sep).join('/') || '.') + (p.endsWith('/') || !p ? '/' : '') + (frag ? '#' + frag : '');
  }
  if (h.startsWith('#')) return h.length === 1 || ids.has(h.slice(1)) ? true : '#';
  const [p0, frag] = h.split('#');
  const dir = path.dirname(rel);
  const resolve = p => { let f = path.normalize(path.join(dir, p)).split(path.sep).join('/'); if (p.endsWith('/') || p === '' || (ctx.exists(f) && fs.statSync(ctx.abs(f)).isDirectory())) f = (f === '.' ? '' : f.replace(/\/$/, '') + '/') + 'index.html'; return f; };
  const f = resolve(p0);
  if (ctx.exists(f)) {
    if (!frag || !f.endsWith('.html')) return true;
    const $$ = cheerio.load(ctx.read(f));
    return $$(`[id="${frag.replace(/"/g, '')}"]`).length ? true : p0; // ページはあるが場所がない → 場所を外す
  }
  // 似た名前のファイルを探す（大文字小文字・.html の有無・index.html）
  const all = ctx.pages().concat(walkAny(ctx));
  const norm = s => s.toLowerCase().replace(/\.html?$/, '').replace(/\/index$/, '').replace(/\/$/, '');
  const target = norm(f);
  const hit = all.find(x => norm(x) === target);
  if (hit) { let r = path.relative(dir, hit).split(path.sep).join('/'); if (r.endsWith('index.html')) r = r.slice(0, -10) || './'; return r + (frag ? '#' + frag : ''); }
  return null;
}
function walkAny(ctx) {
  const out = [];
  const rec = d => { for (const f of fs.readdirSync(path.join(ctx.root, d), { withFileTypes: true })) { if (f.name.startsWith('.') || f.name === 'node_modules') continue; const r = d ? `${d}/${f.name}` : f.name; f.isDirectory() ? rec(r) : out.push(r); } };
  rec('');
  return out;
}

async function auditOnline(ctx, indexable, add, metrics) {
  for (const rel of indexable) {
    try { const r = await fetchRetry(ctx.urlOf(rel), { redirect: 'manual' }); add('技術', r.status === 200 ? 'ok' : 'fail', rel, `公開中のページの応答：${r.status}`, r.status === 200 ? '' : 'ページが開けない状態です'); }
    catch { add('技術', 'manual', rel, '公開中のページに接続できませんでした（次回また確認します）'); }
  }
  const key = process.env.PSI_API_KEY ? `&key=${process.env.PSI_API_KEY}` : '';
  let limited = 0;
  for (const rel of indexable.filter(r => !ctx.pageCfg(r).sample)) {
    try {
      const r = await fetchRetry(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(ctx.urlOf(rel))}&strategy=mobile&category=performance&category=seo&category=accessibility${key}`);
      if (r.status === 429) { limited++; continue; }
      if (!r.ok) { add('速さ', 'manual', rel, `PageSpeed を測れませんでした（${r.status}）`, '来週また測ります'); continue; }
      const j = await r.json(), c = j.lighthouseResult.categories, a = j.lighthouseResult.audits;
      const p = Math.round(c.performance.score * 100), seo = Math.round(c.seo.score * 100), acc = Math.round(c.accessibility.score * 100);
      add('速さ', p >= 90 ? 'ok' : p >= 50 ? 'warn' : 'fail', rel, `スマホの速さ ${p}点（表示まで ${a['largest-contentful-paint']?.displayValue}、ガタつき ${a['cumulative-layout-shift']?.displayValue}）`, p >= 90 ? '' : '重い画像の圧縮が効きます');
      add('SEO', seo >= 90 ? 'ok' : 'warn', rel, `Google の SEO 点検 ${seo}点`);
      add('技術', acc >= 90 ? 'ok' : 'warn', rel, `見やすさ・使いやすさ ${acc}点`);
      metrics[rel] = { performance: p, seo, accessibility: acc };
    } catch { add('速さ', 'manual', rel, 'PageSpeed を測れませんでした（次回また測ります）'); }
  }
  if (limited) add('速さ', 'manual', 'サイト全体', 'PageSpeed（表示の速さ）を測るための無料キーを登録する', `いまは回数の上限で${limited}ページ測れませんでした。無料のAPIキーを GitHub の Secrets に PSI_API_KEY として登録すると毎週測れます。登録したら「完了にする」`, null, 'once');
}
export async function fetchRetry(url, opts = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(60000) }); if (r.status >= 500 && i < tries - 1) throw new Error('server ' + r.status); return r; }
    catch (e) { last = e; await new Promise(res => setTimeout(res, 2000 * (i + 1))); }
  }
  throw last;
}

// ================= 追加の点検（v1.2） =================
function localArea(ctx) {
  const c = ctx.cfg;
  return c.localArea || String(c.org.address?.addressRegion || c.org.areaServed || '').replace(/[県府都]$/, '');
}
const bodyText = $ => { const $$ = cheerio.load($.html()); $$('script,style,noscript,template,svg').remove(); return $$('body').text().replace(/\s+/g, ' ').trim(); };
const gbpRe = /google\.(com|co\.jp)\/maps|g\.page|maps\.app\.goo\.gl|share\.google|kgmid=/;
const hidden = ($, e) => $(e).closest('[aria-hidden="true"],[hidden],.hp,.honeypot').length > 0 || $(e).attr('tabindex') === '-1';
const localFile = (ctx, rel, src) => { if (!src || /^(https?:|data:|\/\/|mailto:|tel:|#)/.test(src) || src.includes('${')) return null; const f = path.normalize(path.join(path.dirname(rel), src.split(/[?#]/)[0])).split(path.sep).join('/'); return ctx.exists(f) && fs.statSync(ctx.abs(f)).isFile() ? f : null; };

function extraPage({ ctx, rel, $, html, pc, title, desc, h1, add, st }) {
  const S = (l, m, h, f, k) => add('SEO', l, rel, m, h, f, k), T = (l, m, h, f, k) => add('技術', l, rel, m, h, f, k), P = (l, m, h, f, k) => add('速さ', l, rel, m, h, f, k), M = (l, m, h, f, k) => add('MEO', l, rel, m, h, f, k);
  const text = bodyText($);
  // --- 基本 ---
  $('meta[charset]').length || /<meta[^>]+http-equiv="content-type"/i.test(html) ? T('ok', '文字コード（UTF-8）の指定があります')
    : T('fail', '文字コードの指定がありません（文字化けの原因）', '承認で <meta charset="utf-8"> を入れます', { type: 'add-charset', page: rel, label: '文字コードの指定を入れる', before: '（なし）', after: '<meta charset="utf-8">' });
  const rob = $('meta[name=robots]').attr('content') || '';
  /nofollow/i.test(rob) ? S('warn', 'リンクをたどらない設定（nofollow）になっています', 'ページ内のリンクが評価されません。意図していなければ meta robots から nofollow を外します') : null;
  // --- SNS 共有 ---
  const og = $('meta[property="og:image"]').attr('content');
  if (og) {
    st.ogImages.set(og, rel);
    if (!/^https?:\/\//.test(og)) S('warn', 'SNS共有の画像（og:image）が https から始まる完全なURLになっていません', 'Facebook・LINE などで画像が出ないことがあります');
    else if (og.startsWith(ctx.BASE)) { const f = og.slice(ctx.BASE.length).split('?')[0]; ctx.exists(f) ? S('ok', 'SNS共有の画像のファイルがあります') : S('fail', `SNS共有の画像が見つかりません：${f}`, '画像を置くか、config.json の org.image を直します'); }
  }
  $('meta[name="twitter:card"]').length ? S('ok', 'X（旧Twitter）で共有されたときの表示設定があります')
    : S('warn', 'X（旧Twitter）で共有されたときの表示設定がありません', '承認で、画像つきの大きな表示にします', { type: 'add-twitter-card', page: rel, label: 'X（旧Twitter）の表示設定を入れる', before: '（なし）', after: `twitter:card = ${og ? 'summary_large_image' : 'summary'}`, params: { card: og ? 'summary_large_image' : 'summary' } });
  // --- 見出し・中身 ---
  if (h1.length) { const t = h1.first().text().replace(/\s+/g, ' ').trim(); (st.h1s[t] = st.h1s[t] || []).push(rel); }
  let prev = 0, jump = null;
  $('h1,h2,h3,h4,h5,h6').each((_, e) => { const n = Number(e.tagName[1]); if (prev && n > prev + 1 && !jump) jump = `h${prev} の次が h${n}（「${$(e).text().trim().slice(0, 20)}」）`; prev = n; });
  if (jump) {
    const hp = planHeadings(html);
    S('warn', `見出しの順番が飛んでいます：${jump}`, hp.length ? '承認で、見た目を変えずに見出しの番号だけ直します（ブラウザで直す前と後を比べ、変わる場合は自動で元に戻します）' : '手で直します（h2 の下は h3、と順に）',
      hp.length ? { type: 'fix-headings', page: rel, label: '見出しの順番を整える（見た目はそのまま）', before: hp.map(p => `h${p.from}「${p.text}」`).join('\n'), after: hp.map(p => `h${p.to}「${p.text}」`).join('\n') + '\n（文字の大きさ・余白などの見た目は変えません）' } : null);
  } else S('ok', '見出しの順番が整っています');
  const n = jlen(text);
  if (!pc.sample) n < 400 ? S('warn', `本文が少なめ（約${n}文字）`, 'お客さんが知りたいこと（料金・流れ・事例・よくある質問）を足すと、検索で評価されやすくなります') : S('ok', `本文の量は十分（約${n}文字）`);
  if (pc.keywords?.length && !pc.sample) {
    const miss = pc.keywords.filter(k => !text.includes(k));
    miss.length ? S('warn', `狙う言葉が本文に出てきません：${miss.join('、')}`, '本文の中で自然に使います（手で直します）') : S('ok', '狙う言葉がすべて本文に出てきます');
  }
  const vague = $('a[href]').filter((_, e) => /^(こちら|ここ|これ|詳しくはこちら|くわしくはこちら|もっと見る|click here|here|more|read more)$/i.test($(e).text().trim())).length;
  vague ? S('warn', `「こちら」など中身の分からないリンクの文字が${vague}か所`, '「料金を見る」のように行き先が分かる言葉にすると、検索にも読み上げにも伝わります') : S('ok', 'リンクの文字から行き先が分かります');
  if (st.area && !pc.sample && !/privacy|policy/i.test(rel)) (title + desc).includes(st.area) ? M('ok', `地域名「${st.area}」がタイトルか説明文に入っています`) : M('warn', `地域名「${st.area}」がタイトルにも説明文にも入っていません`, '「山梨の〜」のように地域名を入れると、地元の検索で見つかりやすくなります');
  if (/運営者|代表|プロフィール|会社概要|私について|わたしについて|about/i.test(text) || $('#about,[id*=about],[id*=profile]').length) st.about = true;
  // --- 電話・地図 ---
  if (!pc.sample) {
    const tels = [...new Set((text.match(/0\d{1,4}[-‐ー−(（]\d{1,4}[-‐ー−)）]\d{3,4}/g) || []).map(t => t.replace(/\D/g, '')))];
    for (const t of tels) st.phones.set(t, [...(st.phones.get(t) || []), rel]);
    if (tels.length) $('a[href^="tel:"]').length ? M('ok', '電話番号がタップで発信できます') : M('warn', '電話番号がタップで発信できません', '番号を <a href="tel:…"> で囲むと、スマホでそのまま電話できます（手で直します）');
    if ($('a[href]').filter((_, e) => gbpRe.test($(e).attr('href'))).length) st.gbpLinked = true;
  }
  // --- 見やすさ・使いやすさ ---
  const ids = {}; $('[id]').each((_, e) => { const i = $(e).attr('id'); ids[i] = (ids[i] || 0) + 1; });
  const dupIds = Object.keys(ids).filter(i => ids[i] > 1);
  dupIds.length ? T('warn', `同じ id が2回以上使われています：${dupIds.slice(0, 5).join('、')}`, 'ページ内リンクや入力欄が正しく動かない原因になります（手で直します）') : T('ok', 'id の重複はありません');
  const empty = $('a[href],button').filter((_, e) => !hidden($, e) && !$(e).text().trim() && !$(e).attr('aria-label') && !$(e).attr('title') && !$(e).find('img[alt]:not([alt=""]),[aria-label]').length).length;
  empty ? T('warn', `名前のないリンク・ボタンが${empty}個`, 'アイコンだけのボタンには aria-label で名前を付けます（手で直します）') : T('ok', 'リンク・ボタンにすべて名前があります');
  const noLabel = $('input,select,textarea').filter((_, e) => {
    const t = ($(e).attr('type') || '').toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(t) || hidden($, e)) return false;
    const id = $(e).attr('id');
    return !$(e).attr('aria-label') && !$(e).attr('aria-labelledby') && !$(e).closest('label').length && !(id && $(`label[for="${id}"]`).length);
  }).length;
  if ($('input,select,textarea').length) noLabel ? T('warn', `名前（ラベル）のない入力欄が${noLabel}個`, '何を書く欄かが読み上げで伝わりません（手で直します）') : T('ok', '入力欄にすべてラベルがあります');
  const ifr = $('iframe').filter((_, e) => !$(e).attr('title')).length;
  if (ifr) T('warn', `タイトルのない埋め込み（iframe）が${ifr}個`, '地図などの埋め込みに title="地図" のように付けます');
  // --- 安全 ---
  const insecure = [...new Set($('[src^="http:"],link[rel=stylesheet][href^="http:"],source[srcset^="http:"]').map((_, e) => $(e).attr('src') || $(e).attr('href') || $(e).attr('srcset')).get())];
  insecure.length ? T('fail', `安全でない（http）読み込みが${insecure.length}件`, '承認で https に切り替えます（ブラウザが読み込みを止めることがあります）', { type: 'https-resources', page: rel, label: '読み込みを https にする', before: insecure.join('\n'), after: insecure.map(u => u.replace(/^http:/, 'https:')).join('\n'), params: { list: insecure } })
    : T('ok', 'すべて安全な https で読み込んでいます');
  if ($('form').length) st.forms.push(rel);
  // --- 速さ ---
  const imgs = $('img').toArray();
  const lazy = [...new Set(imgs.slice(2).filter(e => !$(e).attr('loading') && $(e).attr('src') && !/^data:/.test($(e).attr('src'))).map(e => $(e).attr('src')))].filter(s => !imgs.slice(0, 2).some(e => $(e).attr('src') === s));
  lazy.length ? P('warn', `後から読み込めばよい画像が${lazy.length}枚、最初にまとめて読み込まれています`, '承認で、画面に近づいたときに読み込むようにします（最初の2枚はそのまま）', { type: 'add-lazy', page: rel, label: '画像をあとから読み込む', before: lazy.slice(0, 8).join('\n') + (lazy.length > 8 ? '\n…' : ''), after: 'loading="lazy" を付ける', params: { list: lazy } })
    : imgs.length > 2 && P('ok', '下のほうの画像はあとから読み込まれます');
  const block = $('head script[src]').filter((_, e) => !$(e).attr('defer') && !$(e).attr('async') && $(e).attr('type') !== 'module').length;
  block ? P('warn', `表示を止める読み込み（head の script）が${block}個`, 'defer を付けると表示が速くなります。順番に依存することがあるので手で確認します') : P('ok', '表示を止める script はありません');
  const fonts = $('link[href*="fonts.googleapis.com/css"]').filter((_, e) => !/display=/.test($(e).attr('href'))).map((_, e) => $(e).attr('href')).get();
  if (fonts.length) P('warn', 'Webフォントの読み込み中に文字が消えます', '承認で display=swap を付け、先に文字を出します', { type: 'font-swap', page: rel, label: 'フォント読み込み中も文字を出す', before: fonts.join('\n'), after: fonts.map(u => u + '&display=swap').join('\n'), params: { list: fonts } });
  let bytes = Buffer.byteLength(html);
  const files = new Set();
  $('link[rel=stylesheet][href],script[src],img[src]').each((_, e) => { if ($(e).attr('loading') === 'lazy') return; const f = localFile(ctx, rel, $(e).attr('href') || $(e).attr('src')); if (f) files.add(f); });
  for (const f of files) bytes += fs.statSync(ctx.abs(f)).size;
  const kb = Math.round(bytes / 1024);
  kb > 1536 ? P('warn', `開いた直後に読み込む量 約${kb}KB（目安は1.5MB以内）`, '最初の画面の画像を軽くする・枚数を減らすのが一番効きます') : P('ok', `開いた直後に読み込む量 約${kb}KB`);
  // 外部リンク（ネット確認用に集める）
  $('a[href^="http"]').each((_, e) => { const u = $(e).attr('href'); if (!u.startsWith(ctx.BASE) && !u.includes('${')) st.ext.set(u, rel); });
}

function extraSite({ ctx, add, st, indexable }) {
  const { cfg } = ctx;
  const site = (cat, l, m, h, f, k) => add(cat, l, 'サイト全体', m, h, f, k);
  for (const [t, ps] of Object.entries(st.h1s)) if (ps.length > 1) site('SEO', 'warn', `同じ h1「${t.slice(0, 30)}」が${ps.length}ページにあります：${ps.join('、')}`, 'ページごとに主題が分かる h1 にします（手で直します）');
  // 孤立ページ（どこからもリンクされていない）
  const linked = new Set();
  for (const rel of ctx.pages()) {
    const $ = cheerio.load(ctx.read(rel));
    $('a[href]').each((_, e) => { const h = $(e).attr('href'); if (/^(https?:|mailto:|tel:|#|javascript:)/.test(h) && !h.startsWith(ctx.BASE)) return; const bp = new URL(ctx.BASE).pathname; let p = h.startsWith(ctx.BASE) ? h.slice(ctx.BASE.length) : h.startsWith(bp) ? h.slice(bp.length).split(/[?#]/)[0] : path.normalize(path.join(path.dirname(rel), h.split(/[?#]/)[0])).split(path.sep).join('/'); if (p === '.' || p === '') p = 'index.html'; if (p.endsWith('/')) p += 'index.html'; if (ctx.exists(p) && fs.statSync(ctx.abs(p)).isDirectory()) p = p + '/index.html'; if (p !== rel) linked.add(p); });
  }
  const orphans = [...indexable].filter(r => r !== 'index.html' && !linked.has(r));
  orphans.length ? site('SEO', 'warn', `どのページからもリンクされていないページ：${orphans.join('、')}`, 'メニューやトップからリンクすると、検索にも見つけてもらいやすくなります') : site('SEO', 'ok', 'すべてのページがほかのページからリンクされています');
  // 運営者情報・プライバシー
  st.about ? site('SEO', 'ok', '運営者・プロフィールの情報があります（信頼性）') : site('SEO', 'warn', '運営者・プロフィールの情報が見つかりません', 'だれが運営しているかを書くと、検索でも人にも信頼されやすくなります');
  if (st.forms.length) {
    const has = ctx.pages().some(r => /privacy|policy/i.test(r)) || st.forms.every(r => /個人情報|プライバシー|privacy/i.test(cheerio.load(ctx.read(r))('form').parent().text()));
    has ? site('技術', 'ok', 'フォームのそばに個人情報の取り扱いが書かれています')
      : site('技術', 'warn', `フォームがあるのに、個人情報の取り扱い（プライバシーポリシー）がありません：${st.forms.join('、')}`, '承認で、ひな形のページを作り、フォームの下にリンクを付けます（内容は一度目を通してください）', { type: 'make-privacy', page: 'サイト全体', key: 'privacy', label: 'プライバシーポリシーを作る', before: '（なし）', after: 'privacy.html を作成し、フォームの下にリンク', params: { pages: st.forms } });
  }
  // AI検索向けの案内
  ctx.exists('llms.txt') ? site('SEO', 'ok', 'AI検索向けの案内（llms.txt）があります') : site('SEO', 'warn', 'AI検索向けの案内（llms.txt）がありません', '次の自動修正で作られます');
  // MEO：電話番号のゆれ・ビジネスプロフィールへのリンク・会社情報
  if (st.phones.size > 1) site('MEO', 'warn', `サイト内に電話番号が${st.phones.size}種類あります：${[...st.phones.keys()].join('、')}`, 'Googleビジネスプロフィールと同じ1つの番号にそろえます（NAPの統一）');
  else if (st.phones.size === 1) site('MEO', 'ok', '電話番号の表記がサイト内でそろっています');
  const gbpUrl = (cfg.org.sameAs || []).find(u => gbpRe.test(u));
  if (gbpUrl) st.gbpLinked ? site('MEO', 'ok', 'サイトから Googleビジネスプロフィール（口コミ）へリンクしています')
    : site('MEO', 'warn', 'サイトから Googleビジネスプロフィール（口コミ）へのリンクがありません', '承認で、トップのフッターに「Googleで口コミ・地図を見る」リンクを付けます', ctx.exists('index.html') && /<\/footer>/.test(ctx.read('index.html')) ? { type: 'add-gbp-link', page: 'index.html', label: 'Googleの口コミへのリンクを付ける', before: '（なし）', after: `フッターに「Googleで口コミ・地図を見る」→ ${gbpUrl}`, params: { url: gbpUrl } } : null);
  const o = cfg.org, miss = [!o.image && !o.logo && 'ロゴ・画像', !o.telephone && '電話番号', !o.email && 'メール', !o.description && '紹介文', !o.areaServed && '対応地域'].filter(Boolean);
  miss.length ? add('MEO', 'manual', '会社情報', `検索向けの会社情報に入っていない項目：${miss.join('、')}`, '出してよい項目だけ config.json の org に足すと、検索結果に載りやすくなります（出さないと決めたら「完了にする」）', null, 'once')
    : add('MEO', 'ok', '会社情報', '検索向けの会社情報がそろっています');
  // 更新の新しさ
  const old = [];
  for (const rel of indexable) { if (ctx.pageCfg(rel).sample) continue; try { const t = Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', rel], { cwd: ctx.root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()); if (t && Date.now() / 1000 - t > 180 * 86400) old.push(rel); } catch {} }
  if (old.length) site('SEO', 'manual', `半年以上更新していないページ：${old.join('、')}`, 'お知らせ・事例・料金を見直すと、検索でも「動いているお店」と伝わります', null, 'info');
  if (/\.github\.io\//.test(ctx.BASE)) site('技術', 'manual', '独自ドメイン（例：take-yamanashi.jp）にすると、検索での信頼・robots.txt・AI向け案内がフルに効きます', '年1,500円前後。GitHub Pages はそのまま使えます。やらないと決めたら「完了にする」', null, 'once');
}

async function extraOnline({ ctx, add, st }) {
  const head = async u => { try { let r = await fetch(u, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15000) }); if ([403, 405, 501].includes(r.status)) r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(15000) }); return r; } catch { return null; } };
  const broken = [];
  for (const [u, rel] of [...st.ext].slice(0, 60)) { const r = await head(u); if (r && [404, 410].includes(r.status)) broken.push(`${u}（${rel}）`); }
  broken.length ? add('技術', 'warn', 'サイト全体', `外のサイトへのリンク切れ ${broken.length}件：${broken.slice(0, 5).join('、')}`, 'リンク先が消えています。新しいURLに差し替えるか、リンクを外します（手で直します）')
    : st.ext.size && add('技術', 'ok', 'サイト全体', `外のサイトへのリンク ${Math.min(st.ext.size, 60)}件を確認しました（リンク切れなし）`);
  for (const [u, rel] of st.ogImages) {
    if (!/^https?:/.test(u)) continue;
    const r = await head(u);
    if (r && (!r.ok || !/^image\//.test(r.headers.get('content-type') || ''))) add('SEO', 'warn', rel, `SNS共有の画像が公開中のサイトで開けません（${r.status}）`, 'og:image のURLを確認します');
  }
}

// ================= 承認された修正を適用 =================
const FIXERS = {
  'fix-headings': (ctx, f) => fixHeadings(ctx, f.page),
  'add-charset': (ctx, f) => editHtml(ctx, f.page, h => h.replace(/<head(\s[^>]*)?>/i, m => `${m}\n<meta charset="utf-8">`)),
  'add-twitter-card': (ctx, f) => editHtml(ctx, f.page, h => h.replace('</head>', () => `<meta name="twitter:card" content="${f.params?.card === 'summary' ? 'summary' : 'summary_large_image'}">\n</head>`)),
  'https-resources': (ctx, f) => editHtml(ctx, f.page, h => { for (const u of f.params.list) h = h.split(`"${u}"`).join(`"${u.replace(/^http:/, 'https:')}"`); return h; }),
  'add-lazy': (ctx, f) => editHtml(ctx, f.page, h => {
    let i = 0;
    return h.replace(/<img\b[^>]*>/g, tag => { i++; if (i <= 2 || /\sloading=/.test(tag)) return tag; const src = (tag.match(/\ssrc="([^"]+)"/) || [])[1]; return f.params.list.includes(src) ? tag.replace(/<img\b/, '<img loading="lazy"') : tag; });
  }),
  'font-swap': (ctx, f) => editHtml(ctx, f.page, h => { for (const u of f.params.list) h = h.split(`"${u}"`).join(`"${u}&display=swap"`); return h; }),
  'add-gbp-link': (ctx, f) => editHtml(ctx, 'index.html', h => {
    const link = `<p class="seo-gbp" style="margin:8px 0 0;font-size:13px"><a href="${escAttr(f.params.url)}" target="_blank" rel="noopener">Googleで口コミ・地図を見る</a></p>`;
    // 中の枠（.wrap など）の中に入れて、余白をそろえる
    return /<\/div>\s*<\/footer>(?![\s\S]*<\/footer>)/.test(h) ? h.replace(/(\s*)<\/div>(\s*)<\/footer>(?![\s\S]*<\/footer>)/, (_, a, b) => `${a}  ${link}${a}</div>${b}</footer>`) : h.replace(/<\/footer>(?![\s\S]*<\/footer>)/, () => `${link}\n</footer>`);
  }),
  'make-privacy': async (ctx, f) => {
    const o = ctx.cfg.org, url = ctx.BASE + 'privacy.html', top = new URL(ctx.BASE).pathname;
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '/');
    ctx.write('privacy.html', `<!DOCTYPE html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>個人情報の取り扱い｜${escAttr(ctx.brand)}</title>\n<meta name="description" content="${escAttr(o.name)}がお問い合わせフォームなどでお預かりする個人情報の取り扱いについてのご案内です。利用目的、第三者への提供、外部サービスの利用、開示や削除のご依頼について説明します。">\n<link rel="canonical" href="${url}">\n<meta property="og:title" content="個人情報の取り扱い｜${escAttr(ctx.brand)}">\n<meta property="og:description" content="お問い合わせでお預かりする個人情報の取り扱いについて。">\n<meta property="og:type" content="website">\n<meta property="og:url" content="${url}">\n${o.image ? `<meta property="og:image" content="${ctx.BASE + o.image}">\n` : ''}<meta name="twitter:card" content="summary">\n<style>body{margin:0;font-family:system-ui,sans-serif;line-height:1.8;color:#222;background:#fafaf7}main{max-width:760px;margin:0 auto;padding:40px 20px 80px}h1{font-size:1.6rem}h2{font-size:1.1rem;margin-top:2em}a{color:#3157ef}</style>\n</head>\n<body>\n<main>\n<h1>個人情報の取り扱い</h1>\n<p>${escAttr(o.name)}（以下「当方」）は、お問い合わせなどでお預かりする個人情報を、次のとおり大切に取り扱います。</p>\n<h2>1. お預かりする情報</h2>\n<p>お名前、お店の名前、メールアドレスや電話番号などの連絡先、ご相談の内容、ご希望の日時など、フォームに入力いただいた内容です。</p>\n<h2>2. 使う目的</h2>\n<p>ご相談への返信、面談の日程調整と準備、ご提案・お見積もりの作成のためだけに使います。</p>\n<h2>3. ほかの人に渡すこと</h2>\n<p>ご本人の同意がある場合と、法令にもとづく場合をのぞき、第三者に渡すことはありません。</p>\n<h2>4. 外部サービスの利用</h2>\n<p>フォームの受付・保存やご相談内容の整理に、クラウドサービスやAIのサービスを使うことがあります。その場合も、上の目的の範囲でのみ利用し、適切に管理します。</p>\n<h2>5. 確認・訂正・削除のご依頼</h2>\n<p>ご自身の情報の確認・訂正・削除をご希望のときは、<a href="${top}">トップページ</a>のお問い合わせからご連絡ください。ご本人であることを確認のうえ、すみやかに対応します。</p>\n<h2>6. この内容の変更</h2>\n<p>必要に応じて内容を見直し、このページでお知らせします。</p>\n<p style="margin-top:2em">${day} 制定<br>${escAttr(o.name)}</p>\n<p><a href="${top}">トップへ戻る</a></p>\n</main>\n</body>\n</html>\n`);
    for (const rel of f.params.pages || []) {
      if (!ctx.exists(rel)) continue;
      const up = '../'.repeat(rel.split('/').length - 1);
      editHtml(ctx, rel, h => h.includes('privacy.html') ? h : h.replace(/<\/form>/g, () => `</form>\n<p class="seo-privacy" style="font-size:12.5px;margin:8px 0 0"><a href="${up}privacy.html">個人情報の取り扱い</a></p>`));
    }
    return ['privacy.html'];
  },
  'set-title': (ctx, f) => editHtml(ctx, f.page, h => h.match(/<title>[\s\S]*?<\/title>/) ? h.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escAttr(f.after)}</title>`) : h.replace('</head>', () => `<title>${escAttr(f.after)}</title>\n</head>`))
    .then(() => editHtml(ctx, f.page, h => h.replace(/(<meta property="og:title" content=")[^"]*/, (_, a) => a + escAttr(f.after)))),
  'set-description': (ctx, f) => editHtml(ctx, f.page, h => {
    const tag = `<meta name="description" content="${escAttr(f.after)}">`;
    h = /<meta name="description"[^>]*>/.test(h) ? h.replace(/<meta name="description"[^>]*>/, () => tag) : h.replace('</head>', () => `${tag}\n</head>`);
    return h.replace(/(<meta property="og:description" content=")[^"]*/, (_, a) => a + escAttr(f.after));
  }),
  'set-lang': (ctx, f) => editHtml(ctx, f.page, h => /<html[^>]*\slang="[^"]*"/.test(h) ? h.replace(/(<html[^>]*\slang=")[^"]*"/, '$1ja"') : h.replace(/<html\b/, '<html lang="ja"')),
  'add-viewport': (ctx, f) => editHtml(ctx, f.page, h => h.replace('</head>', () => '<meta name="viewport" content="width=device-width, initial-scale=1">\n</head>')),
  'remove-noindex': (ctx, f) => editHtml(ctx, f.page, h => h.replace(/<meta name="robots" content="[^"]*noindex[^"]*">\s*\n?/i, '')),
  'add-og': (ctx, f) => editHtml(ctx, f.page, h => {
    const $ = cheerio.load(h);
    const title = $('title').first().text().trim(), desc = $('meta[name=description]').attr('content') || '';
    const tags = [];
    if (!$('meta[property="og:title"]').length) tags.push(`<meta property="og:title" content="${escAttr(title)}">`);
    if (!$('meta[property="og:description"]').length && desc) tags.push(`<meta property="og:description" content="${escAttr(desc)}">`);
    if (!$('meta[property="og:image"]').length && f.params?.image) tags.push(`<meta property="og:image" content="${escAttr(f.params.image)}">`);
    if (!$('meta[property="og:type"]').length) tags.push('<meta property="og:type" content="website">');
    return h.replace('</head>', () => tags.join('\n') + '\n</head>');
  }),
  'add-alt': (ctx, f) => editHtml(ctx, f.page, h => {
    for (const { src, alt } of f.params.list) h = h.replace(new RegExp(`<img\\b(?![^>]*\\salt=)([^>]*\\ssrc="${reEsc(src)}"[^>]*)>`), (_, rest) => `<img alt="${escAttr(alt)}"${rest}>`);
    return h;
  }),
  'fix-links': (ctx, f) => editHtml(ctx, f.page, h => {
    for (const { href, to } of f.params.list) h = h.split(`href="${href}"`).join(`href="${to}"`);
    return h;
  }),
  'make-404': async ctx => {
    const p = new URL(ctx.BASE).pathname;
    ctx.write('404.html', `<!DOCTYPE html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex">\n<title>ページが見つかりません｜${escAttr(ctx.brand)}</title>\n<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:sans-serif;text-align:center;padding:24px;background:#f5f5f2;color:#222}a{display:inline-block;margin:6px;padding:12px 22px;border-radius:99px;background:#222;color:#fff;text-decoration:none}</style>\n</head>\n<body>\n<main><h1>ページが見つかりませんでした</h1><p>URLが変わったか、ページが移動した可能性があります。</p><a href="${p}">トップへ戻る</a></main>\n</body>\n</html>\n`);
    return ['404.html'];
  },
  'make-favicon': async ctx => {
    const letter = escAttr([...ctx.brand.trim()][0] || 'S');
    ctx.write('favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${ctx.cfg.themeColor || '#3157ef'}"/><text x="32" y="44" font-family="sans-serif" font-size="36" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>\n`);
    return ['favicon.svg'];
  },
  'compress-images': async (ctx, f) => {
    const sharp = (await import('sharp')).default;
    const done = [];
    for (const rel of f.params.files || []) {
      if (!ctx.exists(rel)) continue;
      const src = fs.readFileSync(ctx.abs(rel));
      let img = sharp(src).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true });
      const limit = (ctx.cfg.heavyKB || 450) * 1024;
      let out;
      if (/\.png$/i.test(rel)) out = await img.png({ compressionLevel: 9, palette: true }).toBuffer();
      else for (const q of [80, 72, 64, 58]) { out = await sharp(src).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: q, progressive: true, mozjpeg: true }).toBuffer(); if (out.length <= limit) break; }
      if (out.length < src.length) { fs.writeFileSync(ctx.abs(rel), out); done.push(rel); }
    }
    return done;
  },
};
async function editHtml(ctx, rel, fn) {
  const before = ctx.read(rel);
  const after = fn(before);
  if (after !== before) ctx.write(rel, after);
  return [rel];
}
const touched = f => f.type === 'make-privacy' ? ['privacy.html', ...(f.params?.pages || [])] : f.type === 'add-gbp-link' ? ['index.html'] : ['make-404'].includes(f.type) ? ['404.html'] : f.type === 'make-favicon' ? ['favicon.svg'] : f.type === 'compress-images' ? (f.params?.files || []) : [f.page];

// 1件ずつ：控えを取る → 直す → 検証 → だめなら元に戻す
export async function applyApproved(ctx, ids, { log = () => {}, testBreak = null } = {}) {
  const results = [];
  const plan = await audit(ctx);
  const byId = new Map(plan.items.filter(i => i.fix).map(i => [i.fix.id, i]));
  // 「検索に出す」修正だけは、そのページが初めて細かく点検されるので、そのページの指摘は数えない
  const failsOf = (r, skipPage = null) => r.items.filter(i => i.level === 'fail' && i.page !== skipPage).length;
  let last = plan;
  for (const id of ids) {
    const it = last.items.find(i => i.fix?.id === id); // 前の修正で中身が変わっていても、最新の点検結果から直す
    if (!it) { results.push({ id, status: 'resolved', code: 'I-201', note: 'すでに直っているか、見つかりませんでした' }); continue; }
    const f = it.fix;
    const fixer = FIXERS[f.type];
    if (!fixer) { results.push({ id, status: 'failed', code: 'E-203', label: f.label, note: 'この種類の修正にはまだ対応していません' }); continue; }
    const files = touched(f).filter(Boolean);
    const snap = new Map(files.map(r => [r, ctx.exists(r) ? fs.readFileSync(ctx.abs(r)) : null]));
    const restore = () => { for (const [r, buf] of snap) buf === null ? fs.rmSync(ctx.abs(r), { force: true }) : fs.writeFileSync(ctx.abs(r), buf); };
    try {
      await fixer(ctx, f);
      if (testBreak === id) for (const r of files) if (r.endsWith('.html')) ctx.write(r, ctx.read(r).replace('</html>', '').replace('</body>', '')); // 自己テスト用：わざと壊す
      for (const r of files) if (r.endsWith('.html') && ctx.exists(r)) { const errs = validateHtml(ctx.read(r)); if (errs.length) throw Object.assign(new Error(`${r}：${errs.join('・')}`), { code: 'E-202' }); }
      const after = await audit(ctx);
      const still = after.items.some(i => i.fix?.id === id && i.level !== 'ok');
      const skip = f.type === 'remove-noindex' ? f.page : null;
      const now = failsOf(after, skip), prev = failsOf(last, skip);
      if (now > prev) throw Object.assign(new Error(`直したあとに別の問題が${now - prev}件増えたため`), { code: 'E-201' });
      last = after;
      results.push({ id, status: 'done', label: f.label, page: f.page, note: still ? '修正しました（同じ種類の項目が少し残っています）' : '修正しました' });
      log(`✅ ${f.label}（${f.page}）`);
    } catch (e) {
      restore();
      results.push({ id, status: 'failed', code: e.code || 'E-202', label: f.label, page: f.page, note: `元に戻しました：${e.message}` });
      log(`↩️ ${f.label}（${f.page}）を元に戻しました：${e.message}`);
    }
  }
  await closeBrowser();
  const d = loadDecisions(ctx);
  d.approved = d.approved || {};
  for (const r of results) d.approved[r.id] = { at: new Date().toISOString(), status: r.status, note: r.note };
  saveDecisions(ctx, d);
  return results;
}
export function rejectIds(ctx, ids) {
  const d = loadDecisions(ctx);
  d.rejected = d.rejected || {};
  for (const id of ids) d.rejected[id] = { at: new Date().toISOString() };
  saveDecisions(ctx, d);
}
export function markDone(ctx, ids) {
  const d = loadDecisions(ctx);
  d.done = d.done || {};
  for (const id of ids) d.done[id] = { at: new Date().toISOString() };
  saveDecisions(ctx, d);
}
export function unmarkDone(ctx, ids) {
  const d = loadDecisions(ctx);
  for (const id of ids) delete d.done?.[id];
  saveDecisions(ctx, d);
}
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y) / 86400000 + 1) / 7)).padStart(2, '0')}`;
}
export function unrejectIds(ctx, ids) {
  const d = loadDecisions(ctx);
  for (const id of ids) delete d.rejected?.[id];
  saveDecisions(ctx, d);
}

// ================= 暗号化（レポートは合言葉を知っている人しか読めない） =================
// ブラウザの WebCrypto と同じ形式：PBKDF2(SHA-256, 210000回) → AES-256-GCM
export function encryptJson(obj, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pass, salt, 210000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
  return { v: 1, alg: 'PBKDF2-SHA256-210000/AES-256-GCM', salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') };
}
export function decryptJson(box, pass) {
  const key = crypto.pbkdf2Sync(pass, Buffer.from(box.salt, 'base64'), 210000, 32, 'sha256');
  const buf = Buffer.from(box.data, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString('utf8'));
}

// ================= レポートの保存 =================
// REPORT_KEY（合言葉）があるときは暗号化した .enc.json だけを書く。ないとき（手元の確認用）は普通の .json
export function writeReport(ctx, report, fixes = []) {
  report.fixes = fixes;
  const out = ctx.abs('seo-report');
  fs.mkdirSync(out, { recursive: true });
  // コード一覧（中身は一般的な説明だけなので暗号化しない。ロック画面でも調べられるように）
  const codesJson = JSON.stringify(forApp());
  if ((fs.existsSync(path.join(out, 'codes.json')) ? fs.readFileSync(path.join(out, 'codes.json'), 'utf8') : '') !== codesJson) fs.writeFileSync(path.join(out, 'codes.json'), codesJson);
  const key = process.env.REPORT_KEY;
  if (!key && process.env.GITHUB_ACTIONS) throw Object.assign(new Error('レポートの合言葉（REPORT_KEY）が登録されていないため、レポートを保存しませんでした'), { code: 'E-108' });
  const readHist = () => {
    try {
      if (key && fs.existsSync(path.join(out, 'history.enc.json'))) return decryptJson(JSON.parse(fs.readFileSync(path.join(out, 'history.enc.json'), 'utf8')), key);
      return JSON.parse(fs.readFileSync(path.join(out, 'history.json'), 'utf8'));
    } catch { return []; }
  };
  const hist = readHist();
  const day = report.at.slice(0, 10), entry = { day, total: report.total, ...report.score };
  if (hist.length && hist[hist.length - 1].day === day) hist[hist.length - 1] = entry; else hist.push(entry);
  const h = hist.slice(-104);
  if (key) {
    fs.writeFileSync(path.join(out, 'report.enc.json'), JSON.stringify(encryptJson(report, key)));
    fs.writeFileSync(path.join(out, 'history.enc.json'), JSON.stringify(encryptJson(h, key)));
    for (const f of ['report.json', 'history.json']) fs.rmSync(path.join(out, f), { force: true }); // 暗号化していないものは残さない
  } else {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(out, 'history.json'), JSON.stringify(h, null, 2));
  }
}
export function summary(report, extra = []) {
  const s = report.score;
  return [`## SEO・MEO 点検：${report.total}点`, '', `SEO ${s.SEO ?? '-'}点 ／ MEO ${s.MEO ?? '-'}点 ／ 技術 ${s['技術'] ?? '-'}点 ／ 速さ ${s['速さ'] ?? '-'}点`, '',
    `✅ ${report.counts.ok}　⚠️ ${report.counts.warn}　❌ ${report.counts.fail}　👤 ${report.counts.manual}　承認待ちの修正案 ${report.approvable}件`, '', ...extra].join('\n');
}

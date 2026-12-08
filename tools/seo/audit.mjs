// Take サイトの SEO・MEO 点検（正誤判定）と自動修正
//   node audit.mjs            … 点検だけ（結果を seo-report/ に書く）
//   node audit.mjs --fix      … 安全な項目を自動で直してから点検
//   node audit.mjs --online   … 公開中のページの応答と PageSpeed（Google）も測る（GitHub Actions 用）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as cheerio from 'cheerio';
import { imageSize } from 'image-size';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/seo/config.json'), 'utf8'));
const ARGS = new Set(process.argv.slice(2));
const FIX = ARGS.has('--fix'), ONLINE = ARGS.has('--online');
const BASE = CFG.baseUrl;
const ORG_ID = BASE + '#org';

const items = [];   // 判定結果
const fixes = [];   // 直したこと
const add = (cat, level, page, msg, how = '') => items.push({ cat, level, page, msg, how });

// ---------- ページを集める ----------
function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.relative(ROOT, path.join(dir, f.name)).split(path.sep).join('/');
    if (f.name.startsWith('.') || CFG.exclude.some(x => rel === x || rel.startsWith(x))) continue;
    if (f.isDirectory()) walk(path.join(dir, f.name), out);
    else if (f.name.endsWith('.html')) out.push(rel);
  }
  return out;
}
const pages = walk(ROOT).sort();
const urlOf = rel => BASE + rel.replace(/(^|\/)index\.html$/, '$1');
const pageCfg = rel => {
  if (CFG.pages[rel]) return CFG.pages[rel];
  const hit = Object.entries(CFG.pages).find(([k]) => k.endsWith('*') && rel.startsWith(k.slice(0, -1)));
  return hit ? hit[1] : {};
};
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const write = (rel, s) => fs.writeFileSync(path.join(ROOT, rel), s);
const jlen = s => [...String(s || '')].length;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// ---------- 自動修正（文字列で狙った所だけ直す。ほかの部分には触らない） ----------
function setTag(html, re, tag, before = '</head>') {
  if (re.test(html)) return html.replace(re, tag);
  return html.replace(before, `${tag}\n${before}`);
}
function managedJsonLd(rel, $) {
  const pc = pageCfg(rel);
  if (pc.sample) return null;
  const graph = [];
  const o = CFG.org;
  const org = {
    '@type': o.type, '@id': ORG_ID, name: o.name, alternateName: o.alternateName, description: o.description,
    url: BASE, image: BASE + o.image, areaServed: { '@type': 'AdministrativeArea', name: o.areaServed },
    address: { '@type': 'PostalAddress', ...o.address }, priceRange: o.priceRange, sameAs: o.sameAs,
  };
  if (pc.schema === 'org') graph.push(org);
  else graph.push({ '@type': o.type, '@id': ORG_ID, name: o.name, url: BASE });
  if (pc.service) {
    graph.push({ '@type': 'Service', '@id': urlOf(rel) + '#service', name: pc.service.name, description: pc.service.description, provider: { '@id': ORG_ID }, areaServed: { '@type': 'AdministrativeArea', name: o.areaServed }, url: urlOf(rel), offers: { '@type': 'Offer', priceCurrency: 'JPY', price: pc.service.price } });
  }
  if (pc.breadcrumb) {
    graph.push({ '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'トップ', item: BASE }, { '@type': 'ListItem', position: 2, name: pc.breadcrumb, item: urlOf(rel) }] });
  }
  // よくある質問（ページのFAQから自動で作る）
  const qa = [];
  $('.qa details').each((_, d) => {
    const q = $(d).find('summary').first().text().trim();
    const a = $(d).find('.ans').text().replace(/\s+/g, ' ').trim();
    if (q && a) qa.push({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } });
  });
  if (qa.length) graph.push({ '@type': 'FAQPage', '@id': urlOf(rel) + '#faq', mainEntity: qa });
  return { '@context': 'https://schema.org', '@graph': graph };
}

function fixPage(rel) {
  let html = read(rel);
  const orig = html;
  const $ = cheerio.load(html);
  const url = urlOf(rel);
  const noindex = /noindex/i.test($('meta[name=robots]').attr('content') || '');
  if (!noindex) {
    // canonical と og:url をページの正しいURLに
    if ($('link[rel=canonical]').attr('href') !== url) {
      html = setTag(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${url}">`);
      fixes.push(`${rel}：canonical を ${url} に`);
    }
    if ($('meta[property="og:url"]').length && $('meta[property="og:url"]').attr('content') !== url) {
      html = html.replace(/<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${url}">`);
      fixes.push(`${rel}：og:url を正しいURLに`);
    }
  }
  // 構造化データ（設定ファイルとFAQから毎回作り直す）
  const ld = noindex ? null : managedJsonLd(rel, $);
  if (ld) {
    const block = `<script type="application/ld+json" data-seo="managed">\n${JSON.stringify(ld, null, 2)}\n</script>`;
    // 手書きの店舗情報（会社情報）ブロックは、自動管理のものに置き換える
    const before = html;
    html = html.replace(/<script type="application\/ld\+json">\s*\{\s*"@context":\s*"https:\/\/schema\.org",\s*"@type":\s*"ProfessionalService"[\s\S]*?<\/script>\n?/g, '');
    if (before !== html) fixes.push(`${rel}：手書きの構造化データを自動管理に切り替え`);
    if (/<script type="application\/ld\+json" data-seo="managed">[\s\S]*?<\/script>/.test(html)) {
      const cur = html.match(/<script type="application\/ld\+json" data-seo="managed">[\s\S]*?<\/script>/)[0];
      if (cur !== block) { html = html.replace(cur, () => block); fixes.push(`${rel}：構造化データを最新の内容に更新`); }
    } else { html = html.replace('</head>', () => `${block}\n</head>`); fixes.push(`${rel}：構造化データ（会社・サービス・FAQ）を追加`); }
  }
  // ファビコン（サイト共通のアイコン）
  if (!/<link rel="icon"/.test(html) && fs.existsSync(path.join(ROOT, 'favicon.svg'))) {
    const up = '../'.repeat(rel.split('/').length - 1);
    html = html.replace('</head>', () => `<link rel="icon" href="${up}favicon.svg" type="image/svg+xml">\n<link rel="apple-touch-icon" href="${up}apple-touch-icon.png">\n</head>`);
    fixes.push(`${rel}：ファビコンを設定`);
  }
  // 画像の幅と高さ（表示のガタつき防止）
  html = html.replace(/<img\b[^>]*>/g, tag => {
    if (/\swidth=/.test(tag) && /\sheight=/.test(tag)) return tag;
    const src = (tag.match(/\ssrc="([^"]+)"/) || [])[1];
    if (!src || /^(https?:|data:)/.test(src)) return tag;
    const f = path.join(ROOT, path.dirname(rel), src.split('?')[0]);
    if (!fs.existsSync(f)) return tag;
    try {
      const { width, height } = imageSize(fs.readFileSync(f));
      fixes.push(`${rel}：画像 ${src} に幅と高さを追加`);
      return tag.replace(/<img\b/, `<img width="${width}" height="${height}"`).replace(/\s(width|height)="[^"]*"(?=[^>]*\s\1=)/g, '');
    } catch { return tag; }
  });
  // 新しいタブで開く外部リンクに rel="noopener"
  html = html.replace(/<a\b[^>]*target="_blank"[^>]*>/g, tag => {
    if (/\srel="[^"]*noopener/.test(tag)) return tag;
    fixes.push(`${rel}：外部リンクに rel="noopener" を追加`);
    return /\srel="/.test(tag) ? tag.replace(/\srel="([^"]*)"/, ' rel="$1 noopener"') : tag.replace(/<a\b/, '<a rel="noopener"');
  });
  if (html !== orig) write(rel, html);
}

function gitDate(rel) {
  try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', rel], { cwd: ROOT }).toString().trim() || null; } catch { return null; }
}
function fixSiteFiles(indexable) {
  const today = new Date().toISOString().slice(0, 10);
  const body = indexable.map(rel => {
    const pr = rel === 'index.html' ? '1.0' : /^(web|app)\//.test(rel) ? '0.8' : '0.5';
    return `  <url>\n    <loc>${urlOf(rel)}</loc>\n    <lastmod>${gitDate(rel) || today}</lastmod>\n    <priority>${pr}</priority>\n  </url>`;
  }).join('\n');
  const sm = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- このファイルは tools/seo/audit.mjs が自動で作り直します。手で直さないでください -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  const cur = fs.existsSync(path.join(ROOT, 'sitemap.xml')) ? read('sitemap.xml') : '';
  if (cur.replace(/<lastmod>.*?<\/lastmod>/g, '') !== sm.replace(/<lastmod>.*?<\/lastmod>/g, '') || !cur) { write('sitemap.xml', sm); fixes.push(`sitemap.xml を全${indexable.length}ページで作り直し`); }
  const robots = `# このファイルは tools/seo/audit.mjs が自動で管理します\nUser-agent: *\nAllow: /\nDisallow: /take-yamanashi-site/inbox/\n\nSitemap: ${BASE}sitemap.xml\n`;
  const curR = fs.existsSync(path.join(ROOT, 'robots.txt')) ? read('robots.txt') : '';
  if (curR !== robots) { write('robots.txt', robots); fixes.push('robots.txt を整理（サイトマップの場所を明記）'); }
}

// ---------- 点検（正誤判定） ----------
const titles = {}, descs = {};
function audit(rel, indexableSet) {
  const html = read(rel);
  const $ = cheerio.load(html);
  const pc = pageCfg(rel);
  const url = urlOf(rel);
  const noindex = /noindex/i.test($('meta[name=robots]').attr('content') || '');
  const S = (level, msg, how) => add('SEO', level, rel, msg, how);
  const T = (level, msg, how) => add('技術', level, rel, msg, how);

  if (noindex) {
    if (CFG.noindexOk.some(x => rel === x || (x.endsWith('/') && rel.startsWith(x)))) T('ok', '検索に出さない設定（見本・業務用なので意図どおり）');
    else T('warn', '検索に出さない設定（noindex）になっています', '検索に出したいページなら robots の noindex を外してください');
    return;
  }
  // 基本
  ($('html').attr('lang') || '').startsWith('ja') ? T('ok', '言語が日本語に設定されています') : T('fail', 'html の lang が日本語になっていません', '<html lang="ja"> にします');
  $('meta[name=viewport]').length ? T('ok', 'スマホ表示の設定があります') : T('fail', 'スマホ表示の設定（viewport）がありません', '<meta name="viewport" content="width=device-width, initial-scale=1"> を追加');
  $('link[rel~=icon]').length ? T('ok', 'ファビコンがあります') : T('warn', 'ファビコン（タブのアイコン）がありません', 'ブランドの小さなアイコン画像を用意して <link rel="icon"> で指定すると、検索結果にも表示されます');

  // タイトル
  const title = $('title').first().text().trim();
  if (!title) S('fail', 'タイトルがありません', 'ページ内容が分かる30文字前後のタイトルを付けます');
  else {
    (titles[title] = titles[title] || []).push(rel);
    const n = jlen(title);
    if (n > 40) S('warn', `タイトルが長め（${n}文字）`, '検索結果では30〜35文字くらいまでが表示されやすいです。大事な言葉を前に');
    else if (n < 12) S('warn', `タイトルが短め（${n}文字）`, '地域名とサービス名を入れると見つけてもらいやすくなります');
    else S('ok', `タイトルの長さは適切（${n}文字）`);
  }
  // 説明文
  const desc = ($('meta[name=description]').attr('content') || '').trim();
  if (!desc) S('fail', '説明文（meta description）がありません', '検索結果に出る説明文を80〜120文字で書きます');
  else {
    (descs[desc] = descs[desc] || []).push(rel);
    const n = jlen(desc);
    n < 50 ? S('warn', `説明文が短め（${n}文字）`, '80〜120文字くらいで、だれ向けに何ができるかを書きます') : n > 140 ? S('warn', `説明文が長め（${n}文字）`, '120文字くらいまでにすると途中で切れにくいです') : S('ok', `説明文の長さは適切（${n}文字）`);
  }
  // 見出し
  const h1 = $('h1');
  h1.length === 1 ? S('ok', '一番大きな見出し（h1）が1つあります') : S(h1.length ? 'warn' : 'fail', `h1 が${h1.length}個あります`, 'ページの主題を表す h1 を1つにします');
  // 狙う言葉
  if (pc.keywords?.length) {
    const where = { タイトル: title, 'h1': h1.first().text(), 説明文: desc };
    for (const k of pc.keywords) {
      const inn = Object.entries(where).filter(([, v]) => v.includes(k)).map(([w]) => w);
      if (pc.sample) continue;
      inn.length >= 2 ? S('ok', `狙う言葉「${k}」が${inn.join('・')}に入っています`) : inn.length === 1 ? S('warn', `狙う言葉「${k}」が${inn[0]}にしか入っていません`, `タイトル・h1・説明文のうち2か所以上に「${k}」を自然に入れると伝わりやすくなります`) : S('fail', `狙う言葉「${k}」がタイトル・h1・説明文のどれにも入っていません`, `検索してほしい言葉「${k}」を、タイトルか説明文に入れます`);
    }
  }
  // canonical / OGP
  const can = $('link[rel=canonical]').attr('href');
  can === url ? T('ok', 'canonical（正規URL）が正しい') : T('fail', can ? `canonical が別のURL（${can}）を指しています` : 'canonical（正規URL）がありません', '自動修正で直せます');
  for (const p of ['og:title', 'og:description', 'og:image']) $(`meta[property="${p}"]`).length ? S('ok', `${p} があります（SNSで共有されたときの表示）`) : S('warn', `${p} がありません`, 'LINEやSNSで共有されたときの表示が崩れることがあります');
  const ogu = $('meta[property="og:url"]').attr('content');
  if (ogu && ogu !== url) T('fail', 'og:url がページのURLと違います', '自動修正で直せます');
  // 画像
  const imgs = $('img');
  const noAlt = imgs.filter((_, e) => $(e).attr('alt') === undefined).length;
  noAlt ? S('fail', `代替テキスト（alt）のない画像が${noAlt}枚あります`, '画像の内容を短く説明する alt を付けます。飾りの画像なら alt="" にします') : imgs.length && S('ok', `全${imgs.length}枚の画像に alt があります`);
  const noSize = imgs.filter((_, e) => !$(e).attr('width') || !$(e).attr('height')).length;
  noSize ? T('warn', `幅・高さの指定がない画像が${noSize}枚`, '表示のガタつき（CLS）の原因になります。自動修正で直せます') : imgs.length && T('ok', '画像の幅・高さが指定されています（表示が安定）');
  let heavy = [];
  imgs.each((_, e) => {
    const src = $(e).attr('src');
    if (!src || /^(https?:|data:)/.test(src)) return;
    const f = path.join(ROOT, path.dirname(rel), src);
    if (fs.existsSync(f) && fs.statSync(f).size > 450 * 1024) heavy.push(`${src}（${Math.round(fs.statSync(f).size / 1024)}KB）`);
  });
  heavy = [...new Set(heavy)];
  heavy.length ? add('速さ', 'warn', rel, `重い画像が${heavy.length}枚：${heavy.slice(0, 4).join('、')}${heavy.length > 4 ? ' ほか' : ''}`, '幅1600px以下・WebP形式にすると、表示がかなり速くなります') : add('速さ', 'ok', rel, '重すぎる画像はありません');
  // リンク
  const broken = [];
  const ids = new Set($('[id]').map((_, e) => $(e).attr('id')).get());
  $('a[href]').each((_, e) => {
    const h = $(e).attr('href');
    if (/^(https?:|mailto:|tel:|javascript:)/.test(h) || h.includes('${')) return;
    if (h.startsWith('#')) { if (h.length > 1 && !ids.has(h.slice(1))) broken.push(h); return; }
    const [p0, frag] = h.split('#');
    let f = path.join(ROOT, path.dirname(rel), p0);
    if (p0.endsWith('/') || p0 === '' || fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) broken.push(h);
    else if (frag && f.endsWith('.html')) { const $$ = cheerio.load(fs.readFileSync(f, 'utf8')); if (!$$(`[id="${frag}"]`).length) broken.push(h); }
  });
  broken.length ? T('fail', `リンク切れ ${broken.length}件：${[...new Set(broken)].slice(0, 5).join('、')}`, 'リンク先のファイル名やページ内の場所（#〜）を確認します') : T('ok', 'サイト内のリンク切れはありません');
  const unsafe = $('a[target=_blank]').filter((_, e) => !/noopener/.test($(e).attr('rel') || '')).length;
  if (unsafe) T('warn', `rel="noopener" のない外部リンクが${unsafe}件`, '自動修正で直せます');
  // 構造化データ
  const blocks = $('script[type="application/ld+json"]');
  let types = [], bad = 0;
  blocks.each((_, e) => { try { const j = JSON.parse($(e).text()); const g = j['@graph'] || [j]; types.push(...g.map(x => x['@type'])); } catch { bad++; } });
  if (bad) S('fail', '構造化データの書き方に誤りがあります（読み取れない）', '自動修正で作り直せます');
  if (!pc.sample) {
    types.length ? S('ok', `構造化データ：${[...new Set(types)].join('・')}`) : S('warn', '構造化データ（Googleに会社やサービスを伝える情報）がありません', '自動修正で追加できます');
    if ($('.qa details').length && !types.includes('FAQPage')) S('warn', 'よくある質問があるのに、FAQの構造化データがありません', '自動修正で、ページの質問から自動で作れます');
    const dupOrg = blocks.filter((_, e) => !$(e).attr('data-seo') && /"ProfessionalService"/.test($(e).text())).length;
    if (dupOrg) S('warn', '手書きの会社情報（構造化データ）が残っています', '自動管理に切り替えると、設定ファイルを変えるだけで全ページがそろいます');
  }
  // サイトマップ
  indexableSet.has(rel) && sitemapUrls.has(url) ? T('ok', 'サイトマップに載っています') : T('fail', 'サイトマップに載っていません', '自動修正でサイトマップを作り直せます');
  // MEO（お店のページ）
  if (pc.sample) {
    const hasMap = $('a[href*="maps"], iframe[src*="google.com/maps"]').length;
    add('MEO', 'manual', rel, `見本ページのため、店舗情報の構造化データは入れていません（架空のお店のため）。${hasMap ? '地図へのリンクあり。' : ''}`, '実際のお店のサイトでは、設定ファイルの shops に住所・電話・営業時間を入れると、自動で構造化データと点検が入ります');
  }
}

// MEO：実在のお店（shops）とTake自身
function auditMEO() {
  const o = CFG.org;
  add('MEO', o.sameAs?.length ? 'ok' : 'warn', '会社情報', `SNS・LINEのつながり（sameAs）：${o.sameAs?.length || 0}件`, 'Instagram・LINE・Googleビジネスプロフィールのリンクを sameAs に入れると、同じ事業だと伝わりやすくなります');
  const gbp = (o.sameAs || []).some(u => /google\.(com|co\.jp)\/maps|g\.page|maps\.app\.goo\.gl|share\.google|kgmid=/.test(u));
  add('MEO', gbp ? 'ok' : 'warn', '会社情報', gbp ? 'Googleビジネスプロフィールとつながっています' : 'Googleビジネスプロフィールのリンクがありません', 'MEOの土台です。プロフィールを作り（住所を出さない「出張型」で登録できます）、そのURLを config.json の org.sameAs に足してください');
  for (const s of CFG.shops) {
    const miss = ['name', 'streetAddress', 'addressLocality', 'telephone', 'openingHours'].filter(k => !s[k]);
    add('MEO', miss.length ? 'fail' : 'ok', s.name || '（お店）', miss.length ? `店舗情報が足りません：${miss.join('、')}` : '名前・住所・電話・営業時間がそろっています（NAP）', 'Googleビジネスプロフィールと一字一句同じ表記にします');
  }
  for (const m of ['Googleビジネスプロフィールで、写真を月4枚以上追加', '口コミに3日以内に返信（お礼＋ひとこと）', 'プロフィールのカテゴリ・営業時間・サービス内容が最新か確認', 'このレポートの「今週の投稿文」を1件投稿']) add('MEO', 'manual', '今週やること', m, 'Googleの規約上、口コミへの返信や投稿は本人が行うのが安全です');
}

// 公開中のページを確認（GitHub Actions のときだけ）
async function auditOnline(indexable) {
  for (const rel of indexable) {
    const url = urlOf(rel);
    try {
      const r = await fetch(url, { redirect: 'manual' });
      add('技術', r.status === 200 ? 'ok' : 'fail', rel, `公開中のページの応答：${r.status}`, r.status === 200 ? '' : 'ページが開けない状態です');
    } catch (e) { add('技術', 'warn', rel, '公開中のページに接続できませんでした'); }
  }
  const key = process.env.PSI_API_KEY ? `&key=${process.env.PSI_API_KEY}` : '';
  for (const rel of indexable.filter(r => !pageCfg(r).sample || r === 'unagi/premium/index.html')) {
    try {
      const u = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(urlOf(rel))}&strategy=mobile&category=performance&category=seo&category=accessibility${key}`;
      const r = await fetch(u);
      if (!r.ok) { add('速さ', 'manual', rel, `PageSpeed を測れませんでした（${r.status}）`, '回数の上限のことがあります。来週の自動実行で再度測ります'); continue; }
      const j = await r.json();
      const c = j.lighthouseResult.categories, a = j.lighthouseResult.audits;
      const p = Math.round(c.performance.score * 100), seo = Math.round(c.seo.score * 100), acc = Math.round(c.accessibility.score * 100);
      const lcp = a['largest-contentful-paint']?.displayValue, cls = a['cumulative-layout-shift']?.displayValue;
      add('速さ', p >= 90 ? 'ok' : p >= 50 ? 'warn' : 'fail', rel, `スマホの速さ ${p}点（表示まで ${lcp}、ガタつき ${cls}）`, p >= 90 ? '' : '重い画像の圧縮と、最初に見える画像の読み込み優先が効きます');
      add('SEO', seo >= 90 ? 'ok' : 'warn', rel, `Google の SEO 点検 ${seo}点`);
      add('技術', acc >= 90 ? 'ok' : 'warn', rel, `見やすさ・使いやすさ（アクセシビリティ）${acc}点`);
      metrics[rel] = { performance: p, seo, accessibility: acc, lcp, cls };
    } catch (e) { add('速さ', 'manual', rel, 'PageSpeed を測れませんでした'); }
  }
}

// ---------- 実行 ----------
const metrics = {};
let sitemapUrls = new Set();
const isIndexable = rel => !/noindex/i.test(cheerio.load(read(rel))('meta[name=robots]').attr('content') || '') && rel !== CFG.searchConsoleFile;
let indexable = pages.filter(isIndexable);
if (FIX) {
  for (const rel of indexable) fixPage(rel);
  fixSiteFiles(indexable);
}
if (fs.existsSync(path.join(ROOT, 'sitemap.xml'))) sitemapUrls = new Set([...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]));
const site = (level, msg, how) => add('技術', level, 'サイト全体', msg, how);
fs.existsSync(path.join(ROOT, 'sitemap.xml')) ? site('ok', `サイトマップがあります（${sitemapUrls.size}ページ）`) : site('fail', 'サイトマップ（sitemap.xml）がありません', '自動修正で作れます');
const robots = fs.existsSync(path.join(ROOT, 'robots.txt')) ? read('robots.txt') : '';
robots.includes(`Sitemap: ${BASE}sitemap.xml`) ? site('ok', 'robots.txt にサイトマップの場所が書かれています') : site('warn', 'robots.txt にサイトマップの場所がありません', '自動修正で直せます');
fs.existsSync(path.join(ROOT, CFG.searchConsoleFile)) ? site('ok', 'Google Search Console の所有者確認ファイルがあります') : site('warn', 'Search Console の確認ファイルが見つかりません', 'Search Console に登録すると、検索での表示回数や問題が分かります');
add('技術', 'manual', 'サイト全体', 'このサイトは github.io の中の1フォルダ（プロジェクトサイト）なので、robots.txt は検索エンジンに読まれません', 'Search Console の「サイトマップ」で sitemap.xml のURLを一度送信してください。独自ドメインにすると robots.txt も効くようになります');
fs.existsSync(path.join(ROOT, '404.html')) ? site('ok', '404ページ（見つからないとき）があります') : site('warn', '404ページがありません', 'リンク切れのとき、トップへ戻れる404ページがあると親切です');
for (const u of [...sitemapUrls]) if (!indexable.some(r => urlOf(r) === u)) site('fail', `サイトマップに存在しないページがあります：${u}`, '自動修正で作り直せます');
const indexableSet = new Set(indexable);
for (const rel of pages) if (rel !== CFG.searchConsoleFile) audit(rel, indexableSet);
for (const [t, ps] of Object.entries(titles)) if (ps.length > 1) add('SEO', 'fail', ps.join('・'), `同じタイトルのページが${ps.length}つあります：「${t}」`, 'ページごとに内容が分かる別のタイトルにします');
for (const [d, ps] of Object.entries(descs)) if (ps.length > 1) add('SEO', 'warn', ps.join('・'), `同じ説明文のページが${ps.length}つあります`, 'ページごとに説明文を書き分けます');
auditMEO();
if (ONLINE) await auditOnline(indexable);

// ---------- 点数と出力 ----------
const cats = ['SEO', 'MEO', '技術', '速さ'];
const score = {};
for (const c of cats) {
  const xs = items.filter(i => i.cat === c && i.level !== 'manual');
  const pts = xs.reduce((a, i) => a + (i.level === 'ok' ? 1 : i.level === 'warn' ? 0.5 : 0), 0);
  score[c] = xs.length ? Math.round(pts / xs.length * 100) : null;
}
const vals = Object.values(score).filter(v => v != null);
const total = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
const week = Math.floor(Date.now() / (7 * 86400000));
const post = CFG.gbpPosts[week % CFG.gbpPosts.length];
const report = {
  at: new Date().toISOString(), total, score, fixes, metrics,
  counts: { ok: items.filter(i => i.level === 'ok').length, warn: items.filter(i => i.level === 'warn').length, fail: items.filter(i => i.level === 'fail').length, manual: items.filter(i => i.level === 'manual').length },
  gbpPost: post ? { ...post, link: post.link.startsWith('http') ? post.link : BASE + post.link } : null,
  items,
};
const outDir = path.join(ROOT, 'seo-report');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
const histF = path.join(outDir, 'history.json');
const hist = fs.existsSync(histF) ? JSON.parse(fs.readFileSync(histF, 'utf8')) : [];
const day = report.at.slice(0, 10);
const entry = { day, total, ...score };
if (hist.length && hist[hist.length - 1].day === day) hist[hist.length - 1] = entry; else hist.push(entry);
fs.writeFileSync(histF, JSON.stringify(hist.slice(-104), null, 2));

// 画面に要約（GitHub Actions では Summary にも出す）
const lines = [`## SEO・MEO 点検：${total}点`, '', `SEO ${score.SEO ?? '-'}点 ／ MEO ${score.MEO ?? '-'}点 ／ 技術 ${score['技術'] ?? '-'}点 ／ 速さ ${score['速さ'] ?? '-'}点`, '', `✅ ${report.counts.ok}　⚠️ ${report.counts.warn}　❌ ${report.counts.fail}　👤 手動 ${report.counts.manual}`, ''];
if (fixes.length) lines.push('### 自動で直したこと', ...fixes.map(f => `- ${f}`), '');
const fails = items.filter(i => i.level === 'fail');
if (fails.length) lines.push('### 直してほしいこと（❌）', ...fails.map(i => `- [${i.cat}] ${i.page}：${i.msg}${i.how ? `（${i.how}）` : ''}`), '');
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
if (ARGS.has('--strict') && fails.length) process.exitCode = 1;

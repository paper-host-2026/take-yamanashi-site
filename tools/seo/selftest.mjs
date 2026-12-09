// 自己テスト：わざと問題だらけのテスト用サイトで、点検 → 承認 → 修正 → 検証 → 巻き戻し まで通るかを確かめる
// 本番のサイトには一切触りません（一時フォルダにコピーして試します）。
// 失敗したら終了コード1。GitHub Actions はこれが通らないとき、前回正常だった版のツールに切り替えます。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookup, CODES } from './codes.mjs';
import { getBrowser, closeBrowser } from './headings.mjs';
import { createContext, autoFix, audit, applyApproved, rejectIds, markDone, validateHtml, encryptJson, decryptJson, TOOL_DIR, VERSION } from './lib.mjs';

const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-selftest-'));
try {
  fs.cpSync(path.join(TOOL_DIR, 'test/fixture'), tmp, { recursive: true });
  // 重い画像をその場で作る（リポジトリには大きなファイルを置かない）
  const sharp = (await import('sharp')).default;
  const W = 2400, H = 1800, raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3, n = (x * 7919 + y * 104729) % 23; raw[i] = (x / W * 200 + n) | 0; raw[i + 1] = (y / H * 180 + n) | 0; raw[i + 2] = ((x + y) % 255); } // 写真に近い（なめらか＋少しのざらつき）
  await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toFile(path.join(tmp, 'img/big.jpg'));

  const ctx = createContext({ root: tmp });
  autoFix(ctx);
  const r1 = await audit(ctx);
  const types = new Set(r1.items.filter(i => i.fix).map(i => i.fix.type));
  for (const t of ['set-title', 'set-description', 'set-lang', 'add-viewport', 'add-alt', 'add-og', 'fix-links', 'remove-noindex', 'compress-images', 'make-404', 'add-charset', 'add-twitter-card', 'https-resources', 'add-lazy', 'font-swap', 'make-privacy', 'add-gbp-link', 'fix-headings']) ok(types.has(t), `修正案「${t}」が出ていません`);
  ok(r1.approvable > 0, '承認できる修正案が0件です');
  const noCode = r1.items.filter(i => !lookup(i.code));
  ok(!noCode.length, `コードが付いていない点検結果：${noCode.map(i => i.msg).slice(0, 5).join('、')}`);

  // 巻き戻しの確認：わざと壊すと、元に戻ること
  const lang = r1.items.find(i => i.fix?.type === 'set-lang');
  const before = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
  const rb = await applyApproved(ctx, [lang.fix.id], { testBreak: lang.fix.id });
  ok(rb[0].status === 'failed', '壊れた修正が「失敗」になっていません');
  ok(fs.readFileSync(path.join(tmp, 'index.html'), 'utf8') === before, '壊れた修正のあと、元に戻っていません');

  // 見送り
  const noidx = r1.items.find(i => i.fix?.type === 'remove-noindex');
  rejectIds(ctx, [noidx.fix.id]);
  const r2 = await audit(ctx);
  ok(r2.items.find(i => i.fix?.id === noidx.fix.id || i.fixRef === noidx.fix.id)?.level === 'skipped', '見送りが反映されていません');

  // 見出しの修正はブラウザで見た目を比べる。ブラウザが用意できない環境では、その1件だけ見送って残りを確かめる
  let hasBrowser = true;
  try { await getBrowser(); } catch { hasBrowser = false; console.log('（ブラウザがないため、見出しの見た目の比較は省略します）'); }
  if (!hasBrowser) rejectIds(ctx, r2.items.filter(i => i.fix?.type === 'fix-headings').map(i => i.fix.id));
  const r2b = await audit(ctx);
  // 全部承認
  const ids = r2b.items.filter(i => i.fix && i.level !== 'skipped').map(i => i.fix.id);
  const res = await applyApproved(ctx, ids);
  const bad = res.filter(x => x.status === 'failed');
  ok(!bad.length, `修正に失敗：${bad.map(b => `${b.label}（${b.note}）`).join('、')}`);
  autoFix(ctx);
  const r3 = await audit(ctx);
  const leftFix = r3.items.filter(i => i.fix && !['ok', 'skipped'].includes(i.level));
  ok(leftFix.length === 0, `承認後も残った修正案：${leftFix.map(i => i.msg).join('、')}`);
  ok(r3.total > r1.total, `点数が上がっていません（${r1.total}→${r3.total}）`);
  for (const f of ctx.pages()) { const e = validateHtml(ctx.read(f)); ok(!e.length, `${f} が壊れています：${e.join('、')}`); }
  ok(fs.statSync(path.join(tmp, 'img/big.jpg')).size < 900 * 1024, '画像が軽くなっていません');
  ok(ctx.read('index.html').includes('lang="ja"') && ctx.read('index.html').includes('alt="'), 'lang / alt が入っていません');
  ok(ctx.read('index.html').includes('href="about.html"'), 'リンク切れが直っていません');
  const ab = ctx.read('about.html');
  ok(ab.includes('<meta charset="utf-8">') && ab.includes('https://example.com/bread.png') && ab.includes('loading="lazy"') && ab.includes('display=swap') && ab.includes('privacy.html'), 'v1.2 の修正（文字コード・https・あとから読み込み・フォント・個人情報）が入っていません');
  if (hasBrowser) { const h = ctx.read('about.html'); ok(/<h3 class="seo-h4[^"]*">季節のパン<\/h3>/.test(h) && /\.season h3\.seo-h4\{/.test(h), '見出しの番号が直っていないか、見た目を保つ指定がありません'); }
  ok(ctx.exists('privacy.html') && ctx.exists('llms.txt'), 'privacy.html / llms.txt が作られていません');
  ok(ctx.read('index.html').includes('maps.app.goo.gl/example'), '口コミへのリンクが入っていません');

  const noCode3 = r3.items.filter(i => !lookup(i.code));
  ok(!noCode3.length, `コードが付いていない点検結果：${noCode3.map(i => i.msg).slice(0, 5).join('、')}`);
  ok(res.every(x => !x.code || lookup(x.code)), '承認の結果に、一覧にないコードがあります');
  // 2回目の自動修正で何も変わらない（同じことを何度しても壊れない）
  ok(autoFix(ctx).length === 0, '自動修正を2回目に実行したとき、また変更が出ました');

  // 1回きりの手動作業を「完了」にすると、次から出ない（毎週の作業は出続ける）
  const ctx2 = createContext({ root: tmp });
  const ra = await audit(ctx2);
  const weekly = ra.items.filter(i => i.kind === 'weekly');
  ok(weekly.length > 0 && weekly.every(i => i.mid), '毎週の作業にIDがありません');
  const fakeOnce = ra.items.find(i => i.kind === 'once');
  if (fakeOnce) { markDone(ctx2, [fakeOnce.mid]); const rb2 = await audit(ctx2); ok(rb2.items.find(i => i.mid === fakeOnce.mid)?.level === 'done', '完了にした作業が隠れていません'); }

  // コード一覧：重複がなく、ツール・GitHub の設定・点検アプリで使っているコードがすべて一覧にある
  ok(new Set(CODES.map(c => c.code)).size === CODES.length, 'コードが重複しています');
  const used = new Set();
  for (const f of ['lib.mjs', 'apply.mjs', 'audit.mjs', 'ci/commit-push.sh', 'ci/ensure-tool.sh', 'ci/comment.mjs', '../../.github/workflows/seo.yml', '../../.github/workflows/seo-approve.yml', '../../seo-report/index.html'])
    { const p = path.join(TOOL_DIR, f); if (fs.existsSync(p)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/\b([ESTI]-\d{2,3})\b/g)) used.add(m[1]); }
  const unknown = [...used].filter(c => !lookup(c) || lookup(c).code !== c);
  ok(!unknown.length, `一覧にないコードが使われています：${unknown.join('、')}`);

  // 暗号化の往復
  const box = encryptJson({ a: 1, t: '日本語' }, 'テストの合言葉');
  ok(decryptJson(box, 'テストの合言葉').t === '日本語', '暗号化したレポートを読めません');
  let wrong = false; try { decryptJson(box, 'ちがう'); } catch { wrong = true; }
  ok(wrong, '違う合言葉で読めてしまいました');
} catch (e) {
  fails.push('自己テスト中にエラー：' + (e.stack || e.message));
} finally {
  await closeBrowser();
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (fails.length) { console.error(`❌ 自己テスト失敗（v${VERSION}）\n- ` + fails.join('\n- ')); process.exit(1); }
console.log(`✅ 自己テストに合格しました（v${VERSION}）`);

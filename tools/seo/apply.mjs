// 承認・見送りの処理
//   node tools/seo/apply.mjs --approve id1,id2   … 承認された修正を1件ずつ安全に適用（だめなら元に戻す）
//   node tools/seo/apply.mjs --reject id1,id2    … 見送り（次から「直す・やること」に出さない）
//   node tools/seo/apply.mjs --unreject id1      … 見送りを取り消す
//   --from-text "<本文>"  Issue の本文からIDを読み取る
//   結果は tools/seo/.last-apply.json に書きます（GitHub に返事を書くため）
import fs from 'node:fs';
import path from 'node:path';
import { failWith } from './ci/fail.mjs';
import { createContext, applyApproved, rejectIds, unrejectIds, markDone, unmarkDone, autoFix, audit, writeReport, TOOL_DIR } from './lib.mjs';
const argv = process.argv.slice(2);
const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const ids = s => [...new Set(String(s || '').match(/\b[0-9a-f]{10}\b/g) || [])].slice(0, 50);
let ctx;
try { ctx = createContext({ root: arg('--root') }); } catch (e) { failWith(e); }
let mode = argv.includes('--approve') ? 'approve' : argv.includes('--reject') ? 'reject' : argv.includes('--unreject') ? 'unreject' : null;
let list = ids(arg('--approve') || arg('--reject') || arg('--unreject'));
const text = arg('--from-text');
if (text) {
  if (/\[SEO承認\]/.test(text)) mode = 'approve';
  else if (/\[SEO見送り取消\]/.test(text)) mode = 'unreject';
  else if (/\[SEO見送り\]/.test(text)) mode = 'reject';
  else if (/\[SEO完了取消\]/.test(text)) mode = 'undone';
  else if (/\[SEO完了\]/.test(text)) mode = 'done';
  list = ids(text.replace(/^[^\n]*\n/, '') + '\n' + text); // タイトルと本文の両方から
}
if (!mode || !list.length) { console.log('処理するIDがありませんでした'); fs.writeFileSync(path.join(TOOL_DIR, '.last-apply.json'), JSON.stringify({ mode, results: [] })); process.exit(0); }
let results = [];
if (mode === 'approve') results = await applyApproved(ctx, list, { log: console.log });
if (mode === 'reject') { rejectIds(ctx, list); results = list.map(id => ({ id, status: 'rejected', note: '見送りにしました' })); }
if (mode === 'unreject') { unrejectIds(ctx, list); results = list.map(id => ({ id, status: 'unrejected', note: '見送りを取り消しました' })); }
if (mode === 'done') { markDone(ctx, list); results = list.map(id => ({ id, status: 'done-marked', note: '完了にしました' })); }
if (mode === 'undone') { unmarkDone(ctx, list); results = list.map(id => ({ id, status: 'undone', note: '完了を取り消しました' })); }
let report;
try { const fixes = autoFix(ctx); report = await audit(ctx); writeReport(ctx, report, fixes); } catch (e) { failWith(e); }
fs.writeFileSync(path.join(TOOL_DIR, '.last-apply.json'), JSON.stringify({ mode, results, total: report.total }, null, 2));
console.log(JSON.stringify({ mode, results, total: report.total }, null, 2));

// 点検のコマンド
//   node tools/seo/audit.mjs            … 点検だけ
//   node tools/seo/audit.mjs --fix      … 安全な項目を自動で直してから点検
//   node tools/seo/audit.mjs --online   … 公開中のページの応答と PageSpeed も測る
//   --root <フォルダ>  別のサイトを点検するとき
import fs from 'node:fs';
import path from 'node:path';
import { createContext, autoFix, audit, writeReport, summary, TOOL_DIR } from './lib.mjs';
import { failWith } from './ci/fail.mjs';
try {
const argv = process.argv.slice(2);
const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const ctx = createContext({ root: arg('--root') });
const fixes = argv.includes('--fix') ? autoFix(ctx) : [];
const report = await audit(ctx, { online: argv.includes('--online') });
writeReport(ctx, report, fixes);
fs.writeFileSync(path.join(TOOL_DIR, '.last-run.json'), JSON.stringify({ total: report.total, approvable: report.approvable })); // 「今すぐ点検」の返事用（点数と件数だけ）
const lines = [];
if (fixes.length) lines.push('### 自動で直したこと', ...fixes.map(f => `- ${f}`), '');
const todo = report.items.filter(i => ['fail', 'warn'].includes(i.level));
if (todo.length) lines.push('### 直す・やること', ...todo.map(i => `- ${i.level === 'fail' ? '❌' : '⚠️'} ${i.code} [${i.cat}] ${i.page}：${i.msg}${i.fix ? '（承認で直せます）' : ''}`), '');
const text = summary(report, lines);
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
if (argv.includes('--strict') && report.items.some(i => i.level === 'fail' && !i.fix)) { // 承認で直せないものが残ったときだけ知らせる
  if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, 'code=E-105\n');
  process.exitCode = 1;
}
} catch (e) { failWith(e); }

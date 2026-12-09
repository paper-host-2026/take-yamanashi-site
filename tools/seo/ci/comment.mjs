// 承認の結果を Issue に書く文面を作る（中身の詳しいことは書かず、件数と結果だけ）
import fs from 'node:fs';
import path from 'node:path';
import { TOOL_DIR } from '../lib.mjs';
let r = { mode: null, results: [] };
try { r = JSON.parse(fs.readFileSync(path.join(TOOL_DIR, '.last-apply.json'), 'utf8')); } catch {}
const c = s => r.results.filter(x => x.status === s).length;
const lines = [];
if (r.mode === 'approve') lines.push(`承認された修正を実行しました。`, '', `- 修正できた：${c('done')}件`, `- 安全のため元に戻した：${c('failed')}件`, `- すでに直っていた：${c('resolved')}件`);
else if (r.mode === 'reject') lines.push(`${c('rejected')}件を見送りにしました。次回から「直す・やること」に出ません。`);
else if (r.mode === 'unreject') lines.push(`${c('unrejected')}件の見送りを取り消しました。`);
else if (r.mode === 'done') lines.push(`${c('done-marked')}件を完了にしました。次回から表示されません。`);
else if (r.mode === 'undone') lines.push(`${c('undone')}件の完了を取り消しました。`);
else lines.push('処理する項目がありませんでした。');
const codes = [...new Set(r.results.filter(x => x.code && x.code.startsWith('E-')).map(x => x.code))];
if (codes.length) lines.push('', `コード：${codes.join('、')}（点検アプリの「コードで調べる」に入れると対応方法が出ます）`);
if (r.total != null) lines.push('', `いまの点数：${r.total}点（くわしくは点検アプリで確認できます）`);
if (process.env.LKG === '1') lines.push('', '⚠️ ツールに問題があったため、前回正常に動いた版で処理しました。');
console.log(lines.join('\n'));

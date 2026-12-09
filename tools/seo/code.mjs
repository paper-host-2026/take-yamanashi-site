// コードを調べる：node tools/seo/code.mjs E-101
//   --md  … 説明書（CODES.md）を作り直す
import fs from 'node:fs';
import path from 'node:path';
import { CODES, lookup, KIND } from './codes.mjs';
const arg = process.argv[2];
const dir = path.dirname(new URL(import.meta.url).pathname);
if (arg === '--md') {
  const H = { error: '## エラー（E-）', suggest: '## 提案（S-）', task: '## やること（T-）', info: '## お知らせ（I-）' };
  const out = ['# コード一覧', '', '点検アプリの「コードで調べる」に入れると、同じ内容が出ます。', ''];
  for (const k of Object.keys(H)) {
    out.push(H[k], '');
    for (const c of CODES.filter(c => c.kind === k)) out.push(`### ${c.code}　${c.title}`, `- 分野：${c.cat}`, `- 原因・意味：${c.why}`, ...c.steps.map((s, i) => `- 対応${i + 1}：${s}`), ...(c.auto ? [`- ツールの動き：${c.auto}`] : []), '');
  }
  fs.writeFileSync(path.join(dir, 'CODES.md'), out.join('\n'));
  console.log(`CODES.md を作り直しました（${CODES.length}件）`);
} else {
  const c = lookup(arg);
  if (!c) { console.log('そのコードは見つかりませんでした。E-101 / S-402 / T-01 のように入れてください。'); process.exit(1); }
  console.log(`${c.code}【${KIND[c.kind]}・${c.cat}】${c.title}\n\n原因・意味：${c.why}\n\n対応：\n${c.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}${c.auto ? `\n\nツールの動き：${c.auto}` : ''}`);
}

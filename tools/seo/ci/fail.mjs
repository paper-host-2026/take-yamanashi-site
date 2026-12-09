// 止まったときに、コード（E-xxx）を画面と GitHub Actions に伝える
import fs from 'node:fs';
export function failWith(e, fallback = 'E-106') {
  const code = e?.code && /^E-\d+$/.test(e.code) ? e.code : fallback;
  console.error(`❌ ${code}：${e?.message || e}\n→ 点検アプリの「コードで調べる」か、node tools/seo/code.mjs ${code} で対応方法が出ます`);
  if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `code=${code}\n`);
  process.exit(1);
}

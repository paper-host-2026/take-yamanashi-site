// 公開後の確認：サイトマップの全ページが開けるか。だめなら終了コード1（→ 自動で元に戻す）
import fs from 'node:fs';
import { createContext, fetchRetry } from '../lib.mjs';
const ctx = createContext();
const urls = [...fs.readFileSync(ctx.abs('sitemap.xml'), 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
const want = process.env.BOT_SHA || '';
// 公開が終わるまで待つ（最大6分）。sitemap の内容が新しくなったかで判断
const deadline = Date.now() + 6 * 60000;
const local = fs.readFileSync(ctx.abs('sitemap.xml'), 'utf8').trim();
while (Date.now() < deadline) {
  try { const r = await fetchRetry(ctx.BASE + 'sitemap.xml?t=' + Date.now(), { cache: 'no-store' }, 1); if (r.ok && (await r.text()).trim() === local) break; } catch {}
  await new Promise(r => setTimeout(r, 20000));
}
const bad = [];
for (const u of urls) {
  try { const r = await fetchRetry(u + '?t=' + Date.now(), { cache: 'no-store' }); const t = await r.text(); if (r.status !== 200 || !/<\/html>\s*$/i.test(t.trim())) bad.push(`${u}（${r.status}）`); }
  catch (e) { bad.push(`${u}（接続できず）`); }
}
if (bad.length) { console.error('公開後に開けないページがあります：\n' + bad.join('\n')); process.exit(1); }
console.log(`公開後の確認OK（${urls.length}ページ）${want ? ' ' + want.slice(0, 7) : ''}`);

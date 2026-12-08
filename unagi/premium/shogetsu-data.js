/* うなぎ処 松月（見本）— お客さん側と業務アプリで共有するデータと計算
 * 見本なので、データはこのブラウザの中にだけ保存され、どこにも送信されません。
 */
const KEY = 'shogetsu-demo-v1';
export const SEATS = 18;
export const STAY_MIN = 90;
export const CLOSED_WEEKDAY = 3; // 水曜定休
export const SLOTS = ['11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '17:00', '17:30', '18:00', '18:30', '19:00'];
export const AREAS = ['テーブル', '座敷', 'カウンター'];
export const ITEMS = [
  { key: 'unaju', name: 'うな重', price: 2600, eel: 1 },
  { key: 'hitsu', name: 'ひつまぶし', price: 2900, eel: 1 },
  { key: 'shira', name: '白焼き', price: 2800, eel: 1 },
  { key: 'kaba', name: '蒲焼', price: 2800, eel: 1 },
  { key: 'kimo', name: '肝吸い', price: 300, eel: 0 },
];
export const WD = ['日', '月', '火', '水', '木', '金', '土'];
const DAY = 86400000;

// ---------- 日付 ----------
export const ymd = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => ymd(parseYmd(s).getTime() + n * DAY + 3600000); // 夏時間なしだが念のため+1h
export const label = s => { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`; };
export const today = () => ymd(Date.now());
export const isClosed = s => parseYmd(s).getDay() === CLOSED_WEEKDAY;
export const nextOpen = s => { let d = s; for (let i = 0; i < 7 && isClosed(d); i++) d = addDays(d, 1); return d; };
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

// ---------- 見本データ（毎回同じになる乱数） ----------
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
const NAMES = ['山本', '佐藤', '田中', '望月', '小林', '渡辺', '中村', '雨宮', '深沢', '清水', '保坂', '内藤', '芦沢', '野口'];
function seed() {
  const r = rng(20261208);
  const t = today();
  const reservations = [];
  let id = 1;
  for (let i = -7; i <= 10; i++) {
    const d = addDays(t, i);
    if (isClosed(d)) continue;
    const dow = parseYmd(d).getDay();
    const n = (dow === 0 || dow === 6 ? 6 : 3) + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) {
      const time = SLOTS[Math.floor(r() * SLOTS.length)];
      const party = [2, 2, 2, 3, 4, 4, 5, 6][Math.floor(r() * 8)];
      if (seatsLeft({ reservations }, d, time) < party) continue;
      reservations.push({
        id: id++, date: d, time, party, area: AREAS[Math.floor(r() * 3)], name: NAMES[Math.floor(r() * NAMES.length)],
        contact: 'LINE', note: r() < 0.15 ? 'お子さま用の椅子をお願いします' : '',
        status: i < 0 ? 'done' : r() < 0.6 ? 'confirmed' : 'pending', reminded: i < 0, createdAt: Date.now() - (10 - i) * DAY,
      });
    }
  }
  // 過去8週の売上（曜日で波がある）
  const sales = {};
  for (let i = 56; i >= 1; i--) {
    const d = addDays(t, -i);
    if (isClosed(d)) continue;
    const dow = parseYmd(d).getDay();
    const base = dow === 6 || dow === 0 ? 64 : dow === 5 ? 50 : 38;
    const covers = Math.round(base * (0.85 + r() * 0.3));
    const mix = { unaju: 0.48, hitsu: 0.22, shira: 0.1, kaba: 0.12 };
    sales[d] = { covers, weather: r() < 0.25 ? 'rain' : 'sun', items: {} };
    let eelItems = 0;
    for (const [k, p] of Object.entries(mix)) { const v = Math.round(covers * p * (0.85 + r() * 0.3)); sales[d].items[k] = v; eelItems += v; }
    sales[d].items.kimo = Math.round(eelItems * 0.6);
  }
  const staff = [
    { id: 's1', name: '店主（松本）', role: '焼き場', max: 6 },
    { id: 's2', name: '雨宮', role: '焼き場', max: 5 },
    { id: 's3', name: '深沢', role: 'ホール', max: 5 },
    { id: 's4', name: '清水', role: 'ホール', max: 4 },
    { id: 's5', name: '内藤（学生）', role: 'ホール', max: 3 },
    { id: 's6', name: '保坂', role: 'ホール', max: 4 },
  ];
  // 来週の休み希望（staffId → 日付の配列）
  const nextMon = addDays(t, ((8 - parseYmd(t).getDay()) % 7) || 7);
  const off = { s2: [addDays(nextMon, 1)], s3: [addDays(nextMon, 4), addDays(nextMon, 5)], s4: [addDays(nextMon, 0)], s5: [addDays(nextMon, 0), addDays(nextMon, 1), addDays(nextMon, 3)] };
  const questions = [
    { id: 1, at: Date.now() - 3 * 3600000, q: '1歳の子どもを連れて行っても大丈夫ですか？座敷はありますか？', answered: true, reply: '' },
    { id: 2, at: Date.now() - 26 * 3600000, q: '10名で法事の会食をしたいのですが、貸切はできますか？', answered: false, reply: '' },
    { id: 3, at: Date.now() - 50 * 3600000, q: 'うなぎのアレルギー対応はありますか？', answered: false, reply: '' },
  ];
  return { version: 1, reservations, nextId: id, sales, stock: { eel: 42, leftovers: {}, weather: 'sun' }, staff, off, shiftWeek: nextMon, questions, applications: [], log: [] };
}

// ---------- 保存 ----------
let mem = null;
export function load() {
  if (mem) return mem;
  try { const s = localStorage.getItem(KEY); if (s) { mem = JSON.parse(s); return mem; } } catch (e) {}
  mem = seed(); save(); return mem;
}
export function save() { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) {} }
export function reset() { mem = seed(); save(); return mem; }
export function reload() { mem = null; return load(); }

// ---------- 予約・空席 ----------
export function seatsLeft(db, date, time) {
  if (isClosed(date)) return 0;
  const s = toMin(time);
  let used = 0;
  for (const r of db.reservations) {
    if (r.date !== date || r.status === 'cancelled') continue;
    const a = toMin(r.time);
    if (a < s + STAY_MIN && s < a + STAY_MIN) used += r.party;
  }
  return Math.max(0, SEATS - used);
}
export function addReservation(db, r) {
  const left = seatsLeft(db, r.date, r.time);
  if (r.party > left) return { ok: false, error: `その時間は残り${left}席です。ほかの時間をお選びください。` };
  const rec = { ...r, id: db.nextId++, status: 'pending', reminded: false, createdAt: Date.now() };
  db.reservations.push(rec); save();
  return { ok: true, rec };
}
export const reminderText = r => `【うなぎ処 松月】\n${r.name}さま\n明日 ${label(r.date)} ${r.time}〜、${r.party}名さま（${r.area}）のご予約をお待ちしております。\nご変更・キャンセルは、このLINEにご返信いただくか、お電話でお知らせください。`;

// ---------- 仕込みの目安 ----------
export const WEATHER = { sun: { label: '晴れ', f: 1 }, cloud: { label: 'くもり', f: 0.95 }, rain: { label: '雨', f: 0.85 } };
export function forecast(db, date) {
  const dow = parseYmd(date).getDay();
  const same = Object.entries(db.sales).filter(([d]) => parseYmd(d).getDay() === dow).sort().slice(-4);
  const avgCovers = same.length ? same.reduce((a, [, v]) => a + v.covers, 0) / same.length : 40;
  const reserved = db.reservations.filter(r => r.date === date && r.status !== 'cancelled').reduce((a, r) => a + r.party, 0);
  const avgReserved = 0.35 * avgCovers; // ふだん予約で埋まる割合の目安
  const resFactor = reserved > avgReserved * 1.3 ? 1.1 : reserved < avgReserved * 0.6 ? 0.95 : 1;
  const w = WEATHER[db.stock.weather] || WEATHER.sun;
  const covers = Math.round(avgCovers * resFactor * w.f);
  const items = ITEMS.map(it => {
    const avg = same.length ? same.reduce((a, [, v]) => a + (v.items[it.key] || 0), 0) / same.length : 0;
    const left = Number(db.stock.leftovers[it.key] || 0);
    const need = Math.max(0, Math.round(avg * (covers / (avgCovers || 1))) - (it.eel ? 0 : left));
    return { ...it, avg: Math.round(avg), need };
  });
  const eelNeed = items.reduce((a, x) => a + x.need * x.eel, 0);
  const buy = Math.max(0, eelNeed + 3 - db.stock.eel); // 予備3尾
  const reasons = [`${WD[dow]}曜日の過去4週の平均は${Math.round(avgCovers)}名`];
  if (resFactor > 1) reasons.push(`予約がいつもより多め（${reserved}名）`);
  if (resFactor < 1) reasons.push(`予約がいつもより少なめ（${reserved}名）`);
  if (w.f < 1) reasons.push(`${w.label}予報で少なめに`);
  return { covers, reserved, items, eelNeed, buy, reasons };
}

// ---------- シフト自動作成 ----------
// 昼：焼き場1＋ホール1、夜：焼き場1＋ホール2（金土日は夜ホール3）
export function makeShift(db) {
  const days = [...Array(7)].map((_, i) => addDays(db.shiftWeek, i));
  const count = Object.fromEntries(db.staff.map(s => [s.id, 0]));
  const table = {}, short = [];
  for (const d of days) {
    table[d] = { lunch: [], dinner: [] };
    if (isClosed(d)) continue;
    const dow = parseYmd(d).getDay();
    const need = { lunch: { 焼き場: 1, ホール: 1 }, dinner: { 焼き場: 1, ホール: dow === 5 || dow === 6 || dow === 0 ? 3 : 2 } };
    const workingToday = new Set();
    for (const part of ['dinner', 'lunch']) {
      for (const [role, n] of Object.entries(need[part])) {
        const cands = db.staff
          .filter(s => s.role === role && !(db.off[s.id] || []).includes(d) && !table[d][part].includes(s.id))
          .sort((a, b) => (workingToday.has(b.id) - workingToday.has(a.id)) || (count[a.id] / a.max - count[b.id] / b.max));
        let got = 0;
        for (const s of cands) {
          if (got >= n) break;
          if (!workingToday.has(s.id) && count[s.id] >= s.max) continue;
          table[d][part].push(s.id); got++;
          if (!workingToday.has(s.id)) { workingToday.add(s.id); count[s.id]++; }
        }
        if (got < n) short.push(`${label(d)} ${part === 'lunch' ? '昼' : '夜'}の${role}が${n - got}人足りません`);
      }
    }
  }
  return { days, table, count, short };
}

// ---------- 週のまとめ ----------
export function weekly(db) {
  const t = today();
  const range = (a, b) => [...Array(b - a)].map((_, i) => addDays(t, a + i));
  const sum = days => days.reduce((acc, d) => {
    const s = db.sales[d];
    if (s) { acc.covers += s.covers; acc.sales += ITEMS.reduce((x, it) => x + (s.items[it.key] || 0) * it.price, 0); acc.days++; }
    acc.res += db.reservations.filter(r => r.date === d && r.status !== 'cancelled').length;
    return acc;
  }, { covers: 0, sales: 0, res: 0, days: 0 });
  const thisW = sum(range(-7, 0)), lastW = sum(range(-14, -7));
  const pct = (a, b) => (b ? Math.round((a - b) / b * 100) : 0);
  const best = range(-7, 0).filter(d => db.sales[d]).sort((a, b) => db.sales[b].covers - db.sales[a].covers)[0];
  const unanswered = db.questions.filter(q => !q.answered).length;
  const lines = [
    `先週の来店は${thisW.covers}名（前の週より${pct(thisW.covers, lastW.covers) >= 0 ? '+' : ''}${pct(thisW.covers, lastW.covers)}%）、売上は約${Math.round(thisW.sales / 10000)}万円でした。`,
    best ? `いちばん混んだのは${label(best)}（${db.sales[best].covers}名）です。` : '',
    unanswered ? `自動回答で答えられなかった質問が${unanswered}件あります。返事をしておきましょう。` : '自動回答で答えられなかった質問はありません。',
  ].filter(Boolean);
  return { thisW, lastW, pct, lines };
}

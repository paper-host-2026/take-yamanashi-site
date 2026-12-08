// 空いている時間から、おすすめの面談日程を選ぶ
import { jst, parts } from './ics.js';

const DAY = 86400000, MIN = 60000;
const WD_JA = ['日', '月', '火', '水', '木', '金', '土'];

// 竹々さん側の「面談に使ってよい時間帯」（変えたいときはここを直す）
export const DEFAULT_CONFIG = {
  meetingMinutes: 60,      // 面談の長さ
  bufferMinutes: 30,       // 前後の移動・準備の時間
  leadDays: 1,             // 何日後から候補にするか（明日以降）
  horizonDays: 14,         // 何日先まで探すか
  stepMinutes: 30,         // 候補の刻み
  windows: {               // 曜日ごとの面談できる時間帯（0=日曜）
    0: [['10:00', '18:00']],
    1: [['18:00', '21:00']],
    2: [['18:00', '21:00']],
    3: [['18:00', '21:00']],
    4: [['18:00', '21:00']],
    5: [['18:00', '21:00']],
    6: [['10:00', '18:00']],
  },
  allDayIsBusy: true,      // 終日の予定がある日は面談を入れない
  pick: 3,                 // 出す候補の数
};

// お客さんが選べる希望の時間帯
export const PREFS = {
  weekday_day: { label: '平日の昼（10〜17時）', test: p => p.wd >= 1 && p.wd <= 5 && p.h >= 10 && p.h < 17 },
  weekday_night: { label: '平日の夜（17〜21時）', test: p => p.wd >= 1 && p.wd <= 5 && p.h >= 17 && p.h < 21 },
  weekend: { label: '土日', test: p => p.wd === 0 || p.wd === 6 },
};

const hm = s => { const [h, m] = s.split(':').map(Number); return { h, m }; };

export function formatSlot(t, minutes = 60) {
  const p = parts(t), e = parts(t + minutes * MIN);
  const z = n => String(n).padStart(2, '0');
  return `${p.mo}/${p.d}（${WD_JA[p.wd]}）${p.h}:${z(p.mi)}〜${e.h}:${z(e.mi)}`;
}

export function suggestSlots({ busy = [], now = Date.now(), prefs = [], config = {} } = {}) {
  const c = { ...DEFAULT_CONFIG, ...config, windows: { ...DEFAULT_CONFIG.windows, ...(config.windows || {}) } };
  const dur = c.meetingMinutes * MIN, buf = c.bufferMinutes * MIN;
  const p0 = parts(now);
  const day0 = jst(p0.y, p0.mo, p0.d);
  const prefTests = prefs.map(k => PREFS[k]).filter(Boolean);
  const allDayBlocked = new Set();
  if (c.allDayIsBusy) for (const b of busy) if (b.allDay) for (let t = b.start; t < b.end; t += DAY) allDayBlocked.add(parts(t).y * 10000 + parts(t).mo * 100 + parts(t).d);

  const cands = [];
  for (let i = c.leadDays; i < c.leadDays + c.horizonDays; i++) {
    const dt = day0 + i * DAY;
    const p = parts(dt);
    if (allDayBlocked.has(p.y * 10000 + p.mo * 100 + p.d)) continue;
    for (const [a, b] of c.windows[p.wd] || []) {
      const A = hm(a), B = hm(b);
      for (let s = jst(p.y, p.mo, p.d, A.h, A.m); s + dur <= jst(p.y, p.mo, p.d, B.h, B.m); s += c.stepMinutes * MIN) {
        if (s < now + 2 * 3600000) continue;
        const clash = busy.some(x => !x.allDay && x.start < s + dur + buf && x.end > s - buf);
        if (clash) continue;
        const ps = parts(s);
        const match = prefTests.length === 0 || prefTests.some(f => f.test(ps));
        cands.push({ start: s, end: s + dur, match, dayKey: p.y * 10000 + p.mo * 100 + p.d });
      }
    }
  }
  // 希望に合うもの → 早い日 の順で、同じ日からは1つだけ選ぶ（日をばらけさせる）
  const ordered = [...cands.filter(x => x.match), ...cands.filter(x => !x.match)];
  const picked = [], days = new Set();
  for (const x of ordered) {
    if (days.has(x.dayKey)) continue;
    picked.push(x); days.add(x.dayKey);
    if (picked.length >= c.pick) break;
  }
  picked.sort((a, b) => a.start - b.start);
  const matched = picked.filter(x => x.match).length;
  let note = '';
  if (prefTests.length && matched === 0) note = 'お客さんの希望の時間帯に空きがなかったので、こちらの空いている時間から選んでいます。';
  else if (prefTests.length && matched < picked.length) note = '一部は、お客さんの希望の時間帯以外の候補です。';
  return { slots: picked.map(x => ({ start: x.start, end: x.end, label: formatSlot(x.start, c.meetingMinutes), match: x.match })), note, totalFree: cands.length };
}

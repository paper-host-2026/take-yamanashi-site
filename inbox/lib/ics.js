// Googleカレンダーの「iCal形式の非公開URL」から予定（埋まっている時間）を読み出す
// 日本時間（Asia/Tokyo、夏時間なし）を前提にしています。

const JST = 9 * 3600 * 1000;
const DAY = 86400000;

// 日本時間の年月日・時分を、時刻（ミリ秒）に変える
export const jst = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - JST;
// 時刻を日本時間の部品に分ける
export const parts = t => {
  const x = new Date(t + JST);
  return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes(), wd: x.getUTCDay() };
};

function unfold(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function parseLine(line) {
  const i = line.indexOf(':');
  if (i < 0) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const [name, ...ps] = head.split(';');
  const params = {};
  for (const p of ps) { const [k, v] = p.split('='); params[k.toUpperCase()] = (v || '').replace(/"/g, ''); }
  return { name: name.toUpperCase(), params, value };
}

// 20261210T100000Z / 20261210T100000（TZID付き or 浮動）/ 20261210（終日）
function parseDate(value, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  if (h === undefined || params.VALUE === 'DATE') return { t: jst(+y, +mo, +d), allDay: true };
  if (z) return { t: Date.UTC(+y, +mo - 1, +d, +h, +mi), allDay: false };
  // TZIDが日本以外でも、このアプリでは日本時間として扱う（山梨の予定前提）
  return { t: jst(+y, +mo, +d, +h, +mi), allDay: false };
}

const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function parseRule(v) {
  const r = {};
  for (const kv of v.split(';')) { const [k, val] = kv.split('='); r[k] = val; }
  return {
    freq: r.FREQ, interval: +(r.INTERVAL || 1), count: r.COUNT ? +r.COUNT : null,
    until: r.UNTIL ? parseDate(r.UNTIL, {}).t + (r.UNTIL.length === 8 ? DAY - 1 : 0) : null,
    byday: r.BYDAY ? r.BYDAY.split(',').map(s => WD[s.slice(-2)]).filter(x => x !== undefined) : null,
  };
}

// 繰り返し予定を [from, to] の範囲で展開する（日・週・月の基本形のみ）
function expand(ev, from, to) {
  const dur = ev.end - ev.start;
  if (!ev.rule) return ev.start < to && ev.end > from ? [{ ...ev }] : [];
  const { freq, interval, count, until, byday } = ev.rule;
  const out = [];
  const ex = new Set(ev.exdates);
  let n = 0;
  const push = s => {
    if (until && s > until) return false;
    n++;
    if (count && n > count) return false;
    if (!ex.has(s) && s < to && s + dur > from) out.push({ ...ev, start: s, end: s + dur });
    return true;
  };
  const limit = Math.min(to, until || Infinity);
  if (freq === 'DAILY') {
    for (let s = ev.start; s <= limit; s += interval * DAY) if (!push(s)) break;
  } else if (freq === 'WEEKLY') {
    const p0 = parts(ev.start);
    const days = byday && byday.length ? [...byday].sort() : [p0.wd];
    const weekStart = ev.start - p0.wd * DAY; // その週の日曜（同じ時刻）
    outer: for (let w = weekStart; w <= limit; w += interval * 7 * DAY) {
      for (const wd of days) {
        const s = w + wd * DAY;
        if (s < ev.start) continue;
        if (s > limit) break outer;
        if (!push(s)) break outer;
      }
    }
  } else if (freq === 'MONTHLY') {
    const p0 = parts(ev.start);
    for (let k = 0; ; k += interval) {
      const y = p0.y + Math.floor((p0.mo - 1 + k) / 12), mo = ((p0.mo - 1 + k) % 12) + 1;
      const s = jst(y, mo, p0.d, p0.h, p0.mi);
      if (parts(s).d !== p0.d) continue; // 31日がない月などは飛ばす
      if (s > limit) break;
      if (!push(s)) break;
    }
  } else {
    // 年単位などは最初の1回だけ扱う
    if (ev.start < to && ev.end > from) out.push({ ...ev });
  }
  return out;
}

// ICSの文字列から、[from, to] にかかる「埋まっている予定」の一覧を返す
export function busyFromICS(text, from, to) {
  const lines = unfold(text);
  const events = [];
  let cur = null;
  for (const raw of lines) {
    if (raw === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (raw === 'END:VEVENT') { if (cur && cur.start != null) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const l = parseLine(raw);
    if (!l) continue;
    if (l.name === 'DTSTART') { const d = parseDate(l.value, l.params); if (d) { cur.start = d.t; cur.allDay = d.allDay; } }
    else if (l.name === 'DTEND') { const d = parseDate(l.value, l.params); if (d) cur.end = d.t; }
    else if (l.name === 'DURATION') cur.duration = l.value;
    else if (l.name === 'RRULE') cur.rule = parseRule(l.value);
    else if (l.name === 'EXDATE') for (const v of l.value.split(',')) { const d = parseDate(v, l.params); if (d) cur.exdates.push(d.t); }
    else if (l.name === 'SUMMARY') cur.summary = l.value;
    else if (l.name === 'STATUS') cur.status = l.value.trim();
    else if (l.name === 'TRANSP') cur.transp = l.value.trim();
    else if (l.name === 'RECURRENCE-ID') cur.recurrenceId = true;
  }
  const busy = [];
  for (const ev of events) {
    if (ev.status === 'CANCELLED' || ev.transp === 'TRANSPARENT') continue;
    if (ev.end == null) {
      const m = ev.duration && /PT?(?:(\d+)H)?(?:(\d+)M)?/.exec(ev.duration);
      ev.end = ev.allDay ? ev.start + DAY : ev.start + (m ? ((+m[1] || 0) * 60 + (+m[2] || 0)) * 60000 : 3600000);
    }
    for (const o of expand(ev, from, to)) busy.push({ start: o.start, end: o.end, allDay: !!o.allDay, summary: o.summary || '' });
  }
  return busy.sort((a, b) => a.start - b.start);
}

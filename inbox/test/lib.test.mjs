import assert from 'node:assert/strict';
import { busyFromICS, jst, parts } from '../lib/ics.js';
import { suggestSlots } from '../lib/slots.js';
import { analyze, replyDraft } from '../lib/analyze.js';

const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;TZID=Asia/Tokyo:20261209T180000
DTEND;TZID=Asia/Tokyo:20261209T210000
SUMMARY:バイト
END:VEVENT
BEGIN:VEVENT
DTSTART:20261210T090000Z
DTEND:20261210T100000Z
SUMMARY:UTCの予定（18-19時）
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261212
DTEND;VALUE=DATE:20261213
SUMMARY:終日 実習
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Asia/Tokyo:20261208T183000
DTEND;TZID=Asia/Tokyo:20261208T203000
RRULE:FREQ=WEEKLY;BYDAY=TU,FR;COUNT=6
SUMMARY:毎週のバイト
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Asia/Tokyo:20261211T120000
DTEND;TZID=Asia/Tokyo:20261211T130000
TRANSP:TRANSPARENT
SUMMARY:空き扱い
END:VEVENT
END:VCALENDAR`;
const from = jst(2026,12,8), to = jst(2026,12,31);
const busy = busyFromICS(ics, from, to);
console.log(busy.map(b => `${parts(b.start).mo}/${parts(b.start).d} ${parts(b.start).h}:${parts(b.start).mi} ${b.summary}${b.allDay?' 終日':''}`));
assert.equal(busy.filter(b => b.summary === '毎週のバイト').length, 6);
assert.equal(parts(busy.find(b => b.summary.startsWith('UTC')).start).h, 18);
assert.ok(!busy.some(b => b.summary === '空き扱い'));

const now = jst(2026,12,8,14,0);
const r = suggestSlots({ busy, now, prefs: ['weekday_night'] });
console.log(r);
assert.equal(r.slots.length, 3);
for (const s of r.slots) {
  const p = parts(s.start);
  assert.ok(!(p.mo===12 && p.d===9), '12/9はバイトで埋まり');
  assert.ok(!(p.mo===12 && p.d===12), '12/12は終日予定');
}
// 12/10 18-19 UTC予定 -> 18:00〜21:00窓で前後30分空けると 19:30以降
const d10 = r.slots.find(s => parts(s.start).d === 10);
if (d10) assert.ok(parts(d10.start).h >= 19 && (parts(d10.start).h > 19 || parts(d10.start).mi >= 30));

const r2 = suggestSlots({ busy, now, prefs: ['weekday_day'] });
console.log(r2.note);
assert.ok(r2.note.includes('希望'));

const a = analyze({ industry: 'ramen', shop: '麺屋テスト', message: '営業中に電話の問い合わせが多くて大変。ホームページも古いので直したい。急ぎです', interest: 'auto' });
console.log(JSON.stringify(a, null, 1));
assert.deepEqual(a.needs.map(n=>n.key), ['inquiry','web']);
assert.ok(a.urgent);
console.log(replyDraft({ name: '山田', shop: '麺屋テスト', method: 'visit' }, r.slots));
console.log('ALL OK');

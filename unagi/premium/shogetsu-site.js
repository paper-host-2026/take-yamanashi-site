/* 松月（見本）お客さん側：予約フォーム・空席表示・自動回答チャット */
import * as S from './shogetsu-data.js';

const db = S.load();
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- 予約フォーム ----------
const form = $('#reserveForm');
if (form) {
  const st = { date: null, time: null };
  const days = [...Array(14)].map((_, i) => S.addDays(S.today(), i));
  const dayBox = $('#rfDays'), timeBox = $('#rfTimes');
  const party = () => Number(form.party.value);

  const renderDays = () => {
    dayBox.innerHTML = days.map(d => {
      const closed = S.isClosed(d);
      const free = closed ? 0 : Math.max(...S.SLOTS.map(t => S.seatsLeft(db, d, t)));
      const dd = S.parseYmd(d);
      return `<button type="button" class="rf-day" data-d="${d}" aria-pressed="${st.date === d}" ${closed || free < party() ? 'disabled' : ''}><small>${dd.getMonth() + 1}月</small><b>${dd.getDate()}</b><small>${closed ? '定休日' : S.WD[dd.getDay()]}</small></button>`;
    }).join('');
  };
  const renderTimes = () => {
    if (!st.date) { timeBox.innerHTML = '<p class="small-note">先に日にちを選んでください。</p>'; return; }
    const now = new Date();
    timeBox.innerHTML = S.SLOTS.map(t => {
      const left = S.seatsLeft(db, st.date, t);
      const [h, m] = t.split(':').map(Number);
      const past = st.date === S.today() && (h * 60 + m) < now.getHours() * 60 + now.getMinutes() + 60;
      const ok = !past && left >= party();
      const tag = past ? '受付終了' : left < party() ? '<span class="full">満席</span>' : left <= 6 ? `<span class="few">残り${left}席</span>` : '空きあり';
      return `<button type="button" class="rf-time" data-t="${t}" aria-pressed="${st.time === t}" ${ok ? '' : 'disabled'}><b>${t}</b><small>${tag}</small></button>`;
    }).join('');
  };
  dayBox.addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (!b) return; st.date = b.dataset.d; st.time = null; renderDays(); renderTimes(); });
  timeBox.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; st.time = b.dataset.t; renderTimes(); });
  form.party.addEventListener('change', () => { if (st.date && S.seatsLeft(db, st.date, st.time || '00:00') < party()) st.time = null; renderDays(); renderTimes(); });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const err = $('#rfErr'); err.hidden = true;
    const name = form.name.value.trim();
    const miss = [];
    if (!st.date) miss.push('日にち');
    if (!st.time) miss.push('時間');
    if (!name) miss.push('お名前');
    if (miss.length) { err.textContent = `${miss.join('・')}を選んでください。`; err.hidden = false; return; }
    const r = S.addReservation(db, { date: st.date, time: st.time, party: party(), area: form.area.value, name, contact: form.contact.value, note: form.note.value.trim().slice(0, 200) });
    if (!r.ok) { err.textContent = r.error; err.hidden = false; renderTimes(); return; }
    form.hidden = true;
    const done = $('#rfDone');
    done.hidden = false;
    done.innerHTML = `<h3>ご予約を受け付けました</h3>
      <p class="small-note">これは見本です。予約はこのブラウザの中にだけ保存され、お店には送信されません。</p>
      <dl><dt>日時</dt><dd>${S.label(r.rec.date)} ${r.rec.time}〜</dd><dt>人数</dt><dd>${r.rec.party}名（${esc(r.rec.area)}）</dd><dt>お名前</dt><dd>${esc(r.rec.name)} さま</dd></dl>
      <p>ご来店の前日に、こんなお知らせが ${r.rec.contact === 'LINE' ? 'LINE' : 'SMS'} で自動で届きます。</p>
      <div class="rf-preview">${esc(S.reminderText(r.rec))}</div>
      <div class="button-row"><a class="button" href="operations.html#reservations">お店側の画面で見る</a><button type="button" class="button button--light" id="rfAgain">もう一件予約する</button></div>`;
    $('#rfAgain').onclick = () => { done.hidden = true; form.hidden = false; form.reset(); st.date = st.time = null; renderDays(); renderTimes(); };
    updateVacancy();
  });
  renderDays(); renderTimes();
}

// ---------- 今日の空き（ヒーローとお店側プレビュー） ----------
function updateVacancy() {
  const v = $('#vacancy');
  const t = S.today();
  if (v) {
    if (S.isClosed(t)) v.innerHTML = '本日は<b>定休日</b>です';
    else {
      const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
      const next = S.SLOTS.find(s => { const [h, m] = s.split(':').map(Number); return h * 60 + m > nowMin; });
      v.innerHTML = next ? `本日 ${next} 〜 の空き <b>${S.seatsLeft(db, t, next)}席</b>` : '本日の受付は終了しました';
    }
  }
  const tb = $('#toolLive');
  if (tb) {
    const list = db.reservations.filter(r => r.date === t && r.status !== 'cancelled').sort((a, b) => a.time.localeCompare(b.time)).slice(0, 5);
    tb.innerHTML = list.length ? list.map(r => `<tr><td>${r.time}</td><td>${esc(r.name)}さま</td><td>${r.party}名</td><td><span class="tool-tag">${r.status === 'confirmed' ? '確認済み' : r.status === 'done' ? '来店済み' : '確認待ち'}</span></td></tr>`).join('')
      : `<tr><td colspan="4"><small>${S.isClosed(t) ? '本日は定休日です' : '本日のご予約はまだありません'}</small></td></tr>`;
  }
}
updateVacancy();

// ---------- 自動回答チャット ----------
const reserveAct = { label: '空席を見て予約する', href: '#reserve', pri: true, close: true };
window.TAKE_CHAT = {
  name: '松月 自動案内（見本）',
  sub: '営業時間・ご予約・お品書き',
  avatar: '松',
  label: 'ご質問はこちら',
  note: '見本です。決めておいた答えを自動で返しています。',
  greeting: 'いらっしゃいませ。うなぎ処 松月の自動案内です。\n営業時間やご予約、お品書きのことなど、お気軽にお聞きください。',
  chips: ['今日空いてる？', '営業時間は？', '駐車場はある？', '子ども連れでも大丈夫？', '持ち帰りはできる？', '貸切はできる？'],
  theme: { '--tc-accent': '#cdb27d', '--tc-accent-ink': '#171916', '--tc-bg': '#22231f', '--tc-ink': '#ece5d7', '--tc-sub': '#b2aa9c', '--tc-soft': '#2e302a', '--tc-line': 'rgba(255,255,255,.14)', '--tc-font': '"Noto Sans JP","Yu Gothic",sans-serif' },
  faqs: [
    { keys: ['空いて', '空席', '空き', '今日', '今夜', '混ん', '混雑', '入れ'], a: () => {
      const t = S.today();
      if (S.isClosed(t)) return '本日（水曜日）は定休日です。明日以降のご予約は、下のボタンから空席を見られます。';
      const now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes();
      const rest = S.SLOTS.filter(s => { const [h, m] = s.split(':').map(Number); return h * 60 + m > nowMin + 30; });
      if (!rest.length) return '本日の受付は終了しました。明日以降のご予約は、下のボタンからどうぞ。';
      return '本日の空き状況です。\n' + rest.map(s => `${s}〜　${S.seatsLeft(db, t, s) ? `${S.seatsLeft(db, t, s)}席` : '満席'}`).join('\n');
    }, acts: [reserveAct] },
    { keys: ['予約', '席を取', '予約したい', '何名'], a: 'ご予約は、このページの「ご予約」から空席を見てお取りいただけます。前日にはLINEでお知らせが届きます。', acts: [reserveAct] },
    { keys: ['営業時間', '何時', '開店', '閉店', 'ラストオーダー'], a: '営業時間は、昼 11:00〜14:30、夜 17:00〜20:30 です。定休日は水曜日です。' },
    { keys: ['定休', '休み', '休業', '水曜'], a: '定休日は水曜日です。年末年始の営業は、お知らせでご案内します。' },
    { keys: ['駐車', '車', 'パーキング'], a: 'お店の前に4台分の駐車場があります。満車のときは、近くのコインパーキングをご利用ください。（見本の設定です）' },
    { keys: ['子ども', '子供', 'こども', '赤ちゃん', 'キッズ', '座敷', 'ベビー'], a: 'お子さま連れも歓迎です。座敷のお席と、お子さま用の椅子をご用意できます。ご予約のときに「座敷」を選んで、備考に書いていただけると安心です。', acts: [reserveAct] },
    { keys: ['持ち帰り', 'テイクアウト', 'お土産', '弁当'], a: 'うな重と蒲焼はお持ち帰りできます。焼き上がりに30分ほどかかるので、お電話かLINEで先にご注文ください。' },
    { keys: ['値段', '料金', 'いくら', 'メニュー', 'お品書き', 'うな重', 'ひつまぶし', '白焼'], a: 'うな重 2,600円〜、白焼き 2,800円〜、ひつまぶし 2,900円〜、蒲焼 2,800円〜です。肝吸いはお料理と一緒にどうぞ。', acts: [{ label: 'お品書きを見る', href: '#menu', close: true }] },
    { keys: ['支払', 'カード', 'paypay', '電子マネー', '現金'], a: '現金、クレジットカード、PayPayがお使いいただけます。（見本の設定です）' },
    { keys: ['求人', 'バイト', 'アルバイト', '働き', '採用', 'パート'], a: '調理補助と接客のスタッフを募集しています。採用ページから応募できます。', acts: [{ label: '採用ページを見る', href: 'recruit.html' }] },
  ],
  onAsk: (q, matched) => { db.log.push({ at: Date.now(), q: q.slice(0, 200), matched }); if (db.log.length > 300) db.log.shift(); S.save(); },
  fallback: q => {
    const id = (db.questions.reduce((a, x) => Math.max(a, x.id), 0) || 0) + 1;
    db.questions.unshift({ id, at: Date.now(), q: q.slice(0, 300), answered: false, reply: '' });
    S.save();
    return { text: 'ありがとうございます。そのご質問は、お店の者が確認してお返事します。\n（見本：お店側の画面の「お問い合わせ」に、いまのご質問が届いています）', acts: [{ label: 'お店側の画面で見る', href: 'operations.html#questions' }] };
  },
};
const sc = document.createElement('script');
sc.src = '../../assets/chat.js';
document.body.appendChild(sc);

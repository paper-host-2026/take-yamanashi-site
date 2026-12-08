/* お問い合わせフォーム：Google Apps Script（受付）に送る */
(() => {
  const form = document.getElementById('inqForm');
  if (!form) return;
  const endpoint = (form.dataset.endpoint || '').trim();
  const off = document.getElementById('inqOff');
  const done = document.getElementById('inqDone');
  const err = document.getElementById('inqErr');
  const btn = document.getElementById('inqSubmit');
  if (!endpoint) return; // 受付のURLが入るまでは「準備中」の表示のまま
  off.hidden = true;
  form.hidden = false;
  // 自動回答チャットから「フォームで相談する」で来たとき、質問を入れておく
  const prefill = () => {
    let q = '';
    try { q = sessionStorage.getItem('take-inq-prefill') || ''; sessionStorage.removeItem('take-inq-prefill'); } catch (e) {}
    const ta = form.querySelector('textarea[name=message]');
    if (q && ta && !ta.value) ta.value = q;
  };
  prefill();
  addEventListener('hashchange', prefill);
  addEventListener('popstate', prefill);
  const shownAt = Date.now();

  const showErr = msg => { err.textContent = msg; err.hidden = false; };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    err.hidden = true;
    const f = new FormData(form);
    const data = {
      action: 'inquiry',
      name: f.get('name'), shop: f.get('shop'), industry: f.get('industry'), area: f.get('area'),
      contact_type: f.get('contact_type'), contact: f.get('contact'), message: f.get('message'),
      interest: f.get('interest'), method: f.get('method'), prefs: f.getAll('prefs'),
      agree: f.get('agree') === 'on', website: f.get('website'), elapsed: Date.now() - shownAt,
    };
    const missing = [];
    if (!String(data.name || '').trim()) missing.push('お名前');
    if (!String(data.contact || '').trim()) missing.push('連絡先');
    if (String(data.message || '').trim().length < 5) missing.push('困っていること');
    if (!data.agree) missing.push('同意のチェック');
    if (missing.length) return showErr(`${missing.join('・')}を入力してください。`);

    btn.disabled = true;
    btn.firstChild.textContent = '送信中… ';
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify(data) });
      const r = await res.json();
      if (!r.ok) throw new Error(r.error || '送信できませんでした。');
      form.hidden = true;
      done.hidden = false;
      done.scrollIntoView({ block: 'center' });
    } catch (ex) {
      showErr(`${ex.message || '送信できませんでした。'} うまくいかない場合は、LINEからご相談ください。`);
      btn.disabled = false;
      btn.firstChild.textContent = '送信する ';
    }
  });
})();

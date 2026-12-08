/* よくある質問の自動回答チャット
 * AIは使わず、決めておいた答えをキーワードで探して返します（無料・答えがぶれない）。
 * 使い方：このファイルを読み込む前に window.TAKE_CHAT = { ... } を用意する。
 *   name, sub, avatar, label, greeting, chips:[質問文], faqs:[{keys:[...], a:'答え', acts:[{label, href, pri}]}],
 *   fallback(question) => { text, acts }, onAsk(question, matched) （記録したいとき）, theme:{CSS変数}
 */
(() => {
  const C = window.TAKE_CHAT;
  if (!C) return;
  const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s、。！？!?・「」]/g, '');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const root = document.createElement('div');
  root.className = 'tc';
  for (const [k, v] of Object.entries(C.theme || {})) root.style.setProperty(k, v);
  root.innerHTML = `
    <button type="button" class="tc-launch" aria-expanded="false" aria-controls="tcPanel"><span class="tc-dot" aria-hidden="true"></span>${esc(C.label || '質問する')}</button>
    <section class="tc-panel" id="tcPanel" role="dialog" aria-label="${esc(C.name)}" hidden>
      <div class="tc-head"><span class="tc-av" aria-hidden="true">${esc(C.avatar || 'Q')}</span><div><b>${esc(C.name)}</b><small>${esc(C.sub || '')}</small></div><button type="button" class="tc-close" aria-label="閉じる">×</button></div>
      <div class="tc-log" aria-live="polite"></div>
      <div class="tc-chips"></div>
      <form class="tc-form"><input type="text" maxlength="200" placeholder="質問を入力" aria-label="質問を入力"><button type="submit" aria-label="送る">➤</button></form>
      <p class="tc-note">${esc(C.note || '決まった答えを自動で返しています。')}</p>
    </section>`;
  document.body.appendChild(root);
  const $ = s => root.querySelector(s);
  const log = $('.tc-log'), panel = $('.tc-panel'), launch = $('.tc-launch'), input = $('.tc-form input');

  const add = (text, who, acts) => {
    const m = document.createElement('div');
    m.className = 'tc-msg ' + who;
    m.innerHTML = esc(text).replace(/\n/g, '<br>');
    log.appendChild(m);
    if (acts && acts.length) {
      const a = document.createElement('div');
      a.className = 'tc-acts';
      a.innerHTML = acts.map((x, i) => x.href
        ? `<a class="${x.pri ? 'pri' : ''}" href="${esc(x.href)}" ${/^https?:/.test(x.href) ? 'target="_blank" rel="noopener"' : ''} data-i="${i}">${esc(x.label)}</a>`
        : `<button type="button" class="${x.pri ? 'pri' : ''}" data-i="${i}">${esc(x.label)}</button>`).join('');
      a.addEventListener('click', e => {
        const t = e.target.closest('[data-i]'); if (!t) return;
        const act = acts[+t.dataset.i];
        if (act.ask) { e.preventDefault(); ask(act.ask); }
        else if (act.run) { e.preventDefault(); act.run(); }
        if (act.close) close();
      });
      log.appendChild(a);
    }
    log.scrollTop = log.scrollHeight;
  };

  const find = q => {
    const n = norm(q);
    let best = null, score = 0;
    for (const f of C.faqs) {
      let s = 0;
      for (const k of f.keys) if (n.includes(norm(k))) s += norm(k).length >= 3 ? 2 : 1;
      if (s > score) { score = s; best = f; }
    }
    return score > 0 ? best : null;
  };

  const ask = q => {
    q = String(q || '').trim();
    if (!q) return;
    add(q, 'me');
    const t = document.createElement('div');
    t.className = 'tc-msg bot tc-typing'; t.innerHTML = '<i></i><i></i><i></i>';
    log.appendChild(t); log.scrollTop = log.scrollHeight;
    setTimeout(() => {
      t.remove();
      const f = find(q);
      if (C.onAsk) try { C.onAsk(q, !!f); } catch (e) {}
      if (f) add(typeof f.a === 'function' ? f.a(q) : f.a, 'bot', f.acts);
      else { const fb = C.fallback ? C.fallback(q) : { text: 'すみません、うまく答えられませんでした。' }; add(fb.text, 'bot', fb.acts); }
    }, 450);
  };

  const open = () => {
    panel.hidden = false; launch.setAttribute('aria-expanded', 'true');
    if (!log.childElementCount) add(C.greeting, 'bot');
    setTimeout(() => input.focus({ preventScroll: true }), 50);
  };
  const close = () => { panel.hidden = true; launch.setAttribute('aria-expanded', 'false'); launch.focus({ preventScroll: true }); };

  $('.tc-chips').innerHTML = (C.chips || []).map(c => `<button type="button">${esc(c)}</button>`).join('');
  $('.tc-chips').addEventListener('click', e => { const b = e.target.closest('button'); if (b) ask(b.textContent); });
  $('.tc-form').addEventListener('submit', e => { e.preventDefault(); ask(input.value); input.value = ''; });
  launch.addEventListener('click', () => (panel.hidden ? open() : close()));
  $('.tc-close').addEventListener('click', close);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });

  window.TakeChat = { open, close, ask };
})();

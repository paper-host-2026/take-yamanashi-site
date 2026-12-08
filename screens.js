/* 画面切り替え：main 直下の data-screen を持つ要素を、同じ値ごとに1画面として切り替えます */
(() => {
  const main = document.querySelector('main');
  if (!main) return;
  const els = [...main.children].filter(e => e.dataset.screen);
  const order = [...new Set(els.map(e => e.dataset.screen))];
  if (order.length < 2) return;
  document.documentElement.classList.add('screens');

  const label = id => (els.find(e => e.dataset.screen === id && e.dataset.label) || {}).dataset?.label || id;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 各画面の最後に「前へ／次へ」を付ける
  order.forEach((id, i) => {
    const last = els.filter(e => e.dataset.screen === id).pop();
    const nav = document.createElement('nav');
    nav.className = 'screen-pager';
    nav.dataset.screen = id;
    nav.setAttribute('aria-label', 'ページ送り');
    const prev = order[i - 1], next = order[i + 1];
    const dots = order.map((_, k) => `<span class="${k === i ? 'on' : ''}"></span>`).join('');
    nav.innerHTML = `<div class="wrap">${prev ? `<a class="prev" href="#${prev}"><small>← 前へ</small><b>${label(prev)}</b></a>` : '<span class="spacer"></span>'}${next ? `<a class="next" href="#${next}"><small>次へ →</small><b>${label(next)}</b></a>` : '<span class="spacer"></span>'}<div class="dots" aria-hidden="true">${dots}</div></div>`;
    last.after(nav);
    els.push(nav);
  });

  const screenOf = id => {
    if (!id) return null;
    if (order.includes(id)) return id;
    const t = document.getElementById(id);
    const host = t && t.closest('main > [data-screen]');
    return host ? host.dataset.screen : null;
  };

  let current = null;
  const show = (id, target, push) => {
    if (!order.includes(id)) id = order[0];
    if (id !== current) {
      els.forEach(e => {
        const on = e.dataset.screen === id;
        e.hidden = !on;
        if (on && !reduce) { e.classList.remove('screen-in'); void e.offsetWidth; e.classList.add('screen-in'); }
      });
      current = id;
      document.querySelectorAll('.gnav a, .site-footer nav a').forEach(a => {
        const h = a.getAttribute('href') || '';
        if (h.startsWith('#') && screenOf(h.slice(1)) === id && h.slice(1) === id) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      });
    }
    const t = target && target !== id ? document.getElementById(target) : null;
    if (t) requestAnimationFrame(() => t.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
    else window.scrollTo(0, 0);
    if (push) history.pushState({ s: id }, '', id === order[0] && !target ? location.pathname : '#' + (target || id));
  };

  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    const id = a.getAttribute('href').slice(1);
    const s = screenOf(id);
    if (!s) return;
    e.preventDefault();
    show(s, id, true);
  });
  addEventListener('popstate', () => { const id = location.hash.slice(1); show(screenOf(id) || order[0], id, false); });

  const first = location.hash.slice(1);
  show(screenOf(first) || order[0], first, false);
})();

/* タブ切り替え（具体例） */
(() => {
  document.querySelectorAll('[data-tabs]').forEach(box => {
    const tabs = [...box.querySelectorAll('[role="tab"]')];
    const panels = tabs.map(t => document.getElementById(t.getAttribute('aria-controls')));
    const select = (i, focus) => {
      tabs.forEach((t, k) => {
        const on = k === i;
        t.setAttribute('aria-selected', on);
        t.tabIndex = on ? 0 : -1;
        panels[k].hidden = !on;
        if (on) { panels[k].classList.remove('case-in'); void panels[k].offsetWidth; panels[k].classList.add('case-in'); }
      });
      if (focus) tabs[i].focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(i));
      t.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight') select((i + 1) % tabs.length, true);
        if (e.key === 'ArrowLeft') select((i - 1 + tabs.length) % tabs.length, true);
      });
    });
    select(0);
  });
})();

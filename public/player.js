'use strict';
(function () {
  // Prevent double submit on plain forms
  document.querySelectorAll('form[data-once]').forEach(f => f.addEventListener('submit', () => {
    const b = f.querySelector('button'); if (b) setTimeout(() => { b.disabled = true; }, 0);
  }));

  // ---------- answer form ----------
  const form = document.querySelector('form[data-answer]');
  if (form) {
    const code = form.dataset.code;
    const max = parseInt(form.dataset.max, 10);
    const ta = form.querySelector('textarea');
    const counter = form.querySelector('.counter');
    const err = form.querySelector('.error');
    const btn = form.querySelector('button[type=submit]');
    const len = s => Array.from(s).length; // same rule as the server (code points)
    const draftKey = 'ecg-draft-' + code;
    try { const d = sessionStorage.getItem(draftKey); if (d) ta.value = d; } catch (e) {}
    const update = () => {
      const n = len(ta.value.trim());
      counter.querySelector('b').textContent = n;
      counter.classList.toggle('over', n > max);
      try { sessionStorage.setItem(draftKey, ta.value); } catch (e) {}
    };
    ta.addEventListener('input', update); update();
    const showErr = m => { err.textContent = m; err.hidden = !m; };
    let busy = false;

    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (busy) return;
      const answer = ta.value.trim();
      if (!answer) return showErr('Please type an answer.');
      if (len(answer) > max) return showErr('Maximum ' + max + ' characters.');
      if (!confirm('Submit this answer? You cannot change it afterwards.\n\n' + answer)) return;
      busy = true; btn.disabled = true; btn.textContent = 'Submitting…'; showErr('');
      const done = () => { try { sessionStorage.removeItem(draftKey); } catch (e) {} location.replace('/q/' + code + '?done=1'); };
      try {
        const r = await fetch('/api/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, answer }), credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (j.ok) return done();
        if (j.code === 'no_session') { location.href = '/register?next=/q/' + code; return; }
        showErr(j.error || 'Could not save your answer. Please try again.');
      } catch (e) {
        // Network problem: ask the server whether the answer arrived before allowing a retry
        try {
          const s = await fetch('/api/status/' + code, { credentials: 'same-origin' }).then(x => x.json());
          if (s.submitted) return done();
          showErr('Connection problem — your answer was NOT saved. Check your signal and press Submit again.');
        } catch (e2) {
          showErr('No connection. Your answer is kept on this page — press Submit again when you have signal.');
        }
      }
      busy = false; btn.disabled = false; btn.textContent = 'Submit answer';
    });
  }

  // ---------- full-screen zoomable ECG ----------
  const opener = document.querySelector('[data-zoom]');
  const viewer = document.querySelector('.viewer');
  if (opener && viewer) {
    const big = viewer.querySelector('img');
    const scroller = viewer.querySelector('.viewer-scroll');
    let scale = 1;
    const apply = () => { big.style.width = (scale * 100) + '%'; };
    opener.addEventListener('click', () => {
      big.src = opener.querySelector('img').src;
      // Start zoomed so the grid is readable on a phone
      scale = window.innerWidth < 700 ? 2.5 : 1.4; apply();
      viewer.hidden = false; document.body.classList.add('noscroll');
      scroller.scrollTo(0, 0);
    });
    viewer.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-close')) { viewer.hidden = true; document.body.classList.remove('noscroll'); return; }
      const z = parseInt(b.dataset.z, 10);
      const cx = (scroller.scrollLeft + scroller.clientWidth / 2) / scroller.scrollWidth;
      const cy = (scroller.scrollTop + scroller.clientHeight / 2) / scroller.scrollHeight;
      scale = z === 0 ? 1 : Math.min(6, Math.max(1, scale * (z > 0 ? 1.5 : 1 / 1.5)));
      apply();
      requestAnimationFrame(() => {
        scroller.scrollLeft = cx * scroller.scrollWidth - scroller.clientWidth / 2;
        scroller.scrollTop = cy * scroller.scrollHeight - scroller.clientHeight / 2;
      });
    });
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !viewer.hidden) viewer.querySelector('[data-close]').click(); });
  }
})();

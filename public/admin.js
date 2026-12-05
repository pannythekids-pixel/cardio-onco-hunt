'use strict';
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  // set-specific actions always name the set shown on the page
  const ws = document.body.dataset.set;
  const withSet = url => ws ? url + (url.includes('?') ? '&' : '?') + 'set=' + encodeURIComponent(ws) : url;
  const post = (url, data) => fetch(withSet(url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), credentials: 'same-origin' })
    .then(async r => { const j = await r.json().catch(() => ({ ok: false, error: 'Server error (' + r.status + ')' })); return j; });
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Confirm dialogs + busy state on forms
  $$('form[data-confirm]').forEach(f => f.addEventListener('submit', ev => {
    if (!confirm(f.dataset.confirm)) { ev.preventDefault(); return; }
    const b = f.querySelector('button'); if (b && f.dataset.busy) { setTimeout(() => { b.disabled = true; b.textContent = f.dataset.busy; }, 0); }
  }));

  // ---------- automatic resize ----------
  // ECGs are shrunk in the browser before upload: longest side at most 2400 px, JPEG 85 %.
  // At 2400 px a 10-second 12-lead has ~10 px per 1 mm box — sharp enough to zoom on a phone.
  // Smaller images are never enlarged; if resizing would not make the file smaller, the original is kept.
  const MAX_EDGE = 2400, QUALITY = 0.85, KEEP_BELOW = 900 * 1024;
  const kb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB';
  async function shrinkImage(blob) {
    let bmp;
    try { bmp = await createImageBitmap(blob); } catch (e) { return { blob, note: '' }; }
    const w = bmp.width, h = bmp.height;
    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    if (scale === 1 && blob.size <= KEEP_BELOW) return { blob, note: '' };
    const tw = Math.round(w * scale), th = Math.round(h * scale);
    // halve step by step first: keeps thin ECG lines crisp when shrinking a lot
    let src = bmp, cw = w, ch = h;
    while (cw / 2 >= tw * 1.01) {
      const c = document.createElement('canvas'); c.width = Math.round(cw / 2); c.height = Math.round(ch / 2);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
      src = c; cw = c.width; ch = c.height;
    }
    const out = document.createElement('canvas'); out.width = tw; out.height = th;
    const x = out.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, tw, th); // transparent PNG areas become white, not black
    x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, tw, th);
    const jpg = await new Promise(r => out.toBlob(r, 'image/jpeg', QUALITY));
    if (!jpg || jpg.size >= blob.size) return { blob, note: '' };
    return { blob: jpg, note: `Resized automatically: ${w}×${h} → ${tw}×${th} px, ${kb(blob.size)} → ${kb(jpg.size)}.` };
  }
  const toBase64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });

  // ---------- ECG upload ----------
  $$('form[data-upload]').forEach(f => f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const file = f.querySelector('input[type=file]').files[0];
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) return alert('Image is larger than 40 MB.');
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Resizing & uploading…';
    const { blob, note } = await shrinkImage(file);
    if (blob.size > 10 * 1024 * 1024) { btn.disabled = false; btn.textContent = 'Upload a file instead'; return alert('Image is still larger than 10 MB after resizing.'); }
    const j = await post('/admin/questions/' + f.dataset.upload + '/upload', { data: await toBase64(blob), name: file.name });
    if (j.ok) location.href = location.pathname + '?msg=' + encodeURIComponent(('New ECG image saved. ' + note).trim());
    else { alert(j.error); btn.disabled = false; btn.textContent = 'Upload a file instead'; }
  }));

  // ---------- try the auto-grading rules on a sample answer ----------
  $$('[data-rules-try]').forEach(inp => {
    const id = inp.dataset.rulesTry;
    const rules = $('textarea[data-rules="' + id + '"]');
    const out = inp.parentElement.querySelector('[data-rules-result]');
    const LABEL = { correct: '✓ 1 point', incorrect: '✗ 0 points', review: '? left for a judge', none: '', error: '⚠ rule problem' };
    let timer;
    const check = () => {
      clearTimeout(timer);
      if (!inp.value.trim()) { out.textContent = ''; out.className = 'small'; return; }
      timer = setTimeout(async () => {
        const j = await post('/admin/questions/' + id + '/test-rules', { rules: rules.value, answer: inp.value });
        if (!j.ok) return;
        out.className = 'small rules-' + j.result;
        out.textContent = (LABEL[j.result] ? LABEL[j.result] + ' — ' : '') + j.note;
      }, 250);
    };
    inp.addEventListener('input', check);
    rules.addEventListener('input', check);
  });

  // ---------- import a question set (.json) ----------
  $$('form[data-import-questions]').forEach(f => f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const file = f.querySelector('input[type=file]').files[0];
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { return alert('This file is not a valid question set (.json).'); }
    if (!confirm('Replace ALL questions and ECG images on this server with the ones in "' + file.name + '"?')) return;
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Importing…';
    const j = await post('/admin/questions/import', { data });
    if (j.ok) location.href = '/admin/questions?msg=' + encodeURIComponent('Imported ' + j.questions + ' questions with ' + j.images + ' ECG images.');
    else { alert(j.error); btn.disabled = false; btn.textContent = 'Import and replace all questions'; }
  }));

  // ---------- paste (⌘V) or drag & drop an ECG image ----------
  const drop = $('[data-drop]');
  if (drop) {
    const id = drop.dataset.drop;
    const label = drop.querySelector('strong');
    let busy = false;
    const setState = (cls, text) => { drop.className = 'dropzone ' + cls; if (text) label.textContent = text; };
    const uploadBlob = async blob => {
      if (busy) return;
      if (!/^image\/(png|jpe?g|webp)$/.test(blob.type)) return setState('bad', 'That is not a PNG/JPG image — try Copy Image again');
      if (blob.size > 40 * 1024 * 1024) return setState('bad', 'Image is larger than 40 MB');
      busy = true; setState('busy', 'Resizing & saving ECG…');
      const small = await shrinkImage(blob);
      if (small.blob.size > 10 * 1024 * 1024) { busy = false; return setState('bad', 'Image is still larger than 10 MB after resizing'); }
      const j = await post('/admin/questions/' + id + '/upload', { data: await toBase64(small.blob), name: 'pasted-' + (blob.name || 'image') });
      busy = false;
      if (j.ok) location.href = location.pathname + '?msg=' + encodeURIComponent(('New ECG image saved. ' + small.note).trim());
      else setState('bad', j.error || 'Could not save the image');
    };
    const tryUrl = async url => {
      if (busy || !/^https?:\/\//.test(url)) return setState('bad', 'Nothing to paste — right-click the ECG and choose "Copy Image" (not "Copy Image Address")');
      busy = true; setState('busy', 'Downloading…');
      const j = await post('/admin/questions/' + id + '/pick', { url, referer: url });
      busy = false;
      if (j.ok) location.href = location.pathname + '?msg=' + encodeURIComponent('New ECG image saved.');
      else setState('bad', 'That site blocks downloads by link. Right-click the ECG → "Copy Image", then ⌘ V here.');
    };
    document.addEventListener('paste', ev => {
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && t.type !== 'file') return; // normal text paste
      const items = Array.from((ev.clipboardData && ev.clipboardData.items) || []);
      const img = items.find(i => i.kind === 'file' && /^image\//.test(i.type));
      ev.preventDefault();
      if (img) return uploadBlob(img.getAsFile());
      tryUrl((ev.clipboardData.getData('text/plain') || '').trim());
    });
    ['dragenter', 'dragover'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', ev => {
      ev.preventDefault(); drop.classList.remove('over');
      const f = Array.from(ev.dataTransfer.files || []).find(x => /^image\//.test(x.type));
      if (f) return uploadBlob(f);
      tryUrl((ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('text/plain') || '').split('\n')[0].trim());
    });
    // Stop the browser from opening an image dropped outside the box
    ['dragover', 'drop'].forEach(e => window.addEventListener(e, ev => { if (!drop.contains(ev.target)) ev.preventDefault(); }));
  }

  // ---------- find images on a web page & pick one ----------
  $$('form[data-find]').forEach(f => f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const id = f.dataset.find;
    const url = f.querySelector('input[name=url]').value.trim();
    const box = $('[data-pick="' + id + '"]');
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Looking…';
    const j = await post('/admin/questions/' + id + '/find', { url });
    btn.disabled = false; btn.textContent = 'Find images on this page';
    box.hidden = false;
    if (!j.ok) { box.innerHTML = '<p class="error">' + esc(j.error) + '</p>'; return; }
    if (!j.images.length) { box.innerHTML = '<p class="muted">No images found on that page.</p>'; return; }
    box.innerHTML = '<p class="small muted" style="grid-column:1/-1">Click the ECG to use (' + j.images.length + ' found):</p>' +
      j.images.map(im => '<button type="button" data-url="' + esc(im.url) + '"><img src="' + esc(im.url) + '" alt="" loading="lazy" referrerpolicy="no-referrer"><span>' + esc(im.label || im.url.split('/').pop()) + '</span></button>').join('');
    box.onclick = async e => {
      const b = e.target.closest('button[data-url]'); if (!b) return;
      if (!confirm('Use this image for ECG ' + id.padStart(2, '0') + '?')) return;
      box.style.opacity = .5;
      const r = await post('/admin/questions/' + id + '/pick', { url: b.dataset.url, referer: url });
      if (r.ok) location.href = location.pathname + '?msg=' + encodeURIComponent('New ECG image saved.');
      else { box.style.opacity = 1; alert(r.error); }
    };
  }));

  // ---------- participant import (Excel/CSV parsed in the browser) ----------
  const imp = $('[data-import]');
  if (imp) {
    const fileInput = $('[data-import-file]', imp);
    const mapBox = $('[data-import-map]', imp);
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0]; if (!file) return;
      if (!window.XLSX) { mapBox.hidden = false; mapBox.innerHTML = '<p class="error">The spreadsheet reader could not load (needs internet on this computer). Save the sheet as CSV and try again.</p>'; return; }
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false }).filter(r => r.some(c => String(c).trim()));
      if (rows.length < 2) { mapBox.hidden = false; mapBox.innerHTML = '<p class="error">The first sheet needs a header row and at least one data row.</p>'; return; }
      const headers = rows[0].map((h, i) => String(h).trim() || 'Column ' + (i + 1));
      const guess = re => headers.findIndex(h => re.test(h));
      const g = {
        code: guess(/\b(id|participant|reg(istration)?\s*(no|number|id)|รหัส|เลขที่)/i),
        name: guess(/name|ชื่อ/i),
        phone: guess(/phone|mobile|tel|เบอร์|โทร/i),
        status: guess(/status|สถานะ/i)
      };
      const opts = sel => '<option value="-1">— none —</option>' + headers.map((h, i) => '<option value="' + i + '"' + (i === sel ? ' selected' : '') + '>' + esc(h) + '</option>').join('');
      mapBox.hidden = false;
      mapBox.innerHTML = '<div class="import-map">' +
        '<p class="small"><strong>' + (rows.length - 1) + '</strong> data rows in "' + esc(wb.SheetNames[0]) + '". Match the columns:</p>' +
        '<label>Participant ID <span class="muted">(empty = auto P0001…)</span><select data-col="code">' + opts(g.code) + '</select></label>' +
        '<label>Full name<select data-col="name">' + opts(g.name) + '</select></label>' +
        '<label>Mobile number<select data-col="phone">' + opts(g.phone) + '</select></label>' +
        '<label>Registration status <span class="muted">(rows containing "cancel" / "ยกเลิก" are blocked)</span><select data-col="status">' + opts(g.status) + '</select></label>' +
        '<button type="button" class="btn primary" data-go>Import ' + (rows.length - 1) + ' rows</button><div data-report></div></div>';
      $('[data-go]', mapBox).onclick = async ev => {
        const col = k => parseInt($('[data-col="' + k + '"]', mapBox).value, 10);
        const c = { code: col('code'), name: col('name'), phone: col('phone'), status: col('status') };
        if (c.phone < 0) return alert('Choose the phone number column.');
        const data = rows.slice(1).map(r => ({
          code: c.code >= 0 ? r[c.code] : '', name: c.name >= 0 ? r[c.name] : '',
          phone: r[c.phone], status: c.status >= 0 ? r[c.status] : ''
        }));
        ev.target.disabled = true; ev.target.textContent = 'Importing…';
        const j = await post('/admin/participants/import', { rows: data });
        const rep = $('[data-report]', mapBox);
        if (!j.ok) { rep.innerHTML = '<p class="error">' + esc(j.error) + '</p>'; ev.target.disabled = false; ev.target.textContent = 'Import'; return; }
        const r = j.report;
        rep.innerHTML = '<div class="flash ' + (r.skipped.length ? 'warn' : 'ok') + '">Added ' + r.added + ', updated ' + r.updated + ', skipped ' + r.skipped.length + '.</div>' +
          (r.skipped.length ? '<div class="import-report"><ul>' + r.skipped.map(s => '<li>' + esc(s) + '</li>').join('') + '</ul></div>' : '') +
          '<p><a class="btn small" href="/admin/participants">Refresh list</a></p>';
        ev.target.textContent = 'Done';
      };
    });
  }

  // ---------- QR codes ----------
  const sheet = $('[data-qr-base]');
  if (sheet && window.QRCode) {
    const base = sheet.dataset.qrBase;
    $$('.qr-card', sheet).forEach(card => {
      new QRCode($('.qr-box', card), { text: base + card.dataset.qrPath, width: 512, height: 512, correctLevel: QRCode.CorrectLevel.M });
    });
    sheet.addEventListener('click', ev => {
      const b = ev.target.closest('[data-qr-png]'); if (!b) return;
      const card = b.closest('.qr-card');
      const qr = $('.qr-box canvas', card);
      const W = 1240, H = 1754; // A5 @ 210 dpi portrait-ish poster
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const x = cv.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
      x.textAlign = 'center';
      x.fillStyle = '#b4232c'; x.font = '700 40px -apple-system, Segoe UI, sans-serif';
      x.fillText('SIRIRAJ CARDIOLOGY ESSENTIALS 2026', W / 2, 200);
      x.fillStyle = '#1d3c6e'; x.font = '800 150px -apple-system, Segoe UI, sans-serif';
      x.fillText(card.dataset.qrTitle, W / 2, 400);
      x.imageSmoothingEnabled = false;
      x.drawImage(qr, (W - 800) / 2, 500, 800, 800);
      x.fillStyle = '#1b2633'; x.font = '600 52px -apple-system, Segoe UI, sans-serif';
      x.fillText('Scan with your phone camera', W / 2, 1440);
      x.fillStyle = '#5b6878'; x.font = '400 34px -apple-system, Segoe UI, sans-serif';
      x.fillText('ECG QR Hunt · ' + (card.dataset.qrSet || ''), W / 2, 1510);
      const a = document.createElement('a');
      a.download = 'qr-' + ((card.dataset.qrSet || '') + '-' + card.dataset.qrTitle).toLowerCase().replace(/[^a-z0-9ก-๙]+/g, '-').replace(/^-|-$/g, '') + '.png';
      a.href = cv.toDataURL('image/png'); a.click();
    });
  } else if (sheet) {
    sheet.insertAdjacentHTML('beforebegin', '<p class="flash bad">The QR generator could not load — this computer needs internet access for this page.</p>');
  }
})();

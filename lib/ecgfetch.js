'use strict';
// Pull ECG images from a web page (e.g. a LITFL ECG Library page) or a direct image URL.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAX_BYTES = 10 * 1024 * 1024;
const IMG_RE = /\.(?:jpe?g|png|webp|gif)(?:\?|$)/i;

function checkUrl(u) {
  let url;
  try { url = new URL(u); } catch { throw new Error('Not a valid URL.'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http(s) URLs are allowed.');
  return url;
}

async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': UA, 'Accept-Language': 'en', ...(opts.headers || {}) } });
  } finally { clearTimeout(t); }
}

// Returns [{url, label}] of likely ECG images on the page, largest originals first.
async function findImages(pageUrl) {
  const url = checkUrl(pageUrl);
  if (IMG_RE.test(url.pathname)) return [{ url: url.href, label: 'Direct image' }];
  const r = await fetchWithTimeout(url.href, { headers: { Accept: 'text/html,application/xhtml+xml' } });
  if (!r.ok) throw new Error(r.status === 403 || r.status === 503 ? 'This site blocks automatic downloads. Open the page, right-click the ECG → Copy Image, then paste it on the question page (⌘ V).' : `The site answered ${r.status}.`);
  const page = await r.text();
  const found = new Map();
  const add = (raw, alt = '') => {
    if (!raw) return;
    let abs;
    try { abs = new URL(raw.trim().replace(/&amp;/g, '&'), url.href); } catch { return; }
    if (!/^https?:$/.test(abs.protocol) || !IMG_RE.test(abs.pathname)) return;
    const name = decodeURIComponent(abs.pathname.split('/').pop() || '');
    if (/logo|icon|avatar|gravatar|favicon|banner|LITFL-|340-|-150x150|emoji|sprite|button|badge|author/i.test(name)) return;
    // Prefer the original upload over WordPress-resized copies (name-1024x512.jpg -> name.jpg)
    const original = abs.href.replace(/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp|gif))/i, '$1');
    if (!found.has(original)) found.set(original, alt || name);
  };
  for (const m of page.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const attr = n => (new RegExp(`\\s${n}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag) || [])[1];
    const alt = attr('alt') || '';
    add(attr('data-orig-file'), alt);
    add(attr('data-large-file'), alt);
    add(attr('data-src') || attr('data-lazy-src'), alt);
    add(attr('src'), alt);
  }
  for (const m of page.matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) add(m[1]);
  const list = [...found.entries()].map(([u, label]) => ({ url: u, label }));
  // ECG-looking files first
  list.sort((a, b) => (/ecg|ekg|lead/i.test(b.url + b.label) ? 1 : 0) - (/ecg|ekg|lead/i.test(a.url + a.label) ? 1 : 0));
  return list.slice(0, 40);
}

async function downloadImage(imageUrl, referer) {
  const url = checkUrl(imageUrl);
  const r = await fetchWithTimeout(url.href, { headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*', ...(referer ? { Referer: referer } : {}) } });
  if (!r.ok) throw new Error(r.status === 403 ? 'This site blocks automatic downloads — copy the image and paste it instead (⌘ V).' : `Image download failed (${r.status}).`);
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('Image is larger than 10 MB.');
  const mime = sniffMime(buf) || type;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new Error('That URL is not a PNG/JPG image.');
  return { buf, mime };
}

function sniffMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  return null;
}

module.exports = { findImages, downloadImage, sniffMime, MAX_BYTES };

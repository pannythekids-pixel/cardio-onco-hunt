'use strict';
const { html, raw } = require('./util');

const EVENT_NAME = '1st HFCT Cardio-Oncology';
const APP_NAME = 'Cardio-Onco QR Hunt';

function page({ title, body, admin = null, scripts = [], wide = false }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f5f7fa">
<title>${title} · ${APP_NAME}</title>
<link rel="stylesheet" href="/static/style.css?v=15">
<link rel="icon" href="data:image/svg+xml,${raw(encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#b4232c"/><path d="M3 17h7l2-6 4 12 3-9 2 3h8" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'))}">
</head>
<body class="${admin ? 'is-admin' : 'is-player'}" ${raw(admin && admin.wsId ? `data-set="${Number(admin.wsId)}"` : '')}>
${admin ? adminNav(admin) : playerHeader()}
<main class="${wide ? 'wrap wide' : 'wrap'}">
${body}
</main>
${scripts.map(s => raw(`<script src="${s}" defer></script>`))}
</body>
</html>`;
}

function playerHeader() {
  return html`<header class="topbar">
  <a class="brand" href="/">
    <span class="pulse" aria-hidden="true"><svg viewBox="0 0 40 16"><path d="M0 9h11l2.5-6 4.5 12 3.5-9 2.5 3H40"/></svg></span>
    <span><strong>${APP_NAME}</strong><small>${EVENT_NAME}</small></span>
  </a>
</header>`;
}

function adminNav({ staff, active }) {
  const items = [
    ['overview', '/admin', 'Overview'],
    ['grading', '/admin/grading', 'Grading'],
    ['participants', '/admin/participants', 'Participants'],
    ...(staff.role === 'admin' ? [
      ['sets', '/admin/sets', 'Sets'],
      ['questions', '/admin/questions', 'Questions'],
      ['qr', '/admin/qr', 'QR codes'],
      ['results', '/admin/results', 'Results'],
      ['settings', '/admin/settings', 'Settings'],
      ['staff', '/admin/staff', 'Staff']
    ] : [['results', '/admin/results', 'Results']])
  ];
  return html`<header class="topbar admin-bar">
  <a class="brand" href="/admin">
    <span class="pulse" aria-hidden="true"><svg viewBox="0 0 40 16"><path d="M0 9h11l2.5-6 4.5 12 3.5-9 2.5 3H40"/></svg></span>
    <span><strong>${APP_NAME}</strong><small>Judges &amp; admin</small></span>
  </a>
  <nav class="admin-nav">
    ${items.map(([key, href, label]) => html`<a href="${href}" class="${key === active ? 'on' : ''}">${label}</a>`)}
  </nav>
  <form method="post" action="/admin/logout" class="who">
    <span>${staff.name || staff.email}<em>${staff.role}</em></span>
    <button class="link">Sign out</button>
  </form>
</header>`;
}

function flash(msg, kind = 'ok') {
  return msg ? html`<div class="flash ${kind}" role="status">${msg}</div>` : '';
}

module.exports = { page, flash, EVENT_NAME, APP_NAME };

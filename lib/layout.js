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
<link rel="stylesheet" href="/static/style.css?v=16">
<link rel="icon" type="image/png" href="/static/hfct-logo-64.png">
<link rel="apple-touch-icon" href="/static/hfct-logo-192.png">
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
    <img class="logo" src="/static/hfct-logo-192.png" alt="HFCT logo" width="40" height="40">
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
    <img class="logo" src="/static/hfct-logo-192.png" alt="HFCT logo" width="40" height="40">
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

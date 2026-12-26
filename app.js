'use strict';

// ─── State ────────────────────────────────────────────────────────────────────

const state = {
  activeTab: 'today',
  guests: [],          // aktive (nicht ausgecheckte) Gäste
  history: null,       // ausgecheckte Gäste (lazy)
  requests: [],        // Buchungs- und Kontaktanfragen
  pitches: [],
  prices: [],
  settings: {},
  mailConfigured: false,
  demoMode: false,
  today: null,         // Server-seitiges "heute" (Europe/Vienna)
  requestFilter: 'new',
  openRequests: new Set(), // aufgeklappte Reihen
  guestSearch: '',
  guestView: 'present',
  plan: { from: null, days: 14, zone: 'all', data: null },
  taxMonth: null,
  taxReport: null,
};

// ─── API ──────────────────────────────────────────────────────────────────────

const getToken = () => localStorage.getItem('camping_token');
const setToken = (t) => localStorage.setItem('camping_token', t);
const clearToken = () => localStorage.removeItem('camping_token');

const api = async (url, options = {}) => {
  const token = getToken();
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Demo-Mode': state.demoMode ? '1' : '0',
      ...(options.headers || {}),
    },
    ...options,
  });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      clearToken();
      showLogin();
    }
    const error = new Error((data?.error) || `Fehler ${res.status}`);
    error.status = res.status;
    throw error;
  }
  return data;
};

// Bei Konflikt (409) nachfragen und mit force=true erneut senden
const withConflictOverride = async (send) => {
  try {
    return await send(false);
  } catch (err) {
    if (err.status !== 409 || !(await askConfirm('Platz ist schon belegt', err.message, 'Trotzdem fortfahren'))) throw err;
    return send(true);
  }
};

// ─── Datum / Format ───────────────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => isoOf(new Date());
const today = () => state.today || todayStr();
const addDays = (dateStr, n) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return isoOf(d);
};
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);
const fmtDate = (dateStr) => {
  if (!dateStr) return '–';
  const p = String(dateStr).split('-');
  return p.length === 3 ? `${p[2]}.${p[1]}.${p[0]}` : dateStr;
};
const fmtShort = (dateStr) => {
  const p = String(dateStr || '').split('-');
  return p.length === 3 ? `${p[2]}.${p[1]}.` : '';
};
const eur = (n) => `€ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
const nightsLabel = (n) => `${n} ${n === 1 ? 'Nacht' : 'Nächte'}`;
const paxLabel = (o) => [o.adults ? `${o.adults} Erw.` : '', o.children ? `${o.children} Ki.` : ''].filter(Boolean).join(' + ');
const pitchLabel = (g) => (g.stellplatz ? `${g.stellplatz} ${g.stellplatznummer}` : '');

const escHtml = (str) => String(str ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Effektiver Preis eines Gastes: manuell gesetzt oder berechnet
const guestPrice = (g) => (g.price !== null && g.price !== undefined ? Number(g.price) : Number(g.calculatedPrice || 0));
// Bezahlt-Saldo: >0 = noch offen, <0 = Guthaben des Gastes
const guestBalance = (g) => {
  const price = guestPrice(g);
  if (!g.paid) return price;
  const paidAmount = g.paidAmount === null || g.paidAmount === undefined ? price : Number(g.paidAmount);
  return Math.round((price - paidAmount) * 100) / 100;
};
const isPresent = (g) => g.arrival <= today() && (g.departure > today() || g.departure === today());

// ─── UI-Grundlagen ────────────────────────────────────────────────────────────

const updateNavIndicator = () => {
  const activeBtn = document.querySelector('.nav-btn.is-active');
  const indicator = document.getElementById('nav-indicator');
  if (!activeBtn || !indicator) return;
  indicator.style.left = `${activeBtn.offsetLeft}px`;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
};

const openRequests = () => state.requests.filter((r) => r.status === 'new');

const updateRequestsBadge = () => {
  const count = openRequests().length;
  const badge = document.getElementById('requests-badge');
  if (!badge) return;
  badge.textContent = count > 9 ? '9+' : count;
  badge.classList.toggle('hidden', count === 0);
};

const showToast = (msg, type = 'info') => {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
};

// Rückfrage in der App statt Browser-Dialog. Liefert den Wert der gewählten Antwort, bei Abbruch null.
let askClose = null;
const ask = ({ title, text = '', options, cancel = 'Abbrechen' }) => new Promise((resolve) => {
  askClose?.(null);
  const overlay = document.getElementById('ask-overlay');
  const before = document.activeElement;
  document.getElementById('ask-title').textContent = title;
  document.getElementById('ask-text').textContent = text;
  const box = document.getElementById('ask-options');
  box.innerHTML = '';
  askClose = (value) => {
    askClose = null;
    overlay.classList.add('hidden');
    before?.focus?.();
    resolve(value);
  };
  [...options, { label: cancel, value: null }].forEach((o) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${o.style || 'btn-outline'}`;
    btn.textContent = o.label;
    btn.addEventListener('click', () => askClose?.(o.value));
    box.appendChild(btn);
  });
  overlay.classList.remove('hidden');
  box.firstElementChild.focus();
});
const askConfirm = async (title, text, label, style = 'btn-primary', cancel) => Boolean(await ask({ title, text, options: [{ label, value: true, style }], cancel }));
document.getElementById('ask-overlay').addEventListener('click', (e) => { if (e.target.id === 'ask-overlay') askClose?.(null); });

const icon = (path) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON = {
  trash: icon('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>'),
  print: icon('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>'),
  phone: icon('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>'),
  mail: icon('<rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22 6 12 13 2 6"/>'),
};
const telHref = (phone) => `tel:${escHtml(String(phone).replace(/\s/g, ''))}`;

const setLoading = (on) => {
  document.getElementById('loading-overlay').classList.toggle('hidden', !on);
};

// Ein Klick-Handler für alles mit data-action (Event-Delegation)
const actions = {};
const on = (name, fn) => { actions[name] = fn; };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  e.preventDefault();
  actions[el.dataset.action](el, e);
});

// ─── Auth ─────────────────────────────────────────────────────────────────────

const login = async (email, password) => {
  const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  setToken(data.token);
};

const logout = async () => {
  clearToken();
  document.getElementById('app-view').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
};

const checkSession = async () => {
  if (!getToken()) return false;
  const data = await api('/api/auth/session');
  return Boolean(data?.user);
};

// ─── Daten laden ──────────────────────────────────────────────────────────────

const applyDemoMode = (data) => {
  const next = Boolean(data.demoMode);
  if (next !== state.demoMode) state.plan.data = null; // Belegungsplan des anderen Modus verwerfen
  state.demoMode = next;
  document.getElementById('demo-banner').classList.toggle('hidden', !next);
  const toggle = document.getElementById('demo-toggle');
  toggle.classList.toggle('is-on', next);
  toggle.setAttribute('aria-checked', String(next));
  document.getElementById('demo-reset-btn').classList.toggle('hidden', !next);
  document.getElementById('demo-email').textContent = data.demoEmail || 'die hinterlegte Testadresse';
  document.getElementById('set-sub-demo').textContent = next ? 'An – nur Testdaten sichtbar' : 'Aus';
  document.getElementById('set-sub-demo').classList.toggle('is-on', next);
};

const setDemoMode = async (enabled, successMsg) => {
  const buttons = ['demo-toggle', 'demo-reset-btn', 'demo-banner-off'].map((id) => document.getElementById(id));
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await api('/api/app/demo', { method: 'POST', body: JSON.stringify({ enabled }) });
    state.guestSearch = '';
    state.plan.data = null;
    await refreshAll();
    showToast(successMsg, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
};

const applyBootstrapData = (data) => {
  applyDemoMode(data);
  state.guests = data.guests || [];
  state.requests = data.requests || [];
  state.pitches = data.pitches || [];
  state.today = data.today || todayStr();
  state.settings = data.settings || {};
  state.prices = data.prices || [];
  state.pricesVersion = data.pricesVersion || '';
  state.mailConfigured = Boolean(data.mailConfigured);
  if (!state.plan.from) state.plan.from = addDays(state.today, -1);
  if (!state.taxMonth) state.taxMonth = addDays(state.today.slice(0, 7) + '-01', -1).slice(0, 7);
};

const loadBootstrap = async () => applyBootstrapData(await api('/api/app/bootstrap'));

const loadPlan = async () => {
  state.plan.days = planLayout().days;
  const { from, days } = state.plan;
  state.plan.data = await api(`/api/app/occupancy?from=${from}&days=${days}`);
};

const refreshAll = async () => {
  await loadBootstrap();
  state.history = null;
  state.taxReport = null;
  if (state.activeTab === 'plan') await loadPlan();
  renderActiveTab();
  updateRequestsBadge();
};

// Nach Änderungen: alles neu laden, Fehler nur melden
const afterChange = (msg) => {
  if (msg) showToast(msg, 'success');
  refreshAll().catch((err) => showToast(err.message, 'error'));
};

// ─── Tabs ─────────────────────────────────────────────────────────────────────

const switchTab = async (tab) => {
  state.activeTab = tab;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const isActive = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const isActive = panel.id === `tab-${tab}`;
    panel.classList.toggle('hidden', !isActive);
    if (isActive) {
      panel.classList.remove('tab-fade-in');
      void panel.offsetWidth;
      panel.classList.add('tab-fade-in');
    }
  });
  updateNavIndicator();
  window.scrollTo({ top: 0 });
  renderActiveTab();
  if (tab === 'plan' && (!state.plan.data || planLayout().days !== state.plan.days)) {
    try { await loadPlan(); renderPlanTab(); } catch (err) { showToast(err.message, 'error'); }
  }
};

const renderActiveTab = () => {
  if (state.activeTab === 'today') renderTodayTab();
  if (state.activeTab === 'plan') renderPlanTab();
  if (state.activeTab === 'requests') renderRequestsTab();
  if (state.activeTab === 'guests') renderGuestsTab();
};
on('goto-tab', (el) => switchTab(el.dataset.tab));

const emptyState = (text) => `<div class="empty-state"><p>${escHtml(text)}</p></div>`;

// ─── TAB: HEUTE ───────────────────────────────────────────────────────────────

const renderTodayTab = () => {
  const panel = document.getElementById('tab-today');
  const t = today();
  const present = state.guests.filter(isPresent);
  const arrivals = state.requests
    .filter((r) => r.type !== 'contact' && r.status === 'confirmed' && r.arrival && r.arrival <= t)
    .sort((a, b) => a.arrival.localeCompare(b.arrival));
  const upcoming = state.requests
    .filter((r) => r.type !== 'contact' && r.status === 'confirmed' && r.arrival > t && r.arrival <= addDays(t, 7))
    .sort((a, b) => a.arrival.localeCompare(b.arrival));
  const departures = state.guests.filter((g) => g.departure && g.departure <= t)
    .sort((a, b) => a.departure.localeCompare(b.departure));
  const stayers = present.filter((g) => g.departure > t).sort((a, b) => pitchLabel(a).localeCompare(pitchLabel(b), 'de', { numeric: true }));
  const openAmount = state.guests.reduce((s, g) => s + Math.max(0, guestBalance(g)), 0);
  const newReq = openRequests();
  const occupancy = state.pitches.length ? Math.round(state.pitches.filter((p) => p.status === 'occupied').length / state.pitches.length * 100) : 0;
  const weekday = new Date(`${t}T00:00:00`).toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long' });

  panel.innerHTML = `
    <div class="today-head">
      <div>
        <p class="today-date">${escHtml(weekday)}</p>
        <p class="today-sub">${present.length} Gäste am Platz · ${occupancy}% belegt</p>
      </div>
      <button class="btn btn-primary btn-sm" data-action="new-guest">+ Gast</button>
    </div>

    <div class="stat-row">
      <button class="stat-card stat-card-blue" data-action="scroll-to" data-target="sec-arrivals">
        <span class="stat-value">${arrivals.length}</span><span class="stat-label">Ankünfte</span>
      </button>
      <button class="stat-card stat-card-orange" data-action="scroll-to" data-target="sec-departures">
        <span class="stat-value">${departures.length}</span><span class="stat-label">Abreisen</span>
      </button>
      <button class="stat-card stat-card-green" data-action="goto-tab" data-tab="requests">
        <span class="stat-value">${newReq.length}</span><span class="stat-label">Anfragen</span>
      </button>
      <button class="stat-card stat-card-neutral" data-action="goto-tab" data-tab="guests">
        <span class="stat-value stat-value-sm">${eur(openAmount)}</span><span class="stat-label">offen</span>
      </button>
    </div>

    ${!state.mailConfigured ? '<p class="config-warning">📧 E-Mail-Versand nicht eingerichtet – Antworten gehen nicht raus.</p>' : ''}

    <section id="sec-arrivals">
      <div class="section-header"><span class="section-title">Ankünfte heute (${arrivals.length})</span></div>
      ${arrivals.length ? `<div class="list">${arrivals.map(renderArrivalRow).join('')}</div>` : '<p class="muted-line">Keine Ankünfte offen.</p>'}
      ${upcoming.length ? `
        <details class="upcoming">
          <summary>Nächste 7 Tage (${upcoming.length})</summary>
          <div class="list">${upcoming.map(renderArrivalRow).join('')}</div>
        </details>` : ''}
    </section>

    <section id="sec-departures">
      <div class="section-header"><span class="section-title">Abreisen (${departures.length})</span></div>
      ${departures.length ? `<div class="list">${departures.map(renderDepartureRow).join('')}</div>` : '<p class="muted-line">Heute reist niemand ab.</p>'}
    </section>

    <section>
      <div class="section-header"><span class="section-title">Am Platz (${stayers.length})</span></div>
      ${stayers.length ? `<div class="list">${stayers.map(renderGuestRow).join('')}</div>` : '<p class="muted-line">Keine weiteren Gäste.</p>'}
    </section>
  `;
};

const renderArrivalRow = (r) => {
  const late = r.arrival < today();
  return `
    <div class="row-card">
      <button class="row-main" data-action="open-request" data-id="${escHtml(r.id)}">
        <span class="row-title">${escHtml(r.name)}</span>
        <span class="row-sub">${escHtml(r.preferredPitch ? r.preferredPitch.replace(', Stellplatz ', ' ') : 'Kein Platz')} · ${fmtShort(r.arrival)}–${fmtShort(r.departure)} · ${escHtml(paxLabel(r))}</span>
        ${late ? `<span class="row-warn">Anreise war ${fmtDate(r.arrival)} – noch nicht eingecheckt</span>` : ''}
      </button>
      ${r.arrival <= today() ? `<button class="btn btn-primary btn-sm" data-action="checkin-request" data-id="${escHtml(r.id)}">Einchecken</button>` : `<span class="row-date">${fmtShort(r.arrival)}</span>`}
    </div>`;
};

const paidChip = (g) => {
  const bal = guestBalance(g);
  if (bal > 0) return `<span class="chip chip-warn">${eur(bal)} offen</span>`;
  if (bal < 0) return `<span class="chip chip-warn">${eur(-bal)} Guthaben</span>`;
  return g.paid ? '<span class="chip chip-ok">bezahlt</span>' : '';
};

const renderDepartureRow = (g) => `
  <div class="row-card">
    <button class="row-main" data-action="open-guest" data-id="${escHtml(g.id)}">
      <span class="row-title">${escHtml(g.name)} ${paidChip(g)}</span>
      <span class="row-sub">${escHtml(pitchLabel(g))} · ${g.departure < today() ? `<b class="text-red">Abreise war ${fmtDate(g.departure)}</b>` : 'reist heute ab'}</span>
    </button>
    <div class="row-actions">
      ${guestBalance(g) > 0 ? `<button class="btn btn-outline btn-sm" data-action="mark-paid" data-id="${escHtml(g.id)}">Bezahlt</button>` : ''}
      <button class="btn btn-primary btn-sm" data-action="checkout" data-id="${escHtml(g.id)}">Auschecken</button>
    </div>
  </div>`;

const renderGuestRow = (g) => `
  <div class="row-card">
    <button class="row-main" data-action="open-guest" data-id="${escHtml(g.id)}">
      <span class="row-title">${escHtml(g.name)} ${paidChip(g)}</span>
      <span class="row-sub">${escHtml(pitchLabel(g))} · ${fmtShort(g.arrival)}–${fmtShort(g.departure)}${paxLabel(g) ? ` · ${escHtml(paxLabel(g))}` : ''}${g.arrival > today() ? ' · <b>vorab eingecheckt</b>' : ''}</span>
    </button>
  </div>`;

on('scroll-to', (el) => document.getElementById(el.dataset.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));

// ─── TAB: BELEGUNG ────────────────────────────────────────────────────────────

// Mobil 14 Tage à 34 px (scrollbar); auf großen Bildschirmen so viele Tage, wie in die Breite passen
const PLAN_LABEL = 56; // px, Spalte „Platz“ (wie .plan-label)
const planLayout = () => {
  if (!window.matchMedia('(min-width: 768px)').matches) return { days: 14, col: 34 };
  const box = document.getElementById('tab-content');
  const style = getComputedStyle(box);
  const width = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - PLAN_LABEL - 20; // 20 = Rahmen + Scrollleiste
  const days = Math.max(14, Math.min(42, Math.floor(width / 40)));
  return { days, col: Math.max(34, Math.floor(width / days)) };
};

// Plan füllt den restlichen Bildschirm und scrollt in sich, damit die Datumszeile sichtbar bleibt
const fitPlan = () => {
  const box = document.querySelector('.plan-scroll');
  if (!box) return;
  const below = parseFloat(getComputedStyle(document.getElementById('tab-content')).paddingBottom); // enthält die untere Navigation
  const top = box.getBoundingClientRect().top + window.scrollY;
  box.style.maxHeight = `${Math.max(280, Math.floor(window.innerHeight - top - below))}px`;
};

const renderPlanTab = () => {
  const panel = document.getElementById('tab-plan');
  const { from, days, zone, data } = state.plan;
  const PLAN_COL = planLayout().col;
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const zones = [...new Map(state.pitches.map((p) => [p.zone, p.zoneLabel || p.zone]))];
  const rows = (data?.pitches || []).filter((p) => zone === 'all' || p.zone === zone);
  const t = today();

  const freeOn = (list, d) => list.filter((r) => !r.entries.some((e) => e.from <= d && d < e.to) && (!r.baseStatus || r.baseStatus === 'free')).length;
  const freePerDay = dates.map((d) => freeOn(rows, d));
  const isWeekend = (d) => [0, 6].includes(new Date(`${d}T00:00:00`).getDay());

  const head = dates.map((d) => {
    const day = new Date(`${d}T00:00:00`);
    return `<div class="plan-day ${d === t ? 'is-today' : ''} ${isWeekend(d) ? 'is-weekend' : ''}">
      <span>${day.toLocaleDateString('de-AT', { weekday: 'short' }).slice(0, 2)}</span><b>${day.getDate()}</b></div>`;
  }).join('');

  const bar = (e) => {
    const start = e.from < from ? from : e.from;
    const end = e.to > dates[dates.length - 1] ? addDays(dates[dates.length - 1], 1) : e.to;
    const left = daysBetween(from, start) * PLAN_COL + (e.from >= from ? PLAN_COL / 2 : 0);
    const width = Math.max(10, daysBetween(start, end) * PLAN_COL - (e.from >= from ? PLAN_COL / 2 : 0) + (e.to <= end ? PLAN_COL / 2 : 0) - 2);
    const act = e.type === 'guest' ? 'open-guest' : e.type === 'booking' ? 'open-request' : 'noop';
    return `<button class="plan-bar plan-${e.type}${e.type === 'guest' && !e.paid ? ' is-unpaid' : ''}" style="left:${left}px;width:${width}px"
      data-action="${act}" data-id="${escHtml(e.id)}" title="${escHtml(e.name)} ${fmtDate(e.from)}–${fmtDate(e.to)}">${escHtml(e.name)}</button>`;
  };

  const rowHtml = (r) => `
    <div class="plan-row">
      <div class="plan-label" title="${escHtml(r.zoneLabel)} ${r.number}">${r.number}</div>
      <div class="plan-track ${r.baseStatus && r.baseStatus !== 'free' ? 'is-blocked' : ''}" style="width:${days * PLAN_COL}px">
        ${dates.map((d) => `<button class="plan-cell ${d === t ? 'is-today' : ''} ${isWeekend(d) ? 'is-weekend' : ''}" data-action="plan-cell" data-zone="${escHtml(r.zone)}" data-number="${r.number}" data-date="${d}" aria-label="${escHtml(r.zoneLabel)} ${r.number} am ${fmtDate(d)}"></button>`).join('')}
        ${r.entries.map(bar).join('')}
      </div>
    </div>`;
  // Je Zone eine Zwischenzeile, die beim Scrollen stehen bleibt
  const zoneHtml = ([z, l]) => {
    const list = rows.filter((r) => r.zone === z);
    if (!list.length) return '';
    const free = dates.includes(t) ? `<small>${freeOn(list, t)} von ${list.length} heute frei</small>` : '';
    return `<div class="plan-row plan-zone-row"><div class="plan-zone-title"><b>${escHtml(l)}</b>${free}</div></div>${list.map(rowHtml).join('')}`;
  };

  panel.innerHTML = `
    <div class="plan-toolbar">
      <button class="btn-icon" data-action="plan-shift" data-days="-7" aria-label="Woche zurück">‹</button>
      <button class="btn btn-outline btn-sm" data-action="plan-today">Heute</button>
      <span class="plan-range">${fmtShort(from)} – ${fmtShort(dates[dates.length - 1])}</span>
      <input class="input plan-date" type="date" value="${from}" aria-label="Startdatum" />
      <button class="btn-icon" data-action="plan-shift" data-days="7" aria-label="Woche vor">›</button>
    </div>
    <div class="chip-group plan-zones">
      <button class="chip ${zone === 'all' ? 'is-on' : ''}" data-action="plan-zone" data-zone="all">Alle</button>
      ${zones.map(([z, l]) => `<button class="chip ${zone === z ? 'is-on' : ''}" data-action="plan-zone" data-zone="${escHtml(z)}">${escHtml(l)}</button>`).join('')}
    </div>
    <div class="plan-legend">
      <span><i class="plan-dot plan-guest"></i>Bezahlt</span><span><i class="plan-dot plan-guest is-unpaid"></i>Noch offen</span>
      <span><i class="plan-dot plan-booking"></i>Reserviert</span><span><i class="plan-dot plan-block"></i>Gesperrt</span>
      <span class="muted plan-tip">Freies Feld antippen, um einen Gast einzutragen</span>
    </div>
    ${!data ? '<p class="muted-line">Lade Belegung…</p>' : `
    <div class="plan-scroll" style="--plan-col:${PLAN_COL}px">
      <div class="plan-grid">
        <div class="plan-row plan-head"><div class="plan-label">Platz</div><div class="plan-days" style="width:${days * PLAN_COL}px">${head}</div></div>
        <div class="plan-row plan-free"><div class="plan-label">frei</div><div class="plan-days" style="width:${days * PLAN_COL}px">${freePerDay.map((n) => `<div class="plan-day"><b>${n}</b></div>`).join('')}</div></div>
        ${zones.map(zoneHtml).join('')}
      </div>
    </div>`}
  `;
  fitPlan();
  panel.querySelector('.plan-date')?.addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.plan.from = e.target.value;
    reloadPlan();
  });
};

// Fensterbreite geändert: Spalten anpassen, bei anderer Tageszahl neu laden
let _planResizeTimer = null;
window.addEventListener('resize', () => {
  if (state.activeTab !== 'plan' || !state.plan.data) return;
  clearTimeout(_planResizeTimer);
  _planResizeTimer = setTimeout(() => {
    if (state.activeTab !== 'plan') return;
    if (planLayout().days !== state.plan.days) reloadPlan();
    else renderPlanTab();
  }, 150);
});

const reloadPlan = async () => {
  try { await loadPlan(); renderPlanTab(); } catch (err) { showToast(err.message, 'error'); }
};
on('plan-shift', (el) => { state.plan.from = addDays(state.plan.from, Number(el.dataset.days)); reloadPlan(); });
on('plan-today', () => { state.plan.from = addDays(today(), -1); reloadPlan(); });
on('plan-zone', (el) => { state.plan.zone = el.dataset.zone; renderPlanTab(); });
on('noop', () => {});
on('plan-cell', (el) => {
  const date = el.dataset.date < today() ? today() : el.dataset.date;
  openGuestForm({ mode: 'new', zone: el.dataset.zone, number: Number(el.dataset.number), arrival: date });
});

// ─── TAB: ANFRAGEN ────────────────────────────────────────────────────────────

const REQUEST_FILTERS = [
  { key: 'new', label: 'Neu', test: (r) => r.status === 'new' },
  { key: 'confirmed', label: 'Bestätigt', test: (r) => r.type !== 'contact' && r.status === 'confirmed' },
  { key: 'closed', label: 'Erledigt', test: (r) => ['done', 'cancelled'].includes(r.status) },
  { key: 'all', label: 'Alle', test: () => true },
];

const renderRequestsTab = () => {
  const panel = document.getElementById('tab-requests');
  const f = REQUEST_FILTERS.find((x) => x.key === state.requestFilter) || REQUEST_FILTERS[0];
  const list = state.requests.filter(f.test).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  panel.innerHTML = `
    ${!state.mailConfigured ? '<p class="config-warning">📧 E-Mail-Versand nicht eingerichtet – Antworten gehen nicht raus.</p>' : ''}
    <div class="filter-tabs">
      ${REQUEST_FILTERS.map((x) => `<button class="filter-tab ${x.key === f.key ? 'is-active' : ''}" data-action="request-filter" data-filter="${x.key}">${x.label} (${state.requests.filter(x.test).length})</button>`).join('')}
    </div>
    ${list.length ? `<div class="req-list ${['closed', 'all'].includes(f.key) ? 'with-status' : ''}">
      <div class="req-head" aria-hidden="true"><span>Name</span><span>Zeitraum</span><span>Platz</span><span>Personen</span><span class="req-created">Eingang</span><span class="req-price">Preis</span><span class="req-status">Status</span></div>
      ${list.map(renderRequestRow).join('')}
    </div>` : emptyState('Keine Anfragen.')}
  `;
};
on('request-filter', (el) => { state.requestFilter = el.dataset.filter; state.openRequests.clear(); renderRequestsTab(); });
on('request-toggle', (el) => {
  const open = el.getAttribute('aria-expanded') !== 'true';
  el.setAttribute('aria-expanded', String(open));
  el.nextElementSibling.classList.toggle('hidden', !open);
  state.openRequests[open ? 'add' : 'delete'](el.dataset.id);
});

const STATUS_LABEL = { new: 'Neu', confirmed: 'Bestätigt', cancelled: 'Abgesagt', done: 'Erledigt' };

const mailStatusHtml = (mail) => {
  if (!mail) return '';
  const label = { notify: 'Mail an Campingplatz', guest: 'Bestätigung an Gast' };
  const problems = ['notify', 'guest']
    .filter((key) => mail[key] && mail[key].status && mail[key].status !== 'sent')
    .map((key) => `${label[key]}: ${mail[key].status === 'failed' ? 'fehlgeschlagen' : 'nicht versendet'}`);
  return problems.length ? `<p class="config-warning">📧 ${escHtml(problems.join(' · '))}</p>` : '';
};

const fact = (label, value) => (value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '');

// Eine Reihe je Anfrage; Nachricht, Kontakt und Aktionen klappen darunter auf
const renderRequestRow = (r) => {
  const isContact = r.type === 'contact';
  const id = escHtml(r.id);
  const created = r.createdAt ? new Date(r.createdAt).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const facts = (isContact ? '' : fact('Ausstattung', escHtml((r.pitchTypes || []).join(', '))) + fact('Alter der Kinder', escHtml(r.childrenAge || '')))
    + fact('Herkunft', escHtml([r.city, r.country].filter(Boolean).join(', ')))
    + fact('Eingegangen', escHtml(r.source === 'app' ? 'in der App angelegt' : created));
  const mailWarning = mailStatusHtml(r.mail);
  const open = state.openRequests.has(r.id);
  const status = `<span class="badge badge-${escHtml(r.status === 'done' ? 'paid' : r.status)}">${escHtml(STATUS_LABEL[r.status] || r.status)}</span>`;
  const reply = (mode, label, style = 'btn-outline') => `<button class="btn ${style} btn-sm" data-action="request-reply" data-id="${id}" data-mode="${mode}">${label}</button>`;
  const actionsHtml = isContact
    ? `${r.status !== 'done' ? `<button class="btn btn-outline btn-sm" data-action="request-done" data-id="${id}">Erledigt</button>` : ''}${reply('reply', 'Antworten', 'btn-primary')}`
    : r.status === 'new'
      ? reply('cancel', 'Absagen') + reply('reply', 'Antworten') + reply('confirm', 'Bestätigen', 'btn-primary')
      : r.status === 'confirmed'
        ? `${reply('cancel', 'Stornieren')}${reply('reply', 'Antworten')}${r.arrival <= today() ? `<button class="btn btn-primary btn-sm" data-action="checkin-request" data-id="${id}">Einchecken</button>` : ''}`
        : reply('reply', 'Antworten');

  return `
    <article class="req-row req-${escHtml(r.status)}" id="req-${id}">
      <button class="req-line" data-action="request-toggle" data-id="${id}" aria-expanded="${open}" aria-controls="req-more-${id}">
        <span class="req-who">
          <span class="req-name">${escHtml(r.name)}
            ${isContact ? '<span class="badge badge-new">Kontakt</span>' : ''}
            ${r.conflicts?.length ? '<span class="badge badge-occupied">Platz belegt</span>' : ''}
            ${mailWarning ? '<span class="badge badge-unpaid">Mail prüfen</span>' : ''}
          </span>
          ${r.message ? `<span class="req-preview">${escHtml(r.message)}</span>` : ''}
        </span>
        <span class="req-meta">${isContact
          ? `<span class="req-subject">${escHtml(r.subject || 'Allgemeine Anfrage')}</span>`
          : `<span>${fmtShort(r.arrival)} – ${fmtShort(r.departure)}<span class="req-year">${escHtml(String(r.departure || '').slice(0, 4))}</span> <small>${nightsLabel(r.nights || 0)}</small></span>
          <span>${escHtml(r.preferredPitch ? r.preferredPitch.replace(', Stellplatz ', ' ') : 'kein Wunschplatz')}</span>
          <span>${escHtml(paxLabel(r))}</span>`}</span>
        <span class="req-created">${r.createdAt ? fmtShort(r.createdAt.slice(0, 10)) : ''}</span>
        <span class="req-price">${!isContact && r.calculatedTotal ? eur(r.calculatedTotal) : ''}</span>
        <span class="req-status">${status}</span>
      </button>
      <div class="req-more ${open ? '' : 'hidden'}" id="req-more-${id}">
        ${r.conflicts?.length ? `<p class="req-conflict"><b>Platz belegt:</b> ${escHtml(r.conflicts.join(', '))}</p>` : ''}
        ${r.message ? `<p class="req-message">${escHtml(r.message)}</p>` : ''}
        ${r.notes ? `<p class="req-message"><b>Notiz:</b> ${escHtml(r.notes)}</p>` : ''}
        ${facts ? `<dl class="facts">${facts}</dl>` : ''}
        ${mailWarning}
        <div class="req-foot">
          ${r.email || r.phone ? `<div class="contact-row">
            ${r.phone ? `<a href="${telHref(r.phone)}">${ICON.phone}${escHtml(r.phone)}</a>` : ''}
            ${r.email ? `<a href="mailto:${escHtml(r.email)}">${ICON.mail}<span>${escHtml(r.email)}</span></a>` : ''}
          </div>` : ''}
          <div class="req-actions">
            <button class="btn-icon req-delete" data-action="request-delete" data-id="${id}" title="Anfrage löschen" aria-label="Anfrage löschen">${ICON.trash}</button>
            ${actionsHtml}
          </div>
        </div>
        <div class="req-reply hidden"></div>
      </div>
    </article>`;
};

const SIGNATURE = '\n\nMit freundlichen Grüßen\nIhr Team vom Hiasen Hof am Thiersee';
const replyTemplate = (r, mode, pitchText) => {
  if (mode === 'confirm') return `wir freuen uns, Ihre Buchung bestätigen zu können.\n\nZeitraum: ${fmtDate(r.arrival)} – ${fmtDate(r.departure)}\nStellplatz: ${pitchText}\nVoraussichtlicher Preis: ${eur(r.calculatedTotal)} (inkl. Kurtaxe)\n\nBei Fragen stehen wir Ihnen gerne zur Verfügung.${SIGNATURE}`;
  if (mode === 'cancel') return r.status === 'confirmed'
    ? `hiermit bestätigen wir die Stornierung Ihrer Buchung vom ${fmtDate(r.arrival)} bis ${fmtDate(r.departure)}.${SIGNATURE}`
    : `vielen Dank für Ihre Anfrage.\n\nLeider ist im gewünschten Zeitraum kein passender Stellplatz mehr frei.\n\nWir hoffen, Sie zu einem anderen Zeitpunkt bei uns begrüßen zu dürfen.${SIGNATURE}`;
  return `vielen Dank für Ihre ${r.type === 'contact' ? 'Nachricht' : 'Anfrage'}.\n\n${SIGNATURE}`;
};

const pitchOptions = (zone, selectedNumber) => state.pitches
  .filter((p) => p.zone === zone)
  .map((p) => `<option value="${p.number}" ${p.number === Number(selectedNumber) ? 'selected' : ''}>${p.number}</option>`).join('');
const zoneOptions = (selected) => [...new Map(state.pitches.map((p) => [p.zone, p.zoneLabel || p.zone]))]
  .map(([z, l]) => `<option value="${escHtml(z)}" ${z === selected ? 'selected' : ''}>${escHtml(l)}</option>`).join('');
const zoneKey = (value) => {
  const n = String(value || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');
  if (n.startsWith('wiese1')) return 'wiese1';
  if (n.startsWith('wiese2')) return 'wiese2';
  if (n.startsWith('wiese3')) return 'wiese3';
  if (n.startsWith('see')) return 'see';
  return n;
};

on('request-reply', (el) => {
  const r = state.requests.find((x) => x.id === el.dataset.id);
  const card = document.getElementById(`req-${r.id}`);
  const box = card.querySelector('.req-reply');
  const mode = el.dataset.mode;
  if (!box.classList.contains('hidden') && box.dataset.mode === mode) { box.classList.add('hidden'); return; }
  box.dataset.mode = mode;
  const zone = zoneKey(r.preferredPitchZone) || state.pitches[0]?.zone;
  const number = r.preferredPitchNumber || '';
  const title = { confirm: 'Buchung bestätigen', cancel: r.status === 'confirmed' ? 'Buchung stornieren' : 'Anfrage absagen', reply: 'Antworten' }[mode];
  box.innerHTML = `
    <p class="reply-title">${title}</p>
    ${mode === 'confirm' ? `
      <div class="form-row">
        <div class="form-group"><label>Zone</label><select class="select reply-zone">${zoneOptions(zone)}</select></div>
        <div class="form-group"><label>Platz</label><select class="select reply-number"><option value="">–</option>${pitchOptions(zone, number)}</select></div>
      </div>` : ''}
    <textarea class="textarea reply-text" rows="7"></textarea>
    ${mode !== 'reply' ? `<label class="check-row"><input type="checkbox" class="reply-send" ${r.email && state.mailConfigured ? 'checked' : ''} ${!r.email ? 'disabled' : ''}/> E-Mail an Gast senden</label>` : ''}
    <p class="form-status reply-status" style="display:none"></p>
    <div class="btn-row">
      <button class="btn btn-outline btn-sm" data-action="reply-close">Abbrechen</button>
      <button class="btn ${mode === 'cancel' ? 'btn-danger' : 'btn-primary'} btn-sm" style="margin-left:auto" data-action="reply-send" data-id="${escHtml(r.id)}">${mode === 'confirm' ? 'Bestätigen' : mode === 'cancel' ? 'Absagen' : 'Senden'}</button>
    </div>`;
  const textarea = box.querySelector('.reply-text');
  const pitchText = () => {
    if (mode !== 'confirm') return '';
    const z = box.querySelector('.reply-zone').value;
    const n = box.querySelector('.reply-number').value;
    const label = state.pitches.find((p) => p.zone === z)?.zoneLabel || z;
    return n ? `${label} ${n}` : '–';
  };
  textarea.value = replyTemplate(r, mode, pitchText());
  box.querySelector('.reply-zone')?.addEventListener('change', (e) => {
    box.querySelector('.reply-number').innerHTML = `<option value="">–</option>${pitchOptions(e.target.value)}`;
    textarea.value = replyTemplate(r, mode, pitchText());
  });
  box.querySelector('.reply-number')?.addEventListener('change', () => { textarea.value = replyTemplate(r, mode, pitchText()); });
  box.classList.remove('hidden');
  textarea.focus();
});
on('reply-close', (el) => el.closest('.req-reply').classList.add('hidden'));

on('reply-send', async (el) => {
  const box = el.closest('.req-reply');
  const mode = box.dataset.mode;
  const id = el.dataset.id;
  const sendBox = box.querySelector('.reply-send');
  const sendMail = mode === 'reply' ? true : Boolean(sendBox?.checked);
  const payload = {
    action: mode === 'reply' ? 'reply' : mode,
    message: box.querySelector('.reply-text').value.trim(),
    sendMail,
    pitchZone: box.querySelector('.reply-zone')?.value,
    pitchNumber: Number(box.querySelector('.reply-number')?.value || 0),
  };
  const statusEl = box.querySelector('.reply-status');
  if (mode === 'confirm' && !payload.pitchNumber) { statusEl.style.display = 'block'; statusEl.className = 'form-status error reply-status'; statusEl.textContent = 'Bitte einen Stellplatz wählen.'; return; }
  el.disabled = true;
  try {
    await withConflictOverride((force) => api(`/api/app/requests/${id}/reply`, { method: 'POST', body: JSON.stringify({ ...payload, force }) }));
    afterChange(mode === 'confirm' ? 'Buchung bestätigt' : mode === 'cancel' ? 'Abgesagt' : 'Nachricht gesendet');
  } catch (err) {
    statusEl.style.display = 'block';
    statusEl.className = 'form-status error reply-status';
    statusEl.textContent = err.message;
    el.disabled = false;
  }
});

on('request-done', async (el) => {
  try {
    await api(`/api/app/requests/${el.dataset.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
    afterChange('Erledigt');
  } catch (err) { showToast(err.message, 'error'); }
});

on('request-delete', async (el) => {
  if (!(await askConfirm('Anfrage löschen?', 'Das kann nicht rückgängig gemacht werden.', 'Endgültig löschen', 'btn-danger'))) return;
  try {
    await api(`/api/app/requests/${el.dataset.id}`, { method: 'DELETE' });
    closeDetail();
    afterChange('Anfrage gelöscht');
  } catch (err) { showToast(err.message, 'error'); }
});

on('open-request', (el) => {
  const r = state.requests.find((x) => x.id === el.dataset.id);
  if (!r) return;
  state.requestFilter = REQUEST_FILTERS.find((f) => f.key !== 'all' && f.test(r))?.key || 'all';
  state.openRequests.clear();
  state.openRequests.add(r.id);
  closeDetail();
  switchTab('requests').then(() => document.getElementById(`req-${r.id}`)?.scrollIntoView({ block: 'center' }));
});

on('checkin-request', (el) => {
  const r = state.requests.find((x) => x.id === el.dataset.id);
  if (r) openGuestForm({ mode: 'checkin', request: r });
});

// ─── TAB: GÄSTE ───────────────────────────────────────────────────────────────

const renderGuestsTab = () => {
  const panel = document.getElementById('tab-guests');
  const q = state.guestSearch.trim().toLowerCase();
  const match = (g) => !q || `${g.name} ${g.email} ${g.phone} ${pitchLabel(g)} ${g.city}`.toLowerCase().includes(q);
  const view = state.guestView;
  let body = '';
  if (view === 'present') {
    const list = state.guests.filter(match).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    body = list.length ? `<div class="list">${list.map(renderGuestRow).join('')}</div>` : emptyState(q ? 'Keine Treffer.' : 'Keine Gäste eingecheckt.');
  } else if (view === 'history') {
    if (!state.history) { loadHistory(); body = '<p class="muted-line">Lade…</p>'; } else {
      const list = state.history.filter(match);
      body = list.length ? `<div class="list">${list.map((g) => `
        <div class="row-card">
          <button class="row-main" data-action="open-guest" data-id="${escHtml(g.id)}" data-history="1">
            <span class="row-title">${escHtml(g.name)} ${paidChip(g)}</span>
            <span class="row-sub">${escHtml(pitchLabel(g))} · ${fmtDate(g.arrival)} – ${fmtDate(g.departure)}</span>
          </button>
        </div>`).join('')}</div>` : emptyState('Keine abgereisten Gäste.');
    }
  } else {
    body = renderTaxReport();
  }
  panel.innerHTML = `
    <div class="filter-tabs">
      <button class="filter-tab ${view === 'present' ? 'is-active' : ''}" data-action="guest-view" data-view="present">Eingecheckt (${state.guests.length})</button>
      <button class="filter-tab ${view === 'history' ? 'is-active' : ''}" data-action="guest-view" data-view="history">Abgereist</button>
      <button class="filter-tab ${view === 'tax' ? 'is-active' : ''}" data-action="guest-view" data-view="tax">Ortstaxe</button>
    </div>
    ${view !== 'tax' ? `<div class="search-wrap"><input class="input search-input" type="search" id="guest-search" placeholder="Name, Platz, Ort suchen…" value="${escHtml(state.guestSearch)}" autocomplete="off" /></div>` : ''}
    <div id="guest-list-body">${body}</div>
  `;
  panel.querySelector('#guest-search')?.addEventListener('input', (e) => {
    state.guestSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderGuestsTab();
    const input = document.getElementById('guest-search');
    input.focus();
    try { input.setSelectionRange(pos, pos); } catch {}
  });
  panel.querySelector('#tax-month')?.addEventListener('change', (e) => { state.taxMonth = e.target.value; state.taxReport = null; renderGuestsTab(); });
};
on('guest-view', (el) => { state.guestView = el.dataset.view; renderGuestsTab(); });

const loadHistory = async () => {
  try {
    state.history = (await api('/api/app/guests/history')).guests || [];
  } catch (err) { state.history = []; showToast(err.message, 'error'); }
  if (state.activeTab === 'guests') renderGuestsTab();
};

// ─── Ortstaxe ─────────────────────────────────────────────────────────────────

const renderTaxReport = () => {
  const month = state.taxMonth;
  if (!state.taxReport || state.taxReport.month !== month) {
    api(`/api/app/reports/tourist-tax?month=${month}`)
      .then((data) => { state.taxReport = data; if (state.activeTab === 'guests') renderGuestsTab(); })
      .catch((err) => showToast(err.message, 'error'));
    return `<div class="tax-head"><input class="input" type="month" id="tax-month" value="${month}" /></div><p class="muted-line">Lade…</p>`;
  }
  const r = state.taxReport;
  const missing = r.rows.filter((x) => x.missingMeldedaten).length;
  return `
    <div class="tax-head">
      <input class="input" type="month" id="tax-month" value="${month}" />
      <button class="btn btn-outline btn-sm" data-action="tax-csv">CSV</button>
      <button class="btn btn-outline btn-sm" data-action="tax-print">Drucken</button>
    </div>
    <div class="stat-row stat-row-3">
      <div class="stat-card"><span class="stat-value">${r.totals.guests}</span><span class="stat-label">Gäste</span></div>
      <div class="stat-card"><span class="stat-value">${r.totals.personNights}</span><span class="stat-label">abgabepfl. Nächtigungen</span></div>
      <div class="stat-card"><span class="stat-value stat-value-sm">${eur(r.totals.amount)}</span><span class="stat-label">à ${eur(r.rate)}</span></div>
    </div>
    <p class="form-hint">Abzuführen an den Tourismusverband bis Ende des Folgemonats. Befreit: Personen bis Ende des Jahres, in dem sie 15 werden (nur mit Geburtsdatum im Gästeblatt).</p>
    ${missing ? `<p class="config-warning">⚠️ ${missing} Gäste ohne vollständiges Gästeblatt – Geburtsdatum/Staatsangehörigkeit/Adresse fehlen.</p>` : ''}
    ${r.rows.length ? `<div class="list">${r.rows.map((x) => `
      <div class="row-card">
        <button class="row-main" data-action="open-guest" data-id="${escHtml(x.id)}" data-history="${x.status === 'checkedOut' ? 1 : ''}">
          <span class="row-title">${escHtml(x.name)} ${x.missingMeldedaten ? '<span class="chip chip-warn">Gästeblatt unvollständig</span>' : ''}</span>
          <span class="row-sub">${escHtml(x.stellplatz)} · ${fmtShort(x.arrival)}–${fmtShort(x.departure)} · ${x.nights} N × ${x.persons} P = ${x.personNights}</span>
        </button>
        <span class="row-date">${eur(x.amount)}</span>
      </div>`).join('')}</div>` : emptyState('Keine Nächtigungen in diesem Monat.')}
  `;
};

on('tax-csv', () => {
  const r = state.taxReport;
  const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Name', 'Stellplatz', 'Anreise', 'Abreise', 'Staatsangehörigkeit', 'Herkunftsland', 'Nächte im Monat', 'Abgabepfl. Personen', 'Nächtigungen', 'Betrag']]
    .concat(r.rows.map((x) => [x.name, x.stellplatz, fmtDate(x.arrival), fmtDate(x.departure), x.nationality, x.country, x.nights, x.persons, x.personNights, x.amount.toFixed(2).replace('.', ',')]))
    .concat([['Summe', '', '', '', '', '', '', '', r.totals.personNights, r.totals.amount.toFixed(2).replace('.', ',')]]);
  const blob = new Blob(['﻿' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ortstaxe-${r.month}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

on('tax-print', () => {
  const r = state.taxReport;
  printDoc(`Ortstaxe ${r.month}`, `
    <h1>Aufenthaltsabgabe ${escHtml(r.month)}</h1>
    <p class="sub">${escHtml(state.settings.receiptHeader || 'Hiasen Hof am Thiersee').split('\n')[0]} · Satz ${eur(r.rate)} je Nächtigung</p>
    <table class="grid"><tr><th>Name</th><th>Platz</th><th>Zeitraum</th><th>Nat.</th><th>N</th><th>P</th><th>Nächt.</th><th>Betrag</th></tr>
    ${r.rows.map((x) => `<tr><td>${escHtml(x.name)}</td><td>${escHtml(x.stellplatz)}</td><td>${fmtDate(x.arrival)}–${fmtDate(x.departure)}</td><td>${escHtml(x.nationality || '')}</td><td>${x.nights}</td><td>${x.persons}</td><td>${x.personNights}</td><td>${eur(x.amount)}</td></tr>`).join('')}
    <tr class="sum"><td colspan="6">Summe</td><td>${r.totals.personNights}</td><td>${eur(r.totals.amount)}</td></tr></table>`);
});

// ─── Gast-Details ─────────────────────────────────────────────────────────────

const findGuest = (id) => state.guests.find((g) => g.id === id) || (state.history || []).find((g) => g.id === id);

const closeDetail = () => document.getElementById('detail-overlay').classList.add('hidden');

const meldeComplete = (g) => Boolean(g.birthDate && g.nationality && g.street && g.city);

const openGuestDetail = (g) => {
  const calc = Pricing.calculate({ ...g, zone: g.stellplatzZone, prices: state.prices });
  const checkedOut = g.status === 'checkedOut';
  const manual = g.price !== null && g.price !== undefined;
  const manualDiffers = manual && Math.abs(Number(g.price) - calc.total) >= 0.01;
  const balance = guestBalance(g);
  document.getElementById('detail-title').textContent = g.name;
  const kv = (rows) => `<dl class="kv">${rows.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${escHtml(v)}</dd>`).join('')}</dl>`;
  const id = escHtml(g.id);
  const address = [g.street, [g.zip, g.city].filter(Boolean).join(' '), g.country].filter(Boolean).join(', ');
  document.getElementById('detail-body').innerHTML = `
    <div class="chip-group"><span class="chip">${escHtml(pitchLabel(g))}</span>${paidChip(g)}${checkedOut ? '<span class="chip">abgereist</span>' : ''}${!meldeComplete(g) ? '<span class="chip chip-warn">Gästeblatt unvollständig</span>' : ''}</div>
    ${g.phone || g.email ? `<div class="contact-row">
      ${g.phone ? `<a href="${telHref(g.phone)}">${ICON.phone}${escHtml(g.phone)}</a>` : ''}
      ${g.email ? `<a href="mailto:${escHtml(g.email)}">${ICON.mail}<span>${escHtml(g.email)}</span></a>` : ''}
    </div>` : ''}
    <section>
      <h3 class="form-section">Aufenthalt</h3>
      ${kv([
        ['Zeitraum', `${fmtDate(g.arrival)} – ${fmtDate(g.departure)} (${nightsLabel(calc.nights)})`],
        ['Personen', `${paxLabel(g)}${g.childrenAge ? ` (Alter ${g.childrenAge})` : ''}`],
        ['Ausstattung', g.pitchTypes],
        ['Adresse', address],
        ['Eingecheckt', g.checkedInAt],
        ['Ausgecheckt', g.checkedOutAt ? new Date(g.checkedOutAt).toLocaleString('de-AT') : ''],
        ['Notiz', g.notes],
      ])}
    </section>
    <section>
      <h3 class="form-section">Abrechnung</h3>
      <div class="price-box">
        ${calc.lines.map((l) => `<div class="price-line"><span>${escHtml(l.label)}</span><span>${eur(l.amount)}</span></div>`).join('')}
        ${manualDiffers ? `<div class="price-line"><span>Berechnet</span><span>${eur(calc.total)}</span></div>` : ''}
        <div class="price-line price-total"><span>${manual ? 'Vereinbarter Preis' : 'Gesamt'}</span><span>${eur(guestPrice(g))}</span></div>
        ${g.paid ? `<div class="price-line"><span>Bezahlt${g.paymentMethod ? ` (${escHtml(g.paymentMethod)})` : ''}</span><span>${eur(g.paidAmount ?? guestPrice(g))}</span></div>` : ''}
        <div class="price-line"><span>${balance < 0 ? 'Guthaben Gast' : 'Offen'}</span><span>${balance === 0 ? '–' : `<b class="text-red">${eur(Math.abs(balance))}</b>`}</span></div>
      </div>
      ${manualDiffers ? `<p class="config-warning">Der vereinbarte Preis ${eur(guestPrice(g))} weicht vom berechneten Preis ${eur(calc.total)} ab (z. B. nach Verlängerung). Unter „Bearbeiten“ das Feld „Anderer Preis“ leeren, um den berechneten zu nehmen.</p>` : ''}
    </section>
    <div class="btn-grid">
      <button class="btn btn-outline" data-action="edit-guest" data-id="${id}">Bearbeiten</button>
      ${balance > 0 ? `<button class="btn btn-outline" data-action="mark-paid" data-id="${id}">${g.paid ? `Rest ${eur(balance)} bezahlt` : 'Bezahlt'}</button>` : `<button class="btn btn-outline" data-action="mark-unpaid" data-id="${id}">Als offen markieren</button>`}
      <button class="btn btn-outline" data-action="print-melde" data-id="${id}">${ICON.print} Gästeblatt</button>
      <button class="btn btn-outline" data-action="print-receipt" data-id="${id}">${ICON.print} Beleg</button>
      ${!checkedOut ? `<button class="btn btn-primary btn-span" data-action="checkout" data-id="${id}">Auschecken</button>` : ''}
    </div>
    <button class="btn btn-ghost btn-sm detail-delete" data-action="guest-delete" data-id="${id}">${ICON.trash} Fehleingabe löschen</button>
  `;
  document.getElementById('detail-overlay').classList.remove('hidden');
  document.querySelector('#detail-overlay .modal').scrollTop = 0;
};

on('open-guest', (el) => {
  const g = findGuest(el.dataset.id);
  if (g) openGuestDetail(g);
  else if (el.dataset.history) { loadHistory().then(() => { const h = findGuest(el.dataset.id); if (h) openGuestDetail(h); }); }
});

const patchGuest = async (id, body) => api(`/api/app/guests/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

on('mark-paid', async (el) => {
  const g = findGuest(el.dataset.id);
  const method = await ask({
    title: `${eur(guestBalance(g))} bezahlt?`,
    text: `${g.name} – wie wurde bezahlt?`,
    options: ['Bar', 'Karte', 'Überweisung'].map((m) => ({ label: m, value: m, style: 'btn-primary' })),
  });
  if (method === null) return;
  try {
    await patchGuest(g.id, { paid: true, paidAmount: guestPrice(g), paymentMethod: method });
    closeDetail();
    afterChange('Als bezahlt markiert');
  } catch (err) { showToast(err.message, 'error'); }
});
on('mark-unpaid', async (el) => {
  try { await patchGuest(el.dataset.id, { paid: false }); closeDetail(); afterChange('Als offen markiert'); } catch (err) { showToast(err.message, 'error'); }
});

on('checkout', async (el) => {
  const g = findGuest(el.dataset.id);
  if (!g) return;
  // Frühere Abreise → Preis neu (wie am Server)
  const t = today();
  const projected = { ...g };
  if (g.departure > t) projected.departure = g.arrival < t ? t : addDays(g.arrival, 1);
  if (projected.departure !== g.departure) {
    projected.calculatedPrice = Pricing.calculate({ ...projected, zone: g.stellplatzZone, prices: state.prices }).total;
  }
  const bal = guestBalance(projected);
  const early = projected.departure !== g.departure ? `Frühere Abreise: berechnet bis ${fmtDate(projected.departure)} (${eur(guestPrice(projected))}).` : '';
  const warn = bal > 0 ? `Achtung: ${eur(bal)} noch offen!` : bal < 0 ? `Guthaben: ${eur(-bal)} an den Gast zurück.` : '';
  if (!(await askConfirm(`${g.name} auschecken?`, [early, warn].filter(Boolean).join('\n\n'), bal > 0 ? 'Trotzdem auschecken' : 'Auschecken'))) return;
  try {
    const res = await api(`/api/app/guests/${g.id}/checkout`, { method: 'POST' });
    closeDetail();
    afterChange(res.balance > 0 ? `${g.name} ausgecheckt – ${eur(res.balance)} offen` : res.balance < 0 ? `${g.name} ausgecheckt – ${eur(-res.balance)} Guthaben` : `${g.name} ausgecheckt`);
  } catch (err) { showToast(err.message, 'error'); }
});

on('guest-delete', async (el) => {
  const g = findGuest(el.dataset.id);
  if (!(await askConfirm(`${g.name} löschen?`, 'Nur für Fehleingaben: Der Eintrag ist endgültig weg. Abgereiste Gäste bitte auschecken, dann bleiben sie im Gästeverzeichnis.', 'Endgültig löschen', 'btn-danger'))) return;
  try {
    await api(`/api/app/guests/${g.id}`, { method: 'DELETE' });
    closeDetail();
    afterChange('Gast gelöscht');
  } catch (err) { showToast(err.message, 'error'); }
});

on('edit-guest', (el) => {
  const g = findGuest(el.dataset.id);
  closeDetail();
  openGuestForm({ mode: 'edit', guest: g });
});

// ─── Drucken: Gästeblatt, Beleg ───────────────────────────────────────────────

const printDoc = (title, body) => {
  const html = `<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><title>${escHtml(title)}</title>
<style>
  body{font-family:Arial,sans-serif;padding:1.5cm;color:#000;font-size:11pt}
  h1{font-size:18pt;margin:0 0 4px} .sub{color:#555;margin:0 0 0.8cm;white-space:pre-line}
  table{width:100%;border-collapse:collapse;margin-bottom:0.6cm}
  td,th{padding:5px 8px;border-bottom:1px solid #ccc;vertical-align:top;text-align:left}
  table.kv td:first-child{font-weight:bold;width:38%;color:#333}
  table.grid th{background:#eee} tr.sum td{font-weight:bold;border-top:2px solid #000}
  .num{text-align:right} h2{font-size:12pt;margin:0.6cm 0 0.2cm}
  .sig{margin-top:1.8cm;display:flex;gap:2cm} .sig div{flex:1;border-top:1px solid #000;padding-top:4px;font-size:9pt;color:#555}
  .foot{margin-top:1cm;font-size:9pt;color:#666;white-space:pre-line}
  @media print{body{padding:0.8cm}}
</style></head><body>${body}
<script>window.addEventListener('load',()=>setTimeout(()=>window.print(),200));<\/script></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const w = window.open(url, '_blank');
  if (!w) showToast('Popup blockiert – bitte Popups für diese Seite erlauben', 'error');
  setTimeout(() => URL.revokeObjectURL(url), 300000);
};

const header = () => escHtml(state.settings.receiptHeader || 'Hiasen Hof am Thiersee');
const GENDER = { m: 'männlich', w: 'weiblich', d: 'divers' };

on('print-melde', (el) => {
  const g = findGuest(el.dataset.id);
  const kv = (rows) => `<table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${escHtml(v || '')}</td></tr>`).join('')}</table>`;
  printDoc(`Gästeblatt – ${g.name}`, `
    <h1>Gästeblatt</h1><p class="sub">${header()}</p>
    ${kv([
      ['Familienname, Vorname', g.name], ['Geburtsdatum', fmtDate(g.birthDate)], ['Geschlecht', GENDER[g.gender] || g.gender],
      ['Staatsangehörigkeit', g.nationality], ['Herkunftsland', g.country],
      ['Wohnadresse', [g.street, [g.zip, g.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
      ['Ankunft', fmtDate(g.arrival)], ['Abreise', fmtDate(g.departure)], ['Stellplatz', pitchLabel(g)],
    ])}
    <h2>Reisedokument (bei ausländischen Gästen)</h2>
    ${kv([['Art', g.docType], ['Nummer', g.docNumber], ['Ausstellungsdatum', fmtDate(g.docIssueDate)], ['Ausstellende Behörde', g.docAuthority]])}
    <h2>Mitreisende (Familienverbund)</h2>
    <table class="grid"><tr><th>Name</th><th>Geburtsdatum</th></tr>
      ${(g.companions || []).map((c) => `<tr><td>${escHtml(c.name)}</td><td>${fmtDate(c.birthDate)}</td></tr>`).join('') || '<tr><td colspan="2">–</td></tr>'}
    </table>
    <div class="sig"><div>Datum</div><div>Unterschrift Gast – die Angaben sind richtig</div></div>
  `);
});

on('print-receipt', (el) => {
  const g = findGuest(el.dataset.id);
  const calc = Pricing.calculate({ ...g, zone: g.stellplatzZone, prices: state.prices });
  const manual = g.price !== null && g.price !== undefined && Number(g.price) !== calc.total;
  const nr = `${(g.arrival || '').replace(/-/g, '')}-${String(g.id).slice(0, 6).toUpperCase()}`;
  printDoc(`Beleg ${nr}`, `
    <h1>Beleg</h1><p class="sub">${header()}</p>
    <table class="kv">
      <tr><td>Beleg-Nr.</td><td>${nr}</td></tr><tr><td>Datum</td><td>${new Date().toLocaleDateString('de-AT')}</td></tr>
      <tr><td>Gast</td><td>${escHtml(g.name)}${g.street ? `<br>${escHtml(g.street)}, ${escHtml([g.zip, g.city].filter(Boolean).join(' '))}` : ''}</td></tr>
      <tr><td>Aufenthalt</td><td>${fmtDate(g.arrival)} – ${fmtDate(g.departure)} · ${escHtml(pitchLabel(g))}</td></tr>
    </table>
    <table class="grid"><tr><th>Leistung</th><th class="num">Betrag</th></tr>
      ${calc.lines.map((l) => `<tr><td>${escHtml(l.label)}</td><td class="num">${eur(l.amount)}</td></tr>`).join('')}
      ${manual ? `<tr><td>Anpassung (vereinbarter Preis)</td><td class="num">${eur(guestPrice(g) - calc.total)}</td></tr>` : ''}
      <tr class="sum"><td>Gesamt</td><td class="num">${eur(guestPrice(g))}</td></tr>
    </table>
    <p>${g.paid ? `Betrag dankend erhalten${g.paymentMethod ? ` (${escHtml(g.paymentMethod)})` : ''}${g.paidAt ? ` am ${new Date(g.paidAt).toLocaleDateString('de-AT')}` : ''}.` : '<b>Offen.</b>'}</p>
    <p class="foot">${escHtml(state.settings.receiptFooter || '')}</p>
  `);
});

// ─── Formular: Gast anlegen / einchecken / bearbeiten / reservieren ──────────

const form = () => document.getElementById('modal-guest-form');
let formMode = 'new';

const fillNumberSelect = (zone, selected) => {
  document.getElementById('mg-number').innerHTML = `<option value="">–</option>${pitchOptions(zone, selected)}`;
};

const extraOptions = () => (state.prices || []).filter(Pricing.isBookingOption);
const renderExtras = (extras = {}) => {
  document.getElementById('mg-pitch-types').innerHTML = extraOptions().map((raw) => {
    const p = Pricing.normalizePrice(raw);
    return p.when === 'check'
      ? `<label class="qty-row"><span>${escHtml(p.label)}</span><input class="qty-input" type="checkbox" data-key="${escHtml(p.key)}"${extras[p.key] ? ' checked' : ''} /></label>`
      : `<div class="qty-row">
      <label for="mg-x-${escHtml(p.key)}">${escHtml(p.label)}</label>
      <div class="stepper">
        <button type="button" class="step-btn" data-action="step" data-step="-1" aria-label="${escHtml(p.label)} weniger">−</button>
        <input class="input qty-input" type="number" id="mg-x-${escHtml(p.key)}" min="0" max="20" inputmode="numeric" data-key="${escHtml(p.key)}" value="${extras[p.key] || ''}" placeholder="0" />
        <button type="button" class="step-btn" data-action="step" data-step="1" aria-label="${escHtml(p.label)} mehr">+</button>
      </div>
    </div>`;
  }).join('');
};
on('step', (el) => {
  const input = el.parentElement.querySelector('input');
  const next = Math.max(0, Math.min(Number(input.max) || 99, (Number(input.value) || 0) + Number(el.dataset.step)));
  input.value = next || (input.placeholder ? '' : 0);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const selectedExtras = () => {
  const out = {};
  document.querySelectorAll('#mg-pitch-types .qty-input').forEach((el) => {
    const n = el.type === 'checkbox' ? (el.checked ? 1 : 0) : Math.max(0, Math.min(20, Math.floor(Number(el.value) || 0)));
    if (n) out[el.dataset.key] = n;
  });
  return out;
};
const extrasOf = (src) => (src.extras && Object.keys(src.extras).length
  ? src.extras
  : Pricing.resolveExtras({ pitchTypes: src.pitchTypes, electricity: src.electricity, prices: state.prices }));

const addCompanionRow = (c = {}) => {
  const row = document.createElement('div');
  row.className = 'companion-row';
  row.innerHTML = `
    <input class="input companion-name" type="text" placeholder="Name" aria-label="Name" value="${escHtml(c.name || '')}" />
    <input class="input companion-birth" type="date" aria-label="Geburtsdatum" title="Geburtsdatum" value="${escHtml(c.birthDate || '')}" />
    <button type="button" class="btn-icon" data-action="companion-remove" aria-label="Person entfernen">✕</button>`;
  document.getElementById('mg-companions').appendChild(row);
  return row;
};
on('companion-add', () => addCompanionRow().querySelector('input').focus());
on('companion-remove', (el) => el.closest('.companion-row').remove());
const selectedCompanions = () => [...document.querySelectorAll('#mg-companions .companion-row')].map((row) => ({
  name: row.querySelector('.companion-name').value.trim(),
  birthDate: row.querySelector('.companion-birth').value,
})).filter((c) => c.name);

// „6020 Innsbruck“ aus der Website-Anfrage auf PLZ und Ort aufteilen
const splitCity = (zip, city) => {
  const m = !zip && String(city || '').match(/^\s*(?:[A-Za-z]{1,3}-)?(\d{4,5})\s+(.+)$/);
  return m ? [m[1], m[2].trim()] : [zip || '', city || ''];
};

// Felder nur zeigen, wenn sie gebraucht werden: Kinderalter, Reisedokument
const updateFormVisibility = () => {
  const f = form();
  document.getElementById('mg-children-age-group').classList.toggle('hidden', !(Number(f.children.value) > 0));
  const origin = (f.nationality.value || f.country.value).trim();
  const hasDoc = [f.docType, f.docNumber, f.docIssueDate, f.docAuthority].some((x) => x.value);
  document.getElementById('mg-doc-group').classList.toggle('hidden', /^(österreich|austria|at|aut)$/i.test(origin) && !hasDoc);
};

// Zum Erkennen ungespeicherter Eingaben beim Schließen
const formSnapshot = () => JSON.stringify([[...new FormData(form()).entries()], selectedExtras(), selectedCompanions()]);
let formStart = '';

const setPaid = (on) => {
  const t = document.getElementById('mg-paid-toggle');
  t.classList.toggle('is-on', on);
  t.setAttribute('aria-pressed', String(on));
  document.getElementById('mg-paid-input').value = String(on);
};

const updateSubmitLabel = () => {
  const btn = document.getElementById('modal-submit');
  const title = document.getElementById('modal-title');
  if (formMode === 'edit') { btn.textContent = 'Speichern'; title.textContent = 'Gast bearbeiten'; return; }
  const future = form().arrival.value > today();
  btn.textContent = future ? 'Reservieren' : 'Einchecken';
  title.textContent = future ? 'Reservierung anlegen' : formMode === 'checkin' ? 'Gast einchecken' : 'Gast anlegen';
};

const updateFormPrice = () => {
  const f = form();
  const calc = Pricing.calculate({
    arrival: f.arrival.value, departure: f.departure.value,
    adults: Number(f.adults.value) || 0, children: Number(f.children.value) || 0, childrenAge: f.childrenAge.value,
    extras: selectedExtras(), zone: f.stellplatz.value, prices: state.prices,
  });
  const box = document.getElementById('mg-price-calc');
  box.innerHTML = calc.nights
    ? `${calc.lines.map((l) => `<div class="price-line"><span>${escHtml(l.label)}</span><span>${eur(l.amount)}</span></div>`).join('')}
       <div class="price-line price-total"><span>Berechnet (${nightsLabel(calc.nights)})</span><span>${eur(calc.total)}</span></div>`
    : '<p class="muted-line">Preis erscheint nach An-/Abreise.</p>';
  document.getElementById('mg-sum').innerHTML = calc.nights
    ? `<span>${nightsLabel(calc.nights)}</span><b>${eur(f.price.value === '' ? calc.total : f.price.value)}</b>` : '';
  updateFormVisibility();
  updateSubmitLabel();
};

const openGuestForm = ({ mode = 'new', guest = null, request = null, zone = '', number = '', arrival = '' } = {}) => {
  formMode = mode;
  const f = form();
  f.reset();
  document.getElementById('modal-status').style.display = 'none';
  document.getElementById('modal-booking-id').value = request?.id || '';
  document.getElementById('modal-guest-id').value = guest?.id || '';
  const src = guest || request || {};
  const z = guest?.stellplatzZone || zoneKey(request?.preferredPitchZone) || zone || state.pitches[0]?.zone || '';
  document.getElementById('mg-zone').innerHTML = zoneOptions(z);
  fillNumberSelect(z, guest?.stellplatznummer || request?.preferredPitchNumber || number);
  f.name.value = src.name || '';
  f.email.value = src.email || '';
  f.phone.value = src.phone || '';
  f.arrival.value = guest?.arrival || (request ? (request.arrival < today() ? today() : request.arrival) : arrival || today());
  f.departure.value = src.departure || '';
  f.adults.value = src.adults ?? 2;
  f.children.value = src.children ?? 0;
  f.childrenAge.value = src.childrenAge || '';
  renderExtras(extrasOf(src));
  // Meldedaten: aus Gast bzw. Adresse aus der Buchungsanfrage
  f.birthDate.value = guest?.birthDate || '';
  f.gender.value = guest?.gender || '';
  f.nationality.value = guest?.nationality || '';
  f.country.value = src.country || '';
  f.street.value = src.street || '';
  [f.zip.value, f.city.value] = splitCity(guest?.zip, src.city);
  f.docType.value = guest?.docType || '';
  f.docNumber.value = guest?.docNumber || '';
  f.docIssueDate.value = guest?.docIssueDate || '';
  f.docAuthority.value = guest?.docAuthority || '';
  document.getElementById('mg-companions').innerHTML = '';
  (guest?.companions || []).forEach(addCompanionRow);
  document.getElementById('mg-melde').open = mode === 'checkin' || (mode === 'edit' && !meldeComplete(guest));
  document.getElementById('mg-melde-hint').textContent = guest && meldeComplete(guest) ? '✓ vollständig' : '';
  f.price.value = guest?.price ?? '';
  f.paymentMethod.value = guest?.paymentMethod || '';
  setPaid(Boolean(guest?.paid));
  f.notes.value = src.notes || '';
  updateFormPrice();
  formStart = formSnapshot();
  document.getElementById('modal-overlay').classList.remove('hidden');
  document.getElementById('modal-panel').scrollTop = 0;
  if (!f.name.value) f.name.focus({ preventScroll: true });
};

on('new-guest', () => openGuestForm({ mode: 'new' }));

const closeModal = () => document.getElementById('modal-overlay').classList.add('hidden');

const leaveModal = async () => {
  if (formSnapshot() !== formStart && !(await askConfirm('Eingaben verwerfen?', 'Deine Eingaben sind noch nicht gespeichert.', 'Verwerfen', 'btn-danger', 'Weiter bearbeiten'))) return;
  closeModal();
};

const isOpen = (id) => !document.getElementById(id).classList.contains('hidden');

const bindModalEvents = () => {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (askClose) askClose(null);
    else if (isOpen('modal-overlay')) leaveModal();
    else if (isOpen('detail-overlay')) closeDetail();
    else if (isOpen('prices-overlay')) actions['prices-close']();
    else if (isOpen('settings-overlay')) closeSettingsModal();
  });
  document.getElementById('modal-close').addEventListener('click', leaveModal);
  document.getElementById('modal-cancel').addEventListener('click', leaveModal);
  document.getElementById('modal-overlay').addEventListener('click', (e) => { if (e.target.id === 'modal-overlay') leaveModal(); });
  document.getElementById('detail-close').addEventListener('click', closeDetail);
  document.getElementById('detail-overlay').addEventListener('click', (e) => { if (e.target.id === 'detail-overlay') closeDetail(); });

  document.getElementById('mg-zone').addEventListener('change', (e) => { fillNumberSelect(e.target.value); updateFormPrice(); });
  ['mg-arrival', 'mg-departure', 'mg-adults', 'mg-children', 'mg-children-age', 'mg-price'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateFormPrice);
  });
  document.getElementById('mg-arrival').addEventListener('change', (e) => {
    const dep = document.getElementById('mg-departure');
    if (e.target.value && (!dep.value || dep.value <= e.target.value)) dep.value = addDays(e.target.value, 1);
    updateFormPrice();
  });
  ['mg-nationality', 'mg-country'].forEach((id) => document.getElementById(id).addEventListener('input', updateFormVisibility));
  document.getElementById('mg-pitch-types').addEventListener('input', updateFormPrice);
  document.getElementById('mg-pitch-types').addEventListener('change', updateFormPrice);
  document.getElementById('mg-paid-toggle').addEventListener('click', () => setPaid(document.getElementById('mg-paid-input').value !== 'true'));

  form().addEventListener('submit', async (e) => {
    e.preventDefault();
    const statusEl = document.getElementById('modal-status');
    const submitBtn = document.getElementById('modal-submit');
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    payload.stellplatznummer = Number(payload.stellplatznummer || 0);
    payload.adults = Number(payload.adults || 0);
    payload.children = Number(payload.children || 0);
    payload.extras = selectedExtras();
    payload.electricity = false; // Strom steckt jetzt in extras (Häkchen-Position)
    payload.pitchTypes = Pricing.describeExtras(payload.extras, state.prices);
    payload.paid = payload.paid === 'true';
    if (!payload.children) payload.childrenAge = '';
    payload.companions = selectedCompanions();
    if (payload.price === '') payload.price = null;

    const guestId = document.getElementById('modal-guest-id').value;
    const reserve = formMode !== 'edit' && payload.arrival > today();
    let url = '/api/app/guests';
    let method = 'POST';
    if (formMode === 'edit') { url = `/api/app/guests/${guestId}`; method = 'PATCH'; delete payload.bookingId; }
    else if (reserve) url = '/api/app/bookings';

    submitBtn.disabled = true;
    statusEl.style.display = 'none';
    try {
      await withConflictOverride((force) => api(url, { method, body: JSON.stringify({ ...payload, force }) }));
      closeModal();
      afterChange(formMode === 'edit' ? 'Gespeichert' : reserve ? 'Reservierung angelegt' : `${payload.name} eingecheckt`);
    } catch (err) {
      statusEl.style.display = 'block';
      statusEl.className = 'form-status error';
      statusEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });
};

// ─── MODAL: EINSTELLUNGEN ─────────────────────────────────────────────────────

let settingsEditor = null;

const initSettingsEditor = () => {
  settingsEditor = SettingsEditor.mount(document.getElementById('settings-editor'), {
    load: () => api('/api/app/settings'),
    save: (changes) => api('/api/app/settings', { method: 'PATCH', body: JSON.stringify(changes) }),
    onSettings: (settings) => { state.settings = settings; },
    changePassword: async (currentPassword, newPassword) => {
      const data = await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
      if (data?.token) setToken(data.token); // alte Sessions sind widerrufen
    },
  });
  settingsEditor.group('Betrieb').prepend(document.getElementById('settings-prices'));
  settingsEditor.group('System').prepend(document.getElementById('settings-demo'));
};

const openSettingsModal = () => {
  settingsEditor.collapse(); // immer mit zugeklappter Übersicht starten
  document.getElementById('settings-overlay').classList.remove('hidden');
  settingsEditor.refresh().catch((err) => showToast(err.message, 'error'));
};

const closeSettingsModal = () => {
  document.getElementById('settings-overlay').classList.add('hidden');
};

const bindSettingsEvents = () => {
  initSettingsEditor();
  document.getElementById('settings-btn').addEventListener('click', openSettingsModal);
  document.getElementById('settings-close').addEventListener('click', closeSettingsModal);
  document.getElementById('settings-overlay').addEventListener('click', (e) => {
    if (e.target === document.getElementById('settings-overlay')) closeSettingsModal();
  });

  document.getElementById('settings-logout-btn').addEventListener('click', async () => {
    if (!(await askConfirm('Abmelden?', '', 'Abmelden'))) return;
    closeSettingsModal();
    logout();
  });

  // Demomodus
  document.getElementById('demo-toggle').addEventListener('click', () =>
    setDemoMode(!state.demoMode, state.demoMode ? 'Demomodus beendet' : 'Demomodus aktiviert'));
  document.getElementById('demo-reset-btn').addEventListener('click', () => setDemoMode(true, 'Testdaten zurückgesetzt'));
  document.getElementById('demo-banner-off').addEventListener('click', () => setDemoMode(false, 'Demomodus beendet'));

};

// ─── INIT ─────────────────────────────────────────────────────────────────────

const showApp = () => {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');
};

const showLogin = () => {
  document.getElementById('app-view').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
};

const startApp = async () => {
  setLoading(true);
  try {
    await loadBootstrap();
    showApp();
    renderActiveTab();
    updateRequestsBadge();
    requestAnimationFrame(updateNavIndicator);
  } finally {
    setLoading(false);
  }
};

const boot = async () => {
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById('login-error');
    const btn = e.target.querySelector('button[type="submit"]');
    errorEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Anmelden…';
    try {
      await login(e.target.email.value, e.target.password.value);
      await startApp();
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Anmelden';
    }
  });

  bindSettingsEvents();
  bindModalEvents();

  document.querySelectorAll('.nav-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

  document.getElementById('refresh-btn').addEventListener('click', async () => {
    const btn = document.getElementById('refresh-btn');
    btn.style.opacity = '0.4';
    btn.style.pointerEvents = 'none';
    try {
      await refreshAll();
      showToast('Aktualisiert', 'success');
    } catch {
      showToast('Aktualisierung fehlgeschlagen', 'error');
    } finally {
      btn.style.opacity = '';
      btn.style.pointerEvents = '';
    }
  });

  requestAnimationFrame(updateNavIndicator);
  window.addEventListener('resize', updateNavIndicator);

  // Daten aktuell halten, wenn die App wieder in den Vordergrund kommt
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getToken() && !document.getElementById('app-view').classList.contains('hidden')) {
      refreshAll().catch(() => {});
    }
  });

  if (getToken()) {
    try {
      if (await checkSession()) await startApp();
      else { clearToken(); showLogin(); }
    } catch {
      clearToken();
      showLogin();
    }
  }
};

// ─── PWA Install Banner ───────────────────────────────────────────────────────

let _installPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  _installPrompt = e;
  document.getElementById('install-banner').classList.remove('hidden');
});

document.getElementById('install-btn').addEventListener('click', async () => {
  if (!_installPrompt) return;
  _installPrompt.prompt();
  const { outcome } = await _installPrompt.userChoice;
  if (outcome === 'accepted') {
    document.getElementById('install-banner').classList.add('hidden');
  }
  _installPrompt = null;
});

document.getElementById('install-dismiss').addEventListener('click', () => {
  document.getElementById('install-banner').classList.add('hidden');
});

window.addEventListener('appinstalled', () => {
  document.getElementById('install-banner').classList.add('hidden');
  _installPrompt = null;
});

// ─── Preise & Regeln (Editor, gemeinsam mit der Website: price-editor.js) ─────
let priceEditor = null;
const closePriceEditor = () => document.getElementById('prices-overlay').classList.add('hidden');
const openPriceEditor = async () => {
  closeSettingsModal();
  const container = document.getElementById('prices-editor');
  const zones = [...new Map((state.pitches || []).map((p) => [p.zone, p.zoneLabel || p.zone]))];
  let data = { prices: state.prices, version: state.pricesVersion };
  try { data = await api('/api/app/prices'); } catch { /* Stand aus dem Bootstrap */ }
  if (!priceEditor) {
    priceEditor = PriceEditor.mount(container, {
      prices: data.prices,
      version: data.version,
      zones,
      save: (prices, version) => api('/api/app/prices', { method: 'PUT', body: JSON.stringify({ prices, version }) }),
      reload: () => api('/api/app/prices'),
      onSaved: (res) => {
        state.prices = res.prices;
        state.pricesVersion = res.version;
        closePriceEditor();
        showToast('Preise gespeichert – gilt jetzt auch auf der Website.', 'success');
        refreshAll().catch(() => {});
      },
      onClose: closePriceEditor,
    });
  } else {
    priceEditor.reset(data.prices, data.version);
  }
  document.getElementById('prices-overlay').classList.remove('hidden');
};
on('prices-open', openPriceEditor);
on('prices-close', async () => {
  if (priceEditor?.isDirty() && !(await askConfirm('Änderungen verwerfen?', 'Die neuen Preise sind noch nicht gespeichert.', 'Verwerfen', 'btn-danger', 'Weiter bearbeiten'))) return;
  closePriceEditor();
});

boot();

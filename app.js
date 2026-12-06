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
  today: null,         // Server-seitiges "heute" (Europe/Vienna)
  requestFilter: 'new',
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
    if (err.status !== 409 || !confirm(`${err.message}\n\nTrotzdem fortfahren?`)) throw err;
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
const parseDeDate = (value) => {
  const v = String(value || '').trim();
  let m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? v : '';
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

const applyBootstrapData = (data) => {
  state.guests = data.guests || [];
  state.requests = data.requests || [];
  state.pitches = data.pitches || [];
  state.today = data.today || todayStr();
  state.settings = data.settings || {};
  state.prices = data.prices || [];
  state.mailConfigured = Boolean(data.mailConfigured);
  state.guestMailDefaults = data.guestMailDefaults || {};
  state.guestMailPlaceholders = data.guestMailPlaceholders || [];
  if (!state.plan.from) state.plan.from = addDays(state.today, -1);
  if (!state.taxMonth) state.taxMonth = addDays(state.today.slice(0, 7) + '-01', -1).slice(0, 7);
};

const loadBootstrap = async () => applyBootstrapData(await api('/api/app/bootstrap'));

const loadPlan = async () => {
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
  if (tab === 'plan' && !state.plan.data) {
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
      <div class="stat-card stat-card-neutral">
        <span class="stat-value stat-value-sm">${eur(openAmount)}</span><span class="stat-label">offen</span>
      </div>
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

const PLAN_COL = 34; // px je Tag

const renderPlanTab = () => {
  const panel = document.getElementById('tab-plan');
  const { from, days, zone, data } = state.plan;
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const zones = [...new Map(state.pitches.map((p) => [p.zone, p.zoneLabel || p.zone]))];
  const rows = (data?.pitches || []).filter((p) => zone === 'all' || p.zone === zone);
  const t = today();

  const freePerDay = dates.map((d) => rows.filter((r) => !r.entries.some((e) => e.from <= d && d < e.to) && (!r.baseStatus || r.baseStatus === 'free')).length);

  const head = dates.map((d) => {
    const day = new Date(`${d}T00:00:00`);
    const we = day.getDay() === 0 || day.getDay() === 6;
    return `<div class="plan-day ${d === t ? 'is-today' : ''} ${we ? 'is-weekend' : ''}">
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
      <div class="plan-label">${escHtml(r.zoneLabel.replace('Seeplatz', 'See').replace('Wiese ', 'W'))} ${r.number}</div>
      <div class="plan-track ${r.baseStatus && r.baseStatus !== 'free' ? 'is-blocked' : ''}" style="width:${days * PLAN_COL}px">
        ${dates.map((d) => `<button class="plan-cell ${d === t ? 'is-today' : ''}" data-action="plan-cell" data-zone="${escHtml(r.zone)}" data-number="${r.number}" data-date="${d}" aria-label="${escHtml(r.zoneLabel)} ${r.number} am ${fmtDate(d)}"></button>`).join('')}
        ${r.entries.map(bar).join('')}
      </div>
    </div>`;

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
      <span><i class="plan-dot plan-guest"></i>Gast</span><span><i class="plan-dot plan-guest is-unpaid"></i>offen</span>
      <span><i class="plan-dot plan-booking"></i>Reserviert</span><span><i class="plan-dot plan-block"></i>Gesperrt</span>
      <span class="muted">Freies Feld antippen = Gast/Reservierung</span>
    </div>
    ${!data ? '<p class="muted-line">Lade Belegung…</p>' : `
    <div class="plan-scroll">
      <div class="plan-grid">
        <div class="plan-row plan-head"><div class="plan-label">Platz</div><div class="plan-days" style="width:${days * PLAN_COL}px">${head}</div></div>
        <div class="plan-row plan-free"><div class="plan-label">frei</div><div class="plan-days" style="width:${days * PLAN_COL}px">${freePerDay.map((n) => `<div class="plan-day"><b>${n}</b></div>`).join('')}</div></div>
        ${rows.map(rowHtml).join('')}
      </div>
    </div>`}
  `;
  panel.querySelector('.plan-date')?.addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.plan.from = e.target.value;
    reloadPlan();
  });
};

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
    ${list.length ? `<div class="stack">${list.map(renderRequestCard).join('')}</div>` : emptyState('Keine Anfragen.')}
  `;
};
on('request-filter', (el) => { state.requestFilter = el.dataset.filter; renderRequestsTab(); });

const STATUS_LABEL = { new: 'Neu', confirmed: 'Bestätigt', cancelled: 'Abgesagt', done: 'Erledigt' };

const mailStatusHtml = (mail) => {
  if (!mail) return '';
  const label = { notify: 'Mail an Campingplatz', guest: 'Bestätigung an Gast' };
  const problems = ['notify', 'guest']
    .filter((key) => mail[key] && mail[key].status && mail[key].status !== 'sent')
    .map((key) => `${label[key]}: ${mail[key].status === 'failed' ? 'fehlgeschlagen' : 'nicht versendet'}`);
  return problems.length ? `<p class="config-warning">📧 ${escHtml(problems.join(' · '))}</p>` : '';
};

const renderRequestCard = (r) => {
  const isContact = r.type === 'contact';
  const created = r.createdAt ? new Date(r.createdAt).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const head = isContact
    ? `<span class="req-kind">✉️ Kontakt</span><span class="req-sub">${escHtml(r.subject || 'Allgemeine Anfrage')}</span>`
    : `<span class="req-sub">${escHtml(r.preferredPitch ? r.preferredPitch.replace(', Stellplatz ', ' ') : 'Kein Wunschplatz')}</span>
       <span class="req-dates">${fmtDate(r.arrival)} – ${fmtDate(r.departure)} · ${nightsLabel(r.nights || 0)}${paxLabel(r) ? ` · ${escHtml(paxLabel(r))}` : ''}</span>`;
  const conflict = r.conflicts?.length ? `<p class="req-conflict">⚠️ Platz belegt: ${escHtml(r.conflicts.join(', '))}</p>` : '';
  const actionsHtml = isContact
    ? `${r.status !== 'done' ? `<button class="btn btn-outline btn-sm" data-action="request-done" data-id="${escHtml(r.id)}">Erledigt</button>` : ''}
       <button class="btn btn-primary btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="reply">Antworten</button>`
    : r.status === 'new'
      ? `<button class="btn btn-outline btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="cancel">Absagen</button>
         <button class="btn btn-outline btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="reply">Antworten</button>
         <button class="btn btn-primary btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="confirm">Bestätigen</button>`
      : r.status === 'confirmed'
        ? `<button class="btn btn-outline btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="cancel">Stornieren</button>
           <button class="btn btn-outline btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="reply">Antworten</button>
           ${r.arrival <= today() ? `<button class="btn btn-primary btn-sm" data-action="checkin-request" data-id="${escHtml(r.id)}">Einchecken</button>` : ''}`
        : `<button class="btn btn-outline btn-sm" data-action="request-reply" data-id="${escHtml(r.id)}" data-mode="reply">Antworten</button>`;

  return `
    <article class="req-card req-card-${escHtml(r.status)}" id="req-${escHtml(r.id)}">
      <div class="req-card-top">
        <div class="req-card-info">
          <span class="req-name">${escHtml(r.name)}</span>
          ${head}
        </div>
        <div class="req-side">
          <span class="badge badge-${escHtml(r.status === 'done' ? 'paid' : r.status)}">${escHtml(STATUS_LABEL[r.status] || r.status)}</span>
          ${!isContact && r.calculatedTotal ? `<span class="req-price">${eur(r.calculatedTotal)}</span>` : ''}
        </div>
      </div>
      ${conflict}
      <div class="req-meta">
        ${r.email ? `<a href="mailto:${escHtml(r.email)}">${escHtml(r.email)}</a>` : ''}
        ${r.phone ? `<a href="tel:${escHtml(r.phone.replace(/\s/g, ''))}">${escHtml(r.phone)}</a>` : ''}
        ${r.pitchTypes?.length ? `<span>${escHtml(r.pitchTypes.join(', '))}</span>` : ''}
        ${r.city || r.country ? `<span>${escHtml([r.city, r.country].filter(Boolean).join(', '))}</span>` : ''}
        ${r.source === 'app' ? '<span>in App angelegt</span>' : created ? `<span>eingegangen ${escHtml(created)}</span>` : ''}
      </div>
      ${r.message ? `<p class="req-message">${escHtml(r.message)}</p>` : ''}
      ${r.notes ? `<p class="req-message">📝 ${escHtml(r.notes)}</p>` : ''}
      ${mailStatusHtml(r.mail)}
      <div class="req-actions">
        <button class="btn btn-ghost btn-sm req-delete" data-action="request-delete" data-id="${escHtml(r.id)}">Löschen</button>
        ${actionsHtml}
      </div>
      <div class="req-reply hidden"></div>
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
  if (!confirm('Anfrage endgültig löschen? Das kann nicht rückgängig gemacht werden.')) return;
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
  const rows = [
    ['Stellplatz', pitchLabel(g)],
    ['Zeitraum', `${fmtDate(g.arrival)} – ${fmtDate(g.departure)} (${nightsLabel(calc.nights)})`],
    ['Personen', `${paxLabel(g)}${g.childrenAge ? ` (Alter ${g.childrenAge})` : ''}`],
    ['Fahrzeug', g.pitchTypes],
    ['E-Mail', g.email],
    ['Telefon', g.phone],
    ['Adresse', [g.street, [g.zip, g.city].filter(Boolean).join(' '), g.country].filter(Boolean).join(', ')],
    ['Eingecheckt', g.checkedInAt],
    ['Ausgecheckt', g.checkedOutAt ? new Date(g.checkedOutAt).toLocaleString('de-AT') : ''],
    ['Notiz', g.notes],
  ].filter(([, v]) => v);
  document.getElementById('detail-body').innerHTML = `
    <dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${escHtml(v)}</dd>`).join('')}</dl>
    ${!meldeComplete(g) ? '<p class="config-warning">Gästeblatt unvollständig (Geburtsdatum, Staatsangehörigkeit, Adresse).</p>' : ''}
    <div class="price-box">
      ${calc.lines.map((l) => `<div class="price-line"><span>${escHtml(l.label)}</span><span>${eur(l.amount)}</span></div>`).join('')}
      ${manualDiffers ? `<div class="price-line"><span>Berechnet</span><span>${eur(calc.total)}</span></div>` : ''}
      <div class="price-line price-total"><span>${manual ? 'Vereinbarter Preis' : 'Gesamt'}</span><span>${eur(guestPrice(g))}</span></div>
      ${g.paid ? `<div class="price-line"><span>Bezahlt${g.paymentMethod ? ` (${escHtml(g.paymentMethod)})` : ''}</span><span>${eur(g.paidAmount ?? guestPrice(g))}</span></div>` : ''}
      <div class="price-line"><span>${balance < 0 ? 'Guthaben Gast' : 'Offen'}</span><span>${balance === 0 ? '–' : `<b class="text-red">${eur(Math.abs(balance))}</b>`}</span></div>
    </div>
    ${manualDiffers ? `<p class="config-warning">Manueller Preis ${eur(guestPrice(g))} weicht vom berechneten Preis ${eur(calc.total)} ab (z. B. nach Verlängerung). Unter „Bearbeiten“ Preis leeren, um den berechneten zu nehmen.</p>` : ''}
    <div class="btn-grid">
      <button class="btn btn-outline" data-action="edit-guest" data-id="${escHtml(g.id)}">Bearbeiten</button>
      ${balance > 0 ? `<button class="btn btn-outline" data-action="mark-paid" data-id="${escHtml(g.id)}">${g.paid ? `Rest ${eur(balance)} bezahlt` : 'Bezahlt'}</button>` : `<button class="btn btn-outline" data-action="mark-unpaid" data-id="${escHtml(g.id)}">Als offen markieren</button>`}
      <button class="btn btn-outline" data-action="print-melde" data-id="${escHtml(g.id)}">🖨 Gästeblatt</button>
      <button class="btn btn-outline" data-action="print-receipt" data-id="${escHtml(g.id)}">🖨 Beleg</button>
      ${!checkedOut ? `<button class="btn btn-primary btn-span" data-action="checkout" data-id="${escHtml(g.id)}">Auschecken</button>` : ''}
    </div>
    <button class="btn btn-ghost btn-sm req-delete" style="margin-top:0.75rem" data-action="guest-delete" data-id="${escHtml(g.id)}">Gast endgültig löschen (Fehleingabe)</button>
  `;
  document.getElementById('detail-overlay').classList.remove('hidden');
};

on('open-guest', (el) => {
  const g = findGuest(el.dataset.id);
  if (g) openGuestDetail(g);
  else if (el.dataset.history) { loadHistory().then(() => { const h = findGuest(el.dataset.id); if (h) openGuestDetail(h); }); }
});

const patchGuest = async (id, body) => api(`/api/app/guests/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

on('mark-paid', async (el) => {
  const g = findGuest(el.dataset.id);
  const method = prompt(`${g.name}: ${eur(guestBalance(g))} bezahlt.\nZahlart (Bar / Karte / Überweisung):`, g.paymentMethod || 'Bar');
  if (method === null) return;
  try {
    await patchGuest(g.id, { paid: true, paidAmount: guestPrice(g), paymentMethod: method.trim() });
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
  const early = projected.departure !== g.departure ? `\nFrühere Abreise: berechnet bis ${fmtDate(projected.departure)} (${eur(guestPrice(projected))}).` : '';
  const warn = bal > 0 ? `\n\nAchtung: ${eur(bal)} noch offen!` : bal < 0 ? `\n\nGuthaben: ${eur(-bal)} an den Gast zurück.` : '';
  if (!confirm(`${g.name} auschecken?${early}${warn}`)) return;
  try {
    const res = await api(`/api/app/guests/${g.id}/checkout`, { method: 'POST' });
    closeDetail();
    afterChange(res.balance > 0 ? `${g.name} ausgecheckt – ${eur(res.balance)} offen` : res.balance < 0 ? `${g.name} ausgecheckt – ${eur(-res.balance)} Guthaben` : `${g.name} ausgecheckt`);
  } catch (err) { showToast(err.message, 'error'); }
});

on('guest-delete', async (el) => {
  const g = findGuest(el.dataset.id);
  if (!confirm(`${g.name} endgültig löschen?\n\nNur für Fehleingaben – abgereiste Gäste bitte auschecken (bleiben im Gästeverzeichnis).`)) return;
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
      : `<label class="qty-row">
      <span>${escHtml(p.label)}</span>
      <input class="input qty-input" type="number" min="0" max="20" inputmode="numeric" data-key="${escHtml(p.key)}" value="${extras[p.key] || ''}" placeholder="0" />
    </label>`;
  }).join('');
};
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

const companionsToText = (list) => (list || []).map((c) => `${c.name}${c.birthDate ? `; ${fmtDate(c.birthDate)}` : ''}`).join('\n');
const textToCompanions = (text) => String(text || '').split('\n').map((line) => {
  const [name, birth] = line.split(/[;,]/).map((s) => s.trim());
  return { name, birthDate: parseDeDate(birth) };
}).filter((c) => c.name);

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
  f.zip.value = guest?.zip || '';
  f.city.value = src.city || '';
  f.docType.value = guest?.docType || '';
  f.docNumber.value = guest?.docNumber || '';
  f.docIssueDate.value = guest?.docIssueDate || '';
  f.docAuthority.value = guest?.docAuthority || '';
  document.getElementById('mg-companions').value = companionsToText(guest?.companions);
  document.getElementById('mg-melde').open = mode === 'checkin' || (mode === 'edit' && !meldeComplete(guest));
  document.getElementById('mg-melde-hint').textContent = guest && meldeComplete(guest) ? '✓' : '';
  f.price.value = guest?.price ?? '';
  f.paymentMethod.value = guest?.paymentMethod || '';
  setPaid(Boolean(guest?.paid));
  f.notes.value = src.notes || '';
  updateFormPrice();
  document.getElementById('modal-overlay').classList.remove('hidden');
  f.name.focus();
};

on('new-guest', () => openGuestForm({ mode: 'new' }));

const closeModal = () => document.getElementById('modal-overlay').classList.add('hidden');

const bindModalEvents = () => {
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('modal-overlay').addEventListener('click', (e) => { if (e.target.id === 'modal-overlay') closeModal(); });
  document.getElementById('detail-close').addEventListener('click', closeDetail);
  document.getElementById('detail-overlay').addEventListener('click', (e) => { if (e.target.id === 'detail-overlay') closeDetail(); });

  document.getElementById('mg-zone').addEventListener('change', (e) => { fillNumberSelect(e.target.value); updateFormPrice(); });
  ['mg-arrival', 'mg-departure', 'mg-adults', 'mg-children', 'mg-children-age'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateFormPrice);
  });
  document.getElementById('mg-arrival').addEventListener('change', (e) => {
    const dep = document.getElementById('mg-departure');
    if (e.target.value && (!dep.value || dep.value <= e.target.value)) dep.value = addDays(e.target.value, 1);
    updateFormPrice();
  });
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
    payload.companions = textToCompanions(document.getElementById('mg-companions').value);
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

const GUEST_MAIL_INPUTS = {
  guestMailSubjectDe: 'set-guest-subject-de',
  guestMailTextDe: 'set-guest-text-de',
  guestMailSubjectEn: 'set-guest-subject-en',
  guestMailTextEn: 'set-guest-text-en',
};

const fillGuestMailInputs = (values = {}) => {
  Object.entries(GUEST_MAIL_INPUTS).forEach(([key, id]) => {
    document.getElementById(id).value = values[key] || '';
  });
  document.getElementById('guest-mail-placeholders').textContent = (state.guestMailPlaceholders || []).join(', ');
};

const openSettingsModal = async () => {
  // Sofort mit gecachten Werten öffnen
  const s = state.settings || {};
  document.getElementById('set-sender-name').value = s.senderName || '';
  document.getElementById('set-cc').value           = s.cc || '';
  document.getElementById('set-receipt-header').value = s.receiptHeader || '';
  document.getElementById('set-receipt-footer').value = s.receiptFooter || '';
  fillGuestMailInputs(s);
  document.getElementById('settings-status').style.display = 'none';
  document.getElementById('pw-status').style.display = 'none';
  document.getElementById('pw-form').reset();
  document.getElementById('pw-current').classList.remove('input-error');
  const pwErr = document.getElementById('pw-current-error');
  if (pwErr) pwErr.style.display = 'none';
  document.getElementById('settings-overlay').classList.remove('hidden');

  // Aktuelle Einstellungen im Hintergrund nachladen
  try {
    const data = await api('/api/app/bootstrap');
    if (data.settings) {
      state.settings = data.settings;
      // Nur aktualisieren wenn Modal noch offen ist
      if (!document.getElementById('settings-overlay').classList.contains('hidden')) {
        document.getElementById('set-sender-name').value = data.settings.senderName || '';
        document.getElementById('set-cc').value           = data.settings.cc || '';
      }
    }
  } catch { /* gecachte Werte bleiben */ }
};

const closeSettingsModal = () => {
  document.getElementById('settings-overlay').classList.add('hidden');
};

const bindSettingsEvents = () => {
  document.getElementById('settings-btn').addEventListener('click', openSettingsModal);
  document.getElementById('settings-close').addEventListener('click', closeSettingsModal);
  document.getElementById('settings-overlay').addEventListener('click', (e) => {
    if (e.target === document.getElementById('settings-overlay')) closeSettingsModal();
  });

  document.getElementById('settings-logout-btn').addEventListener('click', () => {
    closeSettingsModal();
    if (confirm('Wirklich abmelden?')) logout();
  });

  // Bestätigungsmail: Standardtext einsetzen
  document.getElementById('guest-mail-reset').addEventListener('click', () => {
    fillGuestMailInputs(state.guestMailDefaults || {});
    showToast('Standardtext eingesetzt – zum Übernehmen speichern', 'success');
  });

  // Einstellungen speichern
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    const statusEl = document.getElementById('settings-status');
    btn.disabled = true;
    statusEl.style.display = 'none';
    try {
      const data = await api('/api/app/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          senderName: document.getElementById('set-sender-name').value.trim(),
          cc:         document.getElementById('set-cc').value.trim(),
          receiptHeader: document.getElementById('set-receipt-header').value.trim(),
          receiptFooter: document.getElementById('set-receipt-footer').value.trim(),
          ...Object.fromEntries(Object.entries(GUEST_MAIL_INPUTS).map(([key, id]) => [key, document.getElementById(id).value.trim()])),
        }),
      });
      state.settings = data.settings;
      statusEl.style.display = 'block';
      statusEl.className = 'form-status success';
      statusEl.textContent = '✓ Einstellungen gespeichert';
      showToast('Einstellungen gespeichert', 'success');
    } catch (err) {
      statusEl.style.display = 'block';
      statusEl.className = 'form-status error';
      statusEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Passwort ändern
  document.getElementById('pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]');
    const statusEl = document.getElementById('pw-status');
    const newPw = document.getElementById('pw-new').value;
    const confirmPw = document.getElementById('pw-confirm').value;
    statusEl.style.display = 'none';

    if (newPw !== confirmPw) {
      statusEl.style.display = 'block';
      statusEl.className = 'form-status error';
      statusEl.textContent = 'Passwörter stimmen nicht überein.';
      return;
    }

    const pwCurrentEl = document.getElementById('pw-current');
    pwCurrentEl.classList.remove('input-error');
    btn.disabled = true;
    try {
      const pwData = await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: pwCurrentEl.value,
          newPassword: newPw,
        }),
      });
      if (pwData?.token) setToken(pwData.token); // alte Sessions sind widerrufen
      e.target.reset();
      pwCurrentEl.classList.remove('input-error');
      const pwErrEl = document.getElementById('pw-current-error');
      if (pwErrEl) pwErrEl.style.display = 'none';
      statusEl.style.display = 'block';
      statusEl.className = 'form-status success';
      statusEl.textContent = '✓ Passwort erfolgreich geändert';
      showToast('Passwort geändert', 'success');
    } catch (err) {
      // Aktuelles-Passwort-Feld immer rot markieren (Validierung vorher fängt andere Fehler ab)
      pwCurrentEl.classList.add('input-error');
      pwCurrentEl.focus();
      // Fehlermeldung direkt unter dem Feld anzeigen
      const pwCurrentError = document.getElementById('pw-current-error');
      if (pwCurrentError) {
        pwCurrentError.textContent = err.message;
        pwCurrentError.style.display = 'block';
      }
      statusEl.style.display = 'block';
      statusEl.className = 'form-status error';
      statusEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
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

// ─── Preise & Regeln (Editor) ─────────────────────────────────────────────────
// Entwurf: Kopie der Preise, wird erst mit „Speichern“ übernommen.
const priceDraft = { list: [], open: null, example: { arrival: '', departure: '', adults: 2, childrenAge: '', zone: 'wiese1', extras: {} } };

const zoneChoices = () => {
  const map = new Map(Object.entries(Pricing.ZONES));
  (state.pitches || []).forEach((p) => { if (p.zone && !map.has(p.zone)) map.set(p.zone, p.zoneLabel || p.zone); });
  return [...map];
};

const pf = (i, field, value) => `data-pi="${i}" data-pf="${field}"${value !== undefined ? ` value="${escHtml(value)}"` : ''}`;
const sel = (i, field, options, current) => `<select class="input" ${pf(i, field)}>${Object.entries(options)
  .map(([v, l]) => `<option value="${escHtml(v)}"${v === current ? ' selected' : ''}>${escHtml(l)}</option>`).join('')}</select>`;

const priceRowBody = (p, i) => {
  const options = priceDraft.list.filter((o, j) => j !== i && o.when === 'qty');
  return `
    <div class="pe-body">
      <div class="pe-grid">
        <label class="form-group pe-wide"><span>Bezeichnung</span><input class="input" type="text" ${pf(i, 'label', p.label)} /></label>
        <label class="form-group"><span>Betrag €</span><input class="input" type="number" step="0.01" min="0" inputmode="decimal" ${pf(i, 'amount', p.amount)} /></label>
        <label class="form-group pe-wide"><span>Englisch (Website, optional)</span><input class="input" type="text" ${pf(i, 'labelEn', p.labelEn)} /></label>
        <label class="form-group"><span>Abrechnung</span>${sel(i, 'charge', Pricing.CHARGES, p.charge)}</label>
        <label class="form-group"><span>Wann</span>${sel(i, 'when', Pricing.WHEN, p.when)}</label>
        <label class="form-group"><span>Gruppe</span>${sel(i, 'group', Pricing.GROUPS, p.group)}</label>
        ${p.charge === 'childNight' ? `
        <label class="form-group"><span>Frei unter (Jahre)</span><input class="input" type="number" min="0" max="30" ${pf(i, 'ageFrom', p.ageFrom)} /></label>
        <label class="form-group"><span>Kinderpreis bis (Jahre)</span><input class="input" type="number" min="0" max="30" ${pf(i, 'ageTo', p.ageTo)} /></label>` : ''}
        <label class="form-group"><span>Nur ab Nächten</span><input class="input" type="number" min="0" placeholder="–" ${pf(i, 'minNights', p.minNights ?? '')} /></label>
        <label class="form-group"><span>Nur bis Nächte</span><input class="input" type="number" min="0" placeholder="–" ${pf(i, 'maxNights', p.maxNights ?? '')} /></label>
        <label class="form-group"><span>Zeitraum von (TT.MM.)</span><input class="input" type="text" placeholder="z. B. 01.07." ${pf(i, 'seasonFrom', Pricing.seasonToDisplay(p.seasonFrom))} /></label>
        <label class="form-group"><span>Zeitraum bis (TT.MM.)</span><input class="input" type="text" placeholder="z. B. 31.08." ${pf(i, 'seasonTo', Pricing.seasonToDisplay(p.seasonTo))} /></label>
        ${p.when === 'qty' ? `<label class="form-group pe-wide"><span>Inklusive je Stück</span>${sel(i, 'includes', { '': '– nichts –', ...Object.fromEntries(options.map((o) => [o.key, o.label])) }, p.includes)}</label>` : ''}
      </div>
      <div class="pe-zones"><span>Nur auf:</span>${zoneChoices().map(([z, l]) => `
        <label class="check-row"><input type="checkbox" data-pi="${i}" data-pf="zone" value="${escHtml(z)}"${p.zones.includes(z) ? ' checked' : ''} /> ${escHtml(l)}</label>`).join('')}
        <small>(nichts angehakt = überall)</small></div>
      <div class="pe-flags">
        <label class="check-row"><input type="checkbox" ${pf(i, 'touristTax')}${p.touristTax ? ' checked' : ''} /> ist Ortstaxe (Bericht)</label>
        <label class="check-row"><input type="checkbox" ${pf(i, 'active')}${p.active ? ' checked' : ''} /> aktiv (anzeigen &amp; berechnen)</label>
      </div>
      <div class="pe-tools">
        <button type="button" class="btn btn-outline btn-sm" data-action="price-move" data-i="${i}" data-dir="-1" aria-label="nach oben">↑</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="price-move" data-i="${i}" data-dir="1" aria-label="nach unten">↓</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="price-copy" data-i="${i}">Kopieren</button>
        <button type="button" class="btn btn-danger btn-sm" data-action="price-delete" data-i="${i}">Löschen</button>
      </div>
    </div>`;
};

const renderPriceEditor = () => {
  const box = document.getElementById('prices-editor');
  box.innerHTML = Object.entries(Pricing.GROUPS).map(([g, title]) => {
    const rows = priceDraft.list.map((p, i) => [p, i]).filter(([p]) => p.group === g);
    return `
      <section class="pe-group">
        <h3>${escHtml(title)}</h3>
        ${rows.map(([p, i]) => `
          <div class="pe-row${p.active ? '' : ' is-off'}${priceDraft.open === i ? ' is-open' : ''}">
            <button type="button" class="pe-head" data-action="price-toggle" data-i="${i}">
              <span class="pe-name">${escHtml(p.label || 'Neue Position')}</span>
              <span class="pe-amount">${eur(p.amount)}</span>
              <span class="pe-rule">${escHtml(Pricing.describeRule(p))}</span>
            </button>
            ${priceDraft.open === i ? priceRowBody(p, i) : ''}
          </div>`).join('') || '<p class="muted-note">Keine Positionen.</p>'}
        <button type="button" class="btn btn-outline btn-sm pe-add" data-action="price-add" data-group="${g}">+ Position</button>
      </section>`;
  }).join('');
  renderPriceExample();
};

const renderPriceExample = () => {
  const ex = priceDraft.example;
  const opts = priceDraft.list.filter((p) => p.active && (p.when === 'qty' || p.when === 'check'));
  const calc = Pricing.calculate({ ...ex, children: Pricing.parseAges(ex.childrenAge).length, prices: priceDraft.list });
  const box = document.getElementById('prices-example');
  const focused = document.activeElement?.dataset?.ex;
  box.innerHTML = `
    <div class="pe-grid">
      <label class="form-group"><span>Anreise</span><input class="input" type="date" data-ex="arrival" value="${ex.arrival}" /></label>
      <label class="form-group"><span>Abreise</span><input class="input" type="date" data-ex="departure" value="${ex.departure}" /></label>
      <label class="form-group"><span>Erwachsene</span><input class="input" type="number" min="0" data-ex="adults" value="${ex.adults}" /></label>
      <label class="form-group"><span>Alter Kinder</span><input class="input" type="text" placeholder="z. B. 4, 9" data-ex="childrenAge" value="${escHtml(ex.childrenAge)}" /></label>
      <label class="form-group"><span>Zone</span><select class="input" data-ex="zone">${zoneChoices().map(([z, l]) => `<option value="${escHtml(z)}"${z === ex.zone ? ' selected' : ''}>${escHtml(l)}</option>`).join('')}</select></label>
    </div>
    <div class="qty-grid" style="margin-top:0.5rem">${opts.map((p) => p.when === 'check'
      ? `<label class="qty-row"><span>${escHtml(p.label)}</span><input type="checkbox" data-ex-extra="${escHtml(p.key)}"${ex.extras[p.key] ? ' checked' : ''} /></label>`
      : `<label class="qty-row"><span>${escHtml(p.label)}</span><input class="input qty-input" type="number" min="0" max="20" data-ex-extra="${escHtml(p.key)}" value="${ex.extras[p.key] || ''}" placeholder="0" /></label>`).join('')}</div>
    <ul class="pe-lines">${calc.lines.map((l) => `<li><span>${escHtml(l.label)}</span><span>${eur(l.amount)}</span></li>`).join('') || '<li><span>Keine Nächte</span><span></span></li>'}
      <li class="pe-total"><span>Gesamt (${calc.nights} ${calc.nights === 1 ? 'Nacht' : 'Nächte'})</span><span>${eur(calc.total)}</span></li></ul>`;
  if (focused) box.querySelector(`[data-ex="${focused}"]`)?.focus();
};

const openPriceEditor = () => {
  priceDraft.list = Pricing.normalizePrices(state.prices);
  priceDraft.open = null;
  const t = today();
  priceDraft.example = { ...priceDraft.example, arrival: t, departure: addDays(t, 3), extras: {} };
  document.getElementById('prices-status').style.display = 'none';
  closeSettingsModal();
  renderPriceEditor();
  document.getElementById('prices-overlay').classList.remove('hidden');
};
const closePriceEditor = () => document.getElementById('prices-overlay').classList.add('hidden');

on('prices-open', openPriceEditor);
on('prices-close', () => {
  const changed = JSON.stringify(priceDraft.list) !== JSON.stringify(Pricing.normalizePrices(state.prices));
  if (!changed || confirm('Änderungen verwerfen?')) closePriceEditor();
});
on('price-toggle', (el) => { const i = Number(el.dataset.i); priceDraft.open = priceDraft.open === i ? null : i; renderPriceEditor(); });
on('price-add', (el) => {
  const g = el.dataset.group;
  const p = Pricing.normalizePrice({
    key: `p${Date.now().toString(36)}`, label: '', amount: 0, group: g,
    charge: g === 'person' ? 'personNight' : 'unitNight', when: g === 'pitch' ? 'qty' : 'always',
  });
  p.selectionValue = ''; // wird beim Speichern zur Bezeichnung
  priceDraft.list.push(p);
  priceDraft.open = priceDraft.list.length - 1;
  renderPriceEditor();
  document.querySelector(`[data-pi="${priceDraft.open}"][data-pf="label"]`)?.focus();
});
on('price-copy', (el) => {
  const i = Number(el.dataset.i);
  const copy = { ...priceDraft.list[i], key: `p${Date.now().toString(36)}`, label: `${priceDraft.list[i].label} (Kopie)`, selectionValue: '' };
  priceDraft.list.splice(i + 1, 0, copy);
  priceDraft.open = i + 1;
  renderPriceEditor();
});
on('price-delete', (el) => {
  const i = Number(el.dataset.i);
  const p = priceDraft.list[i];
  if (!confirm(`„${p.label || 'Position'}“ löschen? Tipp: „aktiv“ abhaken blendet sie nur aus.`)) return;
  priceDraft.list.splice(i, 1);
  priceDraft.list.forEach((o) => { if (o.includes === p.key) o.includes = ''; });
  priceDraft.open = null;
  renderPriceEditor();
});
on('price-move', (el) => {
  const i = Number(el.dataset.i);
  const dir = Number(el.dataset.dir);
  const g = priceDraft.list[i].group;
  // nächste Position derselben Gruppe suchen
  let j = i + dir;
  while (j >= 0 && j < priceDraft.list.length && priceDraft.list[j].group !== g) j += dir;
  if (j < 0 || j >= priceDraft.list.length) return;
  [priceDraft.list[i], priceDraft.list[j]] = [priceDraft.list[j], priceDraft.list[i]];
  priceDraft.open = j;
  renderPriceEditor();
});
on('prices-save', async (el) => {
  const status = document.getElementById('prices-status');
  const list = priceDraft.list.map((p) => ({ ...p, selectionValue: p.selectionValue || p.label }));
  const { errors } = Pricing.sanitizePrices(list);
  if (errors.length) {
    status.textContent = errors.join(' ');
    status.className = 'form-status error'; status.style.display = '';
    return;
  }
  el.disabled = true;
  try {
    const res = await api('/api/app/prices', { method: 'PUT', body: JSON.stringify({ prices: list }) });
    state.prices = res.prices || list;
    closePriceEditor();
    showToast('Preise gespeichert – gilt jetzt auch auf der Website.', 'success');
    refreshAll().catch(() => {});
  } catch (err) {
    status.textContent = err.message;
    status.className = 'form-status error'; status.style.display = '';
  } finally {
    el.disabled = false;
  }
});

const onPriceField = (e) => {
  const t = e.target;
  if (t.dataset.ex) {
    const ex = priceDraft.example;
    ex[t.dataset.ex] = t.dataset.ex === 'adults' ? Number(t.value || 0) : t.value;
    if (e.type === 'change' || t.tagName === 'INPUT') renderPriceExample();
    return;
  }
  if (t.dataset.exExtra) {
    const n = t.type === 'checkbox' ? (t.checked ? 1 : 0) : Math.max(0, Math.min(20, Math.floor(Number(t.value) || 0)));
    priceDraft.example.extras[t.dataset.exExtra] = n;
    if (e.type === 'change') renderPriceExample();
    else { const v = t.value; renderPriceExample(); const again = document.querySelector(`[data-ex-extra="${t.dataset.exExtra}"]`); if (again) { again.focus(); again.value = v; } }
    return;
  }
  if (t.dataset.pi === undefined) return;
  const p = priceDraft.list[Number(t.dataset.pi)];
  const f = t.dataset.pf;
  if (f === 'zone') {
    p.zones = [...document.querySelectorAll(`[data-pi="${t.dataset.pi}"][data-pf="zone"]:checked`)].map((x) => x.value);
  } else if (f === 'touristTax' || f === 'active') {
    p[f] = t.checked;
  } else if (f === 'amount') {
    p.amount = t.value === '' ? 0 : Number(t.value);
  } else if (['minNights', 'maxNights', 'ageFrom', 'ageTo'].includes(f)) {
    p[f] = t.value === '' ? null : Number(t.value);
  } else if (f === 'seasonFrom' || f === 'seasonTo') {
    p[f] = Pricing.seasonFromDisplay(t.value);
  } else {
    p[f] = t.value;
  }
  if (f === 'charge' && p.charge === 'childNight') { p.ageFrom = p.ageFrom ?? 5; p.ageTo = p.ageTo ?? 14; }
  if (f === 'group' || f === 'charge' || f === 'when') {
    renderPriceEditor(); // Felder ändern sich
    return;
  }
  // nur Kopfzeile + Beispiel aktualisieren (Fokus bleibt im Feld)
  const row = t.closest('.pe-row');
  if (row) {
    row.querySelector('.pe-name').textContent = p.label || 'Neue Position';
    row.querySelector('.pe-amount').textContent = eur(p.amount);
    row.querySelector('.pe-rule').textContent = Pricing.describeRule(p);
    row.classList.toggle('is-off', !p.active);
  }
  renderPriceExample();
};
document.getElementById('prices-overlay').addEventListener('input', onPriceField);
document.getElementById('prices-overlay').addEventListener('change', (e) => {
  if (e.target.type === 'checkbox' || e.target.tagName === 'SELECT') onPriceField(e);
});

boot();

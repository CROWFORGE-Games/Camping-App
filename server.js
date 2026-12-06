'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const express = require('express');
const path = require('path');
const crypto = require('crypto');

const repo = require('./lib/repo');
const authService = require('./lib/auth');
const { projectId, databaseId } = require('./lib/firebase');

// ─── Config ───────────────────────────────────────────────────────────────────

const ROOT_DIR = __dirname;
const PORT = Number(process.env.PORT || 3002);
// Login mit „admin“ statt E-Mail → diese Adresse
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim();

const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM_EMAIL = String(process.env.RESEND_FROM_EMAIL || '').trim();
const RESEND_FROM_NAME = String(process.env.RESEND_FROM_NAME || 'Hiasen Hof').trim();

const parseBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(value).trim().toLowerCase());
};

const DEFAULT_SETTINGS = {
  bookingRecipientEmail: '',
  cc: '',
  bookingPhone: '+43 664 885 305 24',
  senderName: RESEND_FROM_NAME || 'Hiasen Hof',
};

// Nur diese Felder gehen an den Client / dürfen über die App geändert werden.
const PUBLIC_SETTING_KEYS = ['bookingRecipientEmail', 'cc', 'bookingPhone', 'senderName'];

const loadSettings = async () => {
  const stored = await repo.getSettings();
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of PUBLIC_SETTING_KEYS) {
    if (stored[key] !== undefined && stored[key] !== null) settings[key] = String(stored[key]);
  }
  // cc: Standard = Buchungs-Empfänger
  if (stored.cc === undefined && settings.bookingRecipientEmail) settings.cc = settings.bookingRecipientEmail;
  return settings;
};

// ─── Stellplätze ──────────────────────────────────────────────────────────────

const FALLBACK_PITCH_ZONES = [
  { zone: 'wiese1', label: 'Wiese 1', start: 1, end: 12 },
  { zone: 'wiese2', label: 'Wiese 2', start: 1, end: 11 },
  { zone: 'wiese3', label: 'Wiese 3', start: 12, end: 18 },
  { zone: 'see',    label: 'Seeplatz', start: 1, end: 26 },
];

const fallbackPitches = () =>
  FALLBACK_PITCH_ZONES.flatMap(({ zone, label, start, end }) =>
    Array.from({ length: end - start + 1 }, (_, i) => ({
      id: `${zone}-${start + i}`,
      zone,
      zoneLabel: label,
      number: start + i,
    }))
  );

// Stellplätze kommen aus Firestore (von der Website verwaltet), sonst Fallback.
const loadPitches = async () => {
  const stored = (await repo.listPitches()).filter((p) => p.active !== false && p.zone && Number(p.number));
  if (stored.length === 0) return fallbackPitches();
  return stored
    .map((p) => ({
      id: p.id,
      zone: normalizePitchZone(p.zone),
      zoneLabel: p.zoneLabel || zoneLabelForZone(normalizePitchZone(p.zone)),
      number: Number(p.number),
      // Grundstatus aus dem Website-Admin ("reserved"/"occupied" = dauerhaft vergeben)
      baseStatus: ['reserved', 'occupied'].includes(String(p.status || '').toLowerCase()) ? String(p.status).toLowerCase() : 'free',
    }))
    .sort((a, b) => (a.zone === b.zone ? a.number - b.number : a.zone.localeCompare(b.zone, 'de')));
};

// Manuelle Sperren (Collection blocks) – gleiche Semantik wie auf der Website:
// nur "from" → ein Tag, ohne Datum → dauerhaft.
const loadBlocks = async () =>
  (await repo.listBlocks())
    .map((b) => ({
      id: b.id,
      zone: normalizePitchZone(b.zone),
      number: Number(b.number || 0),
      from: normalizeDateOnly(b.from),
      to: normalizeDateOnly(b.to),
      note: String(b.note || b.reason || '').trim(),
      status: String(b.status || '').trim().toLowerCase(),
    }))
    .filter((b) => b.zone && b.number && !['free', 'frei', '0'].includes(b.status));

const blockCovers = (block, dateStr) => {
  const from = block.from || block.to;
  let to = block.to || block.from;
  if (!from && !to) return true;
  if (!to || to <= from) to = addDaysToDateString(from, 1);
  return from <= dateStr && dateStr < to;
};

// ─── Datums-Hilfsfunktionen ───────────────────────────────────────────────────

const todayString = () => {
  // Use Europe/Vienna timezone to avoid UTC off-by-one after midnight Austrian time
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
};

const normalizeDateOnly = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // ISO format YYYY-MM-DD (most common from GAS)
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  // German format DD.MM.YYYY (GAS may export this)
  const deMatch = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
  if (deMatch) return `${deMatch[3]}-${deMatch[2]}-${deMatch[1]}`;
  // Fallback: let JS parse (e.g. "April 17, 2026")
  const date = new Date(raw);
  if (isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const mondayOfWeek = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const addDaysToDateString = (dateStr, days) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + Number(days));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatDateDisplay = (dateStr) => {
  if (!dateStr) return '-';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
};

// ─── Stellplatz-Normalisierung ────────────────────────────────────────────────

const normalizePitchZone = (value) => {
  const n = String(value || '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');
  if (n.startsWith('wiese1')) return 'wiese1';
  if (n.startsWith('wiese2')) return 'wiese2';
  if (n.startsWith('wiese3')) return 'wiese3';
  if (n.startsWith('seeplatz') || n.startsWith('see')) return 'see';
  return n;
};

const zoneLabelForZone = (zone) => {
  const map = { wiese1: 'Wiese 1', wiese2: 'Wiese 2', wiese3: 'Wiese 3', see: 'Seeplatz' };
  return map[String(zone || '').trim()] || String(zone || 'Stellplatz');
};


// ─── Normalisierung ──────────────────────────────────────────────────────────

const normalizeInquiryStatus = (status) => {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'confirmed' || s === 'bestätigt') return 'confirmed';
  if (s === 'cancelled' || s === 'abgelehnt' || s === 'abgesagt') return 'cancelled';
  if (s === 'done' || s === 'erledigt') return 'done';
  return 'new';
};

const normalizeInquiryType = (value) => {
  const n = String(value || '').trim().toLowerCase();
  // Nur explizit als Kontakt markierte Anfragen → 'contact'; alles andere → 'booking'
  if (n === 'contact' || n === 'kontakt') return 'contact';
  return 'booking';
};

const normalizeGuest = (row) => ({
  id: String(row.id || '').trim(),
  checkedInAt: String(row.checkedInAt || '').trim(),
  name: String(row.name || '').trim(),
  email: String(row.email || '').trim(),
  phone: String(row.phone || '').trim(),
  stellplatz: String(row.stellplatz || '').trim(),
  stellplatzZone: normalizePitchZone(row.stellplatzZone || row.stellplatz),
  stellplatznummer: Number(row.stellplatznummer || 0),
  arrival: normalizeDateOnly(row.arrival || ''),
  departure: normalizeDateOnly(row.departure || ''),
  pitchTypes: String(row.pitchTypes || '').trim(),
  adults: Number(row.adults || 0),
  children: Number(row.children || 0),
  childrenAge: String(row.childrenAge || '').trim(),
  paid: parseBool(row.paid),
  notes: String(row.notes || '').trim(),
  bookingId: String(row.bookingId || '').trim(),
});

const normalizeRequest = (row) => ({
  id: String(row.id || '').trim(),
  type: normalizeInquiryType(row.type || row.inquiryType),
  status: normalizeInquiryStatus(row.status),
  createdAt: String(row.createdAt || '').trim(),
  name: String(row.name || '').trim(),
  email: String(row.email || '').trim(),
  phone: String(row.phone || '').trim(),
  street: String(row.street || '').trim(),
  city: String(row.city || '').trim(),
  country: String(row.country || '').trim(),
  arrival: normalizeDateOnly(row.arrival || ''),
  departure: normalizeDateOnly(row.departure || ''),
  preferredPitch: String(row.preferredPitch || '').trim(),
  preferredPitchZone: String(row.preferredPitchZone || '').trim(),
  preferredPitchNumber: Number(row.preferredPitchNumber || 0),
  pitchTypes: Array.isArray(row.pitchTypes)
    ? row.pitchTypes
    : String(row.pitchTypes || '').split(',').map((s) => s.trim()).filter(Boolean),
  adults: Number(row.adults || 0),
  children: Number(row.children || 0),
  childrenAge: String(row.childrenAge || '').trim(),
  estimatedTotal: String(row.estimatedTotal ?? '').trim(),
  message: String(row.message || '').trim(),
});

const loadGuests = async () => (await repo.listGuests()).map(normalizeGuest).filter((g) => g.id && g.name);

const loadBookingRequests = async () =>
  (await repo.listInquiries())
    .map(normalizeRequest)
    .filter((r) => r.id && r.name && r.type !== 'contact')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

// ─── Stellplätze / Woche berechnen ────────────────────────────────────────────

// ─── Stellplätze berechnen ────────────────────────────────────────────────────

// Bestätigte Buchungen, die (noch) keinen eingecheckten Gast haben
const openConfirmedRequests = (requests, guests) => {
  const checkedIn = new Set(guests.map((g) => g.bookingId).filter(Boolean));
  return requests.filter((r) => r.status === 'confirmed' && !checkedIn.has(r.id));
};

const computePitches = (pitches, guests, allRequests, blocks, refDate) => {
  const requests = openConfirmedRequests(allRequests, guests);

  const occupiedMap = new Map();
  for (const g of guests) {
    if (!g.stellplatz || !g.stellplatznummer) continue;
    const arrival = normalizeDateOnly(g.arrival);
    const departure = normalizeDateOnly(g.departure);
    if (!arrival || !departure) continue;
    if (arrival <= refDate && departure > refDate) {
      const key = `${g.stellplatzZone}:${g.stellplatznummer}`;
      occupiedMap.set(key, g);
    }
  }

  // Confirmed requests covering refDate (arrival <= refDate < departure), not yet checked in → reserved
  const reservedMap = new Map();
  for (const r of requests) {
    if (r.status !== 'confirmed' || !r.preferredPitchZone || !r.preferredPitchNumber) continue;
    const arrival = normalizeDateOnly(r.arrival);
    const departure = normalizeDateOnly(r.departure);
    if (!arrival || !departure) continue;
    if (arrival > refDate || departure <= refDate) continue;
    const key = `${normalizePitchZone(r.preferredPitchZone)}:${r.preferredPitchNumber}`;
    if (!reservedMap.has(key)) reservedMap.set(key, r);
  }

  // Future bookings per pitch (arrival > refDate) for "Frei bis"-display
  const futureMap = new Map();
  for (const r of requests) {
    if (r.status !== 'confirmed' || !r.preferredPitchZone || !r.preferredPitchNumber) continue;
    const arrival = normalizeDateOnly(r.arrival);
    if (!arrival || arrival <= refDate) continue;
    const key = `${normalizePitchZone(r.preferredPitchZone)}:${r.preferredPitchNumber}`;
    if (!futureMap.has(key)) futureMap.set(key, []);
    futureMap.get(key).push(r);
  }
  for (const list of futureMap.values()) {
    list.sort((a, b) => normalizeDateOnly(a.arrival).localeCompare(normalizeDateOnly(b.arrival)));
  }

  const blockedMap = new Map();
  for (const b of blocks) {
    if (blockCovers(b, refDate)) blockedMap.set(`${b.zone}:${b.number}`, b);
  }

  return pitches.map(pitch => {
    const key = `${pitch.zone}:${pitch.number}`;
    const futureList = futureMap.get(key) || [];
    const nextBooking = futureList[0] || null;
    if (occupiedMap.has(key)) {
      // Eingecheckt → Belegt
      return { ...pitch, status: 'occupied', currentGuest: occupiedMap.get(key), nextBooking };
    } else if (blockedMap.has(key) || (pitch.baseStatus && pitch.baseStatus !== 'free')) {
      // Gesperrt (Sperre im Zeitraum oder Grundstatus im Website-Admin)
      const block = blockedMap.get(key);
      return { ...pitch, status: 'blocked', currentGuest: null, nextBooking: null, block: block ? { note: block.note, to: block.to } : { note: 'Grundstatus', to: '' } };
    } else if (reservedMap.has(key)) {
      // Buchungszeitraum läuft, noch nicht eingecheckt → Reserviert
      return { ...pitch, status: 'reserved', currentGuest: null, nextBooking: reservedMap.get(key) };
    } else {
      // Anreise in der Zukunft oder keine Buchung → Frei (nextBooking für "Frei bis"-Anzeige)
      return { ...pitch, status: 'free', currentGuest: null, nextBooking };
    }
  });
};

const computeWeekData = (pitchList, guests, allRequests, blocks, fromDate) => {
  const requests = openConfirmedRequests(allRequests, guests);
  const totalPitches = pitchList.length;
  const permanentlyBlocked = pitchList.filter((p) => p.baseStatus && p.baseStatus !== 'free');
  const days = [];
  for (let i = 0; i < 7; i++) {
    const dateStr = addDaysToDateString(fromDate, i);
    const date = new Date(`${dateStr}T00:00:00`);
    const dayName = date.toLocaleDateString('de-AT', { weekday: 'short' });
    const dayDate = date.toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit' });

    const presentGuests = guests.filter(g =>
      g.arrival && g.departure && g.arrival <= dateStr && g.departure > dateStr
    );

    // Confirmed requests covering this day (full period), not already reflected by a checked-in guest
    const occupiedPitchKeys = new Set(presentGuests
      .filter(g => g.stellplatz && g.stellplatznummer)
      .map(g => `${g.stellplatzZone}:${g.stellplatznummer}`)
    );
    const reservedRequests = requests.filter(r => {
      if (r.status !== 'confirmed' || !r.arrival || !r.departure) return false;
      if (r.arrival > dateStr || r.departure <= dateStr) return false;
      // Exclude if pitch already occupied by a checked-in guest
      if (r.preferredPitchZone && r.preferredPitchNumber) {
        const key = `${normalizePitchZone(r.preferredPitchZone)}:${r.preferredPitchNumber}`;
        if (occupiedPitchKeys.has(key)) return false;
      }
      return true;
    });

    const arrivingBookings = requests.filter(r =>
      r.status === 'confirmed' && r.arrival === dateStr
    );

    const blockedKeys = new Set(permanentlyBlocked.map((p) => `${p.zone}:${p.number}`));
    blocks.filter((b) => blockCovers(b, dateStr)).forEach((b) => blockedKeys.add(`${b.zone}:${b.number}`));
    occupiedPitchKeys.forEach((k) => blockedKeys.delete(k));

    days.push({
      date: dateStr,
      dayName,
      dayDate,
      occupied: presentGuests.length,
      reserved: reservedRequests.length,
      blocked: blockedKeys.size,
      free: Math.max(0, totalPitches - presentGuests.length - reservedRequests.length - blockedKeys.size),
      arriving: arrivingBookings.length,
    });
  }
  return days;
};


// Überschneidungen eines neuen Gastes mit Gästen, Buchungen, Sperren, Grundstatus
const overlaps = (aFrom, aTo, bFrom, bTo) => aFrom < (bTo || '9999-12-31') && aTo > bFrom;

const findGuestConflicts = async (guest) => {
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  const key = `${guest.stellplatzZone}:${guest.stellplatznummer}`;
  const sameKey = (zone, number) => `${normalizePitchZone(zone)}:${Number(number)}` === key;
  const conflicts = [];
  const pitch = pitchList.find((p) => sameKey(p.zone, p.number));
  if (pitch && pitch.baseStatus && pitch.baseStatus !== 'free') conflicts.push('dauerhaft gesperrt');
  guests
    .filter((g) => sameKey(g.stellplatzZone, g.stellplatznummer) && g.arrival && overlaps(guest.arrival, guest.departure, g.arrival, g.departure))
    .forEach((g) => conflicts.push(`Gast ${g.name} (${formatDateDisplay(g.arrival)}–${formatDateDisplay(g.departure)})`));
  openConfirmedRequests(requests, guests)
    .filter((r) => r.id !== guest.bookingId && sameKey(r.preferredPitchZone, r.preferredPitchNumber) && r.arrival && r.departure)
    .filter((r) => overlaps(guest.arrival, guest.departure, r.arrival, r.departure))
    .forEach((r) => conflicts.push(`Buchung ${r.name} (${formatDateDisplay(r.arrival)}–${formatDateDisplay(r.departure)})`));
  blocks
    .filter((b) => sameKey(b.zone, b.number))
    .filter((b) => {
      const from = b.from || b.to;
      let to = b.to || b.from;
      if (!from && !to) return true;
      if (!to || to <= from) to = addDaysToDateString(from, 1);
      return overlaps(guest.arrival, guest.departure, from, to);
    })
    .forEach((b) => conflicts.push(`Sperre${b.note ? ` „${b.note}“` : ''}`));
  return conflicts;
};

// ─── E-Mail via Resend ────────────────────────────────────────────────────────

const isResendConfigured = () => Boolean(RESEND_API_KEY && RESEND_FROM_EMAIL);

const sendResendEmail = async ({ to, subject, text }, settings = {}) => {
  if (!isResendConfigured()) throw new Error('E-Mail-Versand ist nicht konfiguriert (RESEND_API_KEY / RESEND_FROM_EMAIL fehlt).');

  const senderName = settings.senderName || RESEND_FROM_NAME || 'Hiasen Hof';
  const ccEmail = String(settings.cc || '').trim();

  const body = {
    from: `${senderName} <${RESEND_FROM_EMAIL}>`,
    to: [String(to || '').trim()],
    subject,
    text,
  };
  if (ccEmail) body.cc = [ccEmail];

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.message || result.error || 'E-Mail-Versand fehlgeschlagen.');
  return true;
};

const buildEmailBody = (request, message) => [
  `Guten Tag ${request.name},`,
  '',
  message,
  '',
  '─────────────────────────────────',
  `Buchungsanfrage vom ${formatDateDisplay(String(request.createdAt || '').slice(0, 10))}`,
  `Anreise: ${formatDateDisplay(request.arrival)}`,
  `Abreise: ${formatDateDisplay(request.departure)}`,
  `Wunschstellplatz: ${request.preferredPitch || '-'}`,
].join('\n');

// ─── Express ──────────────────────────────────────────────────────────────────

const app = express();
app.disable('x-powered-by');
// Cloud Run (K_SERVICE gesetzt) sitzt hinter genau einem Proxy → echte Client-IP fürs Rate-Limit
if (process.env.K_SERVICE || process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));
app.use(express.json({ limit: '100kb' }));

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const bearerToken = (req) => {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7) : '';
};

const requireAuth = asyncRoute(async (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht authentifiziert.' });
  const user = await authService.verifySession(token);
  if (!user) return res.status(401).json({ error: 'Sitzung abgelaufen. Bitte neu anmelden.' });
  req.user = user;
  next();
});

// Health check (Cloud Run) – vor dem SPA-Fallback registrieren
app.get('/health', (_req, res) => res.json({ ok: true }));

// ─── Auth-Routen ──────────────────────────────────────────────────────────────

// Einfaches In-Memory-Rate-Limit für Login (pro IP)
const loginAttempts = new Map();
const loginRateLimit = (req, res, next) => {
  const key = req.ip;
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter((t) => t > now - 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Zu viele Versuche. Bitte kurz warten.' });
  recent.push(now);
  loginAttempts.set(key, recent);
  next();
};

app.post('/api/auth/login', loginRateLimit, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort erforderlich.' });
    const login = String(email).trim();
    const resolvedEmail = !login.includes('@') && login.toLowerCase() === 'admin' && ADMIN_EMAIL ? ADMIN_EMAIL : login;
    const { token, user } = await authService.login(resolvedEmail, password);
    res.json({ token, user });
  } catch (err) {
    if (err instanceof authService.AuthError) return res.status(err.status).json({ error: err.message });
    console.error('Login-Fehler:', err);
    res.status(500).json({ error: 'Interner Fehler.' });
  }
});

app.get('/api/auth/session', asyncRoute(async (req, res) => {
  const user = await authService.verifySession(bearerToken(req));
  res.json({ user: user || null });
}));

// Logout ist clientseitig (Token löschen). Alle Geräte abmelden: Passwort ändern.
app.post('/api/auth/logout', (_req, res) => res.json({ ok: true }));

app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Alle Felder erforderlich.' });
    const { token, user } = await authService.changePassword(req.user, currentPassword, newPassword);
    res.json({ ok: true, token, user });
  } catch (err) {
    if (err instanceof authService.AuthError) return res.status(err.status).json({ error: err.message });
    console.error('Passwort-Fehler:', err);
    res.status(500).json({ error: 'Fehler beim Passwort ändern.' });
  }
});

// ─── App-Routen ───────────────────────────────────────────────────────────────

const NO_SYNC = { syncing: false, lastSync: null, error: null };

app.get('/api/app/bootstrap', requireAuth, asyncRoute(async (_req, res) => {
  const [pitchList, guests, requests, settings, blocks, prices] = await Promise.all([
    loadPitches(), loadGuests(), loadBookingRequests(), loadSettings(), loadBlocks(), repo.listPrices(),
  ]);
  const today = todayString();
  res.json({
    guests,
    requests,
    prices,
    pitches: computePitches(pitchList, guests, requests, blocks, today),
    weekData: computeWeekData(pitchList, guests, requests, blocks, today),
    weekFrom: today,
    today,
    settings,
    resendConfigured: isResendConfigured(),
    sync: NO_SYNC,
  });
}));

// Kompatibilität mit älteren Clients – es gibt keinen Hintergrund-Sync mehr.
app.get('/api/app/sync-status', requireAuth, (_req, res) => res.json(NO_SYNC));

app.get('/api/app/pitches', requireAuth, asyncRoute(async (req, res) => {
  const refDate = normalizeDateOnly(req.query.date) || todayString();
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  res.json({ pitches: computePitches(pitchList, guests, requests, blocks, refDate), sync: NO_SYNC });
}));

app.get('/api/app/week', requireAuth, asyncRoute(async (req, res) => {
  const fromDate = normalizeDateOnly(req.query.from) || todayString();
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  res.json({ weekData: computeWeekData(pitchList, guests, requests, blocks, fromDate), weekFrom: fromDate });
}));

// Gast einchecken (aus Buchung ODER manuell)
app.post('/api/app/guests', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const zone = normalizePitchZone(body.stellplatz);
  const guest = {
    id: crypto.randomUUID(),
    checkedInAt: new Date().toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    createdAt: new Date().toISOString(),
    name: String(body.name || '').trim(),
    email: String(body.email || '').trim(),
    phone: String(body.phone || '').trim(),
    stellplatz: zone ? zoneLabelForZone(zone) : '',
    stellplatzZone: zone,
    stellplatznummer: Number(body.stellplatznummer || 0),
    arrival: normalizeDateOnly(body.arrival) || todayString(),
    departure: normalizeDateOnly(body.departure) || '',
    pitchTypes: String(body.pitchTypes || '').trim(),
    adults: Number(body.adults || 0),
    children: Number(body.children || 0),
    childrenAge: String(body.childrenAge || '').trim(),
    paid: parseBool(body.paid),
    notes: String(body.notes || '').trim(),
    bookingId: String(body.bookingId || '').trim(),
  };

  if (!guest.name) return res.status(400).json({ error: 'Name ist erforderlich.' });
  if (!guest.stellplatz || !guest.stellplatznummer) return res.status(400).json({ error: 'Stellplatz ist erforderlich.' });
  if (!guest.departure) return res.status(400).json({ error: 'Abreise ist erforderlich.' });
  if (guest.departure <= guest.arrival) return res.status(400).json({ error: 'Abreise muss nach der Anreise liegen.' });

  // Doppelbelegung verhindern (mit force=true bewusst übergehbar)
  if (!body.force) {
    const conflicts = await findGuestConflicts(guest);
    if (conflicts.length > 0) {
      return res.status(409).json({ error: `${guest.stellplatz} ${guest.stellplatznummer} ist im Zeitraum bereits vergeben: ${conflicts.join(', ')}.`, conflict: true });
    }
  }

  const zoneLabel = (await loadPitches()).find((p) => p.zone === zone)?.zoneLabel;
  if (zoneLabel) guest.stellplatz = zoneLabel;

  await repo.createGuest(guest);
  // Eingecheckte Buchung ist erledigt → nicht mehr "Ankommend", keine Reservierung mehr
  if (guest.bookingId) await repo.updateInquiry(guest.bookingId, { status: 'done', checkedInAt: guest.createdAt });
  res.status(201).json({ guest: normalizeGuest(guest) });
}));

// Gast aktualisieren (Bezahlt-Status, Bemerkungen)
app.patch('/api/app/guests/:id', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const updates = {};
  if (body.paid !== undefined) updates.paid = parseBool(body.paid);
  if (body.notes !== undefined) updates.notes = String(body.notes).trim();
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'Keine Änderungen.' });
  const ok = await repo.updateGuest(req.params.id, updates);
  if (!ok) return res.status(404).json({ error: 'Gast nicht gefunden.' });
  res.json({ ok: true });
}));

// Gast auschecken
app.delete('/api/app/guests/:id', requireAuth, asyncRoute(async (req, res) => {
  await repo.deleteGuest(req.params.id);
  res.json({ ok: true });
}));

// Anfrage-Status setzen
app.patch('/api/app/requests/:id/status', requireAuth, asyncRoute(async (req, res) => {
  const { status } = req.body || {};
  if (!['new', 'confirmed', 'cancelled', 'done'].includes(status)) return res.status(400).json({ error: 'Ungültiger Status.' });
  const ok = await repo.updateInquiry(req.params.id, { status });
  if (!ok) return res.status(404).json({ error: 'Anfrage nicht gefunden.' });
  res.json({ ok: true });
}));

// Anfrage beantworten (+ optional bestätigen/absagen)
app.post('/api/app/requests/:id/reply', requireAuth, asyncRoute(async (req, res) => {
  const { message, action } = req.body || {};
  if (!String(message || '').trim()) return res.status(400).json({ error: 'Nachricht darf nicht leer sein.' });

  // Empfänger immer aus der Datenbank – nie aus dem Request-Body
  const stored = await repo.getInquiry(req.params.id);
  if (!stored) return res.status(404).json({ error: 'Anfrage nicht gefunden.' });
  const request = normalizeRequest(stored);
  if (!request.email) return res.status(400).json({ error: 'Keine E-Mail-Adresse vorhanden.' });

  // Bestätigen: Doppelbuchung verhindern (mit force=true bewusst übergehbar)
  if (action === 'confirm' && !req.body.force && request.preferredPitchZone && request.preferredPitchNumber && request.arrival && request.departure) {
    const conflicts = await findGuestConflicts({
      stellplatzZone: normalizePitchZone(request.preferredPitchZone),
      stellplatznummer: request.preferredPitchNumber,
      arrival: request.arrival,
      departure: request.departure,
      bookingId: request.id,
    });
    if (conflicts.length > 0) {
      return res.status(409).json({ error: `${request.preferredPitch || 'Stellplatz'} ist im Zeitraum bereits vergeben: ${conflicts.join(', ')}.`, conflict: true });
    }
  }

  const subject = action === 'confirm'
    ? 'Buchungsbestätigung – Hiasen Hof am Thiersee'
    : action === 'cancel'
      ? 'Absage Ihrer Buchungsanfrage – Hiasen Hof am Thiersee'
      : 'Antwort auf Ihre Buchungsanfrage – Hiasen Hof am Thiersee';

  const settings = await loadSettings();
  await sendResendEmail({ to: request.email, subject, text: buildEmailBody(request, String(message).trim()) }, settings);

  const updates = { lastReplyAt: new Date().toISOString() };
  if (action === 'confirm') updates.status = 'confirmed';
  if (action === 'cancel') updates.status = 'cancelled';
  await repo.updateInquiry(req.params.id, updates);

  res.json({ ok: true });
}));

// Anfrage löschen
app.delete('/api/app/requests/:id', requireAuth, asyncRoute(async (req, res) => {
  await repo.deleteInquiry(req.params.id);
  res.json({ ok: true });
}));

// Einstellungen speichern
app.patch('/api/app/settings', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const key of PUBLIC_SETTING_KEYS) {
    if (body[key] !== undefined) updates[key] = String(body[key]).trim();
  }
  if (Object.keys(updates).length > 0) await repo.updateSettings(updates);
  res.json({ ok: true, settings: await loadSettings() });
}));

// Statische Dateien + SPA-Fallback (nur GET auf Nicht-API-Pfade)
// Nur die Frontend-Dateien ausliefern – nie server.js, lib/, node_modules, package.json …
const PUBLIC_FILES = ['app.js', 'styles.css', 'sw.js', 'manifest.json', 'index.html'];
PUBLIC_FILES.forEach((file) => {
  app.get(`/${file}`, (_req, res) => {
    if (file === 'sw.js' || file === 'index.html') res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(ROOT_DIR, file));
  });
});
app.use('/assets', express.static(path.join(ROOT_DIR, 'assets')));
app.all('/api/*', (_req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));
app.get('*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

// Zentrale Fehlerbehandlung
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('Fehler:', err);
  if (res.headersSent) return;
  // E-Mail-Fehler sind für den Benutzer relevant, sonst keine Interna nach außen geben
  const message = /E-Mail|Resend/i.test(String(err.message || '')) ? err.message : 'Interner Fehler.';
  res.status(500).json({ error: message });
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`✓ Camping App läuft auf http://localhost:${PORT}`);
  console.log(`  Firestore: Projekt ${projectId || '(ADC)'} · Datenbank ${databaseId || '(default)'}`);
  if (!isResendConfigured()) console.log('  Hinweis: Resend nicht konfiguriert – E-Mail-Versand deaktiviert.');
});

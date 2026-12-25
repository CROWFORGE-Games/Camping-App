'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const express = require('express');
const path = require('path');
const crypto = require('crypto');

const repo = require('./lib/repo');
const authService = require('./lib/auth');
const { DEMO_EMAIL, buildDemoData } = require('./lib/demo');
const { projectId, databaseId } = require('./lib/firebase');

// ─── Config ───────────────────────────────────────────────────────────────────

const ROOT_DIR = __dirname;
const PORT = Number(process.env.PORT || 3002);
// Login mit „admin“ statt E-Mail → diese Adresse
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim();

const mailer = require('./lib/mailer');
const { GUEST_MAIL_KEYS, GUEST_MAIL_DEFAULTS, GUEST_MAIL_PLACEHOLDERS, guestMailWithDefaults } = require('./lib/guest-mail');
const Pricing = require('./pricing');
const MAIL_FROM_NAME = String(process.env.MAIL_FROM_NAME || 'Hiasen Hof').trim();

const parseBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(value).trim().toLowerCase());
};

const DEFAULT_SETTINGS = {
  bookingRecipientEmail: '',
  cc: '',
  bookingPhone: '+43 664 885 305 24',
  senderName: MAIL_FROM_NAME,
  receiptHeader: 'Hiasen Hof am Thiersee',
  receiptFooter: '',
};

// Nur diese Felder gehen an den Client / dürfen über die App geändert werden.
const PUBLIC_SETTING_KEYS = ['bookingRecipientEmail', 'cc', 'bookingPhone', 'senderName', 'receiptHeader', 'receiptFooter', ...GUEST_MAIL_KEYS];

const loadSettings = async () => {
  const stored = await repo.getSettings();
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of PUBLIC_SETTING_KEYS) {
    if (stored[key] !== undefined && stored[key] !== null) settings[key] = String(stored[key]);
  }
  // cc: Standard = Buchungs-Empfänger
  if (stored.cc === undefined && settings.bookingRecipientEmail) settings.cc = settings.bookingRecipientEmail;
  // Bestätigungsmail an Gäste (versendet die Website): leere Felder = Standardtext
  Object.assign(settings, guestMailWithDefaults(stored));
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
  // ISO format YYYY-MM-DD
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  // German format DD.MM.YYYY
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
  extras: normalizeExtras(row.extras),
  electricity: parseBool(row.electricity),
  paidAmount: row.paidAmount === undefined || row.paidAmount === null || row.paidAmount === '' ? null : Number(row.paidAmount),
  // Status: active (anwesend / eingecheckt) | checkedOut (abgereist, bleibt als Historie)
  status: row.status === 'checkedOut' ? 'checkedOut' : 'active',
  checkedOutAt: String(row.checkedOutAt || '').trim(),
  // Bezahlung
  price: row.price === undefined || row.price === null || row.price === '' ? null : Number(row.price),
  paidAt: String(row.paidAt || '').trim(),
  paymentMethod: String(row.paymentMethod || '').trim(),
  // Gästeblatt (Meldegesetz)
  ...pickMeldedaten(row),
});

// Felder des Gästeblatts (§ 10 MeldeG, Gästeverzeichnis): Name, Geburtsdatum,
// Geschlecht, Staatsangehörigkeit, Herkunftsland, Adresse; bei Ausländern
// zusätzlich Reisedokument. Mitreisende im Familienverbund: Name + Geburtsdatum.
const normalizeExtras = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  Object.entries(value).forEach(([k, n]) => {
    const key = String(k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    const q = Math.max(0, Math.min(20, Math.floor(Number(n) || 0)));
    if (key && q > 0) out[key] = q;
  });
  return out;
};

const MELDE_FIELDS = ['birthDate', 'gender', 'nationality', 'street', 'zip', 'city', 'country', 'docType', 'docNumber', 'docIssueDate', 'docAuthority'];
const normalizeCompanions = (value) => (Array.isArray(value) ? value : [])
  .map((c) => ({ name: String(c?.name || '').trim().slice(0, 120), birthDate: normalizeDateOnly(c?.birthDate) }))
  .filter((c) => c.name)
  .slice(0, 30);
const pickMeldedaten = (row) => {
  const out = {};
  for (const key of MELDE_FIELDS) {
    const raw = String(row[key] ?? '').trim().slice(0, 200);
    out[key] = key.endsWith('Date') ? normalizeDateOnly(raw) : raw;
  }
  out.companions = normalizeCompanions(row.companions);
  return out;
};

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
  extras: normalizeExtras(row.extras),
  electricity: parseBool(row.electricity),
  estimatedTotal: String(row.estimatedTotal ?? '').trim(),
  subject: String(row.subject || '').trim(),
  message: String(row.message || '').trim(),
  source: String(row.source || '').trim(),
  notes: String(row.notes || '').trim(),
  mail: normalizeMailStatus(row.mail),
  lastReplyAt: String(row.lastReplyAt || row.repliedAt || '').trim(),
});

const loadAllGuests = async () => (await repo.listGuests()).map(normalizeGuest).filter((g) => g.id && g.name);
// Nur Gäste, die noch nicht ausgecheckt sind – belegen Stellplätze
const loadGuests = async () => (await loadAllGuests()).filter((g) => g.status !== 'checkedOut');

const loadInquiries = async () =>
  (await repo.listInquiries())
    .map(normalizeRequest)
    .filter((r) => r.id && r.name)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const loadBookingRequests = async () => (await loadInquiries()).filter((r) => r.type !== 'contact');

const findPitch = (pitchList, zone, number) =>
  pitchList.find((p) => p.zone === normalizePitchZone(zone) && p.number === Number(number));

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
    .filter((g) => g.id !== guest.id)
    .filter((g) => sameKey(g.stellplatzZone, g.stellplatznummer) && g.arrival && overlaps(guest.arrival, guest.departure, g.arrival, g.departure))
    .forEach((g) => conflicts.push(`Gast ${g.name} (${formatDateDisplay(g.arrival)}–${formatDateDisplay(g.departure)})`));
  openConfirmedRequests(requests, guests)
    .filter((r) => r.id !== guest.bookingId && r.id !== guest.excludeRequestId && sameKey(r.preferredPitchZone, r.preferredPitchNumber) && r.arrival && r.departure)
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

// ─── E-Mail per SMTP (lib/mailer.js) ─────────────────────────────────────────

const sendReplyEmail = async ({ to, subject, text }, settings = {}) => {
  if (!mailer.isMailConfigured()) throw new Error('E-Mail-Versand ist nicht konfiguriert (SMTP_HOST / SMTP_USER / SMTP_PASS fehlt).');
  const demo = repo.inDemo();
  if (demo && !DEMO_EMAIL) throw new Error('DEMO_EMAIL ist am Server nicht gesetzt.');
  // Antworten des Gastes landen im Postfach des Campingplatzes
  return mailer.sendMail({
    // Demomodus: echter Versand zum Testen, aber nur an die Demo-Adresse und ohne CC
    to: demo ? DEMO_EMAIL : to,
    subject,
    text,
    cc: demo ? undefined : settings.cc,
    replyTo: settings.bookingRecipientEmail,
    fromName: settings.senderName,
  });
};

// Versandstatus der Website-Mails (Benachrichtigung / Eingangsbestätigung)
const normalizeMailStatus = (value) => {
  const pick = (entry) => (entry && typeof entry === 'object'
    ? { status: String(entry.status || ''), at: String(entry.at || ''), error: String(entry.error || '') }
    : null);
  return value && typeof value === 'object' ? { notify: pick(value.notify), guest: pick(value.guest) } : null;
};

const buildEmailBody = (request, message) => (request.type === 'contact' ? [
  `Guten Tag ${request.name},`,
  '',
  message,
  '',
  '─────────────────────────────────',
  `Ihre Nachricht vom ${formatDateDisplay(String(request.createdAt || '').slice(0, 10))}:`,
  request.message,
] : [
  `Guten Tag ${request.name},`,
  '',
  message,
  '',
  '─────────────────────────────────',
  `Buchungsanfrage vom ${formatDateDisplay(String(request.createdAt || '').slice(0, 10))}`,
  `Anreise: ${formatDateDisplay(request.arrival)}`,
  `Abreise: ${formatDateDisplay(request.departure)}`,
  `Stellplatz: ${request.preferredPitch || '-'}`,
]).join('\n');

// ─── Express ──────────────────────────────────────────────────────────────────

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const bearerToken = (req) => {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7) : '';
};

const authenticate = asyncRoute(async (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht authentifiziert.' });
  const user = await authService.verifySession(token);
  if (!user) return res.status(401).json({ error: 'Sitzung abgelaufen. Bitte neu anmelden.' });
  req.user = user;
  next();
});

// Demomodus für diesen Request festlegen (siehe lib/repo.js). Hat ein anderes Gerät
// umgeschaltet, zeigt dieser Client noch Daten des alten Modus → Schreiben ablehnen, sonst
// landen echte Check-ins in den Demo-Daten oder umgekehrt. 412, weil 409 „Trotzdem?“ fragt.
const DEMO_WRITES = /^\/api\/app\/(guests|requests|bookings)(\/|$)/;
const demoMode = asyncRoute(async (req, res, next) => {
  const demo = await repo.isDemoEnabled();
  if (req.method !== 'GET' && DEMO_WRITES.test(req.path) && (req.get('X-Demo-Mode') === '1') !== demo) {
    return res.status(412).json({ error: 'Der Demomodus wurde umgeschaltet. Bitte zuerst aktualisieren.' });
  }
  repo.runWithDemo(demo, next);
});

const requireAuth = [authenticate, demoMode];

// Health check (Cloud Run) – vor dem SPA-Fallback registrieren
app.get('/health', (_req, res) => res.json({ ok: true }));

// ─── Auth-Routen ──────────────────────────────────────────────────────────────

app.post('/api/auth/login', async (req, res) => {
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

// ─── Hilfen für Routen ──────────────────────────────────────────────────────

const loadPrices = () => repo.listPrices().catch((error) => { console.error('Preise nicht ladbar', error); return []; });

// Preis einer Buchung/eines Gastes serverseitig berechnen (nie vom Browser übernehmen)
const priceFor = (entry, prices) => Pricing.calculate({
  arrival: entry.arrival,
  departure: entry.departure,
  adults: entry.adults,
  children: entry.children,
  childrenAge: entry.childrenAge,
  pitchTypes: entry.pitchTypes,
  extras: entry.extras,
  electricity: entry.electricity,
  zone: entry.stellplatzZone || normalizePitchZone(entry.preferredPitchZone || entry.preferredPitch),
  prices,
});

// Anfragen für die App anreichern: berechneter Preis + Konflikte bei neuen Buchungsanfragen
const enrichRequests = async (requests, prices) => Promise.all(requests.map(async (r) => {
  if (r.type === 'contact') return r;
  const calc = priceFor(r, prices);
  const extra = { calculatedTotal: calc.total, nights: calc.nights };
  if (r.status === 'new' && r.preferredPitchZone && r.preferredPitchNumber && r.arrival && r.departure) {
    extra.conflicts = await findGuestConflicts({
      stellplatzZone: normalizePitchZone(r.preferredPitchZone),
      stellplatznummer: r.preferredPitchNumber,
      arrival: r.arrival,
      departure: r.departure,
      bookingId: r.id,
    });
  }
  return { ...r, ...extra };
}));

const validDateRange = (arrival, departure) => Boolean(arrival && departure && departure > arrival);

// Gast-Felder aus dem Request-Body übernehmen (für Anlegen und Bearbeiten)
const guestFieldsFromBody = (body, { partial = false } = {}) => {
  const out = {};
  const has = (k) => !partial || body[k] !== undefined;
  const str = (k, max = 200) => { if (has(k)) out[k] = String(body[k] ?? '').trim().slice(0, max); };
  str('name', 120); str('email', 200); if (repo.inDemo() && has('email')) out.email = DEMO_EMAIL;
  str('phone', 60); str('pitchTypes', 300); str('childrenAge', 60);
  str('notes', 2000); str('paymentMethod', 40);
  if (has('adults')) out.adults = Math.max(0, Math.min(50, Number(body.adults || 0)));
  if (has('children')) out.children = Math.max(0, Math.min(50, Number(body.children || 0)));
  if (has('arrival')) out.arrival = normalizeDateOnly(body.arrival);
  if (has('departure')) out.departure = normalizeDateOnly(body.departure);
  if (has('stellplatz')) {
    out.stellplatzZone = normalizePitchZone(body.stellplatz);
    out.stellplatz = out.stellplatzZone ? zoneLabelForZone(out.stellplatzZone) : '';
  }
  if (has('stellplatznummer')) out.stellplatznummer = Number(body.stellplatznummer || 0);
  if (has('paid')) out.paid = parseBool(body.paid);
  if (has('price')) out.price = body.price === '' || body.price === null || body.price === undefined ? null : Math.max(0, Number(body.price) || 0);
  if (has('companions')) out.companions = normalizeCompanions(body.companions);
  if (has('extras')) out.extras = normalizeExtras(body.extras);
  if (has('electricity')) out.electricity = parseBool(body.electricity);
  if (has('paidAmount')) out.paidAmount = body.paidAmount === '' || body.paidAmount === null || body.paidAmount === undefined ? null : Math.max(0, Number(body.paidAmount) || 0);
  for (const key of MELDE_FIELDS) {
    if (has(key)) out[key] = key.endsWith('Date') ? normalizeDateOnly(body[key]) : String(body[key] ?? '').trim().slice(0, 200);
  }
  return out;
};

// Belegung eines Stellplatzes prüfen: existiert er, Daten gültig, Überschneidungen
const checkPlacement = async (guest, { force, allowFuture = true } = {}) => {
  const pitchList = await loadPitches();
  const pitch = findPitch(pitchList, guest.stellplatzZone, guest.stellplatznummer);
  if (!pitch) return { status: 400, error: `${guest.stellplatz || 'Stellplatz'} ${guest.stellplatznummer || ''} gibt es nicht.`.trim() };
  if (!validDateRange(guest.arrival, guest.departure)) return { status: 400, error: 'Abreise muss nach der Anreise liegen.' };
  if (force) return null;
  // Alle Warnungen gesammelt melden – "Trotzdem" übergeht dann bewusst alle
  const warnings = [];
  const conflicts = await findGuestConflicts(guest);
  if (conflicts.length > 0) warnings.push(`${pitch.zoneLabel} ${pitch.number} ist im Zeitraum bereits vergeben: ${conflicts.join(', ')}.`);
  if (!allowFuture && guest.arrival > todayString()) warnings.push(`Die Anreise ist erst am ${formatDateDisplay(guest.arrival)} – Einchecken normalerweise erst am Anreisetag.`);
  return warnings.length ? { status: 409, conflict: true, error: warnings.join(' ') } : null;
};

const sendProblem = (res, problem) => res.status(problem.status).json({ error: problem.error, conflict: Boolean(problem.conflict) });

// Belegungsplan: je Stellplatz die Einträge im Zeitraum [from, to)
const buildOccupancy = (pitchList, guests, requests, blocks, from, to) => {
  const open = openConfirmedRequests(requests, guests);
  const rows = pitchList.map((p) => ({ id: p.id, zone: p.zone, zoneLabel: p.zoneLabel, number: p.number, baseStatus: p.baseStatus, entries: [] }));
  const byKey = new Map(rows.map((r) => [`${r.zone}:${r.number}`, r]));
  const push = (zone, number, entry) => {
    const row = byKey.get(`${normalizePitchZone(zone)}:${Number(number)}`);
    if (!row) return;
    if (!overlaps(from, to, entry.from, entry.to)) return;
    row.entries.push(entry);
  };
  guests.forEach((g) => push(g.stellplatzZone, g.stellplatznummer, {
    type: 'guest', id: g.id, name: g.name, from: g.arrival, to: g.departure, paid: g.paid,
  }));
  open.forEach((r) => push(r.preferredPitchZone, r.preferredPitchNumber, {
    type: 'booking', id: r.id, name: r.name, from: r.arrival, to: r.departure,
  }));
  blocks.forEach((b) => {
    const bFrom = b.from || b.to || '0000-01-01';
    let bTo = b.to || b.from || '9999-12-31';
    if (b.from && (!b.to || b.to <= b.from)) bTo = addDaysToDateString(b.from, 1);
    push(b.zone, b.number, { type: 'block', id: b.id, name: b.note || 'Gesperrt', from: bFrom, to: bTo });
  });
  return rows;
};

// ─── App-Routen ──────────────────────────────────────────────────────────────

app.get('/api/app/bootstrap', requireAuth, asyncRoute(async (_req, res) => {
  const [pitchList, guests, inquiries, settings, blocks, prices] = await Promise.all([
    loadPitches(), loadGuests(), loadInquiries(), loadSettings(), loadBlocks(), loadPrices(),
  ]);
  const requests = inquiries.filter((r) => r.type !== 'contact');
  const today = todayString();
  res.json({
    guests: guests.map((g) => ({ ...g, calculatedPrice: priceFor(g, prices).total })),
    requests: await enrichRequests(inquiries, prices),
    prices,
    pricesVersion: Pricing.versionOf(prices),
    pitches: computePitches(pitchList, guests, requests, blocks, today),
    weekData: computeWeekData(pitchList, guests, requests, blocks, today),
    weekFrom: today,
    today,
    settings,
    mailConfigured: mailer.isMailConfigured(),
    guestMailDefaults: GUEST_MAIL_DEFAULTS,
    guestMailPlaceholders: GUEST_MAIL_PLACEHOLDERS,
    demoMode: repo.inDemo(),
    demoEmail: DEMO_EMAIL,
  });
}));

// Demomodus ein-/ausschalten. Einschalten baut die Beispieldaten immer neu auf (= Zurücksetzen).
app.post('/api/app/demo', requireAuth, asyncRoute(async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Ungültiger Wert.' });
  if (!enabled) {
    await repo.setDemo(null);
    return res.json({ ok: true, demoMode: false });
  }
  if (!DEMO_EMAIL) return res.status(400).json({ error: 'Demomodus nicht eingerichtet: DEMO_EMAIL ist am Server nicht gesetzt.' });
  const [pitchList, blocks] = await Promise.all([loadPitches(), loadBlocks()]);
  const blocked = new Set(blocks.map((b) => `${b.zone}:${b.number}`));
  const free = pitchList.filter((p) => (p.baseStatus || 'free') === 'free' && !blocked.has(`${p.zone}:${p.number}`));
  const today = todayString();
  await repo.setDemo(buildDemoData({
    day: (offset) => addDaysToDateString(today, offset),
    pitches: free.length ? free : pitchList,
  }));
  res.json({ ok: true, demoMode: true });
}));

app.get('/api/app/pitches', requireAuth, asyncRoute(async (req, res) => {
  const refDate = normalizeDateOnly(req.query.date) || todayString();
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  res.json({ pitches: computePitches(pitchList, guests, requests, blocks, refDate) });
}));

app.get('/api/app/week', requireAuth, asyncRoute(async (req, res) => {
  const fromDate = normalizeDateOnly(req.query.from) || todayString();
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  res.json({ weekData: computeWeekData(pitchList, guests, requests, blocks, fromDate), weekFrom: fromDate });
}));

// Belegungsplan (Plätze × Tage)
app.get('/api/app/occupancy', requireAuth, asyncRoute(async (req, res) => {
  const from = normalizeDateOnly(req.query.from) || todayString();
  const days = Math.max(1, Math.min(62, Number(req.query.days) || 14));
  const to = addDaysToDateString(from, days);
  const [pitchList, guests, requests, blocks] = await Promise.all([loadPitches(), loadGuests(), loadBookingRequests(), loadBlocks()]);
  res.json({ from, to, days, pitches: buildOccupancy(pitchList, guests, requests, blocks, from, to) });
}));

// Gast einchecken (aus Buchung ODER manuell)
app.post('/api/app/guests', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const now = new Date();
  const guest = {
    paid: false, price: null, companions: [],
    ...guestFieldsFromBody(body),
    id: crypto.randomUUID(),
    status: 'active',
    checkedInAt: now.toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    createdAt: now.toISOString(),
    bookingId: String(body.bookingId || '').trim(),
  };
  guest.arrival = guest.arrival || todayString();
  const prices = await loadPrices();
  if (Object.keys(guest.extras || {}).length) guest.pitchTypes = Pricing.describeExtras(guest.extras, prices);
  if (guest.paid) {
    guest.paidAt = now.toISOString();
    if (guest.paidAmount === null || guest.paidAmount === undefined) guest.paidAmount = guest.price ?? priceFor(guest, prices).total;
  }

  if (!guest.name) return res.status(400).json({ error: 'Name ist erforderlich.' });
  if (!guest.stellplatzZone || !guest.stellplatznummer) return res.status(400).json({ error: 'Stellplatz ist erforderlich.' });
  if (!guest.departure) return res.status(400).json({ error: 'Abreise ist erforderlich.' });

  const problem = await checkPlacement(guest, { force: body.force, allowFuture: false });
  if (problem) return sendProblem(res, problem);

  const pitch = findPitch(await loadPitches(), guest.stellplatzZone, guest.stellplatznummer);
  if (pitch?.zoneLabel) guest.stellplatz = pitch.zoneLabel;

  await repo.createGuest(guest);
  // Eingecheckte Buchung ist erledigt → nicht mehr "Ankommend", keine Reservierung mehr
  if (guest.bookingId) await repo.updateInquiry(guest.bookingId, { status: 'done', checkedInAt: guest.createdAt });
  res.status(201).json({ guest: normalizeGuest(guest) });
}));

// Gast bearbeiten (alle Felder; Platz/Zeitraum mit Konfliktprüfung)
app.patch('/api/app/guests/:id', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const current = (await loadAllGuests()).find((g) => g.id === req.params.id);
  if (!current) return res.status(404).json({ error: 'Gast nicht gefunden.' });
  const updates = guestFieldsFromBody(body, { partial: true });
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'Keine Änderungen.' });
  if (updates.name !== undefined && !updates.name) return res.status(400).json({ error: 'Name ist erforderlich.' });

  const next = { ...current, ...updates };
  const placementChanged = ['stellplatzZone', 'stellplatznummer', 'arrival', 'departure']
    .some((k) => updates[k] !== undefined && updates[k] !== current[k]);
  if (placementChanged && next.status !== 'checkedOut') {
    const problem = await checkPlacement(next, { force: body.force });
    if (problem) return sendProblem(res, problem);
    const pitch = findPitch(await loadPitches(), next.stellplatzZone, next.stellplatznummer);
    if (pitch?.zoneLabel) updates.stellplatz = pitch.zoneLabel;
  }
  const prices = await loadPrices();
  if (updates.extras) updates.pitchTypes = Pricing.describeExtras(updates.extras, prices);
  // Bezahlt: Betrag festhalten, damit spätere Änderungen (Verlängerung, frühere Abreise)
  // als Rest bzw. Guthaben sichtbar werden
  if (updates.paid === true && (!current.paid || updates.paidAmount === undefined)) {
    if (!current.paid) updates.paidAt = new Date().toISOString();
    if (updates.paidAmount === undefined || updates.paidAmount === null) {
      const merged = { ...current, ...updates };
      updates.paidAmount = merged.price ?? priceFor(merged, prices).total;
    }
  }
  if (updates.paid === false) { updates.paidAt = ''; updates.paidAmount = null; }

  const ok = await repo.updateGuest(req.params.id, { ...updates, updatedAt: new Date().toISOString() });
  if (!ok) return res.status(404).json({ error: 'Gast nicht gefunden.' });
  const saved = normalizeGuest({ ...current, ...updates });
  res.json({ ok: true, guest: { ...saved, calculatedPrice: priceFor(saved, prices).total } });
}));

// Auschecken: Gast bleibt als Historie (Gästeverzeichnis, Ortstaxe), Platz wird frei.
// Frühere Abreise → Abreisedatum wird auf heute gesetzt.
app.post('/api/app/guests/:id/checkout', requireAuth, asyncRoute(async (req, res) => {
  const current = (await loadAllGuests()).find((g) => g.id === req.params.id);
  if (!current) return res.status(404).json({ error: 'Gast nicht gefunden.' });
  if (current.status === 'checkedOut') return res.json({ ok: true });
  const today = todayString();
  const updates = { status: 'checkedOut', checkedOutAt: new Date().toISOString() };
  if (current.departure > today) updates.departure = current.arrival < today ? today : addDaysToDateString(current.arrival, 1);
  await repo.updateGuest(req.params.id, updates);
  const after = { ...current, ...updates };
  const price = after.price ?? priceFor(after, await loadPrices()).total;
  const balance = Pricing.round2(price - (after.paid ? Number(after.paidAmount ?? price) : 0));
  res.json({ ok: true, price, balance });
}));

// Gast endgültig löschen (nur für Fehleingaben – normal: Auschecken)
app.delete('/api/app/guests/:id', requireAuth, asyncRoute(async (req, res) => {
  await repo.deleteGuest(req.params.id);
  res.json({ ok: true });
}));

// Gäste-Historie (ausgecheckt), optional Suche
app.get('/api/app/guests/history', requireAuth, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const prices = await loadPrices();
  const list = (await loadAllGuests())
    .filter((g) => g.status === 'checkedOut')
    .filter((g) => !q || `${g.name} ${g.email} ${g.phone} ${g.stellplatz} ${g.stellplatznummer} ${g.city}`.toLowerCase().includes(q))
    .sort((a, b) => b.departure.localeCompare(a.departure))
    .slice(0, 200)
    .map((g) => ({ ...g, calculatedPrice: priceFor(g, prices).total }));
  res.json({ guests: list });
}));

// Ortstaxe (Aufenthaltsabgabe Tirol): Nächtigungen je Monat.
// Befreit: Personen bis Ende des Kalenderjahres, in dem sie 15 werden (nur mit Geburtsdatum
// nachweisbar). Ohne Geburtsdaten zählen die angegebenen Erwachsenen.
const taxablePersons = (guest, year) => {
  const people = [{ birthDate: guest.birthDate }, ...(guest.companions || [])].filter((p) => p.birthDate);
  const knownTaxable = people.filter((p) => year - Number(p.birthDate.slice(0, 4)) > 15).length;
  const headcount = (guest.adults || 0) + (guest.children || 0);
  // Alle Personen mit Geburtsdatum erfasst → exakt; sonst mindestens die Erwachsenen
  if (people.length > 0 && people.length >= headcount) return knownTaxable;
  return Math.max(knownTaxable, guest.adults || 1);
};

app.get('/api/app/reports/tourist-tax', requireAuth, asyncRoute(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : todayString().slice(0, 7);
  const from = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const to = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
  const [guests, prices] = await Promise.all([loadAllGuests(), loadPrices()]);
  // Satz = Summe aller aktiven Positionen mit Markierung „Ortstaxe“ (Standard: touristTaxAdult)
  const rate = Pricing.round2(Pricing.normalizePrices(prices.length ? prices : [{ key: 'touristTaxAdult', amount: Pricing.DEFAULT_PRICES.touristTaxAdult }])
    .filter((p) => p.active && p.touristTax).reduce((s, p) => s + p.amount, 0));
  const rows = guests
    .filter((g) => g.arrival && g.departure && overlaps(from, to, g.arrival, g.departure))
    .map((g) => {
      const start = g.arrival > from ? g.arrival : from;
      const end = g.departure < to ? g.departure : to;
      const nights = Pricing.nightsBetween(start, end);
      const persons = taxablePersons(g, y);
      return {
        id: g.id, name: g.name, stellplatz: `${g.stellplatz} ${g.stellplatznummer}`,
        arrival: g.arrival, departure: g.departure, nationality: g.nationality, country: g.country,
        nights, persons, personNights: nights * persons, amount: Pricing.round2(nights * persons * rate),
        status: g.status, missingMeldedaten: !g.birthDate || !g.nationality || !g.street,
      };
    })
    .filter((r) => r.nights > 0)
    .sort((a, b) => a.arrival.localeCompare(b.arrival));
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  res.json({ month, rate, rows, totals: { personNights: sum('personNights'), amount: Pricing.round2(sum('amount')), guests: rows.length } });
}));

// Preise mit Regeln bearbeiten (einzige Stelle; Website liest dieselbe Collection)
app.put('/api/app/prices', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  // Gleichzeitiges Bearbeiten (App + Website): nur speichern, wenn die Preise seit dem Laden unverändert sind
  if (body.version && body.version !== Pricing.versionOf(await loadPrices())) {
    return res.status(409).json({ error: 'Die Preise wurden inzwischen geändert. Bitte neu laden.' });
  }
  const { prices, errors } = Pricing.sanitizePrices(body.prices);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), errors });
  if (!prices.length) return res.status(400).json({ error: 'Mindestens eine Preisposition ist nötig.' });
  await repo.replacePrices(prices);
  const saved = await loadPrices();
  res.json({ ok: true, prices: saved, version: Pricing.versionOf(saved) });
}));

app.get('/api/app/prices', requireAuth, asyncRoute(async (_req, res) => {
  const prices = await loadPrices();
  res.json({ prices, version: Pricing.versionOf(prices) });
}));

// Reservierung direkt in der App anlegen (z. B. telefonische Buchung) → gilt als bestätigt
app.post('/api/app/bookings', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const fields = guestFieldsFromBody(body);
  const booking = {
    id: crypto.randomUUID(),
    type: 'booking',
    status: 'confirmed',
    source: 'app',
    createdAt: new Date().toISOString(),
    name: fields.name,
    email: fields.email,
    phone: fields.phone,
    arrival: fields.arrival,
    departure: fields.departure,
    adults: fields.adults,
    children: fields.children,
    childrenAge: fields.childrenAge,
    pitchTypes: String(fields.pitchTypes || '').split(',').map((s) => s.trim()).filter(Boolean),
    extras: fields.extras || {},
    electricity: Boolean(fields.electricity),
    preferredPitchZone: fields.stellplatz,
    preferredPitchNumber: fields.stellplatznummer,
    preferredPitch: fields.stellplatz ? `${fields.stellplatz}, Stellplatz ${fields.stellplatznummer}` : '',
    notes: fields.notes,
    message: '',
  };
  if (Object.keys(booking.extras).length) {
    booking.pitchTypes = Pricing.describeExtras(booking.extras, await loadPrices()).split(', ').filter(Boolean);
  }
  if (!booking.name) return res.status(400).json({ error: 'Name ist erforderlich.' });
  if (!booking.preferredPitchZone || !booking.preferredPitchNumber) return res.status(400).json({ error: 'Stellplatz ist erforderlich.' });
  const problem = await checkPlacement({
    stellplatz: booking.preferredPitchZone, stellplatzZone: fields.stellplatzZone, stellplatznummer: booking.preferredPitchNumber,
    arrival: booking.arrival, departure: booking.departure,
  }, { force: body.force });
  if (problem) return sendProblem(res, problem);
  await repo.createInquiry(booking);
  res.status(201).json({ request: normalizeRequest(booking) });
}));

// Anfrage-Status setzen
app.patch('/api/app/requests/:id/status', requireAuth, asyncRoute(async (req, res) => {
  const { status } = req.body || {};
  if (!['new', 'confirmed', 'cancelled', 'done'].includes(status)) return res.status(400).json({ error: 'Ungültiger Status.' });
  const ok = await repo.updateInquiry(req.params.id, { status });
  if (!ok) return res.status(404).json({ error: 'Anfrage nicht gefunden.' });
  res.json({ ok: true });
}));

// Anfrage beantworten (+ optional bestätigen/absagen).
// Bestätigen: Stellplatz Pflicht (aus Wunsch oder pitchZone/pitchNumber im Body).
// sendMail=false → nur Status setzen (z. B. telefonisch bestätigt).
app.post('/api/app/requests/:id/reply', requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const { action } = body;
  const sendMail = body.sendMail !== false;
  const message = String(body.message || '').trim();
  if (sendMail && !message) return res.status(400).json({ error: 'Nachricht darf nicht leer sein.' });
  if (!sendMail && !['confirm', 'cancel'].includes(action)) return res.status(400).json({ error: 'Ohne E-Mail nur Bestätigen oder Absagen möglich.' });

  // Empfänger immer aus der Datenbank – nie aus dem Request-Body
  const stored = await repo.getInquiry(req.params.id);
  if (!stored) return res.status(404).json({ error: 'Anfrage nicht gefunden.' });
  const request = normalizeRequest(stored);
  if (sendMail && !request.email) return res.status(400).json({ error: 'Keine E-Mail-Adresse vorhanden.' });
  const isContact = request.type === 'contact';
  if (isContact && action === 'confirm') return res.status(400).json({ error: 'Kontaktanfragen können nicht bestätigt werden.' });

  const updates = {};
  if (action === 'confirm') {
    const zone = normalizePitchZone(body.pitchZone || request.preferredPitchZone);
    const number = Number(body.pitchNumber || request.preferredPitchNumber || 0);
    if (!zone || !number) return res.status(400).json({ error: 'Zum Bestätigen bitte einen Stellplatz wählen.' });
    if (!validDateRange(request.arrival, request.departure)) return res.status(400).json({ error: 'An- und Abreise fehlen oder sind ungültig.' });
    const problem = await checkPlacement({
      stellplatz: zoneLabelForZone(zone), stellplatzZone: zone, stellplatznummer: number,
      arrival: request.arrival, departure: request.departure, bookingId: request.id,
    }, { force: body.force });
    if (problem) return sendProblem(res, problem);
    const pitch = findPitch(await loadPitches(), zone, number);
    updates.preferredPitchZone = pitch?.zoneLabel || zoneLabelForZone(zone);
    updates.preferredPitchNumber = number;
    updates.preferredPitch = `${updates.preferredPitchZone}, Stellplatz ${number}`;
    Object.assign(request, updates);
  }

  if (sendMail) {
    const subject = isContact
      ? `Re: ${request.subject || 'Ihre Nachricht'} – Hiasen Hof am Thiersee`
      : action === 'confirm'
        ? 'Buchungsbestätigung – Hiasen Hof am Thiersee'
        : action === 'cancel'
          ? 'Absage Ihrer Buchungsanfrage – Hiasen Hof am Thiersee'
          : 'Antwort auf Ihre Buchungsanfrage – Hiasen Hof am Thiersee';
    const settings = await loadSettings();
    await sendReplyEmail({ to: request.email, subject, text: buildEmailBody(request, message) }, settings);
    updates.lastReplyAt = new Date().toISOString();
  }

  if (action === 'confirm') { updates.status = 'confirmed'; updates.confirmedAt = new Date().toISOString(); }
  if (action === 'cancel') updates.status = 'cancelled';
  if (isContact && action === 'done') updates.status = 'done';
  if (isContact && sendMail && !updates.status) updates.status = 'done';
  await repo.updateInquiry(req.params.id, updates);

  res.json({ ok: true, request: normalizeRequest({ ...stored, ...updates }) });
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
    if (body[key] !== undefined) updates[key] = String(body[key]).trim().slice(0, 5000);
  }
  if (Object.keys(updates).length > 0) await repo.updateSettings(updates);
  res.json({ ok: true, settings: await loadSettings() });
}));

// Statische Dateien + SPA-Fallback (nur GET auf Nicht-API-Pfade)
// Nur die Frontend-Dateien ausliefern – nie server.js, lib/, node_modules, package.json …
const PUBLIC_FILES = ['app.js', 'pricing.js', 'price-editor.js', 'styles.css', 'sw.js', 'manifest.json', 'index.html'];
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
  const message = /E-Mail|SMTP|Mail/i.test(String(err.message || '')) ? err.message : 'Interner Fehler.';
  res.status(500).json({ error: message });
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`✓ Camping App läuft auf http://localhost:${PORT}`);
  console.log(`  Firestore: Projekt ${projectId || '(ADC)'} · Datenbank ${databaseId || '(default)'}`);
  if (!mailer.isMailConfigured()) console.log('  Hinweis: SMTP nicht konfiguriert – E-Mail-Versand deaktiviert.');
});

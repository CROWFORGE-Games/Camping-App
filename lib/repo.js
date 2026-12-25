'use strict';

// Firestore-Zugriff der Camping-App.
// Gemeinsames Datenmodell mit der Website: siehe docs/FIRESTORE.md.

const { AsyncLocalStorage } = require('async_hooks');
const { db, col } = require('./firebase');

const COL = {
  guests: 'guests',
  inquiries: 'inquiries',
  pitches: 'pitches',
  blocks: 'blocks',
  prices: 'prices',
  settings: 'settings',
  demoGuests: 'demo_guests',
  demoInquiries: 'demo_inquiries',
};

const SETTINGS_DOC = col(COL.settings).doc('main');

// ─── Demomodus ──────────────────────────────────────────────────────────────
// Im Demomodus arbeiten alle Gast-/Anfrage-Funktionen auf eigenen Collections. Der Modus
// gilt je HTTP-Request (AsyncLocalStorage), damit ein Umschalten mitten in einem Request
// nie echte und Demo-Daten vermischt. Die Website kennt die Demo-Collections nicht.
const DEMO_DOC = col(COL.settings).doc('demo');
const demoContext = new AsyncLocalStorage();
const runWithDemo = (demo, fn) => demoContext.run(Boolean(demo), fn);
const inDemo = () => demoContext.getStore() === true;
const guestsCol = () => col(inDemo() ? COL.demoGuests : COL.guests);
const inquiriesCol = () => col(inDemo() ? COL.demoInquiries : COL.inquiries);

const isDemoEnabled = async () => {
  const snap = await DEMO_DOC.get();
  return snap.exists && snap.data().enabled === true;
};

// Einschalten: Demo-Daten neu aufbauen. Ausschalten (data = null): Demo-Daten löschen.
// Alles in einem Batch, betrifft ausschließlich die Demo-Collections und den Schalter.
const setDemo = async (data) => {
  const [guests, inquiries] = await Promise.all([col(COL.demoGuests).get(), col(COL.demoInquiries).get()]);
  const batch = db.batch();
  [...guests.docs, ...inquiries.docs].forEach((d) => batch.delete(d.ref));
  (data?.guests || []).forEach((g) => batch.set(col(COL.demoGuests).doc(g.id), g));
  (data?.inquiries || []).forEach(({ id, ...r }) => batch.set(col(COL.demoInquiries).doc(id), r));
  batch.set(DEMO_DOC, { enabled: Boolean(data), updatedAt: new Date().toISOString() });
  await batch.commit();
};

const docs = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id }));

// ─── Gäste ──────────────────────────────────────────────────────────────────
const listGuests = async () => docs(await guestsCol().get());

const createGuest = async (guest) => {
  await guestsCol().doc(guest.id).create(guest);
  return guest;
};

const updateGuest = async (id, updates) => {
  const ref = guestsCol().doc(id);
  try {
    await ref.update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false; // NOT_FOUND
    throw err;
  }
};

const deleteGuest = async (id) => {
  await guestsCol().doc(id).delete();
};

// ─── Anfragen (Buchungs- und Kontaktanfragen, von der Website angelegt) ─────
const listInquiries = async () => docs(await inquiriesCol().get());

// In der App angelegte Reservierung (z. B. telefonisch)
const createInquiry = async (inquiry) => {
  const { id, ...data } = inquiry;
  await inquiriesCol().doc(id).create(data);
};

const getInquiry = async (id) => {
  const snap = await inquiriesCol().doc(id).get();
  return snap.exists ? { ...snap.data(), id: snap.id } : null;
};

const updateInquiry = async (id, updates) => {
  try {
    await inquiriesCol().doc(id).update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false;
    throw err;
  }
};

const deleteInquiry = async (id) => {
  await inquiriesCol().doc(id).delete();
};

// ─── Stellplätze (von der Website verwaltet) ────────────────────────────────
const listPitches = async () => docs(await col(COL.pitches).get());

// ─── Sperren & Preise (von der Website verwaltet, hier nur lesen) ───────────
const listBlocks = async () => docs(await col(COL.blocks).get());
const listPrices = async () => docs(await col(COL.prices).get())
  .sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0))
  .map(({ id, sort, updatedAt, ...p }) => ({ ...p, key: id }));

// Ersetzt alle Preise atomar (Batch: alte löschen, neue schreiben). Nur camping_prices.
const replacePrices = async (prices) => {
  const existing = await col(COL.prices).get();
  const batch = db.batch();
  const keep = new Set(prices.map((p) => p.key));
  existing.docs.forEach((d) => { if (!keep.has(d.id)) batch.delete(d.ref); });
  prices.forEach((p, sort) => {
    const { key, ...data } = p;
    batch.set(col(COL.prices).doc(key), { ...data, sort, updatedAt: new Date().toISOString() });
  });
  await batch.commit();
};

// ─── Einstellungen ──────────────────────────────────────────────────────────
const getSettings = async () => {
  const snap = await SETTINGS_DOC.get();
  return snap.exists ? snap.data() : {};
};

const updateSettings = async (updates) => {
  await SETTINGS_DOC.set({ ...updates, updatedAt: new Date().toISOString() }, { merge: true });
  return getSettings();
};

module.exports = {
  COL,
  listGuests, createGuest, updateGuest, deleteGuest,
  listInquiries, createInquiry, getInquiry, updateInquiry, deleteInquiry,
  listPitches, listBlocks, listPrices, replacePrices,
  getSettings, updateSettings,
  runWithDemo, inDemo, isDemoEnabled, setDemo,
};

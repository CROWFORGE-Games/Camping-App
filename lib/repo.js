'use strict';

// Firestore-Zugriff der Camping-App.
// Gemeinsames Datenmodell mit der Website: siehe docs/FIRESTORE.md.

const { db, col } = require('./firebase');

const COL = {
  guests: 'guests',
  inquiries: 'inquiries',
  pitches: 'pitches',
  blocks: 'blocks',
  prices: 'prices',
  settings: 'settings',
};

const SETTINGS_DOC = col(COL.settings).doc('main');

const docs = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id }));

// ─── Gäste ──────────────────────────────────────────────────────────────────
const listGuests = async () => docs(await col(COL.guests).get());

const createGuest = async (guest) => {
  await col(COL.guests).doc(guest.id).create(guest);
  return guest;
};

const updateGuest = async (id, updates) => {
  const ref = col(COL.guests).doc(id);
  try {
    await ref.update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false; // NOT_FOUND
    throw err;
  }
};

const deleteGuest = async (id) => {
  await col(COL.guests).doc(id).delete();
};

// ─── Anfragen (Buchungs- und Kontaktanfragen, von der Website angelegt) ─────
const listInquiries = async () => docs(await col(COL.inquiries).get());

// In der App angelegte Reservierung (z. B. telefonisch)
const createInquiry = async (inquiry) => {
  const { id, ...data } = inquiry;
  await col(COL.inquiries).doc(id).create(data);
};

const getInquiry = async (id) => {
  const snap = await col(COL.inquiries).doc(id).get();
  return snap.exists ? { ...snap.data(), id: snap.id } : null;
};

const updateInquiry = async (id, updates) => {
  try {
    await col(COL.inquiries).doc(id).update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false;
    throw err;
  }
};

const deleteInquiry = async (id) => {
  await col(COL.inquiries).doc(id).delete();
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
};

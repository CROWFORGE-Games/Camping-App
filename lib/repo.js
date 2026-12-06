'use strict';

// Firestore-Zugriff der Camping-App.
// Gemeinsames Datenmodell mit der Website: siehe docs/FIRESTORE.md.

const { db } = require('./firebase');

const COL = {
  guests: 'guests',
  inquiries: 'inquiries',
  pitches: 'pitches',
  settings: 'settings',
};

const SETTINGS_DOC = db.collection(COL.settings).doc('main');

const docs = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id }));

// ─── Gäste ──────────────────────────────────────────────────────────────────
const listGuests = async () => docs(await db.collection(COL.guests).get());

const createGuest = async (guest) => {
  await db.collection(COL.guests).doc(guest.id).create(guest);
  return guest;
};

const updateGuest = async (id, updates) => {
  const ref = db.collection(COL.guests).doc(id);
  try {
    await ref.update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false; // NOT_FOUND
    throw err;
  }
};

const deleteGuest = async (id) => {
  await db.collection(COL.guests).doc(id).delete();
};

// ─── Anfragen (Buchungs- und Kontaktanfragen, von der Website angelegt) ─────
const listInquiries = async () => docs(await db.collection(COL.inquiries).get());

const getInquiry = async (id) => {
  const snap = await db.collection(COL.inquiries).doc(id).get();
  return snap.exists ? { ...snap.data(), id: snap.id } : null;
};

const updateInquiry = async (id, updates) => {
  try {
    await db.collection(COL.inquiries).doc(id).update({ ...updates, updatedAt: new Date().toISOString() });
    return true;
  } catch (err) {
    if (err.code === 5) return false;
    throw err;
  }
};

const deleteInquiry = async (id) => {
  await db.collection(COL.inquiries).doc(id).delete();
};

// ─── Stellplätze (von der Website verwaltet) ────────────────────────────────
const listPitches = async () => docs(await db.collection(COL.pitches).get());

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
  listInquiries, getInquiry, updateInquiry, deleteInquiry,
  listPitches,
  getSettings, updateSettings,
};

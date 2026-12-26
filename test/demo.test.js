'use strict';

const test = require('node:test');
const assert = require('node:assert');

process.env.DEMO_EMAIL = 'demo@example.at';
const { buildDemoData } = require('../lib/demo');

const day = (n) => new Date(Date.UTC(2026, 6, 15 + n)).toISOString().slice(0, 10);
const zones = [['wiese1', 'Wiese 1', 12], ['wiese2', 'Wiese 2', 11], ['wiese3', 'Wiese 3', 9], ['see', 'Seeplatz', 24]];
const pitches = zones.flatMap(([zone, zoneLabel, n]) => Array.from({ length: n }, (_, i) => ({ zone, zoneLabel, number: i + 1 })));
const strip = (data) => JSON.stringify(data).replace(/demo-[0-9a-f-]{36}/g, 'id');

test('Demodaten: voller Platz mit eindeutigen Namen', () => {
  const { guests, inquiries } = buildDemoData({ day, pitches });
  const active = guests.filter((g) => g.status === 'active');
  assert.ok(active.length >= 30, `nur ${active.length} Gäste`);
  assert.ok(active.filter((g) => g.departure === day(0)).length >= 4);
  assert.ok(inquiries.filter((r) => r.status === 'confirmed' && r.arrival === day(0)).length >= 4);
  const names = [...guests, ...inquiries].map((x) => x.name);
  assert.strictEqual(new Set(names).size, names.length);
  assert.ok([...guests, ...inquiries].every((x) => x.email === 'demo@example.at' && x.name.startsWith('Demo ')));
  // Löschen + Neuanlegen läuft in einem Firestore-Batch (max. 500 Schritte)
  assert.ok(names.length * 2 < 450, `${names.length} Einträge`);
});

test('Demodaten: kein Platz doppelt belegt, außer der absichtliche Konflikt', () => {
  const { guests, inquiries } = buildDemoData({ day, pitches });
  const stays = [
    ...guests.map((g) => ({ name: g.name, key: g.stellplatz + g.stellplatznummer, from: g.arrival, to: g.departure })),
    ...inquiries.filter((r) => r.preferredPitchNumber && ['new', 'confirmed'].includes(r.status))
      .map((r) => ({ name: r.name, key: r.preferredPitchZone + r.preferredPitchNumber, from: r.arrival, to: r.departure })),
  ];
  assert.ok(stays.every((s) => s.from < s.to));
  const clashes = [];
  stays.forEach((a, i) => stays.slice(i + 1).forEach((b) => {
    if (a.key === b.key && a.from < b.to && b.from < a.to) clashes.push([a.name, b.name].sort().join(' / '));
  }));
  assert.deepStrictEqual(clashes, ['Demo Familie Fuchs / Demo Thomas Eder']);
});

test('Demodaten: gleich nach jedem Zurücksetzen, auch mit wenigen Plätzen', () => {
  assert.strictEqual(strip(buildDemoData({ day, pitches })), strip(buildDemoData({ day, pitches })));
  assert.ok(buildDemoData({ day, pitches: pitches.slice(0, 3) }).guests.length > 0);
});

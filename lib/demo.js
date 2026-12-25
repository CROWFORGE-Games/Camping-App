'use strict';

// Beispieldaten für den Demomodus (Einstellungen → Demomodus).
// Alle Datumsangaben relativ zu heute, damit An-/Abreisen und Belegung immer aktuell sind.

const crypto = require('crypto');

// Alle Demo-Einträge verwenden diese Adresse; Mails im Demomodus gehen nur dorthin.
// Bewusst ohne Standardwert (öffentliches Repository): ohne DEMO_EMAIL kein Demomodus.
const DEMO_EMAIL = String(process.env.DEMO_EMAIL || '').trim();

/**
 * @param {object} o
 * @param {(offset: number) => string} o.day  Datum (YYYY-MM-DD) relativ zu heute
 * @param {{zone, zoneLabel, number}[]} o.pitches  freie Stellplätze, auf die verteilt wird
 */
const buildDemoData = ({ day, pitches }) => {
  // Je Eintrag einen anderen Platz, gleichmäßig über alle Zonen verteilt
  const SLOTS = 12;
  const pitch = (slot) => pitches[Math.floor((slot * pitches.length) / SLOTS)];
  const at = (offset, time) => `${day(offset)}T${time}:00.000Z`;
  const base = { email: DEMO_EMAIL, phone: '+43 660 0000000' };

  const guest = (name, slot, from, to, extra = {}) => ({
    id: `demo-${crypto.randomUUID()}`,
    status: 'active',
    createdAt: at(from, '13:00'),
    checkedInAt: `${day(from).split('-').reverse().join('.')}, 14:00`,
    name, ...base,
    stellplatz: pitch(slot).zoneLabel,
    stellplatzZone: pitch(slot).zone,
    stellplatznummer: pitch(slot).number,
    arrival: day(from),
    departure: day(to),
    pitchTypes: 'Wohnmobil',
    adults: 2, children: 0, childrenAge: '',
    paid: false, price: null, notes: '', bookingId: '', companions: [],
    ...extra,
  });
  const melde = {
    birthDate: '1980-05-14', gender: 'w', nationality: 'Österreich',
    street: 'Musterstraße 1', zip: '6020', city: 'Innsbruck', country: 'Österreich',
  };

  const booking = (name, status, created, slot, from, to, extra = {}) => ({
    id: `demo-${crypto.randomUUID()}`,
    type: 'booking', status, source: 'website', lang: 'de',
    createdAt: at(created, '09:30'),
    name, ...base,
    street: 'Musterstraße 1', city: '6020 Innsbruck', country: 'Österreich',
    arrival: day(from),
    departure: day(to),
    preferredPitchZone: slot === null ? '' : pitch(slot).zoneLabel,
    preferredPitchNumber: slot === null ? 0 : pitch(slot).number,
    preferredPitch: slot === null ? '' : `${pitch(slot).zoneLabel}, Stellplatz ${pitch(slot).number}`,
    pitchTypes: ['Wohnmobil'],
    adults: 2, children: 0, childrenAge: '',
    message: '',
    ...extra,
  });
  const contact = (name, created, subject, message) => ({
    id: `demo-${crypto.randomUUID()}`,
    type: 'contact', status: 'new', source: 'website', lang: 'de',
    createdAt: at(created, '11:15'),
    name, ...base, subject, message,
  });

  return {
    guests: [
      guest('Demo Familie Berger', 0, -3, 4, { ...melde, adults: 2, children: 2, childrenAge: '6, 9', pitchTypes: 'Wohnwagen, Hund' }),
      guest('Demo Anna Hofer', 1, -2, 0, { adults: 1, pitchTypes: 'Zelt', notes: 'Reist heute ab, noch nicht bezahlt.' }),
      guest('Demo Peter Lang', 2, -5, 0, { ...melde, gender: 'm', paid: true, paidAt: at(-5, '14:30'), paymentMethod: 'Bar' }),
      guest('Demo Familie Schmid', 3, -1, 6, { children: 3, childrenAge: '3, 5, 11', pitchTypes: 'Wohnwagen' }),
      guest('Demo Lukas Moser', 4, 0, 2),
      guest('Demo Ehepaar Wagner', 5, -7, 7, { ...melde, notes: 'Dauergast', price: 350 }),
      // Bereits abgereist (Gäste-Historie, Ortstaxe)
      guest('Demo Maria Huber', 6, -20, -14, { ...melde, status: 'checkedOut', checkedOutAt: at(-14, '09:00'), paid: true, paidAt: at(-14, '08:55'), paymentMethod: 'Karte' }),
      guest('Demo Familie Aigner', 7, -35, -28, { ...melde, children: 1, childrenAge: '8', status: 'checkedOut', checkedOutAt: at(-28, '09:30'), paid: true, paidAt: at(-28, '09:20'), paymentMethod: 'Bar' }),
    ],
    inquiries: [
      booking('Demo Familie Gruber', 'new', 0, 8, 9, 16, { children: 2, childrenAge: '4, 7', message: 'Ist der Platz ruhig gelegen? Wir kommen gegen 17 Uhr an.' }),
      booking('Demo Thomas Eder', 'new', -1, 9, 16, 19, { message: 'Dieser Platz ist im Zeitraum schon an Familie Fuchs vergeben.' }),
      booking('Demo Julia Pichler', 'new', -1, null, 20, 24, { adults: 1, pitchTypes: ['Zelt'], message: 'Kein Wunschplatz.' }),
      contact('Demo Georg Wimmer', -2, 'Hunde erlaubt?', 'Hallo, dürfen wir unseren Hund mitbringen?'),
      booking('Demo Markus Bauer', 'confirmed', -10, 10, 0, 5, { message: 'Ankunft heute, zum Einchecken.' }),
      booking('Demo Familie Winkler', 'confirmed', -14, 11, 2, 9, { children: 2, childrenAge: '8, 12', pitchTypes: ['Wohnwagen', 'Hund'] }),
      booking('Demo Familie Fuchs', 'confirmed', -18, 9, 14, 21, { children: 1, childrenAge: '10' }),
      booking('Demo Stefan Maier', 'cancelled', -8, 0, 1, 3),
    ],
  };
};

module.exports = { DEMO_EMAIL, buildDemoData };

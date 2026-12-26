'use strict';

// Beispieldaten für den Demomodus (Einstellungen → Demomodus).
// Alle Datumsangaben relativ zu heute, damit An-/Abreisen und Belegung immer aktuell sind.

const crypto = require('crypto');

// Alle Demo-Einträge verwenden diese Adresse; Mails im Demomodus gehen nur dorthin.
// Bewusst ohne Standardwert (öffentliches Repository): ohne DEMO_EMAIL kein Demomodus.
const DEMO_EMAIL = String(process.env.DEMO_EMAIL || '').trim();

// ─── Füllmaterial, damit der Platz wie in der Hochsaison aussieht ──────────────
// [Land, Ort mit PLZ, Straße, Familiennamen]
const ORIGINS = [
  ['Österreich', '6330 Kufstein', 'Marktgasse 12', ['Aichinger', 'Brandstätter', 'Dorfer', 'Egger', 'Fankhauser', 'Gasser', 'Haslinger', 'Innerhofer', 'Kirchmair', 'Lechner', 'Mitterer', 'Neuhauser', 'Oberhofer', 'Pfister', 'Rainer', 'Steiner', 'Thaler', 'Unterberger', 'Wechselberger', 'Zangerl']],
  ['Deutschland', '83022 Rosenheim', 'Bahnhofstraße 7', ['Albrecht', 'Becker', 'Claussen', 'Dietrich', 'Engelhardt', 'Friedrich', 'Hoffmann', 'Jansen', 'Krüger', 'Lindner', 'Müller', 'Neumann', 'Petersen', 'Richter', 'Schulze', 'Schwarzenberger-Hohenstein', 'Vogel', 'Weber', 'Zimmermann', 'Köhler']],
  ['Niederlande', '3511 Utrecht', 'Oudegracht 88', ['de Vries', 'van den Berg', 'Jansen-Bakker', 'Visser', 'Smit', 'Meijer', 'van der Meer', 'Mulder']],
  ['Italien', '39100 Bozen', 'Via Roma 21', ['Rossi', 'Bianchi', 'Ferrari', 'Conti', 'Moretti', 'Ricci']],
  ['Schweiz', '8001 Zürich', 'Seestrasse 5', ['Ammann', 'Bühler', 'Frei', 'Keller', 'Widmer']],
  ['Tschechien', '60200 Brno', 'Husova 14', ['Novák', 'Svoboda', 'Dvořák', 'Procházka']],
];
const ORIGIN_ORDER = [0, 1, 1, 0, 2, 1, 0, 3, 1, 0, 4, 2, 1, 0, 5]; // Mischung wie am echten Platz
const FIRST_NAMES = [['Katharina', 'w'], ['Martin', 'm'], ['Sabine', 'w'], ['Florian', 'm'], ['Elisabeth', 'w'], ['Jonas', 'm'], ['Claudia', 'w'], ['Andreas', 'm'], ['Nina', 'w'], ['Matthias', 'm']];
const VEHICLES = ['Wohnmobil', 'Wohnwagen mit PKW', 'Wohnmobil, Hund', 'Zelt bis 4 Personen, Auto / Caddy', 'Wohnmobil', 'Transporter / Bus', 'Wohnwagen mit PKW, Hund', 'Zelt ab 5 Personen, Auto / Caddy', 'Zelt bis 4 Personen, Motorrad', 'Wohnmobil, 2 × Hund, Strom pauschal'];
const NOTES = ['Kommt jedes Jahr, möchte wieder in Seenähe stehen.', 'Schlüssel für die Schranke ausgegeben.', 'Bleibt eventuell zwei Nächte länger.', 'Rechnung per E-Mail schicken.'];
const MESSAGES = ['Gibt es am Platz einen Stromanschluss?', 'Wir reisen mit Freunden an und hätten gern Plätze nebeneinander.', 'Ist eine Anreise nach 20 Uhr möglich?', '', 'Unser Wohnmobil ist 8,5 m lang. Passt das auf den Platz?', 'Bitte ein schattiger Platz, wenn möglich.', '', 'Wir freuen uns schon sehr!'];

// Fester Startwert: nach jedem Zurücksetzen sehen die Testdaten gleich aus
const seededRandom = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * Füllt die übrigen Plätze: laufende Aufenthalte, heutige Wechsel, kommende
 * Reservierungen und abgereiste Gäste. Je Platz überschneidet sich nichts.
 */
const buildCrowd = ({ day, at, guest, booking, contact, pitches }) => {
  const random = seededRandom(2026);
  const int = (min, max) => min + Math.floor(random() * (max - min + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const guests = [];
  const inquiries = [];
  const used = ORIGINS.map(() => 0);
  const taken = new Set();
  let count = 0;

  const person = () => {
    const o = ORIGIN_ORDER[count % ORIGIN_ORDER.length];
    const [country, city, street, names] = ORIGINS[o];
    const round = Math.floor(used[o] / names.length);
    const last = names[used[o]++ % names.length];
    // Ab dem zweiten Durchgang mit noch freiem Vornamen, damit kein Name doppelt vorkommt
    const [first, gender] = Array.from(FIRST_NAMES, (_, i) => FIRST_NAMES[(count + i) % FIRST_NAMES.length]).find(([f]) => !taken.has(`${f} ${last}`));
    taken.add(`${first} ${last}`);
    const kind = round ? 'single' : ['family', 'couple', 'single', 'family'][count % 4];
    count += 1;
    const ages = kind === 'family' ? Array.from({ length: int(1, 3) }, () => int(2, 14)).sort((a, b) => a - b) : [];
    return {
      name: `Demo ${kind === 'family' ? `Familie ${last}` : kind === 'couple' ? `Ehepaar ${last}` : `${first} ${last}`}`,
      first, last, gender, country, city, street, ages,
      party: { adults: kind === 'single' ? int(1, 2) : 2, children: ages.length, childrenAge: ages.join(', ') },
    };
  };

  const addGuest = (pitch, from, to) => {
    const p = person();
    const [zip, ...town] = p.city.split(' ');
    const out = to < 0;
    const paid = out || random() < 0.55;
    const complete = out || random() < 0.7;
    guests.push(guest(p.name, pitch, from, to, {
      ...p.party,
      pitchTypes: VEHICLES[count % VEHICLES.length],
      street: p.street, zip, city: town.join(' '), country: p.country,
      ...(complete ? {
        birthDate: `${int(1952, 1998)}-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`,
        gender: p.gender, nationality: p.country,
        companions: p.ages.map((age, i) => ({ name: `${pick(FIRST_NAMES)[0]} ${p.last}`, birthDate: `${Number(day(0).slice(0, 4)) - age - 1}-0${i + 3}-15` })),
        ...(p.country === 'Österreich' ? {} : { docType: 'Personalausweis', docNumber: `DEMO${1000 + count}`, docIssueDate: '2022-04-11', docAuthority: town.join(' ') }),
      } : {}),
      ...(paid ? { paid: true, paidAt: at(out ? to : from, out ? '08:50' : '14:20'), paymentMethod: pick(['Bar', 'Karte', 'Karte', 'Überweisung']) } : {}),
      ...(out ? { status: 'checkedOut', checkedOutAt: at(to, '09:10') } : {}),
      notes: count % 6 === 0 ? pick(NOTES) : '',
    }));
  };
  const addBooking = (pitch, status, created, from, to) => {
    const p = person();
    inquiries.push(booking(p.name, status, created, pitch, from, to, {
      ...p.party, street: p.street, city: p.city, country: p.country,
      pitchTypes: VEHICLES[count % VEHICLES.length].split(', '),
      message: status === 'confirmed' ? '' : MESSAGES[count % MESSAGES.length],
    }));
  };

  const vacant = [];
  pitches.forEach((pitch, i) => {
    const role = i % 10;
    let end = 0; // ab diesem Tag ist der Platz wieder frei
    if (role === 0) { // Wechsel: einer reist heute ab, der Nächste kommt
      addGuest(pitch, -int(2, 7), 0);
      end = int(3, 7);
      addBooking(pitch, 'confirmed', -int(10, 40), 0, end);
    } else if (role === 1) { // Ankunft heute auf freiem Platz
      end = int(2, 8);
      addBooking(pitch, 'confirmed', -int(10, 40), 0, end);
    } else if (role <= 7) { // am Platz
      const from = -int(0, 6);
      end = int(1, 9);
      addGuest(pitch, from, end);
      if (i % 3 === 0) { const out = from - int(0, 4); addGuest(pitch, out - int(2, 8), out < 0 ? out : -1); }
    } else {
      vacant.push(pitch);
      const out = -int(1, 20);
      addGuest(pitch, out - int(2, 9), out);
      if (role === 9) return;
      end = int(1, 5);
    }
    if (i % 2 === 0) { // nächste Reservierung
      const from = end + int(0, 4);
      addBooking(pitch, 'confirmed', -int(3, 30), from, from + int(2, 9));
    }
  });
  // Neue Anfragen: weit genug in der Zukunft, dass der Wunschplatz frei ist
  for (let i = 0; i < 9; i += 1) {
    const from = int(26, 60);
    addBooking(vacant.length && i % 4 !== 3 ? vacant[i % vacant.length] : null, 'new', -int(0, 4), from + i * 10, from + i * 10 + int(2, 9));
  }
  inquiries.push(
    contact('Demo Birgit Falkner', -1, 'Öffnungszeiten Rezeption', 'Guten Tag, bis wann können wir am Freitag anreisen?'),
    { ...contact('Demo Paul Reiter', -6, 'Fundsache', 'Wir haben eine blaue Jacke am Platz vergessen. Wurde sie gefunden?'), status: 'done' },
  );
  return { guests, inquiries };
};

/**
 * @param {object} o
 * @param {(offset: number) => string} o.day  Datum (YYYY-MM-DD) relativ zu heute
 * @param {{zone, zoneLabel, number}[]} o.pitches  freie Stellplätze, auf die verteilt wird
 */
const buildDemoData = ({ day, pitches }) => {
  // Feste Testfälle: je Eintrag ein anderer Platz, gleichmäßig über alle Zonen verteilt.
  // slot ist eine dieser Nummern oder direkt ein Platz (Füllmaterial).
  const SLOTS = 12;
  const pitch = (slot) => (typeof slot === 'object' ? slot : pitches[Math.floor((slot * pitches.length) / SLOTS)]);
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

  const slots = new Set(Array.from({ length: SLOTS }, (_, i) => pitch(i)));
  const crowd = buildCrowd({ day, at, guest, booking, contact, pitches: pitches.filter((p) => !slots.has(p)) });

  return {
    guests: [
      guest('Demo Familie Berger', 0, -3, 4, { ...melde, adults: 2, children: 2, childrenAge: '6, 9', pitchTypes: 'Wohnwagen mit PKW, Hund' }),
      guest('Demo Anna Hofer', 1, -2, 0, { adults: 1, pitchTypes: 'Zelt bis 4 Personen', notes: 'Reist heute ab, noch nicht bezahlt.' }),
      guest('Demo Peter Lang', 2, -5, 0, { ...melde, gender: 'm', paid: true, paidAt: at(-5, '14:30'), paymentMethod: 'Bar' }),
      guest('Demo Familie Schmid', 3, -1, 6, { children: 3, childrenAge: '3, 5, 11', pitchTypes: 'Wohnwagen mit PKW' }),
      guest('Demo Lukas Moser', 4, 0, 2),
      guest('Demo Ehepaar Wagner', 5, -7, 7, { ...melde, notes: 'Dauergast', price: 350 }),
      // Bereits abgereist (Gäste-Historie, Ortstaxe)
      guest('Demo Maria Huber', 6, -20, -14, { ...melde, status: 'checkedOut', checkedOutAt: at(-14, '09:00'), paid: true, paidAt: at(-14, '08:55'), paymentMethod: 'Karte' }),
      guest('Demo Familie Aigner', 7, -35, -28, { ...melde, children: 1, childrenAge: '8', status: 'checkedOut', checkedOutAt: at(-28, '09:30'), paid: true, paidAt: at(-28, '09:20'), paymentMethod: 'Bar' }),
      ...crowd.guests,
    ],
    inquiries: [
      booking('Demo Familie Gruber', 'new', 0, 8, 9, 16, { children: 2, childrenAge: '4, 7', message: 'Ist der Platz ruhig gelegen? Wir kommen gegen 17 Uhr an.' }),
      booking('Demo Thomas Eder', 'new', -1, 9, 16, 19, { message: 'Dieser Platz ist im Zeitraum schon an Familie Fuchs vergeben.' }),
      booking('Demo Julia Pichler', 'new', -1, null, 20, 24, { adults: 1, pitchTypes: ['Zelt bis 4 Personen'], message: 'Kein Wunschplatz.' }),
      contact('Demo Georg Wimmer', -2, 'Hunde erlaubt?', 'Hallo, dürfen wir unseren Hund mitbringen?'),
      booking('Demo Markus Bauer', 'confirmed', -10, 10, 0, 5, { message: 'Ankunft heute, zum Einchecken.' }),
      booking('Demo Familie Winkler', 'confirmed', -14, 11, 2, 9, { children: 2, childrenAge: '8, 12', pitchTypes: ['Wohnwagen mit PKW', 'Hund'] }),
      booking('Demo Familie Fuchs', 'confirmed', -18, 9, 14, 21, { children: 1, childrenAge: '10' }),
      booking('Demo Stefan Maier', 'cancelled', -8, 0, 1, 3),
      ...crowd.inquiries,
    ],
  };
};

module.exports = { DEMO_EMAIL, buildDemoData };

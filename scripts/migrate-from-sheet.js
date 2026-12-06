#!/usr/bin/env node
'use strict';

/*
 * Einmalige Migration: Google Sheet (über die bestehende Apps-Script-Web-App)
 * und optional die alten store.json-Dateien → Firestore.
 *
 * Standard ist ein Dry-Run (liest nur, schreibt nichts). Erst mit --apply wird geschrieben.
 * Bestehende Firestore-Dokumente werden nicht überschrieben (außer mit --overwrite),
 * dadurch ist das Skript beliebig oft wiederholbar.
 *
 * Beispiel:
 *   FIREBASE_PROJECT_ID=mein-projekt FIRESTORE_DATABASE_ID=meine-db \
 *   node scripts/migrate-from-sheet.js \
 *     --sheet-url "https://script.google.com/macros/s/XXX/exec" \
 *     --website-store ./website-store.json   # optional, gsutil cp gs://BUCKET/data/store.json
 *     [--app-store ./app-store.json] [--token TOKEN] [--apply] [--overwrite]
 *
 * Credentials: `gcloud auth application-default login` (keine Service-Account-Keys nötig).
 */

const fs = require('fs');

// ─── Argumente ──────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : '';
};

const SHEET_URL = opt('sheet-url') || process.env.GOOGLE_APPS_SCRIPT_WEBHOOK_URL || '';
const SHEET_TOKEN = opt('token') || process.env.GOOGLE_APPS_SCRIPT_TOKEN || '';
const WEBSITE_STORE = opt('website-store');
const APP_STORE = opt('app-store');
const APPLY = flag('apply');
const OVERWRITE = flag('overwrite');

if (!SHEET_URL && !WEBSITE_STORE && !APP_STORE) {
  console.error('Mindestens --sheet-url oder --website-store / --app-store angeben.');
  process.exit(1);
}

// ─── Normalisierung ─────────────────────────────────────────────────────────
const TZ = 'Europe/Vienna';
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const num = (v) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const bool = (v) => ['1', 'true', 'yes', 'ja', 'on'].includes(str(v).toLowerCase());

// Datum → "YYYY-MM-DD" (Europe/Vienna). Apps Script liefert Datumszellen als
// UTC-ISO-String (z. B. 2026-07-14T22:00:00.000Z = 15.07. in Wien).
const toDateOnly = (value) => {
  const raw = str(value);
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const de = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (de) return `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}`;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('sv-SE', { timeZone: TZ });
};

// Zeitpunkt → ISO-String. "YYYY-MM-DD HH:mm" / "DD.MM.YYYY, HH:mm" gelten als Wiener Ortszeit.
const viennaOffsetMinutes = (date) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return Math.round((asUtc - date.getTime()) / 60000);
};
const toIso = (value) => {
  const raw = str(value);
  if (!raw) return '';
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/) ||
    raw.match(/^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{1,2}):(\d{2})/);
  if (m) {
    const [y, mo, d] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
    const naive = new Date(Date.UTC(+y, +mo - 1, +d, +m[4], +m[5]));
    return new Date(naive.getTime() - viennaOffsetMinutes(naive) * 60000).toISOString();
  }
  m = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T12:00:00Z`).toISOString();
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};

const normalizeZone = (value) => {
  const n = str(value).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');
  if (n.startsWith('wiese1')) return 'wiese1';
  if (n.startsWith('wiese2')) return 'wiese2';
  if (n.startsWith('wiese3')) return 'wiese3';
  if (n.startsWith('see')) return 'see';
  return n;
};
const ZONE_LABELS = { wiese1: 'Wiese 1', wiese2: 'Wiese 2', wiese3: 'Wiese 3', see: 'Seeplatz' };
const zoneLabel = (zone) => ZONE_LABELS[zone] || zone || 'Stellplatz';

const parsePreferredPitch = (value) => {
  const m = str(value).match(/^(.*?),\s*Stellplatz\s*(\d+)$/i);
  return m ? { label: m[1].trim(), number: Number(m[2]) } : { label: '', number: 0 };
};

const inquiryStatus = (value) => {
  const s = str(value).toLowerCase();
  if (['confirmed', 'bestätigt', 'bestaetigt'].includes(s)) return 'confirmed';
  if (['cancelled', 'abgelehnt', 'abgesagt'].includes(s)) return 'cancelled';
  if (['done', 'erledigt'].includes(s)) return 'done';
  return 'new';
};
const inquiryType = (value) => (/(kontakt|contact)/i.test(str(value)) ? 'contact' : 'booking');
const pitchStatus = (value) => {
  const s = str(value).toLowerCase();
  if (['1', 'reserviert', 'reserved'].includes(s)) return 'reserved';
  if (['2', 'besetzt', 'occupied'].includes(s)) return 'occupied';
  return 'free';
};
const docId = (value) => str(value).replace(/\//g, '-').slice(0, 1400);

const mapInquiry = (row, typeHint) => {
  const preferred = parsePreferredPitch(row.preferredPitch);
  const type = typeHint || row.type || inquiryType(row.inquiryType);
  const out = {
    id: docId(row.id),
    type,
    status: inquiryStatus(row.status),
    createdAt: toIso(row.createdAt) || new Date(0).toISOString(),
    name: str(row.name),
    email: str(row.email),
    phone: str(row.phone),
    message: str(row.message),
  };
  if (type === 'contact') {
    out.subject = str(row.subject);
  } else {
    Object.assign(out, {
      street: str(row.street),
      city: str(row.city),
      country: str(row.country),
      arrival: toDateOnly(row.arrival),
      departure: toDateOnly(row.departure),
      preferredPitch: str(row.preferredPitch),
      preferredPitchZone: str(row.preferredPitchZone) || preferred.label,
      preferredPitchNumber: num(row.preferredPitchNumber) || preferred.number,
      pitchTypes: Array.isArray(row.pitchTypes) ? row.pitchTypes.map(str).filter(Boolean)
        : str(row.pitchTypes).split(',').map((s) => s.trim()).filter(Boolean),
      adults: num(row.adults),
      children: num(row.children),
      childrenAge: str(row.childrenAge),
      estimatedTotal: str(row.estimatedTotal),
    });
  }
  ['repliedAt', 'repliedBy', 'confirmedAt'].forEach((k) => { if (row[k]) out[k] = str(row[k]); });
  return out;
};

const mapGuest = (row) => {
  const zone = normalizeZone(row.stellplatz);
  return {
    id: docId(row.id),
    checkedInAt: str(row.checkedInAt),
    name: str(row.name),
    email: str(row.email),
    phone: str(row.phone),
    stellplatz: zone ? zoneLabel(zone) : '',
    stellplatzZone: zone,
    stellplatznummer: num(row.stellplatznummer),
    arrival: toDateOnly(row.arrival),
    departure: toDateOnly(row.departure),
    pitchTypes: str(row.pitchTypes),
    adults: num(row.adults),
    children: num(row.children),
    childrenAge: str(row.childrenAge),
    paid: typeof row.paid === 'boolean' ? row.paid : bool(row.paid),
    notes: str(row.notes),
    bookingId: str(row.bookingId),
  };
};

// ─── Quellen lesen ──────────────────────────────────────────────────────────
const readJson = (file) => (file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

const sheetGet = async (eventType, sheetName) => {
  if (!SHEET_URL) return [];
  const url = new URL(SHEET_URL);
  url.searchParams.set('eventType', eventType);
  url.searchParams.set('sheetName', sheetName);
  if (SHEET_TOKEN) url.searchParams.set('token', SHEET_TOKEN);
  const res = await fetch(url, { redirect: 'follow' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(`Sheet "${sheetName}": ${data.error || res.status}`);
  return Array.isArray(data.rows) ? data.rows : [];
};

const main = async () => {
  const [sheetInquiries, sheetGuests, sheetSpots, sheetSettings, sheetPrices] = await Promise.all([
    sheetGet('inquiries', 'Anfragen'),
    sheetGet('camping', 'Camping'),
    sheetGet('spots', 'Spots'),
    sheetGet('settings', 'Einstellungen'),
    sheetGet('prices', 'Preise'),
  ]);
  const web = readJson(WEBSITE_STORE) || {};
  const appStore = readJson(APP_STORE) || {};

  // Anfragen: Sheet ist führend, lokale Website-Einträge ergänzen.
  const inquiries = new Map();
  sheetInquiries.forEach((row) => { const i = mapInquiry(row); if (i.id && i.name) inquiries.set(i.id, i); });
  [['booking', web.bookings], ['contact', web.contactRequests]].forEach(([type, list]) => {
    (list || []).forEach((row) => {
      const local = mapInquiry(row, type);
      if (!local.id || !local.name) return;
      const existing = inquiries.get(local.id);
      if (!existing) inquiries.set(local.id, local);
      else ['repliedAt', 'repliedBy', 'confirmedAt'].forEach((k) => { if (local[k] && !existing[k]) existing[k] = local[k]; });
    });
  });
  (appStore.requests || []).forEach((row) => {
    const i = mapInquiry(row); if (i.id && i.name && !inquiries.has(i.id)) inquiries.set(i.id, i);
  });

  // Gäste: Sheet "Camping" + lokal angelegte App-Gäste
  const guests = new Map();
  [...sheetGuests, ...(appStore.guests || [])].forEach((row) => {
    const g = mapGuest(row); if (g.id && g.name && !guests.has(g.id)) guests.set(g.id, g);
  });

  // Einstellungen (adminPassword wird bewusst NICHT übernommen)
  const settings = {};
  const SETTING_KEYS = ['siteName', 'bookingRecipientEmail', 'bookingPhone', 'senderName', 'cc'];
  SETTING_KEYS.forEach((k) => { if (str(web.settings?.[k])) settings[k] = str(web.settings[k]); });
  sheetSettings.forEach(({ key, value }) => { if (SETTING_KEYS.includes(str(key)) && str(value)) settings[str(key)] = str(value); });

  // Preise: Sheet, sonst Website-Store
  const priceRows = sheetPrices.length ? sheetPrices : (web.prices || []);
  const prices = priceRows
    .filter((p) => str(p.label))
    .map((p, sort) => ({
      id: docId(p.key) || `custom_${sort}`,
      label: str(p.label), amount: num(p.amount), category: str(p.category) || 'misc', unit: str(p.unit) || 'night',
      bookingOption: typeof p.bookingOption === 'boolean' ? p.bookingOption : bool(p.bookingOption),
      selectionValue: str(p.selectionValue) || str(p.label), sort,
    }));

  // Stellplätze: Website-Store (mit active/status), sonst Grundzeilen aus "Spots", sonst App-pitchConfig
  const pitches = new Map();
  (web.pitches || []).forEach((p) => {
    const zone = normalizeZone(p.zone || p.zoneLabel); const number = num(p.number);
    if (zone && number) pitches.set(`${zone}-${number}`, { id: `${zone}-${number}`, zone, zoneLabel: str(p.zoneLabel) || zoneLabel(zone), number, status: pitchStatus(p.status), active: p.active !== false });
  });
  if (pitches.size === 0) {
    sheetSpots.filter((r) => !str(r.von) && !str(r.bis)).forEach((r) => {
      const zone = normalizeZone(r.stellplatz); const number = num(r.stellplatznummer);
      if (zone && number) pitches.set(`${zone}-${number}`, { id: `${zone}-${number}`, zone, zoneLabel: zoneLabel(zone), number, status: pitchStatus(r.status), active: true });
    });
  }
  if (pitches.size === 0 && Array.isArray(appStore.pitchConfig)) {
    appStore.pitchConfig.forEach(({ zone, label, start, end }) => {
      for (let n = Number(start); n <= Number(end); n++) {
        const z = normalizeZone(zone); pitches.set(`${z}-${n}`, { id: `${z}-${n}`, zone: z, zoneLabel: label || zoneLabel(z), number: n, status: 'free', active: true });
      }
    });
  }

  // Sperren: datierte "Spots"-Zeilen, die noch nicht vorbei sind und nicht schon
  // durch einen Gast oder eine bestätigte Buchung abgedeckt werden.
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
  const covered = new Set([
    ...[...guests.values()].map((g) => `${g.stellplatzZone}:${g.stellplatznummer}:${g.arrival}:${g.departure}`),
    ...[...inquiries.values()].filter((i) => i.type === 'booking' && i.status === 'confirmed')
      .map((i) => `${normalizeZone(i.preferredPitchZone)}:${i.preferredPitchNumber}:${i.arrival}:${i.departure}`),
  ]);
  const blocks = sheetSpots
    .map((r) => ({ zone: normalizeZone(r.stellplatz), number: num(r.stellplatznummer), status: pitchStatus(r.status), from: toDateOnly(r.von), to: toDateOnly(r.bis) }))
    .filter((b) => b.zone && b.number && (b.from || b.to) && b.status !== 'free')
    .filter((b) => (b.to || b.from) >= today)
    .filter((b) => !covered.has(`${b.zone}:${b.number}:${b.from}:${b.to}`))
    .map((b) => ({ ...b, id: `sheet-${b.zone}-${b.number}-${b.from}-${b.to}`, source: 'sheet-migration' }));

  // Seiten, Push-Abos, VAPID-Schlüssel aus dem Website-Store
  const pages = Object.entries(web.pages || {}).map(([key, content]) => {
    const [lang, slug] = key.includes(':') ? key.split(':') : ['de', key];
    return { id: `${lang}_${slug}`, slug, lang, content: String(content) };
  });
  const crypto = require('crypto');
  const pushSubscriptions = (web.pushSubscriptions || []).filter((s) => s.subscription?.endpoint).map((s) => ({
    id: crypto.createHash('sha256').update(s.subscription.endpoint).digest('hex').slice(0, 40),
    userId: str(s.userId), subscription: s.subscription, createdAt: str(s.createdAt),
  }));
  const vapid = web.settings?.vapid?.publicKey && web.settings?.vapid?.privateKey ? web.settings.vapid : null;

  const plan = {
    inquiries: [...inquiries.values()],
    guests: [...guests.values()],
    prices,
    pitches: [...pitches.values()],
    blocks,
    pages,
    pushSubscriptions,
  };

  console.log('\nGefunden:');
  Object.entries(plan).forEach(([k, v]) => console.log(`  ${k.padEnd(18)} ${v.length}`));
  console.log(`  settings           ${Object.keys(settings).join(', ') || '-'}`);
  console.log(`  vapid              ${vapid ? 'ja' : 'nein'}`);
  if (sheetSettings.some((r) => str(r.key) === 'adminPassword' && str(r.value))) {
    console.log('\n  ⚠ Das Sheet enthält ein Klartext-Admin-Passwort. Es wird NICHT migriert –');
    console.log('    nach der Migration die Zeile im Sheet löschen und das Passwort als kompromittiert betrachten.');
  }

  if (!APPLY) {
    console.log('\nDry-Run – nichts geschrieben. Beispiel-Datensätze:');
    console.log(JSON.stringify({ inquiry: plan.inquiries[0], guest: plan.guests[0], block: plan.blocks[0] }, null, 2));
    console.log('\nMit --apply ausführen, um zu schreiben.');
    return;
  }

  const { col, collectionPrefix, projectId, databaseId } = require('../lib/firebase');
  console.log(`\nSchreibe nach Projekt ${projectId || '(ADC)'} · Datenbank ${databaseId || '(default)'} · Collections ${collectionPrefix}* …`);
  const { db } = require('../lib/firebase');

  const write = async (collection, items) => {
    let written = 0; let skipped = 0;
    for (let i = 0; i < items.length; i += 400) {
      const chunk = items.slice(i, i + 400);
      const refs = chunk.map((item) => col(collection).doc(item.id));
      const snaps = OVERWRITE ? [] : await db.getAll(...refs);
      const batch = db.batch();
      chunk.forEach((item, idx) => {
        if (!OVERWRITE && snaps[idx].exists) { skipped++; return; }
        const { id, ...data } = item;
        batch.set(refs[idx], { ...data, migratedAt: new Date().toISOString() });
        written++;
      });
      await batch.commit();
    }
    console.log(`  ${(collectionPrefix + collection).padEnd(26)} geschrieben ${written}, übersprungen ${skipped}`);
  };

  await write('inquiries', plan.inquiries);
  await write('guests', plan.guests);
  await write('prices', plan.prices);
  await write('pitches', plan.pitches);
  await write('blocks', plan.blocks);
  await write('pages', plan.pages);
  await write('pushSubscriptions', plan.pushSubscriptions);

  const settingsRef = col('settings').doc('main');
  const existingSettings = (await settingsRef.get()).data() || {};
  const settingsToWrite = OVERWRITE ? settings
    : Object.fromEntries(Object.entries(settings).filter(([k]) => existingSettings[k] === undefined));
  if (Object.keys(settingsToWrite).length) await settingsRef.set(settingsToWrite, { merge: true });
  console.log(`  ${collectionPrefix}settings/main  ${Object.keys(settingsToWrite).join(', ') || 'unverändert'}`);

  if (vapid) {
    const vapidRef = col('private').doc('vapid');
    if (OVERWRITE || !(await vapidRef.get()).exists) {
      await vapidRef.set({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, createdAt: new Date().toISOString() });
      console.log(`  ${collectionPrefix}private/vapid  übernommen`);
    }
  }
  console.log('\nFertig.');
};

main().catch((err) => { console.error('Migration fehlgeschlagen:', err.message); process.exit(1); });

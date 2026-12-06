#!/usr/bin/env node
'use strict';

/*
 * Legt einen Admin in Firebase Authentication an (oder macht einen bestehenden
 * Benutzer zum Admin). Das Passwort wird interaktiv abgefragt, nie als Argument.
 *
 *   FIREBASE_PROJECT_ID=mein-projekt node scripts/create-admin.js admin@example.com
 */

const readline = require('readline');

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email.includes('@')) {
  console.error('Aufruf: node scripts/create-admin.js <email>');
  process.exit(1);
}

const askHidden = (question) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
  rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
});

(async () => {
  const { auth } = require('../lib/firebase');
  const { toFirebasePassword, MIN_PASSWORD_LENGTH } = require('../lib/auth');
  let user = await auth.getUserByEmail(email).catch(() => null);

  if (!user) {
    const password = await askHidden(`Neues Passwort (min. ${MIN_PASSWORD_LENGTH} Zeichen): `);
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error('Passwort zu kurz.');
    user = await auth.createUser({ email, password: toFirebasePassword(password), emailVerified: true });
    console.log(`Benutzer angelegt: ${email}`);
  } else {
    console.log(`Benutzer existiert bereits (z. B. aus einem anderen Projekt): ${email} – bekommt zusätzlich Camping-Zugriff.`);
  }

  await auth.setCustomUserClaims(user.uid, { ...(user.customClaims || {}), camping: 'admin' });
  console.log('Admin-Rechte gesetzt. Bestehende Sessions erhalten die Rechte nach erneutem Login.');
})().catch((err) => { console.error('Fehler:', err.message); process.exit(1); });

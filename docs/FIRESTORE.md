# Firestore & Firebase Auth

Camping-App und Website teilen sich **eine** Firestore-Datenbank. Google Sheets,
Apps Script und die lokalen `store.json`-Dateien werden nicht mehr verwendet.

- Zugriff nur serverseitig über das Firebase Admin SDK (Service Account von Cloud Run).
- `firestore.rules` sperrt jeden direkten Client-Zugriff.
- Login über Firebase Authentication (E-Mail/Passwort). Zugriff hat nur, wer den
  Custom Claim `admin: true` hat. Die Server geben ein Firebase-Session-Cookie aus
  (Standard 7 Tage, widerrufbar). Passwort ändern meldet alle Geräte ab.

## Datenmodell

| Collection / Dokument | Inhalt | Schreibt |
|---|---|---|
| `inquiries/{id}` | Buchungs- (`type: booking`) und Kontaktanfragen (`type: contact`). `status`: `new` \| `confirmed` \| `cancelled` \| `done`. Datumsfelder `arrival`/`departure` als `YYYY-MM-DD`, `createdAt` als ISO. Buchungen: `preferredPitchZone`, `preferredPitchNumber`. | Website (neu), beide (Status/Antwort) |
| `guests/{id}` | Eingecheckte Gäste (früher Sheet „Camping“). `stellplatzZone` (`wiese1`, `see`, …), `stellplatznummer`, `arrival`, `departure`, `paid`, `notes`. Check-out löscht das Dokument. | App |
| `pitches/{zone-nummer}` | Stellplätze: `zone`, `zoneLabel`, `number`, `status` (Grundstatus), `active`. | Website-Admin |
| `blocks/{id}` | Manuelle Sperren mit Zeitraum (`zone`, `number`, `status`, `from`, `to`). Aus der Migration der datierten „Spots“-Zeilen. | Migration / manuell |
| `prices/{key}` | Preise inkl. `sort`. | Website-Admin |
| `settings/main` | `siteName`, `bookingRecipientEmail`, `bookingPhone`, `senderName`, `cc`. **Kein Passwort.** | beide |
| `pages/{lang}_{slug}` | Überschriebene Seiteninhalte (HTML). | Website-Admin |
| `pushSubscriptions/{hash}` | Web-Push-Abos der Admins. | Website |
| `private/vapid` | VAPID-Schlüssel für Web Push (nur Server). | Website |

Belegung eines Stellplatzes = Gast (`occupied`) + bestätigte Buchung (`reserved`) + Sperre.
Es gibt keine separat gepflegte „Spots“-Liste mehr, die auseinanderlaufen kann.

Bild-Uploads der Website liegen im Cloud-Storage-Bucket (`STORAGE_BUCKET`) unter `uploads/`
und werden über `/uploads/<datei>` vom Server ausgeliefert.

## Umstellung (einmalig)

Voraussetzung: `gcloud` mit eigenem Login, keine Service-Account-Keys.

```bash
gcloud auth application-default login
export FIREBASE_PROJECT_ID=<projekt-id>
export FIRESTORE_DATABASE_ID=<datenbank-id>   # leer lassen für (default)
```

1. **Firebase Authentication aktivieren** (Konsole → Authentication → E-Mail/Passwort).
2. **Admin anlegen:** `npm run create-admin -- admin@deine-domain.at` (Passwort wird abgefragt).
3. **Rules deployen:** in `firebase.json` die `database` auf die eigene Datenbank-ID setzen, dann
   `npx firebase-tools deploy --only firestore --project <projekt-id>`.
4. **Migration testen (Dry-Run):**
   ```bash
   gsutil cp gs://<website-bucket>/data/store.json ./website.store.json   # falls vorhanden
   npm run migrate -- --sheet-url "<Apps-Script-URL>" --website-store ./website.store.json
   ```
5. **Schreiben:** gleicher Befehl mit `--apply`. Mehrfach ausführbar, bestehende Dokumente
   werden übersprungen (`--overwrite` erzwingt Überschreiben).
6. **Deployen** (beide Services, siehe `deploy/google-cloud/`).
7. **Aufräumen:** Zeile `adminPassword` im Sheet „Einstellungen“ löschen, Apps-Script-Deployment
   deaktivieren, Sheet archivieren. Das alte Admin-Passwort gilt als kompromittiert.

Zwischen Schritt 5 und 6 eingehende Anfragen landen noch im Sheet. Daher Schritt 5 direkt vor
Schritt 6 erneut ausführen (idempotent), oder kurz nach dem Deploy noch einmal.

## Lokal entwickeln

```bash
npx firebase-tools emulators:start --only firestore,auth --project demo-camping
FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
FIREBASE_PROJECT_ID=demo-camping npm start
```

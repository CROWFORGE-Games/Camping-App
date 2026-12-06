# Firestore & Firebase Auth

Camping-App und Website teilen sich **eine** Firestore-Datenbank. Google Sheets,
Apps Script und die lokalen `store.json`-Dateien werden nicht mehr verwendet.

Die Datenbank `(default)` im Projekt wird **mit anderen Projekten geteilt**. Deshalb:

- Alle Camping-Collections haben das Präfix `camping_` (änderbar über `FIRESTORE_COLLECTION_PREFIX`).
  Bestehende Collections (`games`, `crowforge_*`, `autodev*`, `dashboard*` …) werden nie angefasst.
- Zugriff nur serverseitig über das Firebase Admin SDK (Service Account von Cloud Run); das umgeht
  die Security Rules. **Die bestehenden Firestore-Rules werden nicht verändert** – dieses Repo
  deployt bewusst keine Rules, weil das die anderen Projekte treffen würde. Empfehlung: in den
  vorhandenen Rules sicherstellen, dass `camping_*` für Clients nicht freigegeben ist
  (`match /{document=**} { allow ...: if true; }` wäre ein Leck).
- Login über Firebase Authentication (E-Mail/Passwort), ebenfalls projektweit geteilt. Zugriff hat
  nur, wer den eigenen Custom Claim `camping: "admin"` bzw. `"editor"` hat – andere Claims
  bleiben erhalten, ein bestehendes Konto aus einem anderen Projekt bekommt also nur zusätzlich
  Camping-Zugriff. Die Server geben ein Firebase-Session-Cookie aus (Standard 7 Tage, widerrufbar).
  Passwort ändern meldet das Konto überall ab, auch in anderen Apps mit demselben Konto.

## Datenmodell

| Collection / Dokument (ohne Präfix `camping_`) | Inhalt | Schreibt |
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
Beim Einchecken aus einer Buchung setzt die App die Anfrage auf `done` (der Gast mit `bookingId`
ersetzt die Reservierung). Bestätigen und Einchecken prüfen Überschneidungen und liefern `409`,
wenn der Platz im Zeitraum vergeben ist; mit `force: true` kann bewusst übersteuert werden.
Es gibt keine separat gepflegte „Spots“-Liste mehr, die auseinanderlaufen kann.

Bild-Uploads der Website liegen im Cloud-Storage-Bucket (`STORAGE_BUCKET`) unter `uploads/`
und werden über `/uploads/<datei>` vom Server ausgeliefert.

## Umstellung (einmalig)

Voraussetzung: `gcloud` mit eigenem Login, keine Service-Account-Keys.

```bash
gcloud auth application-default login
export FIREBASE_PROJECT_ID=crowforge-platform
# FIRESTORE_DATABASE_ID nicht setzen → (default)
```

0. **Absichern (geteilte DB!):** Point-in-time recovery und Delete protection einschalten,
   täglichen Backup-Plan anlegen:
   ```bash
   gcloud firestore databases update --database="(default)" --enable-pitr --delete-protection --project crowforge-platform
   gcloud firestore backups schedules create --database="(default)" --recurrence=daily --retention=7d --project crowforge-platform
   ```
1. **Firebase aktivieren und Auth einschalten:** In der Cloud-Konsole bei Firestore auf „Enable Firebase“
   klicken (bzw. console.firebase.google.com → Projekt hinzufügen → bestehendes Projekt `crowforge-platform`
   wählen). Das fügt nur Firebase-Dienste hinzu; Firestore-Daten und die bestehenden Rules (deny-all)
   bleiben unverändert, Rules ändern sich erst beim Veröffentlichen/Deployen. Danach in der Firebase-Konsole
   Authentication → Sign-in method → E-Mail/Passwort aktivieren. Den Web-API-Key (`FIREBASE_WEB_API_KEY`)
   findest du unter Projekteinstellungen → Allgemein. In der Firebase-Konsole die Rules nicht anfassen.
2. **Admin anlegen:** `npm run create-admin -- admin@deine-domain.at` (Passwort wird abgefragt).
3. **Rules prüfen (nicht deployen):** sicherstellen, dass die bestehenden Rules `camping_*` nicht für Clients öffnen.
4. **Migration testen (Dry-Run):**
   ```bash
   gsutil cp gs://<website-bucket>/data/store.json ./website.store.json   # falls vorhanden
   npm run migrate -- --sheet-url "<Apps-Script-URL>" --website-store ./website.store.json
   ```
5. **Schreiben:** gleicher Befehl mit `--apply`. Mehrfach ausführbar, bestehende Dokumente
   werden übersprungen (`--overwrite` erzwingt Überschreiben).
6. **Deployen** (beide Services, Region `europe-west1`, Services `camping-app` und `camping-website`):
   ```
   pwsh ./deploy/google-cloud/deploy.ps1 -FirebaseWebApiKey <key> -AdminEmail <mail>            # Camping-App
   pwsh ./deploy/google-cloud/deploy.ps1 -BucketName <state-bucket> -FirebaseWebApiKey <key> -AdminEmail <mail>  # Website
   ```
   Bestehende Variablen/Secrets (z. B. `RESEND_API_KEY`) bleiben erhalten. Der Service `campiing-app`
   (Tippfehler-Duplikat) wird nicht angefasst – nach dem Test prüfen und ggf. löschen.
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

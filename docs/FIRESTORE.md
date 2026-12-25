# Firestore & Firebase Auth

Camping-App und Website teilen sich **eine** Firestore-Datenbank (`crowforge-platform`, `(default)`,
europe-west1).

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
| `inquiries/{id}` | Buchungs- (`type: booking`) und Kontaktanfragen (`type: contact`). `status`: `new` \| `confirmed` \| `cancelled` \| `done`. Datumsfelder `arrival`/`departure` als `YYYY-MM-DD`, `createdAt` als ISO. `lang`: `de`\|`en` (Formularsprache). Buchungen: `preferredPitchZone`, `preferredPitchNumber`. `mail.notify` / `mail.guest`: `{ status: sent\|failed\|disabled, at, error }` (Website-Mails). | Website (neu), beide (Status/Antwort) |
| `guests/{id}` | Gäste (Gästeverzeichnis). `status` (`active` \| `checkedOut`), `stellplatzZone` (`wiese1`, `see`, …), `stellplatznummer`, `arrival`, `departure`, `price` (leer = berechnet), `paid`, `paidAt`, `paymentMethod`, `notes`, Gästeblatt: `birthDate`, `gender`, `nationality`, `street`, `zip`, `city`, `country`, `docType`, `docNumber`, `docIssueDate`, `docAuthority`, `companions[{name, birthDate}]`. Check-out setzt `status: checkedOut` (bleibt 7 Jahre als Gästeverzeichnis); ausgecheckte Gäste belegen keinen Platz. | App |
| `pitches/{zone-nummer}` | Stellplätze: `zone`, `zoneLabel`, `number`, `status` (Grundstatus), `active`. | Website-Admin |
| `blocks/{id}` | Manuelle Sperren mit Zeitraum (`zone`, `number`, `status`, `from`, `to`). | manuell |
| `prices/{key}` | Preise inkl. `sort`, optional `labelEn`. Pflicht-Schlüssel für den Preisrechner: `adult`, `touristTaxAdult`, `child`, `seeNight`, `seeWeek`, `oneNightHighSeason`. App liest sie für den Preisrechner. | Website-Admin |
| `content/site` | Website-Inhalte, nur Abweichungen von den HTML-Vorlagen: `texts.{key}.{de,en}`, `images.{key}`, `pitchPositions.{zone}.{nr}`. | Website-Admin |
| `settings/main` | `siteName`, `bookingRecipientEmail`, `bookingPhone`, `senderName`, `cc`, `receiptHeader`, `receiptFooter`, `guestMailSubjectDe/En`, `guestMailTextDe/En` (Bestätigungsmail an Gäste, leer = Standard aus `lib/guest-mail.js`). Felder und Standardwerte: `lib/settings.js`, Oberfläche: `settings-editor.js` (beide Dateien in beiden Repos gleich halten). Gespeichert werden nur geänderte Felder. **Kein Passwort.** | beide |
| `settings/demo` | Schalter für den Demomodus der App (`enabled`). | App |
| `demo_guests/{id}`, `demo_inquiries/{id}` | Testdaten des Demomodus, Aufbau wie `guests`/`inquiries`. Werden beim Ein-/Ausschalten ersetzt bzw. gelöscht; die Website liest sie nicht. Mail-Adresse kommt aus `DEMO_EMAIL` (Pflicht für den Demomodus). | App |
| `pages/{lang}_{slug}` | Veraltet (ganze Seiten-HTML), wird nicht mehr gelesen. | – |
| `pushSubscriptions/{hash}` | Web-Push-Abos der Admins. | Website |
| `private/vapid` | VAPID-Schlüssel für Web Push (nur Server). | Website |

Belegung eines Stellplatzes = Gast (`occupied`) + bestätigte Buchung (`reserved`) + Sperre.
Beim Einchecken aus einer Buchung setzt die App die Anfrage auf `done` (der Gast mit `bookingId`
ersetzt die Reservierung). Bestätigen und Einchecken prüfen Überschneidungen und liefern `409`,
wenn der Platz im Zeitraum vergeben ist; mit `force: true` kann bewusst übersteuert werden.
Es gibt keine separat gepflegte Belegungsliste, die auseinanderlaufen kann.

Bild-Uploads der Website liegen im Cloud-Storage-Bucket (`STORAGE_BUCKET`) unter `uploads/`
und werden über `/uploads/<datei>` vom Server ausgeliefert.

## Einrichtung / Betrieb

Voraussetzung: `gcloud` mit eigenem Login, keine Service-Account-Keys.

```bash
gcloud auth application-default login
export FIREBASE_PROJECT_ID=crowforge-platform
```

- **Absicherung:** Point-in-time recovery, Delete protection und tägliches Backup (7 Tage) sind aktiv.
  Prüfen: `gcloud firestore databases describe --database="(default)"`.
- **Auth:** Firebase Authentication mit E-Mail/Passwort. Web-API-Key unter Projekteinstellungen → Allgemein.
  In der Firebase-Konsole die Rules nicht anfassen.
- **Admin anlegen:** `npm run create-admin -- admin@deine-domain.at` (Passwort wird abgefragt, ab 4 Zeichen).
  Nicht in der Firebase-Konsole anlegen: dort fehlt der Claim und kurze Passwörter gehen nicht.
- **Deploy** (Region `europe-west1`, Services `camping-app` und `camping-website`):
  ```
  pwsh ./deploy/google-cloud/deploy.ps1 -FirebaseWebApiKey <key> -AdminEmail <mail>            # Camping-App
  pwsh ./deploy/google-cloud/deploy.ps1 -BucketName <bucket> -FirebaseWebApiKey <key> -AdminEmail <mail>  # Website
  ```
  Bestehende Variablen/Secrets (z. B. `SMTP_PASS`) bleiben erhalten.

## Lokal entwickeln

```bash
npx firebase-tools emulators:start --only firestore,auth --project demo-camping
FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
FIREBASE_PROJECT_ID=demo-camping npm start
```

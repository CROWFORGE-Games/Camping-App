# Deploy der Camping-App auf Cloud Run (Daten in Firestore, Login über Firebase Auth).
# Voraussetzung: gcloud mit eigenem Login. Es werden keine Service-Account-Keys erzeugt.
param(
  [string]$ProjectId = "crowforge-platform",
  [string]$Region = "europe-west1",
  [string]$ServiceName = "camping-app",
  [string]$ServiceAccountName = "camping-app-runner",
  [string]$FirestoreDatabaseId = "",
  [Parameter(Mandatory = $true)][string]$FirebaseWebApiKey,
  [string]$AdminEmail = "",
  # E-Mail per SMTP über das Postfach beim Hoster (all-inkl: Server aus der KAS-Übersicht des Postfachs)
  [string]$SmtpHost = "",
  [string]$SmtpPort = "465",
  [string]$SmtpUser = "",
  [string]$MailFromName = "Hiasen Hof",
  # Name eines bestehenden Secrets im Secret Manager mit dem Postfach-Passwort (optional)
  [string]$SmtpPasswordSecret = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$ServiceAccountEmail = "$ServiceAccountName@$ProjectId.iam.gserviceaccount.com"

gcloud config set project $ProjectId

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com `
  firestore.googleapis.com identitytoolkit.googleapis.com secretmanager.googleapis.com iam.googleapis.com

$saExists = gcloud iam service-accounts list --filter="email:$ServiceAccountEmail" --format="value(email)"
if (-not $saExists) {
  gcloud iam service-accounts create $ServiceAccountName --display-name="Camping App Cloud Run"
}

# Firestore lesen/schreiben + Session-Cookies prüfen/erstellen
foreach ($role in @("roles/datastore.user", "roles/firebaseauth.admin")) {
  gcloud projects add-iam-policy-binding $ProjectId --member="serviceAccount:$ServiceAccountEmail" --role=$role --condition=None | Out-Null
}

# Nur diese Variablen setzen/aktualisieren – bereits gesetzte (z. B. SMTP_PASS) bleiben erhalten.
$envVars = @(
  "NODE_ENV=production",
  "FIREBASE_PROJECT_ID=$ProjectId",
  "FIRESTORE_DATABASE_ID=$FirestoreDatabaseId",
  "FIREBASE_WEB_API_KEY=$FirebaseWebApiKey",
  "ADMIN_EMAIL=$AdminEmail",
  "SMTP_HOST=$SmtpHost",
  "SMTP_PORT=$SmtpPort",
  "SMTP_USER=$SmtpUser",
  "MAIL_FROM_NAME=$MailFromName"
)
# Leere Werte nicht setzen, sonst würden bestehende Werte (z. B. SMTP_HOST) überschrieben.
$envVars = @($envVars | Where-Object { $_ -notmatch '=$' })

$deployArgs = @(
  "run", "deploy", $ServiceName,
  "--source", $ProjectRoot,
  "--region", $Region,
  "--service-account", $ServiceAccountEmail,
  "--allow-unauthenticated",
  "--port", "8080",
  "--max-instances", "3",
  "--update-env-vars", ($envVars -join ","),
  # Alte Resend-Konfiguration entfernen
  "--remove-env-vars", "RESEND_FROM_EMAIL,RESEND_FROM_NAME",
  "--remove-secrets", "RESEND_API_KEY"
)
if ($SmtpPasswordSecret) {
  gcloud secrets add-iam-policy-binding $SmtpPasswordSecret --member="serviceAccount:$ServiceAccountEmail" --role="roles/secretmanager.secretAccessor" | Out-Null
  $deployArgs += @("--update-secrets", "SMTP_PASS=$($SmtpPasswordSecret):latest")
}

& gcloud @deployArgs
if ($LASTEXITCODE -ne 0) {
  throw "gcloud run deploy fehlgeschlagen (Exit-Code $LASTEXITCODE)."
}
Write-Host "Deployment abgeschlossen."

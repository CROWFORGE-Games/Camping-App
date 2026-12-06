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
  [string]$ResendFromEmail = "",
  [string]$ResendFromName = "Hiasen Hof",
  # Name eines bestehenden Secrets im Secret Manager mit dem Resend-API-Key (optional)
  [string]$ResendApiKeySecret = ""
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

# Nur diese Variablen setzen/aktualisieren – bereits gesetzte (z. B. RESEND_API_KEY) bleiben erhalten.
$envVars = @(
  "NODE_ENV=production",
  "FIREBASE_PROJECT_ID=$ProjectId",
  "FIRESTORE_DATABASE_ID=$FirestoreDatabaseId",
  "FIREBASE_WEB_API_KEY=$FirebaseWebApiKey",
  "ADMIN_EMAIL=$AdminEmail",
  "RESEND_FROM_EMAIL=$ResendFromEmail",
  "RESEND_FROM_NAME=$ResendFromName"
)
# Leere Werte nicht setzen, sonst würden bestehende Werte (z. B. RESEND_FROM_EMAIL) überschrieben.
$envVars = @($envVars | Where-Object { $_ -notmatch '=$' })

$deployArgs = @(
  "run", "deploy", $ServiceName,
  "--source", $ProjectRoot,
  "--region", $Region,
  "--service-account", $ServiceAccountEmail,
  "--allow-unauthenticated",
  "--port", "8080",
  "--max-instances", "3",
  "--update-env-vars", ($envVars -join ",")
)
if ($ResendApiKeySecret) {
  gcloud secrets add-iam-policy-binding $ResendApiKeySecret --member="serviceAccount:$ServiceAccountEmail" --role="roles/secretmanager.secretAccessor" | Out-Null
  $deployArgs += @("--set-secrets", "RESEND_API_KEY=$($ResendApiKeySecret):latest")
}

& gcloud @deployArgs
if ($LASTEXITCODE -ne 0) {
  throw "gcloud run deploy fehlgeschlagen (Exit-Code $LASTEXITCODE)."
}
Write-Host "Deployment abgeschlossen."

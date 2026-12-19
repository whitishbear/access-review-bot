# Builds this repo's .env from the Northwind Lab's Terraform output
# (access_review_env, plus access_review_entra_env if Entra ID is applied),
# with a random session secret.
#
#   .\scripts\write-env.ps1                              # lab in ..\iam-lab
#   .\scripts\write-env.ps1 -LabPath C:\Users\Admin\iam-lab
param(
  [string] $LabPath = (Join-Path $PSScriptRoot '..\..\iam-lab'),
  [switch] $Force
)
$ErrorActionPreference = 'Stop'

$envFile = Join-Path $PSScriptRoot '..\.env'
if ((Test-Path $envFile) -and -not $Force) {
  throw ".env already exists. Use -Force to overwrite it (this also makes a new session secret)."
}
if (-not (Test-Path (Join-Path $LabPath 'terraform\keycloak'))) { throw "No iam-lab at $LabPath. Pass -LabPath." }

# Terraform needs the lab's .env (Keycloak provider credentials, Brevo key).
. (Join-Path $LabPath 'scripts\load-env.ps1')
$out = terraform "-chdir=$(Join-Path $LabPath 'terraform\keycloak')" output -raw access_review_env
if ($LASTEXITCODE -ne 0 -or -not $out) { throw "No access_review_env output. Apply terraform/keycloak in the lab first." }

$entra = $null
if (Test-Path (Join-Path $LabPath 'terraform\entra\terraform.tfstate')) {
  $entra = terraform "-chdir=$(Join-Path $LabPath 'terraform\entra')" output -raw access_review_entra_env 2>$null
  if ($LASTEXITCODE -ne 0) { $entra = $null }
}

function New-Secret { -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ }) }
$hrCsv = (Resolve-Path (Join-Path $LabPath 'hr\employees.csv')).Path -replace '\\', '/'

$lines = @(
  '# Written by scripts/write-env.ps1. Never commit this file.'
  'REVIEW_PUBLIC_URL=http://localhost:3007'
  "SESSION_SECRET=$(New-Secret)"
  "HR_CSV=$hrCsv"
  'DORMANT_DAYS=90'
  'AUTO_START_EVERY_DAYS=0'
  'REPORT_PUBLIC=off'
  'MAIL_MODE=outbox'
  ''
  '# For MAIL_MODE=smtp: the same Brevo login and key as the lab.'
  "SMTP_USER=$env:TF_VAR_brevo_smtp_login"
  "SMTP_PASS=$env:TF_VAR_brevo_smtp_key"
  ''
  '# Okta (optional): https://<org>.okta.com and an API token.'
  'OKTA_ORG_URL='
  'OKTA_REVIEW_TOKEN='
  ''
  '# --- from terraform output access_review_env ---'
) + ($out -split "`r?`n" | Where-Object { $_ })
if ($entra) {
  $lines += @('', '# --- from terraform output access_review_entra_env ---') + ($entra -split "`r?`n" | Where-Object { $_ })
}

Set-Content -Path $envFile -Value $lines -Encoding ascii
Write-Host "Wrote $((Resolve-Path $envFile).Path)$(if ($entra) { ' (with Entra ID)' })"

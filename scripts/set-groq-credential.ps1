# Run interactively in Windows PowerShell 5.1 or PowerShell 7.
#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        $dockerBin = Join-Path $env:ProgramFiles 'Docker/Docker/resources/bin'
        $env:Path = "$dockerBin;$env:Path"
    }
    $secureKey = Read-Host 'Paste the complete Groq API key, without the Bearer prefix' -AsSecureString
    try {
        $keyPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
        try {
            $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPointer).Trim()
        } finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPointer)
        }
    } finally {
        $secureKey.Dispose()
    }
    if ($key -cnotmatch '^gsk_[A-Za-z0-9_-]+$') {
        throw 'The value must be the complete Groq key starting with gsk_.'
    }
    $originalProtocol = [Net.ServicePointManager]::SecurityProtocol
    try {
        if ($PSVersionTable.PSEdition -eq 'Desktop') {
            [Net.ServicePointManager]::SecurityProtocol = $originalProtocol -bor [Net.SecurityProtocolType]::Tls12
        }
        $response = Invoke-WebRequest -Uri 'https://api.groq.com/openai/v1/models' `
            -Headers @{ Authorization = "Bearer $key" } -UseBasicParsing -TimeoutSec 25
        $statusCode = [int]$response.StatusCode
    } catch {
        if (-not $_.Exception.Response) {
            throw 'Could not reach the Groq model endpoint. The n8n credential was not changed.'
        }
        $statusCode = [int]$_.Exception.Response.StatusCode
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $originalProtocol
    }
    if ($statusCode -ne 200) {
        throw "Groq returned HTTP $statusCode. The n8n credential was not changed."
    }

    $importCode = @'
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/home/node/.n8n/database.sqlite', { readOnly: true });
const existing = db.prepare('SELECT id, name, type FROM credentials_entity WHERE name=? AND type=?')
  .all('CoachVault Groq Free Tier', 'httpHeaderAuth');
if (existing.length !== 1) {
  console.error('Expected exactly one existing CoachVault Groq Free Tier Header Auth credential.');
  process.exit(1);
}
const key = fs.readFileSync(0, 'utf8').trim();
if (!/^gsk_[A-Za-z0-9_-]+$/.test(key)) {
  console.error('The secure input was not received in the expected format.');
  process.exit(1);
}
const dir = fs.mkdtempSync('/dev/shm/coachvault-credential-');
try {
  const path = dir + '/credential.json';
  const data = { name: 'Authorization', value: 'Bearer ' + key };
  fs.writeFileSync(path, JSON.stringify([{ ...existing[0], data }]), { mode: 0o600 });
  const imported = spawnSync('n8n', ['import:credentials', '--input=' + path], { stdio: 'ignore' });
  if (imported.status !== 0) {
    console.error('n8n did not import the credential.');
    process.exitCode = 1;
  } else {
    console.log('Saved the validated Groq credential in n8n using its existing ID.');
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
'@
    $code = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($importCode))
    $key | docker compose exec -T n8n node -e "eval(Buffer.from('$code','base64').toString('utf8'))"
    if ($LASTEXITCODE -ne 0) { throw 'The n8n credential update failed.' }
} finally {
    Remove-Variable key, response -ErrorAction SilentlyContinue
    Pop-Location
}

$ErrorActionPreference = 'Stop'
$envPath = Join-Path $PSScriptRoot '../.env'
if (Test-Path -LiteralPath $envPath) {
    Write-Output 'Using the existing .env file.'
    return
}
function New-LocalSecret {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) }
    finally { $rng.Dispose() }
    return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}
@(
    "POSTGRES_PASSWORD=$(New-LocalSecret)"
    "N8N_ENCRYPTION_KEY=$(New-LocalSecret)"
) | Set-Content -LiteralPath $envPath -Encoding ascii
Write-Output 'Created .env with unique local secrets.'

param(
    [ValidateSet('snapshot', 'retrieval')]
    [string]$Check = 'snapshot'
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Invoke-VaultQuery([string]$Sql) {
    $result = docker compose exec -T postgres psql -X -A -t -v ON_ERROR_STOP=1 -U coaching -d coaching -c $Sql
    if ($LASTEXITCODE -ne 0) { throw 'Postgres query failed.' }
    return ($result | ConvertFrom-Json)
}

if ($Check -eq 'snapshot') {
    $snapshot = Invoke-VaultQuery @'
SELECT json_build_object(
  'extensions', (SELECT extversion FROM pg_extension WHERE extname = 'vector'),
  'index', (SELECT indexdef FROM pg_indexes WHERE indexname = 'knowledge_vault_cosine_idx'),
  'dimensions', (SELECT json_agg(DISTINCT vector_dims(embedding)) FROM knowledge_vault),
  'frameworks', (SELECT json_object_agg(f.session_id, f.names) FROM (
    SELECT session_id, array_agg(metadata->>'name' ORDER BY id) AS names
    FROM knowledge_vault WHERE stream_type = 'framework' GROUP BY session_id
  ) f),
  'duplicate_chunks', (SELECT count(*) FROM (
    SELECT session_id, stream_type, content
    FROM knowledge_vault GROUP BY 1, 2, 3 HAVING count(*) > 1
  ) duplicates),
  'vault', (SELECT json_agg(v ORDER BY v.session_id, v.stream_type) FROM (
    SELECT session_id, stream_type, count(*) AS chunks,
           min(char_length(content)) AS min_chars, max(char_length(content)) AS max_chars,
           array_agg(id ORDER BY id) AS ids
    FROM knowledge_vault GROUP BY session_id, stream_type
  ) v),
  'rejections', (SELECT json_agg(r ORDER BY r.session_id) FROM (
    SELECT session_id, meeting_type, confidence_score, reason FROM rejection_archive
  ) r)
);
'@
    $snapshot | ConvertTo-Json -Depth 10
    if (-not $snapshot.extensions -or $snapshot.index -notmatch 'USING hnsw.*vector_cosine_ops') {
        throw 'pgvector or the HNSW cosine index is missing.'
    }
    if (@($snapshot.dimensions).Count -ne 1 -or $snapshot.dimensions[0] -ne 1024) {
        throw 'All stored vectors must have 1,024 dimensions.'
    }
    if ('Completion with Integrity' -notin @($snapshot.frameworks.'SES-101') -or
        'Table and Shoulder Test' -notin @($snapshot.frameworks.'SES-102')) {
        throw 'Expected framework names were not extracted.'
    }
    if ($snapshot.duplicate_chunks -ne 0) { throw 'The vault has duplicate chunk text.' }
    if (@($snapshot.vault).Count -ne 4 -or @($snapshot.rejections).Count -ne 2) {
        throw 'Expected four session/stream groups and two archived sessions.'
    }
    foreach ($id in @('SES-101', 'SES-102')) {
        $rows = @($snapshot.vault | Where-Object { $_.session_id -eq $id })
        $voice = @($rows | Where-Object { $_.stream_type -eq 'voice_sample' })
        if ($rows.Count -ne 2 -or $voice.Count -ne 1 -or $voice[0].min_chars -lt 400 -or $voice[0].max_chars -gt 700) {
            throw "Both streams and valid voice chunk lengths are required for $id."
        }
    }
    $expected = @{ 'SES-103' = 'Internal Operations'; 'SES-104' = 'Sales Discovery' }
    foreach ($row in $snapshot.rejections) {
        if ($expected[$row.session_id] -ne $row.meeting_type -or $row.reason -ne 'meeting_type') {
            throw "Unexpected rejection decision for $($row.session_id)."
        }
    }
    return
}

$checks = @(
    @{ question = 'Hello!'; route = 'greeting' },
    @{ question = 'How should I approach an underperforming VP?'; route = 'grounded'; session = 'SES-102'; framework = 'Table and Shoulder Test' },
    @{ question = 'How do I set standards for my team without micromanaging?'; route = 'grounded'; session = 'SES-101'; framework = 'Completion with Integrity' },
    @{ question = 'How do I fix my database index?'; route = 'no_match' }
)
$failures = @()
foreach ($case in $checks) {
    try {
        $reply = Invoke-RestMethod -TimeoutSec 600 -Method Post -Uri 'http://localhost:5678/webhook/coaching' `
            -ContentType 'application/json' -Body (@{ question = $case.question } | ConvertTo-Json -Compress)
        [ordered]@{ question = $case.question; reply = $reply } | ConvertTo-Json -Depth 10
        if ($reply.route -ne $case.route -or -not $reply.answer) {
            throw "Expected route '$($case.route)' and a nonempty answer."
        }
        if ($case.session -and ($case.session -notin @($reply.sources.session_id))) {
            throw "Expected a retrieved source from $($case.session)."
        }
        if ($case.framework -and $reply.answer -notmatch [regex]::Escape($case.framework)) {
            throw "Expected the answer to apply the $($case.framework)."
        }
        if ($case.framework -and $reply.answer -notmatch '[.!?]$') {
            throw 'The coaching answer ended mid-sentence.'
        }
        if ($case.framework -and $reply.synthesis -notin @('generated', 'evidence_fallback')) {
            throw 'Expected the reply to identify whether the answer was generated.'
        }
        if ($case.route -eq 'no_match' -and $reply.answer -cne 'No documented coaching frameworks match this topic.') {
            throw 'Fallback text differs from the assessment.'
        }
    } catch {
        $failures += "'$($case.question)' $($_.Exception.Message)"
    }
}
if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }

# Verify automatic orchestration on card move (ASCII only, PowerShell 5 safe).
$ErrorActionPreference = 'Stop'
$root = 'E:\zephyr-kanban'
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$db = Join-Path $env:TEMP ("zk-auto-$suffix.db")
$proj = Join-Path $env:TEMP ("zk-auto-proj-$suffix")
New-Item -ItemType Directory -Path $proj -Force | Out-Null
Set-Content -Path (Join-Path $proj 'README.md') -Value 'line one' -Encoding utf8
New-Item -ItemType Directory -Path (Join-Path $proj 'docs') -Force | Out-Null
Set-Content -Path (Join-Path $proj 'docs\guide.md') -Value '# guide' -Encoding utf8
Push-Location $proj
git init -q 2>$null
git add -A 2>$null
git -c user.email=a@b -c user.name=t commit -qm init 2>$null
Pop-Location

Write-Output "db=$db"
$bin = Join-Path $root 'packages\cli\dist\bin.mjs'
$log = Join-Path $env:TEMP "zk-auto-$suffix.log"
$proc = Start-Process -FilePath 'node' -ArgumentList @($bin, 'web', '--database', $db, '--port', '4211', '--adapter', 'claude') -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err" -WindowStyle Hidden

try {
  $base = 'http://127.0.0.1:4211'
  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 700
    try { Invoke-RestMethod "$base/api/v1/health" | Out-Null; $ready = $true; break } catch { }
  }
  if (-not $ready) {
    Write-Output 'NOT_READY'
    Get-Content $log -Tail 20 -ErrorAction SilentlyContinue
    exit 1
  }

  $projBody = ConvertTo-Json @{ name = 'Auto'; path = $proj }
  $p = Invoke-RestMethod "$base/api/v1/projects" -Method Post -ContentType 'application/json' -Body $projBody
  $projectId = $p.project.id
  $setBody = ConvertTo-Json @{ orchestrationEnabled = $true; orchestrationMaxWorkers = 2 }
  Invoke-RestMethod "$base/api/v1/settings" -Method Put -ContentType 'application/json' -Body $setBody | Out-Null
  Write-Output "projectId=$projectId orchestration=enabled"

  $cardBody = ConvertTo-Json @{
    projectId = $projectId
    type = 'task'
    title = 'count markdown files under docs'
    body = 'Read-only: count how many markdown files exist under docs and list their line counts. Do not modify any file.'
    columnKey = 'ready'
  }
  $card = Invoke-RestMethod "$base/api/v1/cards" -Method Post -ContentType 'application/json' -Body $cardBody
  $cardId = $card.card.id
  Write-Output "cardId=$cardId"

  $trBody = ConvertTo-Json @{ toColumnKey = 'dev'; requestId = [guid]::NewGuid().ToString(); triggeredBy = 'drag' }
  Invoke-RestMethod "$base/api/v1/cards/$cardId/transitions" -Method Post -ContentType 'application/json' -Body $trBody | Out-Null
  Write-Output 'moved_to_dev'

  $found = $false
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 4
    $d = Invoke-RestMethod "$base/api/v1/cards/$cardId"
    $grouped = @($d.executions | Where-Object { $_.runGroupId })
    if ($grouped.Count -ge 2) {
      $roles = ($grouped | ForEach-Object { $_.runRole }) -join ','
      Write-Output "AUTO_ORCHESTRATION_DETECTED roles=$roles group=$($grouped[0].runGroupId)"
      $found = $true
      break
    }
    if ($i % 5 -eq 0) {
      $state = ($grouped | ForEach-Object { $_.runRole + ':' + $_.status }) -join ' '
      Write-Output "waiting grouped=$($grouped.Count) state=$state"
    }
  }
  if (-not $found) { Write-Output 'AUTO_ORCHESTRATION_NOT_DETECTED' }

  for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Seconds 4
    $d = Invoke-RestMethod "$base/api/v1/cards/$cardId"
    $grouped = @($d.executions | Where-Object { $_.runGroupId })
    $running = @($grouped | Where-Object { $_.status -eq 'running' -or $_.status -eq 'pending' })
    if ($grouped.Count -gt 0 -and $running.Count -eq 0) { break }
  }

  $d = Invoke-RestMethod "$base/api/v1/cards/$cardId"
  $grouped = @($d.executions | Where-Object { $_.runGroupId })
  Write-Output "FINAL_GROUP_COUNT=$($grouped.Count)"
  foreach ($e in $grouped) {
    Write-Output ("  role={0} status={1} adapter={2}" -f $e.runRole, $e.status, $e.adapterType)
  }
  $dec = Invoke-RestMethod "$base/api/v1/routing-decisions?projectId=$projectId"
  Write-Output "DECISIONS=$($dec.decisions.Count)"
  foreach ($x in $dec.decisions) {
    Write-Output ("  purpose={0} mode={1} adapter={2}" -f $x.purpose, $x.mode, $x.adapter)
  }
  $st = (Invoke-RestMethod "$base/api/v1/settings").settings
  Write-Output ("WRITE_CLASS_DEV=" + $st.writeClassByPurpose.development)
  Write-Output ("WRITE_CLASS_DOC=" + $st.writeClassByPurpose.'document-edit')
  Write-Output ("DOC_SCOPES=" + ($st.docWriteScopes -join ';'))
} finally {
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item $db, "$db-shm", "$db-wal" -ErrorAction SilentlyContinue
  Remove-Item $proj -Recurse -Force -ErrorAction SilentlyContinue
}

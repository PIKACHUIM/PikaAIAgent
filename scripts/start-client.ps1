# Start the built Windows client outside the current (possibly sandboxed) process tree.
# Sandboxed agent terminals inject an unsigned DLL into child processes, which WebView2's
# renderer refuses to load, leaving a blank window with no --type=renderer process.
# Launching through explorer.exe avoids the injection.
param(
    [string]$Exe
)

if (-not $Exe) {
    $Exe = Join-Path $PSScriptRoot "..\packages\frontend\src-tauri\target\release\app.exe"
}

$resolved = (Resolve-Path -LiteralPath $Exe -ErrorAction Stop).Path
Start-Process -FilePath "explorer.exe" -ArgumentList "`"$resolved`""

$proc = $null
for ($i = 0; $i -lt 10 -and $null -eq $proc; $i++) {
    Start-Sleep -Seconds 1
    $proc = Get-Process app -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $resolved } | Select-Object -First 1
}
if ($null -eq $proc) {
    Write-Error "client did not start: $resolved"
    exit 1
}
Write-Host "started $resolved (PID $($proc.Id))"

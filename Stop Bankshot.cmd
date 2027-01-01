@echo off
setlocal
cd /d "%~dp0"
set "BANKSHOT_MAIN=%~dp0build\server\main.js"
powershell.exe -NoProfile -Command "$entry = $env:BANKSHOT_MAIN; Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine.TrimEnd([char]34).EndsWith($entry,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId }"

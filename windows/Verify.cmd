@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if(-not [Environment]::Is64BitOperatingSystem){throw 'Windows x64 required'}; $m=Get-Content -Raw -LiteralPath '.\Files.json' | ConvertFrom-Json; $list=@(Get-ChildItem -LiteralPath '.\Desktop' -File -Recurse -Force); if($list.Count -ne $m.Count){throw 'Unexpected file count'}; foreach($item in $m){$file=Join-Path '.\Desktop' $item.path; if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $item.sha256){throw ('Check failed for '+$item.path)}}; Write-Host 'PASS - 64-bit OS and all application files verified'"
if errorlevel 1 goto failed
if /i not "%~1"=="quiet" pause
exit /b 0
:failed
echo Verification failed. Use a fresh, fully extracted copy.
if /i not "%~1"=="quiet" pause
exit /b 1

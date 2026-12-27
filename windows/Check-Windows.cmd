@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
call "%~dp0Verify.cmd" quiet
if errorlevel 1 goto fail
echo Running Youleap desktop checks. No card, printer or cash drawer is activated.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $id=[guid]::NewGuid().ToString('N'); $folder=Join-Path ([IO.Path]::GetTempPath()) ('Youleap-Check-'+$id); $exe=(Resolve-Path -LiteralPath '.\Desktop\Youleap POS.exe').Path; $p=Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) -ArgumentList ('--station-check='+$id) -PassThru; if(-not $p.WaitForExit(110000)){throw 'Startup timeout'}; $result=Join-Path $folder 'result.json'; Write-Host ('Report '+$result); $r=Get-Content -LiteralPath $result -Raw | ConvertFrom-Json; $r.checks | Format-List; if($p.ExitCode -ne 0 -or $r.shell -ne 'pass' -or $r.platform -ne 'win32' -or $r.arch -ne 'x64' -or $r.version -ne '1.0.2' -or -not $r.packaged -or $r.variant -ne 'windows-vm-host'){throw ('Check failed '+$r.failedStep)}; Write-Host 'PASS - desktop shell'; Write-Host ('Host practice service - '+$r.hostBackend); Write-Host ('Test page '+(Join-Path $folder 'test-print.pdf'))"
if errorlevel 1 goto fail
pause
exit /b 0
:fail
echo Test did not finish successfully. Keep any generated report for review.
pause
exit /b 1

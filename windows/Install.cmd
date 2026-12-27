@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
echo Youleap POS Unified Preview 1.0.2 - Windows x64
echo Verifying all application files before installing to your user account...
call "%~dp0Verify.cmd" quiet
if errorlevel 1 goto failed
set "YLP_SRC=%~dp0Desktop"
set "YLP_DEST=%LOCALAPPDATA%\Programs\Youleap POS Unified Preview\1.0.2"
if exist "%YLP_DEST%" goto exists
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $dst=$env:YLP_DEST; $link=Join-Path ([Environment]::GetFolderPath('Programs')) 'Youleap POS Unified Preview 1.0.2.lnk'; if(Test-Path -LiteralPath $link){throw 'Shortcut already exists'}; New-Item -ItemType Directory -Path $dst | Out-Null; Get-ChildItem -Force -LiteralPath $env:YLP_SRC | Copy-Item -Destination $dst -Recurse; $exe=Join-Path $dst 'Youleap POS.exe'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($link); $s.TargetPath=$exe; $s.WorkingDirectory=$dst; $s.Save(); Start-Process -FilePath $exe -WorkingDirectory $dst"
if errorlevel 1 goto failed
exit /b 0
:exists
echo This version already has a folder. No files were changed.
echo Use the Start Menu or the portable executable in Desktop.
pause
exit /b 1
:failed
echo Setup did not complete. Check the extracted files, Windows permissions and free space.
echo You can also run Desktop\Youleap POS.exe directly after verification.
pause
exit /b 1

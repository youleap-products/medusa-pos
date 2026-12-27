[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $PackageDirectory,
    [Parameter(Mandatory)] [string] $EvidenceFile,
    [switch] $RequireHostBackend
)
$ErrorActionPreference = 'Stop'

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'Run this acceptance check in an interactive Windows test account.'
}
if (-not [Environment]::Is64BitOperatingSystem -or -not [Environment]::UserInteractive) {
    throw 'An interactive 64-bit Windows session is required.'
}

if (-not ('YouleapWindowsNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class YouleapWindowsNative {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
    public static extern IntPtr GetProcAddress(IntPtr module, string name);
}
'@
}
$ntdll = [YouleapWindowsNative]::GetModuleHandle('ntdll.dll')
if ($ntdll -eq [IntPtr]::Zero) { throw 'Unable to identify the Windows runtime.' }
if ([YouleapWindowsNative]::GetProcAddress($ntdll, 'wine_get_version') -ne [IntPtr]::Zero) {
    throw 'A Wine compatibility result cannot be used for Windows acceptance.'
}

$package = (Resolve-Path -LiteralPath $PackageDirectory).ProviderPath
$installer = Join-Path $package 'Install.cmd'
$manifestPath = Join-Path $package 'Files.json'
$application = Join-Path $env:LOCALAPPDATA 'Programs\Youleap POS Unified Preview\1.0.2'
$installedExe = Join-Path $application 'Youleap POS.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Youleap POS Unified Preview 1.0.2.lnk'
if (-not (Test-Path -LiteralPath (Join-Path $package 'Start-Host-Tunnel.ps1') -PathType Leaf)) {
    throw 'Use the extracted Windows VM kit.'
}
if (Test-Path -LiteralPath $application) { throw 'Use a clean Windows test account for the installation check.' }
if (Test-Path -LiteralPath $shortcut) { throw 'The test shortcut already exists.' }
if (Test-Path -LiteralPath $EvidenceFile) { throw 'Choose a new evidence file.' }

function Get-POSMainWindow {
    param([datetime] $Since)
    $deadline = [datetime]::UtcNow.AddSeconds(40)
    do {
        foreach ($process in @(Get-Process -Name 'Youleap POS' -ErrorAction SilentlyContinue)) {
            if ($process.Path -eq $installedExe -and
                $process.StartTime.ToUniversalTime() -ge $Since -and
                $process.MainWindowHandle -ne [IntPtr]::Zero) {
                return $process
            }
        }
        Start-Sleep -Milliseconds 400
    } while ([datetime]::UtcNow -lt $deadline)
    throw 'Timed out waiting for the installed POS window.'
}

$manifest = @(Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json)
if ($manifest.Count -eq 0) { throw 'The package has an empty manifest.' }
$start = [datetime]::UtcNow.AddSeconds(-1)
$install = Start-Process -FilePath $env:ComSpec -ArgumentList '/d /c "Install.cmd < nul"' -WorkingDirectory $package -PassThru
if (-not $install.WaitForExit(120000)) { throw "Installer timed out. PID $($install.Id)." }
if ($install.ExitCode -ne 0) { throw "Installer exited with code $($install.ExitCode)." }
$first = Get-POSMainWindow -Since $start

$files = @(Get-ChildItem -LiteralPath $application -Recurse -File -Force)
if ($files.Count -ne $manifest.Count) { throw 'The installed file count differs from the manifest.' }
foreach ($entry in $manifest) {
    $file = Join-Path $application $entry.path
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry.sha256) {
        throw "Installed file failed verification. $($entry.path)"
    }
}

if (-not (Test-Path -LiteralPath $shortcut -PathType Leaf)) {
    throw 'Setup did not create its Start menu shortcut.'
}
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
if ($link.TargetPath -ne $installedExe -or $link.WorkingDirectory -ne $application -or $link.Arguments) {
    throw 'The Start menu shortcut points to an unexpected application.'
}

if (-not $first.CloseMainWindow() -or -not $first.WaitForExit(15000)) {
    throw 'The initial POS window did not close normally.'
}
$reopen = [datetime]::UtcNow.AddSeconds(-1)
Start-Process -FilePath $shortcut
$second = Get-POSMainWindow -Since $reopen

$id = [guid]::NewGuid().ToString('N')
$reportDirectory = Join-Path ([IO.Path]::GetTempPath()) ('Youleap-Check-' + $id)
$diagnosticArgs = @('--station-check=' + $id)
if ($RequireHostBackend) { $diagnosticArgs += '--station-check-host' }
$diagnostic = Start-Process -FilePath $installedExe -ArgumentList $diagnosticArgs -WorkingDirectory $application -PassThru
if (-not $diagnostic.WaitForExit(105000)) {
    throw "Desktop diagnostics timed out. Expected report directory $reportDirectory."
}
$reportPath = Join-Path $reportDirectory 'result.json'
if (-not (Test-Path -LiteralPath $reportPath -PathType Leaf)) { throw 'Missing Windows diagnostic report.' }
$report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
$checks = @('dashboard','scanner isolation','synthetic scanner input','labels','Hebrew layout',
    'PDF','simulated drawer','no repeated pulse','no point of sale session')
if ($diagnostic.ExitCode -ne 0 -or $report.variant -ne 'windows-vm-host' -or
    $report.shell -ne 'pass' -or $report.platform -ne 'win32' -or $report.arch -ne 'x64' -or
    -not $report.packaged -or $report.version -ne '1.0.2') {
    throw "Windows diagnostics failed. Report $reportPath."
}
foreach ($name in $checks) {
    if ($report.checks.PSObject.Properties[$name].Value -ne 'pass') { throw "Missing or failed diagnostic $name." }
}
$pdf = Join-Path $reportDirectory 'test-print.pdf'
[byte[]] $pdfBytes = [IO.File]::ReadAllBytes($pdf)
if ($pdfBytes.Length -lt 3000 -or [Text.Encoding]::ASCII.GetString($pdfBytes,0,5) -ne '%PDF-') {
    throw 'Missing or invalid diagnostic PDF.'
}
if ($RequireHostBackend -and ($report.hostBackend -ne 'simulation available' -or
    $report.checks.'practice readiness' -ne 'pass' -or $report.checks.'practice landing page' -ne 'pass')) {
    throw "The practice backend or its POS entry window failed. Report $reportPath."
}
$evidence = [ordered]@{
    version = $report.version
    windowsBuild = [Environment]::OSVersion.Version.ToString()
    nativeArchitecture = $(if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE })
    testProcessArchitecture = $env:PROCESSOR_ARCHITECTURE
    verifiedFiles = $files.Count
    startMenuShortcut = $shortcut
    initialWindow = $first.Id
    reopenedWindow = $second.Id
    diagnostics = $report
    pdf = $pdf
}
$content = $evidence | ConvertTo-Json -Depth 5
$stream = [System.IO.File]::Open($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($EvidenceFile), [IO.FileMode]::CreateNew)
try {
    [byte[]] $bytes = [Text.Encoding]::UTF8.GetBytes($content)
    $stream.Write($bytes, 0, $bytes.Length)
} finally {
    $stream.Dispose()
}
Write-Output $content

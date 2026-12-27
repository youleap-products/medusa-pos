# Youleap POS Unified Preview 1.0.2

This is the Electron 45.8.2 x64 shell for the loopback training register. The HYP pilot and its SQLCipher lab remain under [desktop](../desktop/README.md).

Run from the repository root with Node 24 and Python 3.11+. Supply the official Electron v45.8.2 win32-x64 release ZIP locally. The builder checks its SHA-256 and also supports the pinned historical VM kit as a runtime source.

```sh
node --test windows/Tests/*.test.cjs
python3 windows/package.py /path/to/electron-v45.8.2-win32-x64.zip windows/preview.zip
```

The package includes the tracked application, tests, current HomeTrace diagnostics, installer and integrity manifest. The builder checks ZIP integrity, payload hashes and the PE architecture. It does not sign, deploy or install the build.

On a dedicated interactive Windows x64 test account, extract the ZIP into an empty directory. Use the [practice host](../practice/README.md) in fixture mode with the Windows Web profile on port 19993. If it runs elsewhere, use `Start-Host-Tunnel.ps1 -SshTarget <approved-training-host>` with an already trusted host key. Run Verify.cmd, then Install.cmd and launch the Start shortcut. The installer refuses to overwrite an existing installation. Use Check-Windows.cmd for diagnostics. To collect evidence, use Test-Windows-Unified.ps1 with -PackageDirectory, -EvidenceFile and -RequireHostBackend on a clean QA machine.

Keep the Windows profile synthetic. External catalog requests remain blocked in this shell. A Node test or package check cannot establish that native home, recovery, PDF output or physical equipment works.

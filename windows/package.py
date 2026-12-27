"""Build the Unified Windows x64 client for the isolated POS practice host."""
from hashlib import file_digest, sha256
import json
from pathlib import Path, PurePosixPath
import re
from struct import unpack_from
from sys import argv
from zipfile import ZipFile, ZIP_DEFLATED

BASE_SHA256 = "15398d8e6bd889565a6239003f929304ec4c9960472de27323348dba8a432d60"
BASE = "Youleap-POS-VM-1.0.2/"
TARGET = "Youleap-POS-Unified-Preview/"
ROOT = Path(__file__).resolve().parent
RUNTIME_SHA256 = "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3"
APP = "Desktop/resources/app/"


def package_client(template, output):
    """Use only runtime files from a pinned Electron ZIP or the archived VM kit."""
    with template.open("rb") as source:
        checksum = file_digest(source, "sha256").hexdigest()
    if checksum not in {BASE_SHA256, RUNTIME_SHA256}:
        raise ValueError("Expected Electron v45.8.2 win32-x64 or the pinned VM 1.0.2 kit")
    runtime = BASE + "Desktop/" if checksum == BASE_SHA256 else ""
    manifest = []
    with ZipFile(template) as source, ZipFile(output, "x", ZIP_DEFLATED, compresslevel=4) as dest:
        def add(name, data):
            dest.writestr(TARGET + name, data)
            if name.startswith("Desktop/"):
                manifest.append({
                    "path": name.removeprefix("Desktop/").replace("/", chr(92)),
                    "sha256": sha256(data).hexdigest(),
                })

        for item in source.infolist():
            if item.is_dir() or not item.filename.startswith(runtime):
                continue
            name = item.filename[len(runtime):]
            if name.startswith("resources/app/") or name == "resources/default_app.asar":
                continue
            if name == "electron.exe":
                name = "Youleap POS.exe"
            add("Desktop/" + name, source.read(item))
        for file in sorted((ROOT / APP).iterdir()):
            if file.suffix in {".cjs", ".js", ".json", ".css", ".html", ".png"}:
                add(APP + file.name, file.read_bytes())
        for file in sorted((ROOT / "Tests").glob("*.test.cjs")):
            add("Tests/" + file.name, file.read_bytes())
        for filename in ("Verify.cmd", "Install.cmd", "Check-Windows.cmd",
                         "Test-Windows-Unified.ps1", "Start-Host-Tunnel.ps1"):
            add(filename, (ROOT / filename).read_text(encoding="utf-8").replace("\n", "\r\n").encode())
        add("Files.json", json.dumps(manifest, indent=2))


def verify_client(output):
    with ZipFile(output) as package:
        names = package.namelist()
        assert len(names) == len(set(map(str.casefold, names)))
        assert all(name.startswith(TARGET) and ".." not in name.split("/") for name in names)
        assert package.testzip() is None
        manifest = json.loads(package.read(TARGET + "Files.json"))
        assert len(manifest) == sum(name.startswith(TARGET + "Desktop/") for name in names)
        for entry in manifest:
            with package.open(TARGET + "Desktop/" + entry["path"].replace("\\", "/")) as source:
                assert file_digest(source, "sha256").hexdigest() == entry["sha256"]
        exe = TARGET + "Desktop/Youleap POS.exe"
        with package.open(exe) as source:
            header = source.read(4096)
        offset = unpack_from("<I", header, 0x3c)[0]
        assert header[:2] == b"MZ" and header[offset:offset + 6] == b"PE\x00\x00\x64\x86"
        assert re.search(rb"127\.0\.0\.1:19993", package.read(TARGET + APP + "service.cjs"))
        assert b"youleap-pos-unified" in package.read(TARGET + APP + "service.cjs")
        assert b"Youleap POS Unified Preview" in package.read(TARGET + "Install.cmd")
    print(f"PASS Electron Windows x64 PE, ZIP CRC, {len(manifest)} payload hashes and unified host contract")


if __name__ == "__main__":
    template, output = map(Path, argv[1:])
    package_client(template, output)
    verify_client(output)

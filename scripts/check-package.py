"""Check that finished desktop installers carry the licence notices and the local helper.

Usage: python scripts/check-package.py PACKAGE...
Accepts a Windows NSIS .exe (needs 7z), .deb (needs dpkg-deb), .AppImage, macOS .dmg (needs hdiutil)
or an unpacked .app. Apache-2.0 section 4(d) needs NOTICE inside every distribution, and the full
desktop package needs its local helper for collection and local processing.
"""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
NOTICES = ['NOTICE', 'LICENSE', 'THIRD_PARTY_NOTICES.md']


def unpack(package: Path, work: Path) -> Path:
    name = package.name
    if package.is_dir():
        return package
    if name.endswith('.exe'):
        subprocess.run(['7z', 'x', '-y', '-o' + str(work), str(package)], check=True, capture_output=True)
    elif name.endswith('.deb'):
        subprocess.run(['dpkg-deb', '-x', str(package), str(work)], check=True)
    elif name.endswith('.AppImage'):
        copy = work / name
        shutil.copy2(package, copy)
        copy.chmod(0o755)
        result = subprocess.run([str(copy), '--appimage-extract'], cwd=work, capture_output=True)
        if result.returncode:
            raise SystemExit(f'AppImage extraction failed ({result.returncode})')
    elif name.endswith('.dmg'):
        mount = work / 'mount'
        mount.mkdir()
        subprocess.run(['hdiutil', 'attach', '-nobrowse', '-readonly', '-mountpoint', str(mount), str(package)],
                       check=True, capture_output=True)
        try:
            shutil.copytree(next(mount.glob('*.app')), work / 'Zenrich.app', symlinks=True)
        finally:
            subprocess.run(['hdiutil', 'detach', str(mount)], check=True, capture_output=True)
    else:
        raise SystemExit(f'{name}: unknown package type')
    return work


def check(package: Path) -> None:
    with tempfile.TemporaryDirectory(prefix='zenrich-package-check-') as directory:
        tree = unpack(package, Path(directory))
        try:
            subprocess.run([sys.executable, str(root / 'scripts/check-distribution.py'), str(tree)], check=True)
        except subprocess.CalledProcessError as error:
            if package.suffix in ('.deb', '.AppImage'):
                # A negative return code identifies the terminating signal.
                print(f'Distribution scan status {error.returncode}', file=sys.stderr)
            raise
        for notice in NOTICES:
            expected = (root / notice).read_bytes().replace(b'\r\n', b'\n')
            found = [p for p in tree.rglob(notice) if p.is_file() and 'local-helper' not in p.parts]
            if not any(p.read_bytes().replace(b'\r\n', b'\n') == expected for p in found):
                raise SystemExit(f'{package.name}: {notice} missing or different from the source')
        helpers = [p for p in tree.rglob('local-helper') if p.is_dir()]
        if not any((h / 'zenrich-host').is_file() or (h / 'zenrich-host.exe').is_file() for h in helpers):
            raise SystemExit(f'{package.name}: local helper missing')
        if not any((h / 'NOTICE').is_file() and (h / 'FFMPEG-LICENSE.txt').is_file() for h in helpers):
            raise SystemExit(f'{package.name}: local helper notices missing')
    print(f'{package.name}: notices and local helper present')


if len(sys.argv) < 2:
    raise SystemExit(__doc__)
for argument in sys.argv[1:]:
    check(Path(argument))

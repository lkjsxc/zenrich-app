"""Run the isolated desktop fixture. Set ZENRICH_FIXTURE_LECTURE to a short
synthetic MP4 to exercise the bundled helper and real ASR. Default CI runs
collect just a handout with the Python host and need no model download.

The Linux shell runner additionally supports isolated local runs. macOS and
Windows system profile locations cannot reliably be overridden by HOME, so
this entrypoint refuses to run on a non-CI Mac/Windows machine.
"""
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import wave

ROOT = Path(__file__).resolve().parents[2]


def main():
    # Windows runners default stdout to cp1252; the fixture log carries UTF-8.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if sys.platform != "linux" and os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Run only on a disposable GitHub Actions runner.")
    lecture = os.environ.get("ZENRICH_FIXTURE_LECTURE")
    if lecture:
        lecture = Path(lecture).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="zenrich-desktop-fixture-") as tmp:
        directory = Path(tmp)
        env = os.environ.copy()
        for key, suffix in (("HOME", "home"), ("XDG_DATA_HOME", "data"),
                            ("XDG_CONFIG_HOME", "config"), ("XDG_CACHE_HOME", "cache")):
            target = directory / suffix
            target.mkdir()
            env[key] = str(target)
        if lecture:
            env["ZENRICH_FIXTURE_LECTURE"] = str(lecture)
        archive = directory / "native" / "archives"
        legacy = archive / "legacy" / "legacy.txt"
        legacy.parent.mkdir(parents=True)
        legacy.write_text("0.6.3 archive\n", encoding="utf-8")
        with socket.socket() as sock, socket.socket() as cdn_sock:
            sock.bind(("127.0.0.1", 0))
            cdn_sock.bind(("127.0.0.1", 0))
            port, cdn_port = sock.getsockname()[1], cdn_sock.getsockname()[1]
        env.update(
            ZENRICH_DATA_DIR=str(archive.parent),
            ZENRICH_FIXTURE_PORT=str(port),
            ZENRICH_FIXTURE_CDN_PORT=str(cdn_port),
            ZENRICH_FIXTURE_PYTHON=sys.executable,
            ZENRICH_FIXTURE_HELPER=str(ROOT / "tests" / "desktop-fixture" / "quiz_helper.py"),
            WEBKIT_DISABLE_COMPOSITING_MODE="1",
        )
        binary = ROOT / "src-tauri" / "target" / "debug" / (
            "zenrich.exe" if sys.platform == "win32" else "zenrich"
        )
        cmd = [str(binary)]
        if sys.platform == "linux":
            cmd = ["xvfb-run", "-a", "-s", "-screen 0 1440x1000x24", *cmd]
        with (directory / "server.log").open("w+") as log:
            server = subprocess.Popen(
                [sys.executable, str(ROOT / "tests" / "desktop-fixture" / "server.py"), str(port), str(cdn_port)],
                cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
            )
            try:
                # Starting both loopback origins on macOS can take over five
                # seconds (Actions run 50605285257). Keep the app timeout separate.
                deadline = time.monotonic() + 30
                while True:
                    try:
                        with urllib.request.urlopen(f"http://127.0.0.1:{port}/home", timeout=1):
                            break
                    except OSError:
                        if server.poll() is not None or time.monotonic() >= deadline:
                            raise
                        time.sleep(.1)
                result = subprocess.run(cmd, cwd=ROOT, env=env, timeout=1800 if lecture else 600,
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                        encoding="utf-8", errors="replace")
                print(result.stdout)
                result.check_returncode()
                assert "FIXTURE PASS" in result.stdout, "fixture did not reach its final assertion"
                assert legacy.read_text(encoding="utf-8") == "0.6.3 archive\n"
                assert not any(b"FIXTURE_SIGNED_MARKER" in p.read_bytes()
                               for p in archive.rglob("*") if p.is_file())
                log.seek(0)
                requests = log.read()
                assert "FIXTURE_REDIRECT_FOLLOWED" not in requests, "redirect was followed"
                assert "FIXTURE_CDN_READ" in requests, "CDN attachment was not read"
                assert "FIXTURE_CDN_SVG" in requests, "SVG picture was not read"
                assert "FIXTURE_CDN_COOKIE" not in requests, "session cookie sent to the CDN"
                if lecture:
                    assert requests.count("FIXTURE_LECTURE_DOWNLOAD") == 1, "expected one media read"
                    assert not (archive.parent / "ndlocr-lite").exists(), "unexpected OCR setup"
                    assert not list(archive.glob("*/video.*")), "working video retained"
                    audio, = archive.glob("*/audio.wav")
                    with wave.open(str(audio), "rb") as wav:
                        assert wav.getparams()[:3] == (1, 2, 16000) and wav.getnframes() > 0
                        print(f"Local lecture audio: {wav.getnframes() / wav.getframerate():.3f} s")
                print("Fixture legacy archive preserved; synthetic signed marker absent; redirect refused; CDN read without cookies.")
            finally:
                server.terminate()
                server.wait(timeout=10)


if __name__ == "__main__":
    main()

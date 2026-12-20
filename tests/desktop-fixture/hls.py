"""Signed HLS network regression on Linux, using the desktop WebKitGTK runtime.

After npm ci, run xvfb-run -a python3 tests/desktop-fixture/hls.py with
python3-gi and gir1.2-webkit2-4.1 installed. No app build or model needed.
"""
import json
import re
import subprocess
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

import gi
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, WebKit2

from server import Cdn, ROOT, Server

# Guard bytes surround both the map and the media. The first segment is
# longer than a broker chunk, the second uses an implicit offset.
MEDIA = b"xxINITyy" + bytes(range(256)) * 513 + b"\x00\xffENDzz"
PLAYLIST = b"""#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:2
#EXT-X-MAP:URI="lecture.m4s?Signature=FIXTURE_SIGNED_MARKER",BYTERANGE="4@2"
#EXTINF:2,
#EXT-X-BYTERANGE:131328@8
lecture.m4s?Signature=FIXTURE_SIGNED_MARKER
#EXTINF:1,
#EXT-X-BYTERANGE:5
lecture.m4s?Signature=FIXTURE_SIGNED_MARKER
#EXT-X-ENDLIST
"""


class Study(Server):
    lecture_files = {"hls": {
        "url": "https://cdn-private.nnn.ed.nico/lecture.m3u8?Signature=FIXTURE_SIGNED_MARKER"
    }}


class Media(Cdn):
    def do_GET(self):
        url = urlsplit(self.path)
        interval = self.headers.get("Range")
        self.server.reads.append((url.path, interval))
        if "Cookie" in self.headers or "Authorization" in self.headers:
            self.server.leaked = True
        content_range = None
        if url.query != "Signature=FIXTURE_SIGNED_MARKER":
            status, body = 403, b"AccessDenied"
        elif url.path == "/lecture.m3u8":
            status, body = 200, PLAYLIST
        elif url.path == "/ignored.m4s":
            status, body = 200, MEDIA
        elif url.path == "/redirect.m4s":
            status, body = 302, b""
        elif url.path in ("/short.m4s", "/long.m4s"):
            status, body = 206, b"INI" if url.path == "/short.m4s" else b"INITy"
            content_range = f"bytes 2-5/{len(MEDIA)}"
        elif url.path == "/shifted.m4s":
            status, body = 206, MEDIA[3:7]
            content_range = f"bytes 3-6/{len(MEDIA)}"
        elif url.path == "/invalid.m4s":
            status, body = 206, b"INIT"
            content_range = "bytes 2-5/5"
        elif url.path == "/malformed.m4s":
            status, body = 206, b"INIT"
            content_range = "bytes 2-5"
        elif url.path == "/lecture.m4s":
            match = re.fullmatch(r"bytes=(\d+)-(\d+)", interval or "")
            if match and 0 <= int(match[1]) <= int(match[2]) < len(MEDIA):
                start, end = map(int, match.groups())
                status, body = 206, MEDIA[start:end + 1]
                total = "*" if start == 8 else len(MEDIA)
                content_range = f"bytes {start}-{end}/{total}"
            else:
                status, body = 416, b"InvalidRange"
                content_range = f"bytes */{len(MEDIA)}"
        else:
            status, body = 404, b"NoSuchKey"
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        if status == 302:
            self.send_header("Location", "/redirect-target")
        if content_range:
            self.send_header("Content-Range", content_range)
            # Leave the initialization map and short body CORS-filtered.
            if not (url.path == "/short.m4s" or
                    (url.path == "/lecture.m4s" and interval == "bytes=2-5")):
                self.send_header("Access-Control-Expose-Headers", "Content-Range")
        self.send_header("Content-Length", str(len(body)))
        kind = "application/vnd.apple.mpegurl" if url.path == "/lecture.m3u8" else "video/mp4"
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body)


def run(study, cdn):
    bundle = subprocess.check_output([
        "node_modules/.bin/esbuild", "tests/desktop-fixture/hls.js",
        "--bundle", "--global-name=fixture", "--log-level=error",
    ], cwd=ROOT, text=True)
    fetch = (ROOT / "src-tauri/src/collection/fetch.js").read_text()
    script = f"""
    const fixtureOrigin = location.origin, fixtureCdnOrigin = {json.dumps(cdn)};
    const fetch = (target, options) => {{
        if (![fixtureOrigin, fixtureCdnOrigin].includes(new URL(target).origin) ||
            options.redirect !== "error") throw new Error("non-fixture request");
        return window.fetch(target, options);
    }};
    async function broker(op, args) {{ {fetch} }}
    {bundle}
    return await fixture.run(broker);
    """
    loop = GLib.MainLoop()
    result = None

    def finish(view, task):
        nonlocal result
        try:
            result = view.call_async_javascript_function_finish(task).to_string()
        except GLib.Error as error:
            result = error
        loop.quit()

    def loaded(view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            view.call_async_javascript_function(
                script, -1, None, "zenrich-private-collection", None, None, finish,
            )

    view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    view.connect("load-changed", loaded)
    view.load_uri(study + "/home")
    GLib.timeout_add_seconds(30, loop.quit)
    loop.run()
    view.destroy()
    if result is None:
        raise TimeoutError("WebKit did not finish the HLS network test")
    if isinstance(result, GLib.Error):
        raise result
    return json.loads(result)


class SignedHls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with ThreadingHTTPServer(("127.0.0.1", 0), Study) as study, \
                ThreadingHTTPServer(("127.0.0.1", 0), Media) as cdn:
            cdn.reads, cdn.leaked = [], False
            for server in (study, cdn):
                threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                cls.report = run(f"http://127.0.0.1:{study.server_port}",
                                 f"http://127.0.0.1:{cdn.server_port}")
                cls.reads, cls.leaked = cdn.reads, cdn.leaked
            finally:
                study.shutdown()
                cdn.shutdown()

    def test_exact_bytes_and_rejected_reads(self):
        self.assertFalse(self.leaked, "session sent to CDN")
        self.assertEqual(self.reads, [
            ("/lecture.m3u8", None),
            ("/lecture.m4s", "bytes=2-5"),
            ("/lecture.m4s", "bytes=8-131335"),
            ("/lecture.m4s", "bytes=131336-131340"),
            ("/lecture.m4s", "bytes=2-5"),
            ("/ignored.m4s", "bytes=2-5"),
            ("/lecture.m4s", "bytes=200000-200003"),
            ("/redirect.m4s", "bytes=2-5"),
            ("/short.m4s", "bytes=2-5"),
            ("/long.m4s", "bytes=2-5"),
            ("/shifted.m4s", "bytes=2-5"),
            ("/invalid.m4s", "bytes=2-5"),
            ("/malformed.m4s", "bytes=2-5"),
        ])

    def test_invalid_206_never_commits(self):
        self.assertEqual(self.report["invalidCommits"], [])
        self.assertEqual(self.report["rangeErrors"],
                         ["short", "long", "shifted", "invalid", "malformed"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

"""Loopback-only synthetic Study fixture (no university network or account)."""
import json
import os
import sys
import threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socketserver import TCPServer
from urllib.parse import urlsplit

LECTURE = os.environ.get('ZENRICH_FIXTURE_LECTURE')
# With no AI, the fallback pick gets this extra quiz wrong: the run must try
# the other choices, then go on to the ordinary quiz after it.
PRACTICES = (["Misleading practice", "Four-choice practice"] if os.environ.get('ZENRICH_FIXTURE_AI') == 'fail'
             else ["Four-choice practice", "Written practice"])


class LoopbackServer(ThreadingHTTPServer):
    def __init__(self, port, handler):
        super().__init__(("127.0.0.1", port), handler)

    def server_bind(self):
        # HTTPServer looks up the address before listening. That took 35 s
        # on hosted macOS (run 50608928130). Both origins use numeric URLs.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address


HTML = '''<!doctype html><meta charset=utf-8><title>Synthetic Study sign-in</title>
<h1>Synthetic Study fixture</h1><p>Test session, no real account</p><a href="/page2">Next</a>
<script>
(async () => {
const commands = [
["browser_views",{}],["browser_open",{url:"https://www.nnn.ed.nico/home"}],
["browser_action",{label:"university-study",action:"reload"}],["browser_download_read",{id:1}],["browser_capture",{label:"university-tab-1"}],["browser_volume",{target:"all",volume:0}],
["study_attach",{label:"university-tab-1"}],["study_send",{message:{type:"inspect"}}],["study_take",{}],["study_detach",{}],
["desktop_collection_supported",{}],["desktop_collection_start",{token:"fixture",task:{kind:"discover",course:"42"}}],
["desktop_collection_status",{token:"fixture"}],["desktop_collection_stop",{token:"fixture"}],
["install_local_helper",{extensionId:"invalid"}],["plugin:event|listen",{event:"fixture",target:{kind:"Any"},handler:0}],
["plugin:opener|open_url",{url:"https://example.invalid"}]
];
const errors=[];
const invoke=window.__TAURI_INTERNALS__?.invoke;
if (!invoke) {window.fixtureDenied={allDenied:true,count:commands.length};return;}
for(const [cmd,args] of commands) {
  try {await invoke(cmd,args);errors.push(cmd+":accepted");}
  catch(e){ if(!/not allowed|denied|forbidden|permission/i.test(String(e)))errors.push(cmd+":unexpected rejection"); }
}
window.fixtureDenied={allDenied:errors.length===0,count:commands.length,errors};
document.querySelector("p").textContent=window.fixtureDenied.allDenied?"Remote IPC denied":"Remote IPC verification failed";
})();
</script>'''
ROOT = Path(__file__).resolve().parents[2]
COMPANION = ROOT / "dist" / "companion"
COURSE = '<!doctype html><meta charset=utf-8><title>Synthetic course</title><h1>Synthetic course</h1><ul><li><a href="/courses/1/chapters/2">Synthetic chapter</a></li></ul>'
# Page-world tampering the Study runner must not see: it runs in Zenrich's
# isolated world, with its own prototypes and globals.
POISON = """<script>
window.__poisoned = 0;
const poison = (w) => {
  w.HTMLMediaElement.prototype.play = function () { window.__poisoned++; return Promise.reject(new Error("page-world play")); };
  w.Document.prototype.querySelectorAll = function () { window.__poisoned++; return w.document.createDocumentFragment().querySelectorAll("x"); };
};
poison(window);
new MutationObserver(() => {
  for (const f of document.getElementsByTagName("iframe"))
    if (!f.dataset.poisoned) { f.dataset.poisoned = "1"; f.addEventListener("load", () => poison(f.contentWindow)); }
}).observe(document.getElementById("material"), {childList: true, subtree: true});
</script>"""
# A player that says it is playing while its clock stands still. The first page
# load never recovers, so the run must reload the page; on the second one the
# clock moves again after a pause, so pausing and playing must be enough. Then
# the player is paused once from outside, which the run must undo.
STUCK = """<script>
new MutationObserver(() => {
  for (const f of document.getElementsByTagName("iframe"))
    if (!f.dataset.stuck) { f.dataset.stuck = "1"; f.addEventListener("load", () => {
      const v = f.contentDocument.getElementsByTagName("video")[0];
      // A player with a volume of its own: it keeps it, scaled by the tab's.
      if (v) {
        v.volume = 0.9;
        v.addEventListener("loadedmetadata", () => { v.volume = 0.8; });
        v.addEventListener("timeupdate", () => { if (v.currentTime > 0.5) sessionStorage.volume = v.volume.toFixed(2); });
      }
      if (!v || sessionStorage.stuck === "halted") return;
      const again = sessionStorage.stuck === "reload";
      sessionStorage.stuck = "reload";
      v.playbackRate = 0;
      v.addEventListener("timeupdate", () => { if (sessionStorage.stuck === "freed" && v.currentTime > 1) { sessionStorage.stuck = "halted"; v.pause(); } });
      v.addEventListener("pause", () => { if (again && v.playbackRate === 0) { v.playbackRate = 1; sessionStorage.stuck = "freed"; } });
    }); }
}).observe(document.getElementById("material"), {childList: true, subtree: true});
</script>"""
# The first quiz page after the lecture stays empty once, although its address
# is open (owner report, 2026-12-30): the run must open the chapter again by
# itself. Like Study, the page still knows the lecture as watched afterwards.
BLANK = """<script>
if (sessionStorage.blank) document.getElementById("watched").textContent = "視聴済み";
new MutationObserver(() => {
  for (const f of document.getElementsByTagName("iframe"))
    if (!f.dataset.blank) { f.dataset.blank = "1"; f.addEventListener("load", () => {
      if (sessionStorage.blank || f.contentDocument.getElementsByTagName("video")[0]) return;
      sessionStorage.blank = "once";
      f.contentDocument.body.replaceChildren();
    }); }
}).observe(document.getElementById("material"), {childList: true, subtree: true});
</script>"""
def chapter():
    html = (COMPANION / "study.html").read_text(encoding="utf-8")
    page = '<script src="/companion/study-page.js"></script>'
    html = html.replace('<script src="/companion/study-fixture.js"></script>', page + POISON + STUCK + BLANK)
    assert page in html, "synthetic Study page changed"
    row = '<li><button>Four-choice practice</button></li>'
    assert row in html, "synthetic Study page changed"
    html = html.replace(row, ''.join(f'<li><button>{title}</button></li>' for title in PRACTICES))
    return html.encode()
class Server(BaseHTTPRequestHandler):
    lecture_files = {"mp4": {
        "url": "https://cdn-private.nnn.ed.nico/lecture.mp4?signature=FIXTURE_SIGNED_MARKER"
    }} if LECTURE else {}

    def log_message(self, *_): pass
    def do_GET(self):
        path=urlsplit(self.path).path
        study = {"/courses/1": lambda: COURSE.encode(), "/courses/1/chapters/2": chapter,
                 "/companion/study-page.js": lambda: (COMPANION / "study-page.js").read_bytes(),
                 "/companion/study-material.html": lambda: (COMPANION / "study-material.html").read_bytes()}
        if path in study:
            body = study[path]()
            kind = "text/javascript" if path.endswith(".js") else "text/html; charset=utf-8"
            self.send_response(200); self.send_header("Content-Type",kind);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
            return
        if path in ("/home","/page2","/","/collector"):
            body=(HTML + ("<script>globalThis.__zenrichPageSentinel = true; globalThis.fetch = () => Promise.reject(new Error('page-world fetch poisoned'));</script>" if path == "/collector" else "")).encode(); kind="text/html"; status=200
            self.send_response(status)
            if path != "/collector": self.send_header("Set-Cookie","fixture_session=synthetic; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600")
        else:
            if "fixture_session=synthetic" not in self.headers.get("Cookie",""):
                self.send_error(401);return
            status=200;kind="application/json"
            if path == "/fixture-redirect":
                self.send_response(302); self.send_header("Location", "/fixture-redirect-target"); self.end_headers(); return
            elif path == "/fixture-redirect-target":
                print("FIXTURE_REDIRECT_FOLLOWED", flush=True)
                self.send_error(500); return
            elif path=="/v2/material/courses/42":
                data={"course":{"title":"Synthetic course","chapters":[{"id":7,"title":"Chapter one"}]}}
            elif path=="/v2/material/courses/1/chapters/2":
                # The synthetic chapter page: a watched lecture, then its quiz.
                data={"chapter":{"id":2,"title":"Synthetic chapter","outline":"","sections":[{"id":1,"title":"Short video","resource_type":"movie","passed":True,"content_available":True},*[{"id":i,"title":title,"resource_type":"exercise"} for i, title in enumerate(PRACTICES, 2)]]}}
            elif path=="/v2/material/courses/1/chapters/2/movies/1":
                # The lecture's materials page lives on www and embeds an
                # attachment on the CDN, as real Study references do.
                data={"progress_status":"passed","permissions":{"section_use":{"active":True}},"videos":[],"references":[{"content_urls":["https://www.nnn.ed.nico/reference.html?signature=FIXTURE_SIGNED_MARKER"]}]}
            elif path=="/v2/material/courses/42/chapters/7":
                data={"chapter":{"id":7,"title":"Chapter one","outline":"Synthetic outline","sections":[{"id":8,"title":"Completed lecture","resource_type":"movie","passed":True,"content_available":bool(self.lecture_files)},{"id":9,"title":"Synthetic handout","resource_type":"text","content_available":True,"content_url":"https://www.nnn.ed.nico/fixture.txt?signature=FIXTURE_SIGNED_MARKER"}]}}
            elif self.lecture_files and path == "/v2/material/courses/42/chapters/7/movies/8":
                data = {
                    "progress_status": "passed",
                    "permissions": {"section_use": {"active": True}},
                    "videos": [{"files": self.lecture_files}],
                }
            elif path == "/reference.html":
                data = None
                kind = "text/html; charset=utf-8"
                body = ('<!doctype html><meta charset=utf-8><title>Lecture materials</title>'
                        '<p>Synthetic reference page.</p>'
                        '<iframe src="https://cdn-private.nnn.ed.nico/attachment.txt?Signature=FIXTURE_SIGNED_MARKER"></iframe>'
                        '<img alt="" src="https://cdn-private.nnn.ed.nico/figure.svg?Signature=FIXTURE_SIGNED_MARKER">').encode()
            elif path=="/handout-download":
                body=b"Synthetic downloaded handout."
                self.send_response(200)
                self.send_header("Content-Disposition",'attachment; filename="Week 3 handout.txt"')
                self.send_header("Content-Type","text/plain");self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
                return
            elif path=="/fixture.txt":
                data=None;kind="text/plain";body=b"Synthetic fixture handout. This is course material."
            else:
                self.send_error(404);return
            if data is not None:body=json.dumps(data).encode()
            self.send_response(status)
        self.send_header("Content-Type",kind);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
class Cdn(BaseHTTPRequestHandler):
    """Study's CloudFront hosts: the signed query authorizes the read and
    every response answers `Access-Control-Allow-Origin: *` without
    credentials (measured on cdn-private.nnn.ed.nico, 2026-12-20)."""
    def log_message(self, *_): pass
    def do_GET(self):
        url = urlsplit(self.path)
        if self.headers.get("Cookie"):
            print("FIXTURE_CDN_COOKIE", flush=True)
        if "ignature=FIXTURE_SIGNED_MARKER" not in url.query:
            body, status, kind = b"AccessDenied", 403, "application/xml"
        elif url.path == "/attachment.txt":
            print("FIXTURE_CDN_READ", flush=True)
            body, status, kind = b"Synthetic CDN attachment text.", 200, "text/plain"
        elif url.path == "/figure.svg":
            print("FIXTURE_CDN_SVG", flush=True)
            body, status, kind = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><text x="10" y="60" font-size="30">Synthetic SVG label</text></svg>', 200, "image/svg+xml"
        elif LECTURE and url.path == "/lecture.mp4":
            print("FIXTURE_LECTURE_DOWNLOAD", flush=True)
            body, status, kind = Path(LECTURE).read_bytes(), 200, "video/mp4"
        else:
            body, status, kind = b"NoSuchKey", 404, "application/xml"
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)


if __name__ == "__main__":
    cdn = LoopbackServer(int(sys.argv[2]), Cdn)
    threading.Thread(target=cdn.serve_forever, daemon=True).start()
    server = LoopbackServer(int(sys.argv[1]), Server)
    server.serve_forever()

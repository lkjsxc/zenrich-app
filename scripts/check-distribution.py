"""Check release files and captured build logs before uploading them."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import os
import re
import sys
import tarfile
import zipfile

# Look for local machine names, home paths and embedded credentials. Hosted
# runner paths and third-party dependency source paths need separate review.
checks = {
    "browser distribution": rb"(?i)zenrich(?:-extension\.zip|-web\.zip|\.user\.js)|companion[/\\]extension[/\\]manifest\.json",
    "local machine": rb"(?i)\b[\w.-]+@(?:[\w-]+\.)+local\b",
    "home directory": rb"(?i)(?:/Users/|/home/|[a-z]:[\\/]+Users[\\/]+)(?!(?:runner(?:admin)?|actions|builder|build|Shared|Public)[\\/])[-\w.]+[\\/]",
    "private key": rb"-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----\s+[\w+/=]{30}",
    "access token": rb"\b(?:gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{50,}|AIza[\w-]{35}|sk-(?:proj-|ant-|or-v1-)[\w-]{30,})",
    "signed URL": rb"(?i)[?&](?:X-Amz-Signature|access_token|refresh_token)=[\w.%-]{20,}",
}
patterns = {name: re.compile(rule) for name, rule in checks.items()}
private_files = re.compile(r"(?i)(?:^|[/\\])(?:\.env|id_rsa|id_ed25519|cookies\.txt|\.netrc|\.npmrc|credentials\.json|[^/\\]+\.(?:p12|pfx|kdbx|har))$")
issues = set()


# These two published upstream files contain example home paths. Keep their
# notices and source intact. Any change to either file requires a fresh check.
upstream_examples = {
    "ffmpeg-8.0.tar.xz": "b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e",
    "huggingface_hub-1.1.0.dist-info/METADATA": "6c9c17736d44e2ab998650c6fe2715b0ba11f007f3a5f772dbc4806f12e9655d",
}


def matches_system_examples(name, data, pattern):
    # linuxdeploy can relocate system libraries. PyInstaller re-signs
    # bundled macOS libraries. Compare each path and its surrounding bytes
    # with the installed dependency, since whole-file hashes can change.
    leaf = Path(name).name
    if sys.platform == "linux" and data.startswith(b"\x7fELF") and re.fullmatch(r"lib[\w.+-]+\.so(?:\.\d+)*", leaf):
        root = Path("/usr/lib/x86_64-linux-gnu")
        candidates = [p for p in root.rglob(leaf) if p.resolve().is_relative_to(root)]
    elif (sys.platform == "darwin" and os.environ.get("GITHUB_ACTIONS") == "true"
          and (leaf.endswith((".dylib", ".so")) or leaf == "Python")):
        # Only the hosted interpreter and its public dependencies are
        # candidates. Never use package output or workspace files as evidence.
        root = Path(sys.base_prefix).resolve()
        if not str(root).startswith(("/Library/Frameworks/Python.framework/", "/Users/runner/hostedtoolcache/", "/opt/hostedtoolcache/")):
            return False
        candidates = [p for p in root.rglob(leaf) if p.resolve().is_relative_to(root)]
    else:
        return False
    contexts = [data[max(0, m.start() - 32):m.end() + 128] for m in pattern.finditer(data)]
    for candidate in candidates:
        if candidate.is_file():
            original = candidate.read_bytes()
            if all(len(context) >= 128 and context in original for context in contexts):
                return True
    return False


def matches_compressed_gtk_example(name, data, pattern):
    # SquashFS compression leaves the first 26 bytes of a GTK example
    # readable. Restrict this match to the compressed payload. check-package
    # independently inspects all extracted files against installed libraries.
    if not name.endswith(".AppImage") or not data.startswith(b"\x7fELF") or data[8:11] != b"AI\x02":
        return False
    offset = data.find(b"hsqs")
    while offset != -1 and data[offset + 28:offset + 32] != b"\x04\0\0\0":
        offset = data.find(b"hsqs", offset + 4)
    if offset == -1:
        return False
    end = offset + int.from_bytes(data[offset + 40:offset + 48], "little")
    digest = "5df357445af23b8fe698d7e86cf6dfe69fb146b2395002a729ea65c200694fd5"
    return end <= len(data) and all(
        offset + 96 <= m.start() and m.end() + 16 <= end
        and sha256(data[m.start():m.end() + 16]).hexdigest() == digest
        for m in pattern.finditer(data)
    )


def home_path_category(name, data):
    # Return only fixed categories. A raw filename can itself identify a user.
    leaf = Path(name).name
    for category in ("libgtk-3.so.0", "AppRun", "Python", "METADATA", "FFMPEG-BUILD.txt",
                     "OPENCV-BUILD.txt", "Zenrich", "zenrich", "ffmpeg", "zenrich-host"):
        if leaf == category:
            return category
    for suffix in (".AppImage", ".deb", ".dylib", ".so", ".pyc", ".txt", ".json", ".md", ".js", ".zip"):
        if leaf.endswith(suffix):
            return suffix
    if data.startswith(b"\x7fELF"):
        for prefix in ("libgtk-", "libwebkit", "libjavascriptcore", "libglib-", "libpython", "WebKit"):
            if leaf.startswith(prefix):
                return prefix
        return "ELF-library" if ".so." in leaf else "ELF"
    return "other"


def inspect(name, data, depth=0, upstream=False):
    if private_files.search(name):
        issues.add("private filename")
    for label, pattern in patterns.items():
        if pattern.search(name.encode()):
            issues.add(label)
        if not pattern.search(data):
            continue
        if label == "home directory":
            if upstream:
                continue
            if any(Path(name).as_posix().endswith(suffix) and sha256(data).hexdigest() == digest
                   for suffix, digest in upstream_examples.items()):
                continue
            if matches_system_examples(name, data, pattern) or matches_compressed_gtk_example(name, data, pattern):
                continue
            issues.add("path category " + home_path_category(name, data))
        issues.add(label)
    if depth > 4:
        raise ValueError("Archive nesting limit")
    if name.lower().endswith(".zip"):
        with zipfile.ZipFile(BytesIO(data)) as archive:
            for entry in archive.infolist():
                inspect(entry.filename, archive.read(entry), depth + 1)
    if name.lower().endswith((".tar.xz", ".tar.gz", ".tgz")):
        verified_source = (Path(name).name == "ffmpeg-8.0.tar.xz"
                           and sha256(data).hexdigest() == upstream_examples["ffmpeg-8.0.tar.xz"])
        with tarfile.open(fileobj=BytesIO(data), mode="r|*") as archive:
            for entry in archive:
                if entry.isfile():
                    inspect(entry.name, archive.extractfile(entry).read(), depth + 1, verified_source)


def check(path, root=None):
    symlink = path.is_symlink()
    if not symlink and not path.is_file():
        if not path.is_dir():
            raise FileNotFoundError("Missing input")
        for child in path.iterdir():
            check(child, root or path)
        return

    # Label only the first occurrence of each review finding in a tree.
    # Never report the filename, link target, or matching bytes.
    before = len(issues)
    failed = True
    try:
        data = str(path.readlink()).encode() if symlink else path.read_bytes()
        inspect(str(path), data)
        failed = False
    finally:
        if sys.platform == "linux" and root is not None and (failed or len(issues) > before):
            image = path.parent == root and path.suffix == ".AppImage"
            kind = "symlink" if symlink else "AppImage" if image else "file"
            print("Scan input " + kind, file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Provide paths to inspect")
    for argument in sys.argv[1:]:
        check(Path(argument))
    if issues:
        raise SystemExit("Review required before upload (" + ", ".join(sorted(issues)) + ")")

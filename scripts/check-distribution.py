"""Check release files and captured build logs before uploading them."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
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


def check(path):
    if path.is_symlink():
        inspect(str(path), str(path.readlink()).encode())
    elif path.is_file():
        inspect(str(path), path.read_bytes())
    elif path.is_dir():
        for child in path.iterdir():
            check(child)
    else:
        raise FileNotFoundError("Missing input")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Provide paths to inspect")
    for argument in sys.argv[1:]:
        check(Path(argument))
    if issues:
        raise SystemExit("Review required before upload (" + ", ".join(sorted(issues)) + ")")

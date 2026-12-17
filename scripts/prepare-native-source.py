"""Download the fixed upstream OCR source for packaging dependency analysis."""
import hashlib
from pathlib import Path
import shutil
import urllib.request
import zipfile
root=Path(__file__).resolve().parents[1]
revision='d001dad2013ceabb5736ff8d637474e443eb73c2'
sha='75b49c949d5058b468445af0ea34d789114e8e34292a9a16676278f7655d3f8e'
target=root/'.cache'/'ndlocr-lite.zip'
target.parent.mkdir(exist_ok=True)
if not target.is_file():
    with urllib.request.urlopen('https://codeload.github.com/ndl-lab/ndlocr-lite/zip/'+revision,timeout=60) as source,target.open('wb') as output:
        shutil.copyfileobj(source,output)
if hashlib.sha256(target.read_bytes()).hexdigest()!=sha: raise SystemExit('NDLOCR source checksum mismatch.')
with zipfile.ZipFile(target) as archive:
    for entry in archive.infolist():
        relative=Path(*Path(entry.filename).parts[1:])
        if entry.is_dir() or not relative.parts: continue
        if relative.is_absolute() or '..' in relative.parts: raise SystemExit('Invalid archive path.')
        path=root/'.cache'/'ndlocr-src'/relative
        path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(archive.read(entry))
print('Pinned NDLOCR source verified.')

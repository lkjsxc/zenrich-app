"""Build a self-contained local host; run with the native build virtual environment."""
from pathlib import Path
import os
import subprocess
import sys
import shutil
import importlib.metadata
import json
root=Path(__file__).resolve().parents[1]
import cv2
opencv_build=cv2.getBuildInformation()
modules=opencv_build.split('To be built:')[1].splitlines()[0].split()
if 'FFMPEG:                      YES' in opencv_build or 'videoio' in modules:
    raise SystemExit('Run scripts/build-opencv.py to build image-only OpenCV before packaging.')
binary=root/'.cache'/'local-helper'/'bin'/('ffmpeg.exe' if os.name=='nt' else 'ffmpeg')
if not binary.is_file(): raise SystemExit('Build the audio converter with scripts/build-ffmpeg.sh first.')
ndl=root/'.cache'/'ndlocr-src'/'src'
if not ndl.is_dir(): raise SystemExit('Unpack the pinned NDLOCR source into .cache/ndlocr-src for dependency analysis first.')
args=[sys.executable,'-m','PyInstaller','--noconfirm','--clean','--name','zenrich-host',
      '--distpath',str(root/'.cache'/'native-dist'),'--workpath',str(root/'.cache'/'native-build'),
      '--specpath',str(root/'.cache'),'--paths',str(ndl),
      '--add-binary',str(binary)+os.pathsep+'bin',
      '--hidden-import','ocr','--hidden-import','sherpa_onnx','--exclude-module','soundfile',
      '--hidden-import','huggingface_hub','--hidden-import','install_native',
      '--collect-all','sherpa_onnx','--collect-all','onnxruntime',
      '--collect-all','pypdfium2','--collect-all','pypdfium2_raw',
      str(root/'local-speech'/'native_host.py')]
subprocess.run(args,cwd=root,check=True)
out=root/'.cache'/'native-dist'/'zenrich-host'
for name in ['FFMPEG-BUILD.txt','FFMPEG-LICENSE.txt']:
    shutil.copy2(root/'.cache'/'local-helper'/name,out/name)
shutil.copy2(root/'LICENSE',out/'ZENRICH-LICENSE.txt')
shutil.copy2(root/'NOTICE',out/'NOTICE')
notices=out/'licenses';notices.mkdir(exist_ok=True)
inventory=[]
for distribution in importlib.metadata.distributions():
    name=distribution.metadata['Name'];copied=[]
    for file in distribution.files or []:
        if any(part.lower().startswith(('license','licence','copying','notice')) for part in Path(str(file)).parts):
            original=Path(distribution.locate_file(file))
            if not original.is_file():continue
            destination=notices/name/Path(str(file))
            if '..' in destination.parts:continue
            destination.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(original,destination);copied.append(str(file))
    inventory.append({'name':name,'version':distribution.version,'license':distribution.metadata.get('License-Expression') or distribution.metadata.get('License'),'files':copied})
(notices/'python-dependencies.json').write_text(json.dumps(inventory,indent=2),encoding='utf-8')
for file in ['LICENCE','LICENCE_DEPENDENCEIES','README.md']:
    destination=notices/'NDLOCR-Lite'/file;destination.parent.mkdir(exist_ok=True)
    shutil.copy2(ndl.parent/file,destination)
(notices/'NDLOCR-Lite'/'SOURCE.txt').write_text('NDLOCR-Lite by the National Diet Library of Japan. CC BY 4.0. Source revision d001dad2013ceabb5736ff8d637474e443eb73c2 at https://github.com/ndl-lab/ndlocr-lite. Models are downloaded separately on first use. Model use also follows https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md. Zenrich adds a local invocation adapter; upstream OCR code is unmodified.',encoding='utf-8')
print('Self-contained local host is ready:',out)

# CPython is embedded in this distribution. Preserve its complete PSF notice.
import urllib.request
python_notice=notices/'PYTHON-LICENSE.txt'
with urllib.request.urlopen('https://raw.githubusercontent.com/python/cpython/v'+'.'.join(map(str,sys.version_info[:3]))+'/LICENSE',timeout=30) as response:
    python_notice.write_bytes(response.read())
with urllib.request.urlopen('https://raw.githubusercontent.com/facebookresearch/dinov3/main/LICENSE.md',timeout=30) as response:
    (notices/'NDLOCR-Lite'/'DINOv3-LICENSE.md').write_bytes(response.read())

# The full configuration includes build-machine paths. Record only the
# verified image-only module list and version alongside the build recipe.
(notices/'OPENCV-BUILD.txt').write_text(
    f"OpenCV {cv2.__version__}\nBuilt modules: {' '.join(modules)}\n"
    "Video I/O and FFmpeg disabled. See scripts/build-opencv.py for the build flags.\n",
    encoding='utf-8')

for library in out.rglob('*'):
    if library.is_file() and library.name.lower().startswith(('libx264','libx265','libavcodec','avcodec-','opencv_videoio_ffmpeg','libsndfile')):
        raise SystemExit('Unexpected unrelated codec in distribution: '+library.name)

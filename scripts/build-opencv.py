"""Build image-only OpenCV; do not redistribute a wheel's unrelated video codecs."""
from pathlib import Path
import os, subprocess, sys, hashlib, tarfile, urllib.request
root=Path(__file__).resolve().parents[1]
output=root/'.cache'/'native-wheels';output.mkdir(parents=True,exist_ok=True)
env=dict(os.environ,ENABLE_HEADLESS='1',CMAKE_BUILD_PARALLEL_LEVEL='6',CMAKE_ARGS='-DBUILD_LIST=core,imgproc,imgcodecs,features2d,flann,dnn,python3 -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_OPENEXR=OFF -DWITH_OPENJPEG=OFF -DWITH_WEBP=OFF -DWITH_TIFF=OFF -DWITH_IPP=OFF -DWITH_OPENCL=OFF -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF')
# OpenCV 4.11's setup.py uses skbuild.cmaker.CMaker, which scikit-build 1.0 (2026-12-02) removed.
# Pin the isolated build environment; pip reads both variables depending on its version.
constraints=root/'.cache'/'opencv-build-constraints.txt'
constraints.write_text('scikit-build==0.19.1\n',encoding='utf-8')
env['PIP_CONSTRAINT']=env['PIP_BUILD_CONSTRAINT']=str(constraints)
if sys.platform=='darwin':
    env['MACOSX_DEPLOYMENT_TARGET']='14.0'
    env['CMAKE_ARGS']+=' -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0'
if not list(output.glob('opencv_python_headless-4.11.0.86-*.whl')):
    package='opencv-python-headless==4.11.0.86'
    if os.name=='nt':
        archive=root/'.cache'/'opencv-python-headless-4.11.0.86.tar.gz'
        if not archive.is_file():
            urllib.request.urlretrieve('https://files.pythonhosted.org/packages/36/2f/5b2b3ba52c864848885ba988f24b7f105052f68da9ab0e693cc7c25b0b30/opencv-python-headless-4.11.0.86.tar.gz',archive)
        if hashlib.sha256(archive.read_bytes()).hexdigest()!='996eb282ca4b43ec6a3972414de0e2331f5d9cda2b41091a49739c19fb843798':
            raise SystemExit('OpenCV source checksum mismatch.')
        source=root/'.cache'/'opencv-source'
        with tarfile.open(archive) as bundle: bundle.extractall(source,filter='data')
        package=str(source/'opencv-python-headless-4.11.0.86')
        setup=Path(package)/'setup.py';text=setup.read_text(encoding='utf-8')
        # Upstream Windows packaging assumes videoio/FFmpeg is always enabled.
        # Remove only that obsolete file requirement for this image-only build.
        lines=text.splitlines(keepends=True)
        found=[n for n,line in enumerate(lines) if 'bin/opencv_videoio_ffmpeg' in line]
        if len(found)!=1: raise SystemExit('Unexpected OpenCV packaging source.')
        lines[found[0]]='            []  # Zenrich: image-only build contains no video DLL\n'
        setup.write_text(''.join(lines),encoding='utf-8')
    subprocess.run([sys.executable,'-m','pip','wheel','--no-cache-dir','--no-binary','opencv-python-headless','--no-deps',package,'--wheel-dir',str(output)],env=env,check=True)
wheel=next(output.glob('opencv_python_headless-4.11.0.86-*.whl'))
subprocess.run([sys.executable,'-m','pip','install','--force-reinstall','--no-deps',str(wheel)],check=True)
subprocess.run([sys.executable,'-c','import cv2; info=cv2.getBuildInformation(); assert "FFMPEG:                      YES" not in info; assert "videoio" not in info.split("To be built:")[1].splitlines()[0]; print("Image-only OpenCV verified")'],check=True)

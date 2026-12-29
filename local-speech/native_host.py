"""Zenrich native host. University requests and credentials stay in the browser."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import wave
import zipfile
import urllib.request
from local_ai import DEFAULT, LocalAI
from server import SEARCH, pause_end

ROOT = Path(os.environ.get('ZENRICH_DATA_DIR', str(Path.home() / '.zenrich')))
BUNDLE = Path(getattr(sys, '_MEIPASS', Path(__file__).parent))
IDENTIFIER = re.compile(r'^[a-zA-Z0-9_-]{1,170}$')
FILENAME = re.compile(r'^[a-zA-Z0-9_-]{1,190}\.[a-zA-Z0-9]{1,12}$')
ENGINE = None
ENGINE_LOCK = threading.Lock()
NDL_REVISION = 'd001dad2013ceabb5736ff8d637474e443eb73c2'
NDL_SHA256 = '75b49c949d5058b468445af0ea34d789114e8e34292a9a16676278f7655d3f8e'


def write_json(path, data):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    temporary.replace(path)


def section_end(raw, rate=16000):
    """Samples of 16-bit mono audio to keep, so that it ends in a pause."""
    samples = memoryview(raw).cast('h')
    hop = rate // 50
    first = len(samples) - rate * SEARCH
    return first + hop * pause_end([sum(s * s for s in samples[at:at + hop])
                                    for at in range(first, len(samples), hop)])


class Host:
    def __init__(self, root=ROOT):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.work = self.root / 'archives'
        self.work.mkdir(exist_ok=True, mode=0o700)
        self.operations = {}
        self.threads = []
        self.cancelled = threading.Event()
        self.ai = LocalAI(self)

    def directory(self, job):
        if not isinstance(job, str) or not IDENTIFIER.fullmatch(job):
            raise ValueError('Invalid job identifier.')
        path = self.work / job
        if path.is_symlink():
            raise ValueError('Linked archive folders are not supported.')
        path.mkdir(exist_ok=True, mode=0o700)
        return path

    def file(self, job, filename):
        if not isinstance(filename, str) or not FILENAME.fullmatch(filename):
            raise ValueError('Invalid archive filename.')
        path = self.directory(job) / filename
        if path.is_symlink():
            raise ValueError('Linked files are not supported.')
        return path

    def ffmpeg(self):
        name = 'ffmpeg.exe' if os.name == 'nt' else 'ffmpeg'
        candidates = [BUNDLE / 'bin' / name, self.root / 'bin' / name]
        return next((str(p) for p in candidates if p.is_file()), '')

    def spawn(self, command, cancel):
        # No shell, network input, arbitrary executable, or university URL is accepted.
        with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=0x08000000 if os.name=='nt' else 0) as process:
            while process.poll() is None:
                if cancel.wait(.2) or self.cancelled.is_set():
                    process.terminate()
                    try: process.wait(5)
                    except subprocess.TimeoutExpired: process.kill()
                    raise InterruptedError('Stopped. Completed work is saved.')
            if process.returncode:
                raise ValueError('Local media conversion failed. The source files have been retained.')

    def operation(self, job, action):
        existing = self.operations.get(job)
        if existing and existing['state'] == 'running':
            raise ValueError('This local job is already running.')
        state = {'state': 'running', 'stage': 'Preparing local processing', 'cancel': threading.Event()}
        self.operations[job] = state
        def run():
            try:
                state['result'] = action(state)
                state['state'] = 'done'
            except InterruptedError:
                state.update(state='paused', error='Stopped. Choose Resume to continue.')
            except Exception as e:
                state.update(state='error', error=str(e)[:500] if isinstance(e, (ValueError, FileNotFoundError)) else 'Local processing failed. Source files and completed text remain saved.')
        thread=threading.Thread(target=run, daemon=True)
        self.threads.append(thread);thread.start()
        return {'state': 'running'}

    def prepare(self, state):
        directory = self.root / 'qwen3-asr'
        from server import MODEL, REVISION
        # Sherpa needs the special <asr_text> token from tokenizer_config.json.
        # Without it the native decoder exits during initialization.
        required = ['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
                    'tokenizer/vocab.json', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json']
        def verified(name):
            path=directory/name
            meta=directory/'.cache'/'huggingface'/'download'/(name+'.metadata')
            if not path.is_file() or not meta.is_file(): return False
            lines=meta.read_text().splitlines()
            if len(lines)<2 or lines[0]!=REVISION: return False
            digest=hashlib.sha256() if len(lines[1])==64 else hashlib.sha1()
            if len(lines[1])==40: digest.update(f'blob {path.stat().st_size}\0'.encode())
            with path.open('rb') as source:
                for block in iter(lambda: source.read(1024*1024),b''):
                    if state['cancel'].is_set() or self.cancelled.is_set(): raise InterruptedError()
                    digest.update(block)
            return digest.hexdigest()==lines[1]
        state['stage']='Verifying saved Qwen3-ASR files'
        if not all(verified(f) for f in required):
            if shutil.disk_usage(self.root).free < 1_500_000_000:
                raise ValueError('Qwen3-ASR needs approximately 1.5 GB of free space for initial setup.')
            state['stage'] = 'Downloading pinned Qwen3-ASR model (about 940 MB)'
            # The model is public. Never attach a machine's Hugging Face login.
            from huggingface_hub import snapshot_download
            snapshot_download(MODEL, revision=REVISION, local_dir=directory, token=False,
                              allow_patterns=['*.onnx', 'tokenizer/*', 'README.md'], max_workers=1)
            # An offline snapshot can point to an incomplete local cache.
            state['stage'] = 'Verifying saved Qwen3-ASR files'
            if not all(verified(f) for f in required):
                raise ValueError('Qwen3-ASR files are incomplete or damaged. Connect to the internet and retry setup.')
        if not self.ffmpeg():
            raise ValueError('Install the current Zenrich local package; its audio converter is missing.')
        return {'ready': True}

    def prepare_ocr(self, state):
        destination = self.root / 'ndlocr-lite'
        marker = destination / 'zenrich-revision.txt'
        if marker.is_file() and marker.read_text() == NDL_REVISION: return True
        state['stage'] = 'Preparing pinned NDLOCR-Lite on this device'
        temporary = self.root / 'ndlocr-download.zip'
        try:
            if not temporary.is_file() or hashlib.sha256(temporary.read_bytes()).hexdigest() != NDL_SHA256:
                with urllib.request.urlopen('https://codeload.github.com/ndl-lab/ndlocr-lite/zip/' + NDL_REVISION, timeout=60) as response, temporary.open('wb') as target:
                    total = 0
                    while True:
                        if state['cancel'].is_set() or self.cancelled.is_set(): raise InterruptedError()
                        block=response.read(1024*1024)
                        if not block: break
                        total+=len(block)
                        if total>600*1024*1024: raise ValueError('Unexpected OCR download size.')
                        target.write(block)
                        state['stage']=f'Downloading NDLOCR-Lite · {total//1024//1024} MB'
            if hashlib.sha256(temporary.read_bytes()).hexdigest()!=NDL_SHA256: raise ValueError('OCR download verification failed.')
            destination.mkdir(exist_ok=True)
            with zipfile.ZipFile(temporary) as archive:
                for entry in archive.infolist():
                    relative=Path(*Path(entry.filename).parts[1:])
                    if entry.is_dir() or not relative.parts: continue
                    if '..' in relative.parts or relative.is_absolute(): raise ValueError('Invalid OCR archive path.')
                    target=destination/relative
                    target.parent.mkdir(parents=True,exist_ok=True)
                    target.write_bytes(archive.read(entry))
            marker.write_text(NDL_REVISION)
            temporary.unlink()
            return True
        except InterruptedError: raise
        except Exception:
            # Text-layer extraction and browser Tesseract remain available offline.
            state['stage']='NDLOCR-Lite unavailable; browser OCR will be used when needed'
            return False

    def transcribe(self, job, params, state):
        cancel = state['cancel']
        directory = self.directory(job)
        audio = directory / 'audio.wav'
        checkpoint = directory / 'transcript.json'
        files = [self.file(job, name) for name in params['files']]
        if not audio.is_file() and (not files or any(not p.is_file() for p in files)):
            raise ValueError('A downloaded media file is missing. Resume collection to retrieve it.')
        if not audio.is_file():
            state['stage'] = 'Extracting audio on this device'
            if shutil.disk_usage(self.root).free < sum(p.stat().st_size for p in files) * 2 + 200_000_000:
                raise ValueError('Not enough free disk space to extract audio. Free space, then Resume.')
            joined = directory / 'video.input'
            with joined.open('wb') as output:
                for p in files:
                    if cancel.is_set(): raise InterruptedError()
                    with p.open('rb') as source: shutil.copyfileobj(source, output, 1024 * 1024)
            temporary = directory / 'audio.part.wav'
            self.spawn([self.ffmpeg(), '-nostdin', '-v', 'error', '-y', '-i', str(joined),
                        '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', str(temporary)], cancel)
            with wave.open(str(temporary), 'rb') as check:
                if check.getnframes() == 0 or check.getframerate() != 16000:
                    raise ValueError('Audio extraction returned no usable samples.')
            temporary.replace(audio)
            if not params.get('keepVideo', False):
                joined.unlink()
                for p in files: p.unlink(missing_ok=True)
        state['stage'] = 'Loading Qwen3-ASR on this device'
        global ENGINE
        with ENGINE_LOCK:
            if ENGINE is None:
                from server import SpeechEngine
                ENGINE = SpeechEngine(self.root / 'qwen3-asr', 2)
            saved = json.loads(checkpoint.read_text('utf-8')) if checkpoint.is_file() else {'seconds': 0, 'segments': []}
            with wave.open(str(audio), 'rb') as source:
                duration = source.getnframes() / source.getframerate()
                source.setpos(min(source.getnframes(), round(saved['seconds'] * source.getframerate())))
                while source.tell() < source.getnframes():
                    if cancel.is_set() or self.cancelled.is_set(): raise InterruptedError()
                    position = source.tell()
                    start = position / source.getframerate()
                    state['stage'] = f'Transcribing {int(start)} / {int(duration)} seconds'
                    raw = source.readframes(16000 * 120)
                    if source.tell() < source.getnframes():
                        # The next section starts in a pause, not inside a word or sentence.
                        frames = section_end(raw)
                        raw = raw[:frames * 2]
                        source.setpos(position + frames)
                    target = io.BytesIO()
                    with wave.open(target, 'wb') as chunk:
                        chunk.setnchannels(1); chunk.setsampwidth(2); chunk.setframerate(16000); chunk.writeframes(raw)
                    result = ENGINE.transcribe(target.getvalue(), cancel=lambda: cancel.is_set() or self.cancelled.is_set())
                    saved['segments'].extend({'start': s['start'] + start, 'end': s['end'] + start, 'text': s['text']} for s in result['segments'])
                    saved['seconds'] = source.tell() / source.getframerate()
                    write_json(checkpoint, saved)
        def stamp(seconds): return f'{int(seconds)//60:02d}:{int(seconds)%60:02d}'
        text = '\n\n'.join(f'[{stamp(s["start"])}–{stamp(s["end"])}] {s["text"]}' for s in saved['segments'])
        (directory / 'transcript.md').write_text(text, encoding='utf-8')
        return {'file': 'transcript.md', 'audio': 'audio.wav', 'duration': duration}

    def ocr(self, job, params, state):
        image = self.file(job, params['file'])
        root = self.root / 'ndlocr-lite'
        script = root / 'src' / 'ocr.py'
        # Speech and text-only handouts need no OCR download. Check the pinned
        # revision here, including when an older installation left ocr.py behind.
        if not self.prepare_ocr(state) or not script.is_file():
            return {'fallback': True}
        output = self.directory(job) / 'ocr-output'
        output.mkdir(exist_ok=True)
        state['stage'] = 'Reading image with NDLOCR-Lite'
        command = [sys.executable, '--ocr'] if getattr(sys,'frozen',False) else [sys.executable, str(script)]
        try:
            self.spawn(command + ['--sourceimg', str(image), '--output', str(output)], state['cancel'])
        except (ValueError, FileNotFoundError):
            return {'fallback': True}
        results = sorted(output.glob(image.stem + '*.txt'))
        if not results: return {'fallback': True}
        dest = self.directory(job) / 'ocr.txt'
        dest.write_text('\n\n'.join(p.read_text('utf-8') for p in results), encoding='utf-8')
        return {'file': 'ocr.txt'}

    def held(self, folder, filename):
        """A saved file, or None. Looking never creates the folder."""
        if not isinstance(folder, str) or not IDENTIFIER.fullmatch(folder) \
                or not isinstance(filename, str) or not FILENAME.fullmatch(filename):
            raise ValueError('Invalid archive filename.')
        path = self.work / folder / filename
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file(): return None
        return path

    @staticmethod
    def extension(path):
        # A joined video keeps no extension; its first bytes tell what it is.
        if path.name != 'video.input': return path.suffix
        with path.open('rb') as source: head = source.read(12)
        return '.mp4' if head[4:8] in (b'ftyp', b'styp') else '.ts' if head[:1] == b'G' else '.video'

    def export(self, params, state):
        """Add saved files to a zip the app has just written. A stop or an error leaves it as it was."""
        target = Path(params['target'])
        files = []
        for f in params['files']:
            name = f['name']
            if not isinstance(name, str) or name.startswith('/') or '\\' in name or ':' in name \
                    or any(part in ('', '.', '..') for part in name.split('/')):
                raise ValueError('Invalid export filename.')
            path = self.held(f['folder'], f['file'])
            if path: files.append((path, name + self.extension(path)))
        total = sum(path.stat().st_size for path, _ in files)
        if shutil.disk_usage(target.parent).free < total + 100_000_000:
            raise ValueError('Not enough free disk space for these files. Free space or include fewer.')
        with zipfile.ZipFile(target) as old:
            start = old.start_dir
            taken = {n.lower() for n in old.namelist()}
        with target.open('rb') as source:
            source.seek(start)
            directory = source.read()
        done = 0
        try:
            with zipfile.ZipFile(target, 'a', strict_timestamps=False) as out:
                for number, (path, name) in enumerate(files, 1):
                    stem, dot, ext = name.rpartition('.')
                    unique, n = name, 2
                    while unique.lower() in taken:
                        unique, n = f'{stem} ({n}).{ext}', n + 1
                    taken.add(unique.lower())
                    info = zipfile.ZipInfo.from_file(path, unique, strict_timestamps=False)
                    # Sound and pictures hardly shrink; storing them is much faster.
                    info.compress_type = zipfile.ZIP_DEFLATED if path.suffix in ('.html', '.txt', '.md') else zipfile.ZIP_STORED
                    with path.open('rb') as source, out.open(info, 'w', force_zip64=True) as entry:
                        while block := source.read(1024 * 1024):
                            if state['cancel'].is_set() or self.cancelled.is_set(): raise InterruptedError()
                            entry.write(block)
                            done += len(block)
                            state['stage'] = f'Adding file {number} of {len(files)} · {done // 1_000_000:,} of {total // 1_000_000:,} MB'
        except BaseException:
            with target.open('r+b') as restore:
                restore.seek(start)
                restore.write(directory)
                restore.truncate()
            raise
        return {'files': len(files), 'missing': len(params['files']) - len(files), 'bytes': total}

    def call(self, method, p):
        if method == 'hello':
            return {'protocol': 1, 'version': '0.6.0', 'converter': bool(self.ffmpeg()), 'freeBytes': shutil.disk_usage(self.root).free}
        job = p.get('job', '')
        model = p.get('model', DEFAULT)
        if method == 'ai-info': return self.ai.info(model)
        if method == 'ai-models': return self.ai.catalog()
        if method in ('ai-prepare', 'ai-generate', 'ai-remove', 'ai-embed'):
            if not isinstance(job, str) or not IDENTIFIER.fullmatch(job):
                raise ValueError('Invalid job identifier.')
            request = p if method == 'ai-generate' else None
            # The helper outlives one answer: drop finished private text.
            for key in [k for k, v in self.operations.items() if v['state'] != 'running']: del self.operations[key]
            if method == 'ai-embed':
                return self.operation(job, lambda state: self.ai.embed(state, p.get('texts')))
            if method == 'ai-remove':
                return self.operation(job, lambda state: self.ai.remove(model))
            return self.operation(job, lambda state: self.ai.run(state, request, p.get('vision') is True, model))
        if method == 'prepare': return self.operation('prepare', self.prepare)
        if method == 'status':
            state = self.operations.get(job, {'state':'idle'})
            return {k:v for k,v in state.items() if k != 'cancel'}
        if method == 'cancel':
            state = self.operations.get(job)
            if state: state['cancel'].set()
            return {'cancelled': True}
        if method == 'export-sizes':
            paths = [self.held(f['folder'], f['file']) for f in p['files']]
            return {'sizes': [path.stat().st_size if path else 0 for path in paths]}
        if method == 'export-files': return self.operation(job, lambda state: self.export(p, state))
        if method == 'files':
            return {'files':[p.name for p in self.directory(job).iterdir() if p.is_file() and not p.name.endswith('.part')]}
        if method == 'begin-file':
            path = self.file(job, p['file']).with_suffix('.part')
            if shutil.disk_usage(self.root).free < 100_000_000: raise ValueError('Not enough free disk space. Free space, then choose Resume.')
            path.write_bytes(b''); return {'offset':0}
        if method == 'append-file':
            path = self.file(job, p['file']).with_suffix('.part')
            data = base64.b64decode(p['data'], validate=True)
            if len(data)>256*1024: raise ValueError('Upload chunk is too large.')
            if path.stat().st_size != p['offset']: raise ValueError('Download checkpoint mismatch. Retry this file.')
            if shutil.disk_usage(self.root).free < len(data)+100_000_000: raise ValueError('Not enough free disk space. Free space, then choose Resume.')
            with path.open('ab') as target: target.write(data)
            return {'offset':path.stat().st_size}
        if method == 'commit-file':
            target = self.file(job,p['file']); part = target.with_suffix('.part')
            if not part.stat().st_size: raise ValueError('The downloaded file is empty.')
            digest=hashlib.sha256()
            with part.open('rb') as source:
                for data in iter(lambda:source.read(1024*1024), b''): digest.update(data)
            part.replace(target)
            return {'file':target.name,'sha256':digest.hexdigest(),'bytes':target.stat().st_size}
        if method == 'read-text':
            path=self.file(job,p['file'])
            with path.open('r',encoding='utf-8') as source: content=source.read()
            offset=int(p.get('offset',0))
            if offset < 0: raise ValueError('Invalid text offset.')
            return {'text':content[offset:offset+32000],'next':min(len(content),offset+32000),'done':offset+32000>=len(content)}
        if method == 'transcribe': return self.operation(job,lambda state:self.transcribe(job,p,state))
        if method == 'ocr': return self.operation(job,lambda state:self.ocr(job,p,state))
        raise ValueError('Unknown local operation.')


def main():
    # Never write diagnostics to stdout: it is the browser's framed message channel.
    host = Host()
    try:
        while True:
            prefix=sys.stdin.buffer.read(4)
            if len(prefix)!=4: break
            size=struct.unpack('<I',prefix)[0]
            if size>1024*1024: break
            data=sys.stdin.buffer.read(size)
            if len(data)!=size: break
            request=json.loads(data)
            try: reply={'id':request['id'],'result':host.call(request['method'],request.get('params',{}))}
            except Exception as e:
                reply={'id':request.get('id'),'error':str(e) if isinstance(e,(ValueError,FileNotFoundError)) else 'Local operation failed. Check disk space and resume.'}
            output=json.dumps(reply,ensure_ascii=False).encode('utf-8')
            sys.stdout.buffer.write(struct.pack('<I',len(output))+output);sys.stdout.buffer.flush()
    finally:
        host.cancelled.set()
        for thread in host.threads: thread.join(timeout=5)


if __name__=='__main__':
    # Frozen builds start Python helpers (multiprocessing's resource tracker,
    # used by the model download) by running this executable again. On macOS
    # and Windows that copy would otherwise run as a second host on the same
    # stdin and answer the browser's messages. freeze_support runs the helper
    # it was asked for and exits.
    import multiprocessing
    multiprocessing.freeze_support()
    if '--install' in sys.argv:
        from install_native import install
        install(sys.executable,sys.argv[sys.argv.index('--install')+1])
    elif '--ocr' in sys.argv:
        import runpy
        source = ROOT / 'ndlocr-lite' / 'src'
        sys.path.insert(0,str(source))
        sys.argv=[str(source/'ocr.py')]+sys.argv[sys.argv.index('--ocr')+1:]
        os.chdir(source)
        runpy.run_path(str(source/'ocr.py'),run_name='__main__')
    else: main()

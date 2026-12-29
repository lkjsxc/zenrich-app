"""Pinned models, an optional picture part and a private llama.cpp process, kept warm briefly."""
from dataclasses import dataclass
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
import zipfile


@dataclass(frozen=True)
class Asset:
    url: str
    size: int
    sha256: str

    @property
    def name(self):
        return self.url.rsplit('/', 1)[1]


MODEL = Asset(
    'https://huggingface.co/unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF/resolve/'
    'b738967d6da3441a7d1c71fcec15e49e32e16ecd/NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL.gguf',
    5060482240, '84ff34f5834b929043f5ae74799e8d562d4056998f6a5923ceb44831e8ad84d6')
# Lets the same model look at pictures. Optional, and downloaded separately.
VISION = Asset(MODEL.url.rsplit('/', 1)[0] + '/mmproj-Q8_0.gguf', 559875776,
               '6e0602540b342560e0ec62b182e8ea3bf54cc8e352b5e912f20cbb7a847cf23d')
# Each entry names a reviewed revision. Split GGUFs must be installed and
# checked as a unit. llama.cpp discovers the siblings from the first filename.
DEFAULT = 'nemotron-bolt'
EMBED = 'qwen3-embedding'
PARTS = {
    'qwen4-ja': (
        Asset('https://huggingface.co/satoyon2026/Qwen4-35B-A3B-Japanese-Tech-GGUF/resolve/'
              'af273f8c9e8dffc672b0903245ef2a35adb5b8a0/'
              'Qwen4-35B-A3B-sft-v5-IQ3_XXS.gguf',
              15715605856, 'b049c3cab65b7a2a09572f75fd0b21f2404e95e15364a4629c7d139b03f75c9d'),
        Asset('https://huggingface.co/satoyon2026/Qwen4-35B-A3B-Japanese-Tech-GGUF/resolve/'
              'af273f8c9e8dffc672b0903245ef2a35adb5b8a0/'
              'Qwen4-35B-A3B-ple-Q8_0.gguf',
              21760490304, 'b82b03457354816b40edd5ede1bc51e724dd07013353e382c293b445710a5f87'),
    ),
    EMBED: (
        Asset('https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/'
              '370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf',
              639150592, '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439'),
    ),
    'qwen35-4b': (
        Asset('https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/'
              'e87f176479d0855a907a41277aca2f8ee7a09523/'
              'Qwen3.5-4B-Q4_K_M.gguf',
              2740937888, '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4'),
    ),
    'qwen4-iq2': (
        Asset('https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/'
              'e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda/'
              'UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf',
              12999819360, 'b8c795d710b3c5c52a2546948237c2816d2b968ac1555ff6e357e85b265fbbad'),
        Asset('https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/'
              'e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda/'
              'UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf',
              11520258240, '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4'),
    ),
    'qwen4-q4': (
        Asset('https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/'
              'e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda/'
              'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
              23664328800, 'd37d19099ff3c2eebc58c0bea9e0919fb4a1a4697d61e6081660762489b5f433'),
        Asset('https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/'
              'e1bd2361e113c6445bcacb4f1f9c8b99e46a2dda/'
              'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
              11520258240, '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4'),
    ),
}
# Estimated working set in GiB at the configured context, including weights,
# attention / recurrent cache, scratch buffers and runtime, excluding the OS.
MODELS = {
    DEFAULT: ('NVIDIA-Nemotron-3.5-Bolt-E4B', 'UD-Q4_K_XL', 8, 'OpenMDW-1.1'),
    'qwen35-4b': ('Qwen3.5-4B', 'Q4_K_M', 6, 'Apache-2.0'),
    'qwen4-iq2': ('Qwen4-35B-A3B', 'UD-IQ2_XS', 28, 'Apache-2.0'),
    'qwen4-ja': ('Qwen4-35B-A3B', 'IQ3_XXS', 44, 'Apache-2.0'),
    'qwen4-q4': ('Qwen4-35B-A3B', 'UD-Q4_K_M', 40, 'Apache-2.0'),
}


def parts(model):
    if model == DEFAULT:
        return (MODEL,)
    if not isinstance(model, str) or model not in PARTS:
        raise ValueError('unknown_model')
    return PARTS[model]


def ram_bytes():
    try:
        if sys.platform == 'win32':
            import ctypes
            # MEMORYSTATUSEX begins with length, load and physical RAM.
            info = (ctypes.c_uint64 * 8)(64)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(info)):
                return info[1]
        else:
            return os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE')
    except (OSError, ValueError, AttributeError):
        pass
    return None


BUILD = 'b13361'
RELEASE = f'https://github.com/ggml-org/llama.cpp/releases/download/{BUILD}/llama-{BUILD}-bin-'
RUNTIMES = {
    ('Linux', 'x86_64'): Asset(RELEASE + 'ubuntu-vulkan-x64.tar.gz', 28895798,
                               '8a5ea845a3630203d1e0c5fe492b6e31b148a267374456106e0b6dcfe0259274'),
    ('Darwin', 'arm64'): Asset(RELEASE + 'macos-arm64.tar.gz', 17622670,
                               '37b5ee4943c0beba867aa256c050c895eaf85ba7c238afbe09a3bf4e75568dc9'),
    ('Windows', 'amd64'): Asset(RELEASE + 'win-cpu-x64.zip', 27350584,
                                '1f5697de2e5a40aedc7ac3397603e1ff48babf8ee0e9fdabbb48155e68ba30dd'),
}
BLOCK = 1024 * 1024
# An assistant turn is several requests: look something up, then answer. The
# model stays loaded between them and for a follow-up, then its memory is freed.
IDLE_SECONDS = 90
REQUEST_SECONDS = 600
# A chat streams, and the app stops waiting for one that stalls.
CHAT_SECONDS = 1800
# Working copies of the runtime and unfinished downloads. A helper that is
# killed cannot remove its own, so the next one does.
COPY = re.compile(r'run-[a-z0-9_]{8}')
LOCK = 'in-use'
# Copies made before 0.6.21 have no lock, so age and running programs decide.
OLD_COPY = re.compile(r'tmp[a-z0-9_]{8}')
OLD_SECONDS = 24 * 3600


class Stage:
    """A private directory that says for itself whether it is still in use. The
    lock file stays open here and in the server, and closes when both are gone,
    however they end."""

    def __init__(self, root):
        self.directory = tempfile.TemporaryDirectory(prefix='run-', dir=root)
        self.name = self.directory.name
        try:
            self.lock = open(Path(self.name) / LOCK, 'wb')
        except BaseException:
            self.directory.cleanup()
            raise
        if os.name != 'nt':
            import fcntl
            try:
                fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                # No locks on this disk: without its lock file, this copy is
                # never taken for a stale one.
                (Path(self.name) / LOCK).unlink()

    def cleanup(self):
        self.lock.close()
        self.directory.cleanup()

    def __enter__(self):
        return self.name

    def __exit__(self, *_):
        self.cleanup()


def running(path):
    """Whether a program was started from this directory. Unknown counts as yes."""
    try:
        listed = subprocess.run(['ps', '-axww', '-o', 'args='], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return True
    return listed.returncode != 0 or os.fsencode(path.name) in listed.stdout


def remove_stale(root):
    """Delete copies whose helper and server are both gone. Anything in use,
    unfamiliar or impossible to check stays."""
    for path in list(root.iterdir()):
        lock = None
        try:
            name = path.name
            if path.is_symlink() or not path.is_dir():
                continue
            if name.endswith('.old') and (COPY.fullmatch(name[:-4]) or OLD_COPY.fullmatch(name[:-4])):
                # Found unused before, and its removal was cut short.
                shutil.rmtree(path)
                continue
            if COPY.fullmatch(name):
                lock = open(path / LOCK, 'rb')
                if os.name == 'nt':
                    lock.close()
                else:
                    import fcntl
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            elif OLD_COPY.fullmatch(name):
                inside = list(path.iterdir())
                if not all(re.fullmatch(r'llama-.+|.+\.(gguf|dll|exe)|LICENSE.*', p.name) for p in inside):
                    continue
                if time.time() - max(p.stat().st_mtime for p in (path, *inside)) < OLD_SECONDS:
                    continue
                if os.name != 'nt' and running(path):
                    continue
            else:
                continue
            # Windows refuses this while any file inside is open.
            shutil.rmtree(path.rename(path.with_name(name + '.old')))
        except OSError:
            continue
        finally:
            if lock:
                lock.close()


class LocalAI:
    def __init__(self, host):
        self.root = host.root / 'local-ai'
        self.closed = host.cancelled
        self.threads = host.threads
        self.lock = threading.Lock()
        self.server = None
        self.encoder = None
        self.runtime = RUNTIMES.get((platform.system(), platform.machine().lower()))

    def status(self, state, asset, count, model=DEFAULT):
        files = parts(model)
        if asset in files:
            count += sum(f.size for f in files[:files.index(asset)])
            total = sum(f.size for f in files)
            kind = 'model'
        else:
            total = asset.size
            kind = 'vision' if asset == VISION else 'runtime'
        return dict(state=state, model=files[0].name[:-5], bytes=count, total=total, asset=kind)

    def present(self, asset):
        path = self.root / asset.name
        return path.is_file() and path.stat().st_size == asset.size

    def info(self, model=DEFAULT):
        files = parts(model)
        if not self.runtime:
            return self.status('unsupported', files[0], 0, model)
        for asset in (self.runtime, *files):
            if not self.present(asset):
                return self.status('missing', asset, 0, model)
        return dict(self.status('ready', files[-1], files[-1].size, model),
                    vision=model == DEFAULT and self.present(VISION))

    def catalog(self):
        free = shutil.disk_usage(self.root.parent).free
        ram = ram_bytes()
        machine = dict(freeDiskBytes=free)
        if ram:
            machine['ramBytes'] = ram
        models = []
        for key, (base, quant, gib, licence) in MODELS.items():
            files = parts(key)
            missing = sum(f.size for f in files if not self.present(f))
            memory = gib * 1024**3
            if missing + 200_000_000 > free or (ram and ram < memory):
                fit = 'too-big'
            elif not ram:
                fit = 'unknown'
            elif ram < memory + 4 * 1024**3 or gib > 16:
                fit = 'slow'
            else:
                fit = 'good'
            ready = self.info(key)['state'] == 'ready'
            models.append(dict(id=key, name=f'{base} {quant}', base=base, quant=quant,
                               downloadBytes=sum(f.size for f in files), memoryBytes=memory,
                               contextTokens=16384, thinks=True, vision=key == DEFAULT,
                               licence=licence, sourceUrl=files[0].url.split('/resolve/')[0],
                               isDefault=key == DEFAULT, state=dict(at='ready' if ready else 'absent'),
                               fit=fit))
            if key == 'qwen4-ja':
                models[-1].update(tunedBy='satoyon2026', tunedFor='ja-technical-writing',
                                  name='Qwen4-35B-A3B Japanese Tech SFT v5 IQ3_XXS')
        return dict(models=models, machine=machine)

    def remove(self, model):
        files = parts(model)
        with self.lock:
            if model == EMBED and self.encoder:
                self.encoder.stop()
                self.encoder = None
            if self.server and self.server.model_id == model:
                self.server.stop()
                self.server = None
            for asset in files + ((VISION,) if model == DEFAULT else ()):
                (self.root / asset.name).unlink(missing_ok=True)
        return self.info(model)

    def check(self, state):
        if state['cancel'].is_set() or self.closed.is_set():
            raise InterruptedError()

    def transfer(self, state, asset, source, target=None):
        digest = hashlib.sha256()
        count = 0
        while True:
            self.check(state)
            chunk = source.read(BLOCK)
            if not chunk:
                break
            count += len(chunk)
            if count > asset.size:
                raise ValueError('Invalid local AI download size.')
            digest.update(chunk)
            if target:
                target.write(chunk)
            state['progress'] = self.status('downloading' if target else 'verifying', asset, count, state.get('model', DEFAULT))
        return count == asset.size and digest.hexdigest() == asset.sha256

    def ensure(self, state, asset, download):
        path = self.root / asset.name
        if path.is_file() and path.stat().st_size == asset.size:
            with path.open('rb') as source:
                if self.transfer(state, asset, source):
                    return path
                checked = os.fstat(source.fileno())
            # Exclude a corrupt cache from subsequent readiness checks.
            if path.exists() and os.path.samestat(path.stat(), checked):
                path.unlink()
        if not download:
            raise ValueError('Local AI setup required.')
        if shutil.disk_usage(self.root).free < asset.size + 200_000_000:
            raise ValueError('Insufficient disk space for local AI.')
        state['progress'] = self.status('downloading', asset, 0, state.get('model', DEFAULT))
        # Use public HTTPS without machine Hugging Face credentials. Frozen
        # helpers have certifi even when the system Python trust store is absent.
        context = ssl.create_default_context()
        if getattr(sys, 'frozen', False):
            import certifi
            context.load_verify_locations(certifi.where())
        with Stage(self.root) as stage:
            tmp = Path(stage) / asset.name
            with urllib.request.urlopen(asset.url, timeout=30, context=context) as source, tmp.open('wb') as target:
                if not self.transfer(state, asset, source, target):
                    raise ValueError('Local AI download verification failed.')
            self.check(state)
            tmp.replace(path)
        return path

    def embed(self, state, texts):
        if (not self.runtime or not isinstance(texts, list) or not 1 <= len(texts) <= 8
                or any(not isinstance(t, str) or not t.strip() or len(t.encode()) > 3200 for t in texts)):
            raise ValueError('invalid_embedding')
        state['model'] = EMBED
        with self.lock:
            server = self.encoder
            if not server or not server.claim(state):
                server = self.encoder = self.launch(state, False)
            conn = http.client.HTTPConnection('127.0.0.1', server.port, timeout=120)
            try:
                conn.request('POST', '/v1/embeddings', json.dumps(dict(input=texts)),
                             {'Authorization': 'Bearer ' + server.auth, 'Content-Type': 'application/json'})
                response = conn.getresponse()
                if response.status != 200:
                    raise ValueError('embedding_failed')
                rows = sorted(json.loads(response.read(512 * 1024))['data'], key=lambda r: r['index'])
                if len(rows) != len(texts) or any(len(r['embedding']) != 1024 for r in rows):
                    raise ValueError('invalid_dimensions')
                return [r['embedding'] for r in rows]
            except (OSError, http.client.HTTPException):
                server.stop()
                self.check(state)
                raise ValueError('embedding_failed')
            finally:
                conn.close()
                server.release()

    def run(self, state, request=None, vision=False, model=DEFAULT):
        files = parts(model)
        state['model'] = model
        if model != DEFAULT and (vision or (request and request.get('pictures'))):
            raise ValueError('vision_unsupported')
        if not self.runtime:
            raise ValueError('Unsupported local AI platform.')
        if request is not None:
            if model == EMBED:
                raise ValueError('invalid_model')
            if 'chat' in request:
                chat = request['chat']
                if (not isinstance(chat, dict) or not isinstance(chat.get('messages'), list)
                        or not chat['messages'] or not isinstance(chat.get('tools', []), list)
                        or chat.get('tool_choice', 'auto') not in ('none', 'auto', 'required')
                        or len(json.dumps(chat, ensure_ascii=False)) > 100000):
                    raise ValueError('Invalid local AI request.')
            if (type(request.get('maxTokens')) is not int or not 1 <= request['maxTokens'] <= 4096
                    or any(not isinstance(request.get(k), str) or not request[k].strip()
                           for k in (('system',) if 'chat' in request else ('prompt', 'system')))
                    or not isinstance(request.get('schema', {}), dict)
                    or len(json.dumps(request.get('schema', {}))) > 20000
                    or not valid_pictures(request.get('pictures', []))):
                raise ValueError('Invalid local AI request.')
            if request.get('pictures') and not self.present(VISION):
                raise ValueError('Local AI cannot look at pictures without its extra download.')
        self.root.mkdir(mode=0o700, exist_ok=True)
        try:
            if request is None:
                remove_stale(self.root)
                self.ensure(state, self.runtime, True)
                for asset in files:
                    self.ensure(state, asset, True)
                if vision:
                    self.ensure(state, VISION, True)
                return self.info(model)
            state['limit'] = CHAT_SECONDS if 'chat' in request else REQUEST_SECONDS
            with self.lock:
                server = self.server
                # The picture part takes memory, so it is loaded with the model
                # only once a request has pictures.
                sees = bool(request.get('pictures'))
                if server and (server.model_id != model or (sees and not server.sees)):
                    server.stop()
                    self.server = server = None
                if not server or not server.claim(state):
                    server = self.server = self.launch(state, sees)
                    server.model_id = model
                try:
                    return complete(server.port, server.auth, request, state)
                except (OSError, http.client.HTTPException):
                    server.stop()
                    raise
                finally:
                    server.release()
        except InterruptedError:
            raise
        except (OSError, http.client.HTTPException) as e:
            self.check(state)
            raise ValueError('Local AI download failed.' if request is None else 'Local inference failed.') from e

    def launch(self, state, sees):
        archive = self.ensure(state, self.runtime, False)
        model, *extra = [self.ensure(state, asset, False) for asset in parts(state['model'])]
        vision = self.ensure(state, VISION, False) if sees else None
        self.check(state)
        remove_stale(self.root)
        # Extract only from the verified release, into a fresh private
        # directory. Never load libraries from a previously extracted tree.
        stage = Stage(self.root)
        try:
            if os.name == 'nt':
                with zipfile.ZipFile(archive) as z:
                    z.extractall(stage.name)
                binary = Path(stage.name) / 'llama-server.exe'
            else:
                with tarfile.open(archive) as tar:
                    tar.extractall(stage.name, filter='data')
                binary = Path(stage.name) / f'llama-{BUILD}' / 'llama-server'
            self.check(state)
            server = Server(binary, model, stage, state, self.closed, vision,
                            shard=extra[0] if state['model'] == 'qwen4-ja' else None)
        except BaseException:
            stage.cleanup()
            raise
        self.threads.append(server.watcher)
        try:
            server.listen()
        except BaseException:
            server.stop()
            self.check(state)
            raise
        return server


class Server:
    """A loopback llama.cpp process. One thread owns its whole life: it ends on
    cancellation, on a request over its time limit, when idle, or with the app."""

    def __init__(self, binary, model, stage, state, closed, vision=None, shard=None):
        self.sees = vision is not None
        self.auth = secrets.token_hex(32)
        self.port = 0
        self.stage = stage
        self.closed = closed
        self.guard = threading.Lock()
        self.state = state
        self.deadline = time.monotonic() + state.get('limit', REQUEST_SECONDS)
        # Ignore user llama.cpp server settings, including listen addresses,
        # proxies and prompt logging. Keep the ephemeral token off the argv.
        retained = ('PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
                    'LOCALAPPDATA', 'TMPDIR', 'LANG', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME')
        env = {key: os.environ[key] for key in retained if key in os.environ}
        env['LLAMA_API_KEY'] = self.auth
        embedding = state.get('model') == EMBED
        args = [str(binary), '-m', str(model), '--host', '127.0.0.1', '--port', '0',
                '--offline', '--no-ui', '--no-context-shift', '--no-repack', '-np', '1',
                '--cache-ram', '0',
                *(['--embedding', '--pooling', 'last', '-c', '4096', '-b', '4096', '-ub', '4096']
                  if embedding else ['-c', '16384', '-b', '256', '-ub', '128',
                                     '--reasoning', 'off', '-ctk', 'q8_0', '-ctv', 'q8_0', '-fa', 'on']),
                '-t', str(min(8, os.cpu_count() or 1)),
                *(['--mmproj', str(vision)] if vision else []),
                *(['--shard', str(shard)] if shard else [])]
        self.process = subprocess.Popen(args, env=env, cwd=binary.parent, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                        pass_fds=() if os.name == 'nt' else (stage.lock.fileno(),),
                                        creationflags=0x08000000 if os.name == 'nt' else 0)
        self.watcher = threading.Thread(target=self.watch, daemon=True)
        self.watcher.start()

    def watch(self):
        # Cancellation must interrupt both model loading and a blocked HTTP read.
        while self.process.poll() is None:
            with self.guard:
                cancelled = self.state is not None and self.state['cancel'].is_set()
                if cancelled or self.closed.is_set() or time.monotonic() > self.deadline:
                    self.process.kill()
            time.sleep(.1)
        self.process.wait()
        self.stage.cleanup()

    def listen(self):
        for line in self.process.stderr:
            match = re.search(rb'listening on http://127\.0\.0\.1:(\d+)', line)
            if match:
                self.port = int(match[1])
                # Drain diagnostics without retaining any user material.
                threading.Thread(target=discard, args=(self.process.stderr,), daemon=True).start()
                return
        self.process.stderr.close()
        raise ValueError('Local model could not start.')

    def claim(self, state):
        """Reuse a loaded model, unless it is gone or about to be."""
        with self.guard:
            if self.process.poll() is not None or time.monotonic() > self.deadline:
                return False
            self.state = state
            self.deadline = time.monotonic() + state.get('limit', REQUEST_SECONDS)
            return True

    def release(self):
        with self.guard:
            # A request stopped at its very end must not cost the next one.
            if self.state is not None and not self.state['cancel'].is_set():
                self.state = None
            self.deadline = time.monotonic() + IDLE_SECONDS

    def stop(self):
        with self.guard:
            if self.process.poll() is None:
                self.process.kill()
        self.watcher.join()


def valid_pictures(pictures):
    return (isinstance(pictures, list) and len(pictures) <= 24
            and all(isinstance(p, dict) and set(p) == {'at', 'type', 'data'}
                    and isinstance(p['at'], str) and 0 < len(p['at']) <= 80
                    and p['type'] in ('image/png', 'image/jpeg')
                    and isinstance(p['data'], str) and re.fullmatch(r'[A-Za-z0-9+/]+={0,2}', p['data'])
                    for p in pictures))


def question(request):
    """The request text, then each picture after a line that says where it belongs."""
    if not request.get('pictures'):
        return request['prompt']
    parts = [dict(type='text', text=request['prompt'])]
    for p in request['pictures']:
        parts += [dict(type='text', text='Picture: ' + p['at']),
                  dict(type='image_url', image_url=dict(url=f"data:{p['type']};base64,{p['data']}"))]
    return parts


def discard(stream):
    with stream:
        for _ in stream:
            pass


def stream_chat(response, state):
    # Immutable snapshots let status polling skip frames without losing tokens.
    text = thinking = ''
    calls = {}
    size = 0
    for raw in response:
        size += len(raw)
        if size > 4 * 1024 * 1024:
            raise ValueError('Local response too large.')
        if not raw.startswith(b'data:'):
            continue
        data = raw[5:].strip()
        if data == b'[DONE]':
            break
        frame = json.loads(data)
        if 'error' in frame:
            raise ValueError('Local inference failed.')
        if not frame.get('choices'):
            continue
        choice = frame['choices'][0]
        delta = choice.get('delta') or {}
        text += delta.get('content') or ''
        thinking += delta.get('reasoning_content') or ''
        for item in delta.get('tool_calls', []):
            index = item.get('index', 0)
            if not 0 <= index < 8:
                raise ValueError('Invalid tool call.')
            call = calls.setdefault(index, dict(id='', type='function', function=dict(name='', arguments='')))
            call['id'] += item.get('id') or ''
            for key in ('name', 'arguments'):
                call['function'][key] += item.get('function', {}).get(key) or ''
        if len(text) + len(thinking) > 80000:
            raise ValueError('Local response too large.')
        state['partial'] = dict(content=text, reasoning_content=thinking)
        reason = choice.get('finish_reason')
        if reason in ('stop', 'tool_calls') and (text.strip() or calls):
            return dict(message=dict(**state['partial'], tool_calls=list(calls.values())), finish_reason=reason)
        if reason:
            break
    raise ValueError('Incomplete local answer.')


def complete(port, auth, request, state=None):
    # Direct loopback only. Do not use environment proxies or follow redirects.
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=600)
    try:
        chat = request.get('chat')
        messages = chat['messages'] if chat else [dict(role='user', content=question(request))]
        body = dict(messages=[dict(role='system', content=request['system']), *messages],
                    max_tokens=request['maxTokens'], temperature=0, stream=bool(chat))
        # Per-request overrides on the pinned server. The process default
        # remains off for quizzes, cards and summaries.
        if chat and chat.get('think') is True:
            body.update(chat_template_kwargs=dict(enable_thinking=True),
                        reasoning_budget_tokens=512, reasoning_format='deepseek',
                        max_tokens=request['maxTokens'] + 512)
        if chat and chat.get('tools'):
            body['tools'] = chat['tools']
            if chat.get('tool_choice'):
                body['tool_choice'] = chat['tool_choice']
        # A JSON schema constrains decoding with llama.cpp's grammar, so small
        # models cannot emit fields outside the answer format (measured: the
        # bundled model copied option text into the word-answer field).
        if request.get('schema'):
            body['response_format'] = dict(type='json_schema',
                                           json_schema=dict(name='answer', schema=request['schema']))
        while True:
            conn.request('POST', '/v1/chat/completions', json.dumps(body),
                         {'Authorization': 'Bearer ' + auth, 'Content-Type': 'application/json'})
            response = conn.getresponse()
            if not chat or response.status not in (400, 422):
                break
            error = response.read(4096).lower()
            if 'reasoning_budget_tokens' in body and (b'think' in error or b'reason' in error
                                                      or b'template' in error or not error):
                for option in ('chat_template_kwargs', 'reasoning_budget_tokens', 'reasoning_format'):
                    body.pop(option)
                body['max_tokens'] = request['maxTokens']
            elif b'tool' in error and 'tools' in body:
                del body['tools']
                body.pop('tool_choice', None)
            elif b'stream' in error and body['stream']:
                body['stream'] = False
            else:
                break
            conn.close()
        if response.status in (400, 413):
            raise ValueError('Local model context exceeded.')
        if response.status != 200:
            raise ValueError('Local inference failed.')
        if body['stream'] and 'application/json' not in (response.getheader('Content-Type') or ''):
            return stream_chat(response, state)
        choice = json.loads(response.read(512 * 1024))['choices'][0]
        if chat:
            if choice.get('finish_reason') not in ('stop', 'tool_calls'):
                raise ValueError('Incomplete local answer.')
            return choice
        text = choice['message']['content']
        if choice['finish_reason'] != 'stop' or not isinstance(text, str) or not text.strip():
            raise ValueError('Incomplete local answer.')
        return text.strip()
    finally:
        conn.close()

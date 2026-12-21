"""One pinned text model and a private, per-request llama.cpp process."""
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


class LocalAI:
    def __init__(self, host):
        self.root = host.root / 'local-ai'
        self.closed = host.cancelled
        self.runtime = RUNTIMES.get((platform.system(), platform.machine().lower()))

    def status(self, state, asset, count):
        return dict(state=state, model=MODEL.name[:-5], bytes=count, total=asset.size,
                    asset='model' if asset == MODEL else 'runtime')

    def info(self):
        if not self.runtime:
            return self.status('unsupported', MODEL, 0)
        for asset in (self.runtime, MODEL):
            path = self.root / asset.name
            if not path.is_file() or path.stat().st_size != asset.size:
                return self.status('missing', asset, 0)
        return self.status('ready', MODEL, MODEL.size)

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
            state['progress'] = self.status('downloading' if target else 'verifying', asset, count)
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
        state['progress'] = self.status('downloading', asset, 0)
        # Use public HTTPS without machine Hugging Face credentials. Frozen
        # helpers have certifi even when the system Python trust store is absent.
        context = ssl.create_default_context()
        if getattr(sys, 'frozen', False):
            import certifi
            context.load_verify_locations(certifi.where())
        with tempfile.TemporaryDirectory(dir=self.root) as stage:
            tmp = Path(stage) / asset.name
            with urllib.request.urlopen(asset.url, timeout=30, context=context) as source, tmp.open('wb') as target:
                if not self.transfer(state, asset, source, target):
                    raise ValueError('Local AI download verification failed.')
            self.check(state)
            tmp.replace(path)
        return path

    def run(self, state, request=None):
        if not self.runtime:
            raise ValueError('Unsupported local AI platform.')
        if request is not None:
            if (type(request.get('maxTokens')) is not int or not 1 <= request['maxTokens'] <= 4096
                    or any(not isinstance(request.get(k), str) or not request[k].strip()
                           for k in ('prompt', 'system'))
                    or not isinstance(request.get('schema', {}), dict)
                    or len(json.dumps(request.get('schema', {}))) > 20000):
                raise ValueError('Invalid local AI request.')
        self.root.mkdir(mode=0o700, exist_ok=True)
        try:
            archive = self.ensure(state, self.runtime, request is None)
            model = self.ensure(state, MODEL, request is None)
            if request is None:
                return self.info()
            self.check(state)
            # Extract only from the verified release, into a fresh private
            # directory. Never load libraries from a previously extracted tree.
            with tempfile.TemporaryDirectory(dir=self.root) as stage:
                if os.name == 'nt':
                    with zipfile.ZipFile(archive) as z:
                        z.extractall(stage)
                    binary = Path(stage) / 'llama-server.exe'
                else:
                    with tarfile.open(archive) as tar:
                        tar.extractall(stage, filter='data')
                    binary = Path(stage) / f'llama-{BUILD}' / 'llama-server'
                return self.generate(state, request, binary, model)
        except InterruptedError:
            raise
        except (OSError, http.client.HTTPException) as e:
            self.check(state)
            raise ValueError('Local AI download failed.' if request is None else 'Local inference failed.') from e

    def generate(self, state, request, binary, model):
        self.check(state)
        auth = secrets.token_hex(32)
        # Ignore user llama.cpp server settings, including listen addresses,
        # proxies and prompt logging. Keep the ephemeral token off the argv.
        retained = ('PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
                    'LOCALAPPDATA', 'TMPDIR', 'LANG', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME')
        env = {key: os.environ[key] for key in retained if key in os.environ}
        env['LLAMA_API_KEY'] = auth
        args = [str(binary), '-m', str(model), '--host', '127.0.0.1', '--port', '0',
                '--offline', '--no-ui', '--no-context-shift', '--no-repack', '-np', '1',
                '--cache-ram', '0', '-c', '16384', '-b', '256', '-ub', '128',
                '--reasoning', 'off', '-ctk', 'q8_0', '-ctv', 'q8_0', '-fa', 'on',
                '-t', str(min(8, os.cpu_count() or 1))]
        with subprocess.Popen(args, env=env, cwd=binary.parent, stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                              creationflags=0x08000000 if os.name == 'nt' else 0) as server:
            # Cancellation must interrupt both model loading and a blocked HTTP read.
            def watch():
                deadline = time.monotonic() + 600
                while server.poll() is None:
                    if state['cancel'].wait(.1) or self.closed.is_set() or time.monotonic() > deadline:
                        server.kill()
                        break
            watcher = threading.Thread(target=watch, daemon=True)
            watcher.start()
            drain = None
            try:
                for line in server.stderr:
                    match = re.search(rb'listening on http://127\.0\.0\.1:(\d+)', line)
                    if match:
                        # Drain diagnostics without retaining any user material.
                        drain = threading.Thread(target=discard, args=(server.stderr,), daemon=True)
                        drain.start()
                        return complete(int(match[1]), auth, request)
                self.check(state)
                raise ValueError('Local model could not start.')
            finally:
                if server.poll() is None:
                    server.kill()
                server.wait()
                watcher.join()
                if drain:
                    drain.join()


def discard(stream):
    for _ in stream:
        pass


def complete(port, auth, request):
    # Direct loopback only. Do not use environment proxies or follow redirects.
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=600)
    try:
        body = dict(messages=[dict(role='system', content=request['system']),
                              dict(role='user', content=request['prompt'])],
                    max_tokens=request['maxTokens'], temperature=0, stream=False)
        # A JSON schema constrains decoding with llama.cpp's grammar, so small
        # models cannot emit fields outside the answer format (measured: the
        # bundled model copied option text into the word-answer field).
        if request.get('schema'):
            body['response_format'] = dict(type='json_schema',
                                           json_schema=dict(name='answer', schema=request['schema']))
        conn.request('POST', '/v1/chat/completions', json.dumps(body),
                     {'Authorization': 'Bearer ' + auth, 'Content-Type': 'application/json'})
        response = conn.getresponse()
        if response.status in (400, 413):
            raise ValueError('Local model context exceeded.')
        if response.status != 200:
            raise ValueError('Local inference failed.')
        choice = json.loads(response.read(512 * 1024))['choices'][0]
        text = choice['message']['content']
        if choice['finish_reason'] != 'stop' or not isinstance(text, str) or not text.strip():
            raise ValueError('Incomplete local answer.')
        return text.strip()
    finally:
        conn.close()

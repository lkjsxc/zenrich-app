"""Run the desktop collector against a verified DMG's helper on a disposable Mac."""
from pathlib import Path
import hashlib
import json
import os
import platform
import shutil
import struct
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
DEBUG = ROOT / 'src-tauri/target/debug'


def offline_recheck(helper, env):
    """A missing tokenizer config must fail, while a complete cache works offline."""
    config = Path(env['ZENRICH_DATA_DIR']) / 'qwen3-asr/tokenizer/tokenizer_config.json'
    saved = config.read_bytes()
    with subprocess.Popen([helper], env=dict(env, HF_HUB_OFFLINE='1'), stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        def call(method, **params):
            request = json.dumps(dict(id='test', method=method, params=params)).encode()
            process.stdin.write(struct.pack('<I', len(request)) + request)
            process.stdin.flush()
            length, = struct.unpack('<I', process.stdout.read(4))
            assert length < 1024 * 1024
            return json.loads(process.stdout.read(length))['result']

        def prepare():
            call('prepare')
            for _ in range(300):
                reply = call('status', job='prepare')
                if reply['state'] != 'running':
                    return reply
                time.sleep(.2)
            raise TimeoutError('helper timeout')

        try:
            config.unlink()
            assert prepare()['state'] == 'error'
            config.write_bytes(saved)
            assert prepare()['result']['ready'] is True
        finally:
            process.stdin.close()
            process.wait(timeout=10)


def exercise(app, work):
    contents = app / 'Contents'
    subprocess.run(['codesign', '--verify', '--strict', '--deep', app], check=True)
    # Give the debug collector the original, read-only Resources tree.
    helper = contents / 'Resources/local-helper'
    fixture = work / 'fixture/Contents/MacOS/zenrich'
    fixture.parent.mkdir(parents=True)
    shutil.copy2(DEBUG / 'zenrich', fixture)
    (fixture.parent.parent / 'Resources').symlink_to(contents / 'Resources', target_is_directory=True)
    speech = work / 'speech.wav'
    subprocess.run(['say', '-o', speech, '--data-format=LEI16@16000',
                    'Hello, this is a test of lecture transcription. Today we study mathematics.'],
                   check=True, timeout=45)
    home = work / 'home'
    home.mkdir()
    env = dict(HOME=str(home), PATH='/usr/bin:/bin:/usr/sbin:/sbin',
               TMPDIR=str(work) + '/', ZENRICH_DATA_DIR=str(work / 'data'))
    # Launch the actual release binary separately from the instrumented fixture.
    with subprocess.Popen([contents / 'MacOS/zenrich'], env=env,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            time.sleep(8)
            assert process.poll() is None
        finally:
            process.terminate()
            process.wait(timeout=15)
    print('Release launch passed', flush=True)
    assert not (work / 'data/qwen3-asr').exists()
    run = subprocess.run([fixture], env=dict(env, ZENRICH_FIXTURE_LOCAL_SPEECH=str(speech)),
                         timeout=1800, capture_output=True, text=True, errors='replace')
    for mark in ('first speech setup passed', 'cached speech setup passed and courses rejected', 'matched 3 of 4 words without Study',
                 'matched 4 of 4 words without Study', 'speech setup failed', 'fixture wait timeout',
                 'local transcription failed', 'synthetic speech mismatch', 'unexpected university view'):
        if mark in run.stdout:
            print('Fixture ' + mark, flush=True)
    model = work / 'data/qwen3-asr'
    required = ('conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
                'tokenizer/vocab.json', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json')
    print('Verified file presence', sum((model / name).is_file() for name in required), 'of 6', flush=True)
    assert run.returncode == 0 and 'FIXTURE PASS' in run.stdout
    offline_recheck(helper / 'zenrich-host', env)
    print('Offline cache verification passed', flush=True)


if __name__ == '__main__':
    if os.environ.get('GITHUB_ACTIONS') != 'true' or platform.system() != 'Darwin' or platform.machine() != 'arm64':
        raise SystemExit('Requires a disposable Apple Silicon runner')
    image, = (ROOT / '.cache/package').glob('*.dmg')
    assert hashlib.sha256(image.read_bytes()).hexdigest() == os.environ['IMAGE_SHA256']
    with tempfile.TemporaryDirectory(prefix='speech-check-') as directory:
        work = Path(directory)
        mount = work / 'mount'
        mount.mkdir()
        subprocess.run(['hdiutil', 'attach', '-nobrowse', '-readonly', '-mountpoint', mount, image],
                       check=True, capture_output=True)
        try:
            exercise(mount / 'Zenrich.app', work)
        finally:
            subprocess.run(['hdiutil', 'detach', mount], check=True, capture_output=True)

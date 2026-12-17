"""Smoke-test the frozen helper and converter without models or network requests."""
from pathlib import Path
import json
import os
import struct
import subprocess
import tempfile
import wave

root = Path(__file__).resolve().parents[1]
bundle = root / '.cache' / 'native-dist' / 'zenrich-host'
if (bundle / 'NOTICE').read_bytes() != (root / 'NOTICE').read_bytes():
    raise SystemExit('The local helper NOTICE does not match the source')
suffix = '.exe' if os.name == 'nt' else ''
with tempfile.TemporaryDirectory(prefix='zenrich-native-check-') as directory:
    work = Path(directory)
    request = json.dumps({'id': 'smoke', 'method': 'hello', 'params': {}}).encode()
    result = subprocess.run(
        [str(bundle / ('zenrich-host' + suffix))],
        input=struct.pack('<I', len(request)) + request,
        capture_output=True, timeout=45, check=True,
        env=dict(os.environ, ZENRICH_DATA_DIR=str(work / 'data')),
    )
    size = struct.unpack('<I', result.stdout[:4])[0]
    assert len(result.stdout) == 4 + size, 'Native protocol contains unexpected output'
    reply = json.loads(result.stdout[4:])
    assert reply['id'] == 'smoke' and 'error' not in reply
    assert reply['result']['protocol'] == 1 and reply['result']['converter'] is True
    source, target = work / 'input.wav', work / 'output.wav'
    with wave.open(str(source), 'wb') as output:
        output.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        output.writeframes(b'\x00\x00' * 8000)
    converter = bundle / '_internal' / 'bin' / ('ffmpeg' + suffix)
    subprocess.run(
        [str(converter), '-nostdin', '-v', 'error', '-i', str(source),
         '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', str(target)],
        capture_output=True, timeout=30, check=True,
    )
    with wave.open(str(target), 'rb') as output:
        assert output.getnchannels() == 1 and output.getsampwidth() == 2
        assert output.getframerate() == 16000 and output.getnframes() == 16000
print('Frozen native handshake and bundled audio conversion passed (no network).')

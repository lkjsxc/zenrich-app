"""Optional loopback-only Qwen3-ASR adapter. No university credentials or APIs."""
import argparse
import hmac
import io
import json
import os
from pathlib import Path
import secrets
import threading
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = 'csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25'
REVISION = '68818b2313fe77bd06f6a7c5068ff3ef59d02b8a'
MODEL_ID = 'qwen3-asr-0.6b'
MAX_BYTES = 50 * 1024 * 1024


def parse_upload(content_type, data):
    if not content_type.lower().startswith('multipart/form-data;'):
        raise ValueError('Use multipart/form-data with file and model fields.')
    message = BytesParser(policy=policy.default).parsebytes(
        ('Content-Type: ' + content_type + '\r\nMIME-Version: 1.0\r\n\r\n').encode() + data)
    fields = {}
    for part in message.iter_parts():
        name = part.get_param('name', header='content-disposition')
        if name in fields:
            raise ValueError('Duplicate form field.')
        fields[name] = part.get_payload(decode=True)
    if fields.get('model', b'').decode() != MODEL_ID or not fields.get('file'):
        raise ValueError('Select qwen3-asr-0.6b and an audio file.')
    return fields['file']


SEARCH = 10  # Seconds at the end of a piece in which to look for a pause.


def pause_end(energy):
    """How many frames of 20 ms to keep, given the energy of each: up to the
    middle of the longest pause. The model ends every piece with a full stop,
    so a short breath inside a sentence is a poor place to cut."""
    low, mean = min(energy), sum(energy) / len(energy)
    limit = min(max(4 * low, mean / 1000), mean / 30)
    longest, middle, start = 0, 0, None
    for i, value in enumerate([*energy, float('inf')]):
        if value <= limit:
            start = i if start is None else start
        elif start is not None:
            if i - start > longest:
                longest, middle = i - start, (start + i + 1) // 2
            start = None
    # Without a clear pause, the quietest moment still spares most words.
    return middle or energy.index(low) + 1


class SpeechEngine:
    def __init__(self, directory, threads):
        import sherpa_onnx
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(directory / 'conv_frontend.onnx'),
            encoder=str(directory / 'encoder.int8.onnx'),
            decoder=str(directory / 'decoder.int8.onnx'),
            tokenizer=str(directory / 'tokenizer'),
            num_threads=threads, provider='cpu', feature_dim=128,
            max_total_len=1024, max_new_tokens=512,
        )

    def transcribe(self, raw, cancel=lambda: False):
        import numpy as np
        import wave
        segments = []
        with wave.open(io.BytesIO(raw), 'rb') as audio:
            rate = audio.getframerate()
            channels = audio.getnchannels()
            frames_total = audio.getnframes()
            if audio.getsampwidth() != 2: raise ValueError("Use 16-bit PCM WAV audio.")
            if not rate or frames_total / rate > 7200 or channels > 8:
                raise ValueError('Use audio under two hours with at most eight channels.')
            # Bounded decoding; split in a pause, not inside a word or sentence.
            while audio.tell() < frames_total:
                if cancel(): raise InterruptedError('Transcription stopped.')
                start = audio.tell()
                samples = np.frombuffer(audio.readframes(rate * 25), dtype='<i2').astype(np.float32).reshape(-1, channels).mean(axis=1) / 32768.0
                if len(samples) == 0:
                    break
                if len(samples) == rate * 25 and audio.tell() < frames_total:
                    hop = max(1, rate // 50)
                    tail = samples[rate * (25 - SEARCH):]
                    frames = len(tail) // hop
                    energy = np.mean(tail[:frames * hop].reshape(frames, hop) ** 2, axis=1).tolist()
                    end = rate * (25 - SEARCH) + pause_end(energy) * hop
                    samples = samples[:end]
                    audio.setpos(start + end)
                stream = self.recognizer.create_stream()
                stream.accept_waveform(rate, samples)
                self.recognizer.decode_stream(stream)
                if stream.result.text.strip():
                    segments.append({'start': start / rate, 'end': audio.tell() / rate,
                                     'text': stream.result.text.strip()})
        return {'text': '\n'.join(s['text'] for s in segments), 'segments': segments}


def make_handler(engine, token, origins):
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Audio, transcripts, keys, and request paths are never logged.

        def allowed(self):
            host = self.headers.get('Host', '').split(':')[0]
            return host in ('127.0.0.1', 'localhost') and (
                not self.headers.get('Origin') or self.headers['Origin'] in origins)

        def reply(self, status, value):
            body = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            if self.headers.get('Origin') in origins:
                self.send_header('Access-Control-Allow-Origin', self.headers['Origin'])
                self.send_header('Vary', 'Origin')
                self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
                self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.reply(200 if self.allowed() else 403, {})

        def authorized(self):
            if not self.allowed():
                self.reply(403, {'error': 'Origin or host is not allowed.'})
                return False
            if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + token):
                self.reply(401, {'error': 'Enter the local speech token as the speech API key.'})
                return False
            return True

        def do_GET(self):
            if self.authorized():
                self.reply(200, {'data': [{'id': MODEL_ID}], 'local': True})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != '/v1/audio/transcriptions':
                return self.reply(404, {'error': 'Unknown endpoint.'})
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                length = 0
            if not 0 < length <= MAX_BYTES + 65536:
                return self.reply(413, {'error': 'Upload must be between 1 byte and 50 MB.'})
            if not lock.acquire(blocking=False):
                return self.reply(429, {'error': 'Another transcription is running.'})
            try:
                self.connection.settimeout(60)
                data = self.rfile.read(length)
                if len(data) != length:
                    raise ValueError('Incomplete upload.')
                raw = parse_upload(self.headers.get('Content-Type', ''), data)
                result = engine.transcribe(raw)
                self.reply(200, result)
            except (ValueError, UnicodeError):
                self.reply(400, {'error': 'Invalid form or unsupported audio. Try WAV, FLAC, or OGG.'})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                self.reply(422, {'error': 'Audio could not be transcribed. Try a shorter WAV file.'})
            finally:
                lock.release()

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--download', action='store_true', help='Download pinned model files (~940 MB), then exit.')
    parser.add_argument('--model-dir', type=Path, default=Path.home() / '.zenrich' / 'qwen3-asr')
    parser.add_argument('--token-file', type=Path, default=Path.home() / '.zenrich' / 'speech-token')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--allow-origin', action='append', default=[])
    args = parser.parse_args()
    if args.download:
        from huggingface_hub import snapshot_download
        snapshot_download(MODEL, revision=REVISION, local_dir=args.model_dir,
                          allow_patterns=['*.onnx', 'tokenizer/*', 'README.md'])
        print('Pinned Qwen3-ASR model is ready. No audio was uploaded.')
        return
    if not (args.model_dir / 'decoder.int8.onnx').is_file():
        parser.error('Model is missing. Run with --download first.')
    args.token_file.parent.mkdir(parents=True, exist_ok=True)
    if not args.token_file.exists():
        descriptor = os.open(args.token_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w') as output:
            output.write(secrets.token_urlsafe(32))
    token = args.token_file.read_text().strip()
    if len(token) < 24:
        parser.error('Token must be at least 24 characters.')
    origins = set(args.allow_origin) | {'http://127.0.0.1:4173', 'http://localhost:4173',
                                      'tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'}
    engine = SpeechEngine(args.model_dir, max(1, min(args.threads, 8)))
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(engine, token, origins))
    print('Local speech ready at http://127.0.0.1:%d/v1' % args.port, flush=True)
    print('Model: %s. Paste the contents of %s into the speech API key field.' % (MODEL_ID, args.token_file), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()


if __name__ == '__main__':
    main()

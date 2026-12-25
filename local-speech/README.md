# Local processing in Zenrich 0.6

The Linux, macOS and Windows desktop packages bundle the same local helper. **Start collection** launches it directly over framed standard input and output. The Edge extension uses Native Messaging to reach it on macOS and Windows after one-time registration in the desktop app. Neither route needs the optional HTTP service or a speech key.

The helper receives file bytes from the browser and stores them in `~/.zenrich/archives`. It never receives university cookies, delivery URLs or provider keys. The first transcription prepares Qwen3-ASR. The helper prepares NDLOCR-Lite only when an image needs recognition. Stop and browser disconnect cancel work. Completed source files and text checkpoints survive. Reopening is idle until Start or Resume. Manual collection and Study execution cannot run on the same course simultaneously. Study can own a targeted collection while it runs.

The sections below describe the retained **advanced HTTP service** for developers or other clients. They are not required for normal Edge collection.

# Optional local speech recognition

This helper makes Qwen3-ASR 0.6B available to Zenrich without a cloud service. It is optional: planning, notes, review, and full-text library search do not need it. It runs only on `127.0.0.1`, requires a token, accepts explicitly allowed browser origins, and processes one recording at a time. It never accesses university websites.

Requires Python 3.9+ and about 1 GB for the model, plus working memory. Python 3.11+ is recommended. The tested implementation uses sherpa-onnx 2.0.0, CPU inference, and the pinned ONNX conversion `68818b2313fe77bd06f6a7c5068ff3ef59d02b8a`.

From the repository folder on macOS/Linux:

```sh
python3 -m venv .venv
.venv/bin/pip install -r local-speech/requirements.txt
.venv/bin/python local-speech/server.py --download
.venv/bin/python local-speech/server.py
```

On Windows:

```powershell
py -m venv .venv
.venv\Scripts\pip install -r local-speech\requirements.txt
.venv\Scripts\python local-speech\server.py --download
.venv\Scripts\python local-speech\server.py
```

The explicit download step fetches about 940 MB from Hugging Face. Normal startup uses the existing files without downloading. Default model folder: `~/.zenrich/qwen3-asr`. Default token file: `~/.zenrich/speech-token`. A new random token is created on first startup, with owner-only file permissions on platforms that support them. Keep it private.

In **Learning tools → Transcripts → Speech connection**, choose:

- Base URL: `http://127.0.0.1:8765/v1`
- Model ID: `qwen3-asr-0.6b`
- Speech API key: the contents of the token file

Choose **Save speech connection** once. The local token is saved separately from Study/chat keys and excluded from backups. Select your recording, then choose **Transcribe audio**. Audio goes only to this local process, and results are saved into Library.

The workspace accepts audio formats its browser can decode, including WAV, MP3 and M4A where supported. It converts them to 16 kHz mono WAV and sends sections of up to two minutes, each ending in a pause, sequentially, with a ten-minute timeout per request. Recordings are limited to one hour and 50 MB. Completed sections survive cancellation or reload; choose **Continue transcription** to resume. Saving/restoring a key never sends audio. On devices with little memory, split long recordings before importing.

Within each request, the helper divides speech in pauses into 15–25-second windows. Names, difficult speech and boundaries may need correction. The transcript's time headings identify request windows of up to two minutes, not word alignment. Cancellation stops the client request; a CPU job already running may finish before the helper accepts another request. Direct HTTP helper clients must supply 16-bit PCM WAV, with separate limits of 50 MB and two hours per request. The frozen native helper converts supported source media to this format first.

The localhost web workspace and Tauri desktop origins are allowed by default. For an extension or your own static host, add its exact origin:

```sh
.venv/bin/python local-speech/server.py --allow-origin chrome-extension://YOUR_EXTENSION_ID
```

Do not expose this helper publicly or disable browser protections. Mobile browsers on a different device cannot reach your computer through `127.0.0.1`. Use a compatible speech provider or import a transcript on those devices.

Tests: `python3 -m unittest discover -s local-speech -p 'test_*.py'`. Tests exercise the HTTP boundary without downloading or running a model. The separate real-model verification used the upstream `ja1.wav` sample; it is not redistributed with Zenrich.

Sources: [Qwen3-ASR model](https://huggingface.co/Qwen/Qwen3-ASR-0.6B), [sherpa-onnx model documentation](https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/pretrained.html), [ONNX conversion](https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25). Qwen3-ASR and sherpa-onnx are Apache-2.0; the conversion repository links its upstream provenance but does not include a separate license file. Zenrich downloads it on the user's explicit request and does not redistribute the weights. Review upstream terms before redistributing model files. Python dependencies carry their own license notices, included in the full desktop package.

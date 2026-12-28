import base64
import hashlib
import io
import tempfile
import threading
import unittest
import wave
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch
from native_host import Host

class NativeBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.host=Host(Path(self.temp.name))
    def tearDown(self): self.temp.cleanup()
    def save_model(self, *args, **kwargs):
        from server import REVISION
        root = self.host.root / 'qwen3-asr'
        for name in ('conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
                     'tokenizer/vocab.json', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json'):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'synthetic')
            meta = root / '.cache/huggingface/download' / (name + '.metadata')
            meta.parent.mkdir(parents=True, exist_ok=True)
            meta.write_text(f'{REVISION}\n{hashlib.sha256(path.read_bytes()).hexdigest()}\n')

    def test_speech_preparation_does_not_wait_for_document_models(self):
        hub = Mock()
        hub.snapshot_download.side_effect = self.save_model
        state = {'cancel': threading.Event()}
        with patch.dict('sys.modules', {'huggingface_hub': hub}), \
             patch.object(self.host, 'ffmpeg', return_value='ffmpeg'), \
             patch.object(self.host, 'prepare_ocr') as prepare_ocr, \
             patch('native_host.shutil.disk_usage') as disk:
            disk.return_value.free = 2_000_000_000
            self.assertEqual(self.host.prepare(state), {'ready': True})
            prepare_ocr.assert_not_called()
            hub.snapshot_download.assert_called_once()
            self.assertIs(hub.snapshot_download.call_args.kwargs['token'], False)

            # A missing OCR model still gets its own setup attempt and fallback.
            self.assertEqual(self.host.ocr('job', {'file': 'page.png'}, state), {'fallback': True})
            prepare_ocr.assert_called_once_with(state)

    def test_missing_asr_tokens_require_a_verified_repair(self):
        self.save_model()
        config = self.host.root / 'qwen3-asr/tokenizer/tokenizer_config.json'
        config.unlink()
        hub = Mock()
        state = {'cancel': threading.Event()}
        with patch.dict('sys.modules', {'huggingface_hub': hub}), \
             patch.object(self.host, 'ffmpeg', return_value='ffmpeg'), \
             patch('native_host.shutil.disk_usage') as disk:
            disk.return_value.free = 2_000_000_000
            # The hub may return a partially cached snapshot while offline.
            with self.assertRaisesRegex(ValueError, 'Qwen3-ASR'):
                self.host.prepare(state)
            hub.snapshot_download.assert_called_once()
            hub.snapshot_download.side_effect = self.save_model
            self.assertEqual(self.host.prepare(state), {'ready': True})
            disk.return_value.free = 0
            self.assertEqual(self.host.prepare(state), {'ready': True})
            self.assertEqual(hub.snapshot_download.call_count, 2)

    def test_unavailable_ocr_update_does_not_run_an_old_script(self):
        script = self.host.root / 'ndlocr-lite' / 'src' / 'ocr.py'
        script.parent.mkdir(parents=True)
        script.touch()
        with patch('native_host.urllib.request.urlopen', side_effect=OSError), \
             patch.object(self.host, 'spawn') as spawn:
            result = self.host.ocr('job', {'file': 'page.png'}, {'cancel': threading.Event()})
            self.assertEqual(result, {'fallback': True})
            spawn.assert_not_called()

    def test_only_archive_paths_are_accepted(self):
        for job,file in [('../outside','file.bin'),('job','../file.bin'),('job','/etc/passwd')]:
            with self.assertRaises(ValueError): self.host.call('begin-file',{'job':job,'file':file})
        with self.assertRaises(ValueError): self.host.call('fetch',{'url':'https://api.nnn.ed.nico'})
    def test_committed_files_survive_restart_and_incomplete_uploads_are_excluded(self):
        params={'job':'job','file':'segment-1.bin'}
        self.host.call('begin-file',params)
        self.host.call('append-file',{**params,'offset':0,'data':base64.b64encode(b'part one').decode()})
        with self.assertRaises(ValueError): self.host.call('append-file',{**params,'offset':0,'data':'eA=='})
        self.assertNotIn('segment-1.bin',self.host.call('files',{'job':'job'})['files'])
        result=self.host.call('commit-file',params)
        self.assertEqual(result['bytes'],8)
        restored=Host(Path(self.temp.name))
        self.assertIn('segment-1.bin',restored.call('files',{'job':'job'})['files'])
    def test_low_disk_prevents_writing(self):
        with patch('native_host.shutil.disk_usage') as usage:
            usage.return_value.free=1
            with self.assertRaisesRegex(ValueError,'disk space'): self.host.call('begin-file',{'job':'job','file':'file.bin'})
    def test_transcript_pagination_is_lossless(self):
        text=('文字😀\n'*30000)
        self.host.file('job','transcript.md').write_text(text,encoding='utf-8')
        restored='';offset=0
        while True:
            result=self.host.call('read-text',{'job':'job','file':'transcript.md','offset':offset})
            restored+=result['text'];offset=result['next']
            if result['done']:break
        self.assertEqual(restored,text)


class RecognitionResumeTests(unittest.TestCase):
    def test_completed_audio_resumes_without_original_video_or_duplicate_segments(self):
        import json, threading
        import native_host
        with tempfile.TemporaryDirectory() as root:
            host=Host(Path(root)); folder=host.directory('resume')
            with wave.open(str(folder/'audio.wav'),'wb') as out:
                out.setnchannels(1);out.setsampwidth(2);out.setframerate(16000);out.writeframes(b'\0\0'*16000)
            (folder/'transcript.json').write_text(json.dumps({'seconds':1,'segments':[{'start':0,'end':1,'text':'Saved speech'}]}))
            with patch.object(native_host,'ENGINE') as engine:
                result=host.transcribe('resume',{'files':[]}, {'cancel':threading.Event()})
                engine.transcribe.assert_not_called()
            self.assertEqual((folder/result['file']).read_text().count('Saved speech'),1)

    def test_a_sentence_across_two_minutes_stays_in_one_section(self):
        import native_host
        sections = []
        class Engine:
            def transcribe(self, raw, cancel):
                with wave.open(io.BytesIO(raw), 'rb') as part:
                    sections.append(part.readframes(part.getnframes()))
                return {'segments': [{'start': 0, 'end': 1, 'text': 'x'}]}
        # Speech throughout, except for a pause at 113.0-113.8 seconds and a
        # breath at 118.8-119.0 seconds.
        voice = b'\xe8\x03' * 16000
        audio = voice * 113 + bytes(25600) + voice * 5 + bytes(6400) + voice * 4
        with tempfile.TemporaryDirectory() as root:
            host = Host(Path(root)); folder = host.directory('words')
            with wave.open(str(folder/'audio.wav'), 'wb') as out:
                out.setnchannels(1); out.setsampwidth(2); out.setframerate(16000); out.writeframes(audio)
            with patch.object(native_host, 'ENGINE', Engine()):
                host.transcribe('words', {'files': []}, {'cancel': threading.Event()})
            text = (folder/'transcript.md').read_text(encoding='utf-8')
        self.assertEqual(b''.join(sections), audio)
        self.assertEqual(len(sections), 2)
        self.assertAlmostEqual(len(sections[0]) / 32000, 113.4, places=1)
        self.assertIn('[01:53–01:54]', text)

    def test_stop_retains_last_recognition_checkpoint(self):
        import json, threading
        import native_host
        with tempfile.TemporaryDirectory() as root:
            host=Host(Path(root)); folder=host.directory('stop')
            with wave.open(str(folder/'audio.wav'),'wb') as out:
                out.setnchannels(1);out.setsampwidth(2);out.setframerate(16000);out.writeframes(b'\0\0'*16000*121)
            class Engine:
                def transcribe(self,raw,cancel):
                    host.cancelled.set()
                    return {'segments':[{'start':0,'end':1,'text':'Checkpoint'}]}
            with patch.object(native_host,'ENGINE',Engine()):
                with self.assertRaises(InterruptedError):host.transcribe('stop',{'files':[]},{'cancel':threading.Event()})
            saved=json.loads((folder/'transcript.json').read_text());self.assertEqual(saved['seconds'],115);self.assertEqual(len(saved['segments']),1)


class FrozenEntryTests(unittest.TestCase):
    def test_freeze_support_runs_before_the_host(self):
        # A frozen helper re-runs itself for multiprocessing's resource tracker
        # (macOS/Windows spawn). Without freeze_support first, that copy would
        # start a second host on the same stdin.
        source = (Path(__file__).parent / 'native_host.py').read_text(encoding='utf-8')
        entry = source[source.index("if __name__=='__main__':"):]
        self.assertLess(entry.index('multiprocessing.freeze_support()'), entry.index("'--install'"))
        self.assertLess(entry.index('multiprocessing.freeze_support()'), entry.index('main()'))

class ExportTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.host=Host(Path(self.temp.name))
    def tearDown(self): self.temp.cleanup()
    def export(self, target, files, cancel=False):
        state = {'cancel': threading.Event()}
        if cancel: state['cancel'].set()
        return self.host.export({'target': str(target), 'files': files}, state)

    def saved_zip(self):
        lecture = self.host.work / 'a-1-v0'; lecture.mkdir()
        (lecture / 'audio.wav').write_bytes(b'sound' * 1000)
        (lecture / 'video.input').write_bytes(b'\0\0\0\x18ftypmp42' + b'v' * 5000)
        target = Path(self.temp.name) / '書き出し.zip'
        with zipfile.ZipFile(target, 'w') as z: z.writestr('倫理/01 序章.md', '本文')
        return target

    def test_export_adds_saved_files_to_the_zip(self):
        target = self.saved_zip()
        wanted = [{'folder': 'a-1-v0', 'file': f, 'name': '倫理/01 序章'} for f in ('audio.wav', 'video.input')]
        wanted.append({'folder': 'a-9', 'file': 'original.pdf', 'name': 'gone'})
        self.assertEqual(self.host.call('export-sizes', {'files': wanted}), {'sizes': [5000, 5012, 0]})
        self.assertFalse((self.host.work / 'a-9').exists())
        self.assertEqual(self.export(target, wanted), {'files': 2, 'missing': 1, 'bytes': 10012})
        with zipfile.ZipFile(target) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(z.namelist(), ['倫理/01 序章.md', '倫理/01 序章.wav', '倫理/01 序章.mp4'])
            self.assertEqual(z.read('倫理/01 序章.wav'), b'sound' * 1000)

    def test_a_stopped_or_failed_export_leaves_the_zip_as_it_was(self):
        target = self.saved_zip(); before = target.read_bytes()
        audio = {'folder': 'a-1-v0', 'file': 'audio.wav', 'name': 'x'}
        with self.assertRaises(InterruptedError): self.export(target, [audio], cancel=True)
        self.assertEqual(target.read_bytes(), before)
        for name in ('../x', '/x', 'a//x', 'C:x', 'a\\x'):
            with self.assertRaises(ValueError): self.export(target, [{**audio, 'name': name}])
        with self.assertRaises(ValueError): self.export(target, [{**audio, 'folder': '../qwen3-asr'}])
        with patch('native_host.shutil.disk_usage') as disk:
            disk.return_value.free = 1000
            with self.assertRaisesRegex(ValueError, 'disk space'): self.export(target, [audio])
        self.assertEqual(target.read_bytes(), before)


if __name__=='__main__':unittest.main()

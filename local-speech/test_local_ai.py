import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import tempfile
import sys
import threading
import time
import unittest
from unittest.mock import patch

import local_ai
from local_ai import Asset, LocalAI, Server, Stage, complete, remove_stale
from native_host import Host


def fixture(name, data):
    return Asset('https://example.invalid/' + name, len(data), hashlib.sha256(data).hexdigest())


class LocalAITests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Host(Path(directory.name))
        self.ai = LocalAI(self.host)
        self.ai.runtime = fixture('runtime.zip', b'runtime')
        self.model = fixture('sample.gguf', b'model')
        model = patch('local_ai.MODEL', self.model)
        model.start()
        self.addCleanup(model.stop)
        self.state = {'cancel': threading.Event()}
        self.params = {'system': 'rules', 'prompt': 'lecture', 'maxTokens': 20}

    @patch('local_ai.http.client.HTTPConnection')
    def test_embeddings_use_a_distinct_loopback_server_with_bounded_batches(self, connect):
        with self.assertRaises(ValueError):
            self.ai.embed(self.state, ['text'] * 9)
        with patch.object(self.ai, 'launch') as launch:
            launch.return_value.port = 123
            launch.return_value.auth = 'dummy'
            reply = connect.return_value.getresponse.return_value
            reply.status = 200
            reply.read.return_value = json.dumps(dict(data=[
                dict(index=1, embedding=[1] * 1024), dict(index=0, embedding=[0] * 1024)]))
            self.assertEqual(self.ai.embed(self.state, ['a', 'b'])[0][0], 0)
            connect.assert_called_once_with('127.0.0.1', 123, timeout=120)
            self.assertEqual(connect.return_value.request.call_args.args[1], '/v1/embeddings')
            self.assertIsNone(self.ai.server)
            self.assertEqual(self.state['model'], local_ai.EMBED)
            self.assertEqual(self.ai.encoder, launch.return_value)

    def test_only_pinned_models_are_available(self):
        catalog = self.host.call('ai-models', {})
        models = catalog['models']
        self.assertEqual(len([m for m in models if m['isDefault']]), 1)
        qwen = [m for m in models if m['base'] == 'Qwen4-35B-A3B']
        self.assertEqual(sorted(m['downloadBytes'] for m in qwen), [24520077600, 35184587040, 37476096160])
        self.assertEqual([m['tunedBy'] for m in qwen if 'tunedBy' in m], ['satoyon2026'])
        for model in models:
            self.assertGreater(model['memoryBytes'], model['downloadBytes'])
            if not model['isDefault']: self.assertTrue(model['sourceUrl'].startswith('https://huggingface.co/'))
        with self.assertRaises(ValueError):
            self.host.call('ai-info', {'model': '../../other.gguf'})

    @patch('local_ai.urllib.request.urlopen')
    def test_split_model_checks_all_parts_and_removal_keeps_the_default(self, download):
        assets = (fixture('first.gguf', b'first'), fixture('second.gguf', b'second'))
        download.side_effect = [io.BytesIO(data) for data in (b'runtime', b'model', b'first', b'second')]
        self.ai.run(self.state)
        with patch.dict(local_ai.PARTS, {'test': assets}):
            self.ai.run(self.state, model='test')
            self.assertEqual(self.ai.info('test')['state'], 'ready')
            (self.ai.root / 'second.gguf').write_bytes(b'bogus!')
            with self.assertRaisesRegex(ValueError, 'setup'):
                self.ai.run(self.state, self.params, model='test')
            self.assertEqual(self.ai.info('test')['state'], 'missing')
            self.ai.remove('test')
            self.assertFalse((self.ai.root / 'first.gguf').exists())
            self.assertEqual(self.ai.info()['state'], 'ready')
        self.assertEqual(download.call_count, 4)

    @patch('local_ai.urllib.request.urlopen')
    def test_only_explicit_setup_downloads_and_verified_files_are_reused(self, download):
        self.assertEqual(self.ai.info()['state'], 'missing')
        with self.assertRaisesRegex(ValueError, 'setup'):
            self.ai.run(self.state, self.params)
        download.assert_not_called()
        download.side_effect = [io.BytesIO(b'runtime'), io.BytesIO(b'model')]
        self.assertEqual(self.ai.run(self.state)['state'], 'ready')
        self.assertEqual(self.state['progress']['bytes'], 5)
        self.assertEqual(self.ai.run(self.state)['state'], 'ready')
        self.assertEqual(self.state['progress']['state'], 'verifying')
        self.assertEqual(download.call_count, 2)
        (self.ai.root / self.ai.runtime.name).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'setup'):
            self.ai.run(self.state, self.params)
        self.assertEqual(download.call_count, 2)
        self.assertEqual(self.ai.info()['state'], 'missing')

    @patch('local_ai.urllib.request.urlopen')
    def test_bad_hash_and_cancel_do_not_install(self, download):
        download.side_effect = [io.BytesIO(b'runtime'), io.BytesIO(b'wrong')]
        with self.assertRaisesRegex(ValueError, 'verification'):
            self.ai.run(self.state)
        self.assertEqual(self.ai.info()['asset'], 'model')
        self.state['cancel'].set()
        with self.assertRaises(InterruptedError):
            self.ai.run(self.state)
        self.assertEqual([p.name for p in self.ai.root.iterdir()], [self.ai.runtime.name])

    @patch('local_ai.urllib.request.urlopen')
    def test_the_picture_part_is_optional_and_never_downloaded_unasked(self, download):
        vision = fixture('mmproj.gguf', b'eyes')
        pictures = [dict(at='q1 choice 1', type='image/png', data='QUJD')]
        with patch('local_ai.VISION', vision):
            download.side_effect = [io.BytesIO(b'runtime'), io.BytesIO(b'model')]
            status = self.ai.run(self.state)
            self.assertEqual((status['state'], status['vision']), ('ready', False))
            with self.assertRaisesRegex(ValueError, 'extra download'):
                self.ai.run(self.state, dict(self.params, pictures=pictures))
            self.assertEqual(download.call_count, 2)
            download.side_effect = [io.BytesIO(b'eyes')]
            status = self.ai.run(self.state, None, True)
            self.assertEqual((status['state'], status['vision']), ('ready', True))
            self.assertEqual(self.state['progress']['asset'], 'vision')
            with self.assertRaisesRegex(ValueError, 'Invalid'):
                self.ai.run(self.state, dict(self.params, pictures=[dict(pictures[0], data='https://x')]))

    @patch('local_ai.http.client.HTTPConnection')
    def test_pictures_follow_the_question_with_their_places(self, connect):
        conn = connect.return_value
        response = conn.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({'choices': [dict(finish_reason='stop', message=dict(content='OK'))]}).encode()
        complete(10000, 'ephemeral', dict(self.params, pictures=[dict(at='q1 choice 2', type='image/png', data='QUJD')]))
        self.assertEqual(json.loads(conn.request.call_args.args[2])['messages'][1]['content'], [
            {'type': 'text', 'text': 'lecture'}, {'type': 'text', 'text': 'Picture: q1 choice 2'},
            {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,QUJD'}}])

    def test_invalid_inputs_fail_before_launch(self):
        for value in (-1, True, 5000, '40'):
            with self.assertRaisesRegex(ValueError, 'Invalid'):
                self.ai.run(self.state, dict(self.params, maxTokens=value))
        with self.assertRaisesRegex(ValueError, 'identifier'):
            self.host.call('ai-prepare', {'job': '../invalid'})

    @patch('local_ai.http.client.HTTPConnection')
    def test_private_chat_only_and_no_partial_answer(self, connect):
        conn = connect.return_value
        response = conn.getresponse.return_value
        response.status = 200
        def reply(reason):
            return json.dumps({'choices': [dict(finish_reason=reason, message=dict(content='OK'))]}).encode()
        response.read.return_value = reply('stop')
        self.assertEqual(complete(10000, 'ephemeral', self.params), 'OK')
        self.assertEqual(connect.call_args.args, ('127.0.0.1', 10000))
        method, path, body, headers = conn.request.call_args.args
        self.assertEqual((method, path), ('POST', '/v1/chat/completions'))
        self.assertEqual(headers['Authorization'], 'Bearer ephemeral')
        self.assertEqual(json.loads(body)['messages'][1]['content'], 'lecture')
        response.read.return_value = reply('length')
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            complete(10000, 'ephemeral', self.params)
        response.status = 302
        with self.assertRaisesRegex(ValueError, 'failed'):
            complete(10000, 'ephemeral', self.params)
        self.assertEqual(conn.request.call_count, 3)

    @patch('local_ai.http.client.HTTPConnection')
    def test_schema_constrains_decoding_only_when_given(self, connect):
        conn = connect.return_value
        response = conn.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({'choices': [dict(finish_reason='stop', message=dict(content='{}'))]}).encode()
        complete(10000, 'ephemeral', self.params)
        self.assertNotIn('response_format', json.loads(conn.request.call_args.args[2]))
        schema = {'type': 'object'}
        complete(10000, 'ephemeral', dict(self.params, schema=schema))
        body = json.loads(conn.request.call_args.args[2])
        self.assertEqual(body['response_format'], {'type': 'json_schema', 'json_schema': {'name': 'answer', 'schema': schema}})

    def test_invalid_schema_fails_before_launch(self):
        for value in ('{}', ['x'], {'x': 'y' * 30000}):
            with self.assertRaisesRegex(ValueError, 'Invalid'):
                self.ai.run(self.state, dict(self.params, schema=value))

    @patch('local_ai.http.client.HTTPConnection')
    def test_chat_stream_snapshots_and_fragmented_calls(self, connect):
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.getheader.return_value = 'text/event-stream'
        def frames():
            def frame(delta, reason=None):
                return b'data: ' + json.dumps(dict(choices=[dict(delta=delta, finish_reason=reason)])).encode()
            yield frame(dict(content='講義'))
            self.assertEqual(self.state['partial']['content'], '講義')
            yield frame(dict(tool_calls=[dict(id='c', function=dict(name='list_materials', arguments='{'))]))
            yield frame(dict(tool_calls=[dict(function=dict(arguments='}'))]), 'tool_calls')
        response.__iter__.side_effect = frames
        params = dict(system='rules', maxTokens=200, chat=dict(messages=[dict(role='user', content='query')]))
        result = complete(10000, 'test', params, self.state)
        self.assertEqual(result['message']['tool_calls'][0]['function']['arguments'], '{}')
        self.assertTrue(json.loads(connect.return_value.request.call_args.args[2])['stream'])
        response.__iter__.side_effect = lambda: iter([b'data: [DONE]'])
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            complete(10000, 'test', params, self.state)

    @patch('local_ai.http.client.HTTPConnection')
    def test_thinking_adds_its_own_budget_and_falls_back_on_rejection(self, connect):
        from unittest.mock import Mock
        conn = connect.return_value
        first, last = Mock(status=400), Mock(status=200)
        first.read.return_value = b'unsupported reasoning_budget_tokens'
        last.getheader.return_value = 'application/json'
        last.read.return_value = b'{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}'
        conn.getresponse.side_effect = [first, last]
        params = dict(system='rules', maxTokens=1536, chat=dict(think=True, messages=[dict(role='user', content='query')]))
        self.assertEqual(complete(10000, 'test', params, self.state)['message']['content'], 'ok')
        enabled, plain = [json.loads(c.args[2]) for c in conn.request.call_args_list]
        self.assertEqual(enabled['max_tokens'], 2048)
        self.assertEqual(enabled['reasoning_budget_tokens'], 512)
        self.assertEqual(plain['max_tokens'], 1536)
        self.assertNotIn('chat_template_kwargs', plain)

    @patch('local_ai.http.client.HTTPConnection')
    def test_chat_stream_rejection_stays_local(self, connect):
        conn = connect.return_value
        from unittest.mock import Mock
        first, last = Mock(status=400), Mock(status=200)
        first.read.return_value = b'stream unsupported'
        last.read.return_value = b'{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}'
        conn.getresponse.side_effect = [first, last]
        params = dict(system='rules', maxTokens=200, chat=dict(messages=[dict(role='user', content='query')]))
        self.assertEqual(complete(10000, 'test', params, self.state)['message']['content'], 'OK')
        self.assertFalse(json.loads(conn.request.call_args.args[2])['stream'])


# Stands in for llama-server: announces its port, then answers every request.
FAKE_SERVER = """
import http.server, json, sys, time
class Reply(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        text = json.loads(self.rfile.read(int(self.headers['Content-Length'])))['messages'][1]['content']
        if isinstance(text, list): text = text[0]['text']
        if text == 'slow': time.sleep(60)
        body = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': text}}]}).encode()
        self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Reply)
print('listening on http://127.0.0.1:%d' % server.server_port, file=sys.stderr, flush=True)
server.serve_forever()
"""


class StaleCopyTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def helper(self, child):
        """Another helper with a copy, and a server started from it if asked."""
        code = ('import subprocess, sys, time; sys.path.insert(0, sys.argv[1]); from local_ai import Stage\n'
                's = Stage(sys.argv[2]); fds = () if sys.platform == "win32" else (s.lock.fileno(),)\n'
                'p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], cwd=s.name, pass_fds=fds) if sys.argv[3] else None\n'
                'print(s.name, p.pid if p else 0, flush=True); time.sleep(60)')
        process = subprocess.Popen([sys.executable, '-c', code, str(Path(__file__).parent), str(self.root), child],
                                   stdout=subprocess.PIPE, text=True)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        name, pid = process.stdout.readline().rsplit(' ', 1)
        return process, Path(name), int(pid)

    def test_a_killed_helpers_copy_goes_and_a_live_one_stays(self):
        dead, gone, _ = self.helper('')
        _, kept, _ = self.helper('')
        remove_stale(self.root)
        self.assertTrue(gone.is_dir() and kept.is_dir())
        dead.kill()
        dead.wait()
        remove_stale(self.root)
        self.assertFalse(gone.exists())
        self.assertTrue((kept / 'in-use').is_file())

    def test_a_copy_stays_while_its_server_outlives_the_helper(self):
        helper, copy, server = self.helper('server')
        helper.kill()
        helper.wait()
        try:
            remove_stale(self.root)
            self.assertTrue(copy.is_dir())
        finally:
            os.kill(server, signal.SIGTERM)
        for _ in range(100):
            remove_stale(self.root)
            if not copy.exists():
                return
            time.sleep(.05)
        self.fail('The copy stayed after its server ended.')

    def old(self, name, entry='llama-b13361', hours=48):
        path = self.root / name
        (path / entry).mkdir(parents=True)
        then = time.time() - hours * 3600
        for p in (path / entry, path):
            os.utime(p, (then, then))
        return path

    def test_copies_from_earlier_versions_go_only_when_old_and_unused(self):
        gone = self.old('tmpabcdefgh')
        cut_short = self.old('tmpabcdefgi.old')
        kept = [self.old('tmprecent_1', hours=1), self.old('tmpunknown', 'homework'), self.old('my-notes'),
                self.old('tmpnotmine-too')]
        (self.root / 'model.gguf').write_bytes(b'model')
        with patch('local_ai.running', return_value=True):
            remove_stale(self.root)
        self.assertEqual(gone.exists(), os.name != 'nt')  # Windows asks the disk instead.
        with patch('local_ai.running', return_value=False):
            remove_stale(self.root)
        self.assertFalse(gone.exists() or cut_short.exists())
        self.assertTrue(all(p.is_dir() for p in kept))
        self.assertTrue((self.root / 'model.gguf').is_file())

    @unittest.skipIf(os.name == 'nt', 'Windows refuses the rename instead.')
    def test_a_running_program_is_seen(self):
        # The name must not appear in the command line of this test run.
        path = self.old('tmp' + secrets.token_hex(4))
        self.assertFalse(local_ai.running(path))
        process = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)', str(path / 'llama-server')])
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        time.sleep(.2)
        self.assertTrue(local_ai.running(path))
        remove_stale(self.root)
        self.assertTrue(path.is_dir())


class WarmServerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Host(Path(directory.name))
        self.ai = self.host.ai
        self.ai.root.mkdir()
        self.ai.runtime = fixture('runtime.zip', b'runtime')
        self.servers = []
        popen = local_ai.subprocess.Popen

        def start(args, **options):
            process = popen([sys.executable, '-c', FAKE_SERVER], **options)
            self.servers.append(process)
            return process

        def launch(state, sees):
            stage = Stage(self.ai.root)
            with patch('local_ai.subprocess.Popen', start):
                server = Server(Path(stage.name) / 'llama-server', 'model', stage, state, self.host.cancelled,
                                'vision' if sees else None)
            self.host.threads.append(server.watcher)
            server.listen()
            return server
        launcher = patch.object(self.ai, 'launch', launch)
        launcher.start()
        self.addCleanup(launcher.stop)
        self.addCleanup(self.close)

    def close(self):
        self.host.cancelled.set()
        for thread in self.host.threads:
            thread.join(5)
        self.assertTrue(all(p.poll() is not None for p in self.servers))
        self.assertEqual(list(self.ai.root.iterdir()), [])

    def ask(self, prompt, job):
        self.host.call('ai-generate', dict(job=job, system='rules', prompt=prompt, maxTokens=20))

    def wait(self, job):
        for _ in range(100):
            state = self.host.call('status', {'job': job})
            if state['state'] != 'running':
                return state
            time.sleep(.05)
        self.fail('No answer.')

    def test_requests_share_one_server_and_finished_text_is_dropped(self):
        self.ask('one', 'a')
        self.assertEqual(self.wait('a')['result'], 'one')
        self.ask('two', 'b')
        self.assertEqual(self.wait('b')['result'], 'two')
        self.assertEqual(len(self.servers), 1)
        self.assertEqual(self.host.call('status', {'job': 'a'}), {'state': 'idle'})

    def test_the_first_picture_loads_the_model_again_with_its_picture_part(self):
        self.ask('one', 'a')
        self.wait('a')
        picture = dict(at='q1', type='image/png', data='QUJD')
        with patch.object(self.ai, 'present', lambda asset: True):
            for job in 'bc':
                self.host.call('ai-generate', dict(job=job, system='rules', prompt='two', maxTokens=20, pictures=[picture]))
                self.assertEqual(self.wait(job)['state'], 'done')
        self.assertEqual(len(self.servers), 2)
        self.assertIsNotNone(self.servers[0].poll())
        self.ask('three', 'd')
        self.assertEqual(self.wait('d')['result'], 'three')
        self.assertEqual(len(self.servers), 2)

    def test_idle_server_ends_and_the_next_request_starts_again(self):
        with patch('local_ai.IDLE_SECONDS', 0):
            self.ask('one', 'a')
            self.wait('a')
            self.servers[0].wait(5)
        self.ask('two', 'b')
        self.assertEqual(self.wait('b')['result'], 'two')
        self.assertEqual(len(self.servers), 2)

    def test_cancel_stops_a_running_request_and_a_later_one_works(self):
        self.ask('slow', 'a')
        time.sleep(.3)
        self.host.call('cancel', {'job': 'a'})
        self.assertNotEqual(self.wait('a')['state'], 'done')
        self.servers[0].wait(5)
        self.ask('two', 'b')
        self.assertEqual(self.wait('b')['result'], 'two')

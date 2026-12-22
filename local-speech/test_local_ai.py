import hashlib
import io
import json
from pathlib import Path
import tempfile
import sys
import threading
import time
import unittest
from unittest.mock import patch

import local_ai
from local_ai import Asset, LocalAI, Server, complete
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
        if text == 'slow': time.sleep(60)
        body = json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': text}}]}).encode()
        self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Reply)
print('listening on http://127.0.0.1:%d' % server.server_port, file=sys.stderr, flush=True)
server.serve_forever()
"""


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

        def launch(state):
            stage = tempfile.TemporaryDirectory(dir=self.ai.root)
            with patch('local_ai.subprocess.Popen', start):
                server = Server(Path(stage.name) / 'llama-server', 'model', stage, state, self.host.cancelled)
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

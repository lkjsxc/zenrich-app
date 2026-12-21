import hashlib
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from local_ai import Asset, LocalAI, complete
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

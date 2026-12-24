import http.client
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from server import make_handler, pause_end, MODEL_ID


class Engine:
    def __init__(self):
        self.received = []

    def transcribe(self, raw):
        self.received.append(raw)
        return {'text': 'test transcript'}


class PauseTests(unittest.TestCase):
    def test_a_piece_ends_in_the_longest_pause_not_the_quietest_breath(self):
        voice = [1e6] * 50
        # A silent breath inside a sentence, then a longer pause with some noise.
        energy = voice + [0] * 10 + voice + [300] * 40 + voice
        self.assertEqual(pause_end(energy), 50 + 10 + 50 + 20)

    def test_without_a_pause_a_piece_ends_at_the_quietest_moment(self):
        self.assertEqual(pause_end([1e6] * 30 + [5e5] + [1e6] * 30), 31)
        self.assertEqual(pause_end([0.0] * 100), 50)


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        self.engine = Engine()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(
            self.engine, 'unit-test-token-with-24-characters', {'http://127.0.0.1:4173'}))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, headers, body=b''):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port)
        connection.request('POST', '/v1/audio/transcriptions', body, headers)
        response = connection.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return result

    def test_rejects_missing_token_before_processing(self):
        self.assertEqual(self.request({})[0], 401)
        self.assertEqual(self.engine.received, [])

    def test_rejects_unlisted_origin_and_rebinding(self):
        auth = {'Authorization': 'Bearer unit-test-token-with-24-characters'}
        self.assertEqual(self.request({**auth, 'Origin': 'https://untrusted.example'})[0], 403)
        self.assertEqual(self.request({**auth, 'Host': 'untrusted.example'})[0], 403)

    def test_authenticated_multipart_returns_transcript(self):
        body = ('--zenrich\r\nContent-Disposition: form-data; name="model"\r\n\r\n' + MODEL_ID +
                '\r\n--zenrich\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\n'
                'Content-Type: audio/wav\r\n\r\nTEST AUDIO\r\n--zenrich--\r\n').encode()
        code, headers, result = self.request({
            'Authorization': 'Bearer unit-test-token-with-24-characters',
            'Origin': 'http://127.0.0.1:4173', 'Content-Type': 'multipart/form-data; boundary=zenrich'}, body)
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(result)['text'], 'test transcript')
        self.assertEqual(self.engine.received, [b'TEST AUDIO'])
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:4173')
        self.assertEqual(headers['Cache-Control'], 'no-store')

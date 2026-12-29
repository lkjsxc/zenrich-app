"""Fixture helper: the real native host with a stand-in for the local AI model.

The desktop fixture cannot download the 5 GB local model. Every other helper
method (speech, files, OCR) is the real one. The stand-in answers a Study
quiz only from the lecture text in the request: it chooses the option the
lecture states ("... is <option>") and reports uncertainty otherwise, so the
fixture proves that the collected lecture reached the model. It also refuses
to answer unless the lecture's SVG picture arrived, both its written text and
what the app's own OCR read from the drawing (the optional OCR download is
left out), and unless the question's own picture came with it as a PNG. A
written question is answered from that picture alone. Its first reply is unusable and only the retry that carries an
answer schema is answered, so the run also proves that the desktop bridge
passes the schema on. With
ZENRICH_FIXTURE_AI=fail it never answers and the run must continue with a
fallback pick.
"""
import base64
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'local-speech'))
import local_ai  # noqa: E402
import native_host  # noqa: E402


class FixtureAI(local_ai.LocalAI):
    def info(self, model=local_ai.DEFAULT):
        if model != local_ai.DEFAULT:
            raise ValueError('Unexpected fixture model.')
        return dict(self.status('ready', local_ai.MODEL, local_ai.MODEL.size), vision=True)

    def run(self, state, request=None, vision=False, model=local_ai.DEFAULT):
        status = self.info(model)
        if request is None:
            return status
        if os.environ.get('ZENRICH_FIXTURE_AI') == 'fail':
            raise ValueError('The fixture model failed.')
        if not request.get('schema'):
            return 'The answer is probably the second one.'
        data = json.loads(request['prompt'])
        notes, answers = data['notes'], []
        if not all(part in notes for part in (
                'Synthetic SVG label', 'Text recognized from the drawing')):
            raise ValueError('The SVG picture of the lecture is missing.')
        pictures = request.get('pictures', [])
        written = data['quiz']['questions'][0]['kind'] == 'word'
        if (not local_ai.valid_pictures(pictures) or [p['at'] for p in pictures] != ['statement' if written else 'q1']
                or not base64.b64decode(pictures[0]['data']).startswith(b'\x89PNG')):
            raise ValueError('The picture of the question is missing.')
        if written:
            return json.dumps({'certain': True, 'explanation': 'The figure shows it.',
                               'answers': [{'id': 'q1', 'choices': [], 'text': '34'}]})
        for question in data['quiz']['questions']:
            stated = [i + 1 for i, option in enumerate(question['options'])
                      if f' is {option}.' in notes]
            if question['kind'] != 'single' or len(stated) != 1:
                return json.dumps({'certain': False, 'answers': [],
                                   'explanation': 'The lecture does not state the answer.'})
            answers.append({'id': question['id'], 'choices': stated, 'text': ''})
        return json.dumps({'certain': True, 'answers': answers,
                           'explanation': 'The lecture states the answer.'})


native_host.LocalAI = FixtureAI
native_host.Host.prepare_ocr = lambda self, state: False

if __name__ == '__main__':
    native_host.main()

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitDetails } from '../src/chat/lib/permission.ts';

test("a new chat's first message is split from the bridge's lines", () => {
  const message = 'Audit this paper:\n\n**DOI 10.1/x** — leads\n- one';
  const details = `Agent: Claude Code\nTitle: Audit\nFirst message:\n${message}`;
  assert.deepEqual(splitDetails(details, { action: 'start', message }), {
    before: 'Agent: Claude Code\nTitle: Audit\nFirst message:',
    message,
    after: ''
  });
});

test('a message ending in a newline is found in the trimmed details', () => {
  const message = '**Bold** lead\n\n```bash\necho hi\n```\n';
  const details = `Agent: Claude Code\nTitle: T\nFirst message:\n${message}`.trim();
  assert.deepEqual(splitDetails(details, { action: 'start', message }), {
    before: 'Agent: Claude Code\nTitle: T\nFirst message:',
    message,
    after: ''
  });
});

test('a message cut in the details is shown whole', () => {
  const message = `**long** ${'x'.repeat(2500)}`;
  const details = `To: ‘B’ (b1, Codex), which is not working\nMessage:\n${message.slice(0, 2000)}…`;
  assert.deepEqual(splitDetails(details, { action: 'send', message }), {
    before: 'To: ‘B’ (b1, Codex), which is not working\nMessage:',
    message,
    after: ''
  });
});

test("an upload request keeps the lines after its note", () => {
  const details = 'Please *upload* these\n- https://a/1\n- https://a/2';
  assert.deepEqual(splitDetails(details, { message: 'Please *upload* these', urls: [] }), {
    before: '',
    message: 'Please *upload* these',
    after: '- https://a/1\n- https://a/2'
  });
});

test('details without a message stay text', () => {
  assert.equal(splitDetails('Folder: /w\nCPUs: 4', { command: 'run.sh' }), undefined);
  assert.equal(splitDetails('Agent: X\nNo first message: the chat waits for one.', { action: 'start' }), undefined);
  assert.equal(splitDetails('Agent: X', { message: 'not in the details' }), undefined);
  assert.equal(splitDetails('Agent: X', null), undefined);
});

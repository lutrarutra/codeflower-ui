import assert from 'node:assert/strict';
import test from 'node:test';
import { ATTACHMENT_META, type TranscriptEntry } from '../src/protocol/messages.ts';
import { PromptQueue } from '../src/client/promptQueue.ts';
import { attachedText, attachmentBlocks, attachmentOf, attachmentsTitle } from '../src/client/uploads.ts';
import { buildItems } from '../src/chat/lib/transcript.ts';
import { isLargePaste, lineCount, pastedName, pastedTextFile, snippetOf } from '../src/chat/lib/attachments.ts';

const figure = { path: '/codeflower-state/workspace/attachments/umap.png', name: 'umap.png', size: 1200, mimeType: 'image/png' };
const table = { path: '/codeflower-state/workspace/attachments/meta.csv', name: 'meta.csv', size: 20, mimeType: 'text/csv', snippet: 'id,group\n1,a' };
const folder = { path: '/codeflower-state/workspace/attachments/run1', name: 'run1', size: 300, files: 3 };

test('links attachments in a message, and reads them back', () => {
  const blocks = attachmentBlocks([figure, table, folder]);
  assert.deepEqual(blocks[1], {
    type: 'resource_link',
    uri: `file://${table.path}`,
    name: 'meta.csv',
    mimeType: 'text/csv',
    size: 20,
    _meta: { [ATTACHMENT_META]: { snippet: 'id,group\n1,a' } }
  });
  assert.deepEqual(blocks.map(attachmentOf), [figure, table, folder]);
  // A link the agent or the user wrote is not an attachment.
  assert.equal(attachmentOf({ type: 'resource_link', uri: 'file:///etc/hosts', name: 'hosts' }), undefined);
  assert.equal(attachmentsTitle('Look at these', [figure, table]), 'Look at these · 2 files');
  assert.equal(attachmentsTitle('', [figure]), '1 file');
});

test("shows a message's attachments under it, and files uploaded for the agent as the user's", () => {
  const entries: TranscriptEntry[] = [
    { t: '', kind: 'prompt', prompt: [{ type: 'text', text: 'Cluster these' }, ...attachmentBlocks([figure, table])] },
    { t: '', kind: 'turn_end', stopReason: 'end_turn' },
    { t: '', kind: 'prompt', prompt: [{ type: 'text', text: attachedText(1) }, ...attachmentBlocks([folder])] },
    { t: '', kind: 'turn_end', stopReason: 'end_turn' },
    { t: '', kind: 'attached', files: [figure], message: 'The PDF of the paper' }
  ];
  const items = buildItems(entries);
  const users = items.filter((item) => item.kind === 'user');
  assert.deepEqual(
    users.map((item) => [item.text, item.files?.map((file) => file.name)]),
    [
      ['Cluster these', ['umap.png', 'meta.csv']],
      // Only files: no text of its own.
      ['', ['run1']]
    ]
  );
  const attached = items.find((item) => item.kind === 'attached');
  assert.deepEqual(attached && { files: attached.files, message: attached.message }, { files: [figure], message: 'The PDF of the paper' });
});

test('queued messages keep their attachments, also all together', () => {
  const queue = new PromptQueue();
  queue.enqueueMessage('First', [figure]);
  queue.enqueueMessage('', [table]);
  assert.deepEqual(queue.summaries(), [
    { id: 'queued-1', title: 'First · 1 file', editable: true },
    { id: 'queued-2', title: '1 file', editable: true }
  ]);
  queue.setTogether(true);
  const both = queue.take();
  assert.equal(both?.text, 'First');
  assert.deepEqual(both?.attachments, [figure, table]);
});

test('names pasted screenshots by time, and reads text files first lines only', async () => {
  const now = new Date(2026, 11, 1, 14, 3, 9);
  assert.equal(pastedName(new File(['x'], 'image.png', { type: 'image/png' }), now), 'pasted-20261201-140309.png');
  assert.equal(pastedName(new File(['x'], 'figure 2.jpg', { type: 'image/jpeg' }), now), 'figure 2.jpg');
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');
  assert.equal(await snippetOf(new Blob([lines])), Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join('\n'));
  assert.equal(await snippetOf(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1])])), undefined);
  assert.equal(await snippetOf(new Blob(['x'], { type: 'image/png' })), undefined);
  // A character cut at 2 KB is dropped, not taken for binary.
  assert.equal(await snippetOf(new Blob(['é'.repeat(1500)])), `${'é'.repeat(200)}…`);
});

test('a long paste goes as a text file, a short one stays text', async () => {
  assert.equal(lineCount(''), 0);
  assert.equal(lineCount('one'), 1);
  assert.equal(lineCount('one\ntwo\n'), 2);
  assert.equal(lineCount('one\r\ntwo'), 2);
  assert.equal(isLargePaste('a short question\nwith two lines'), false);
  assert.equal(isLargePaste(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')), true);
  assert.equal(isLargePaste('x'.repeat(4000)), true);
  const file = pastedTextFile('ERROR one\nERROR two\n', new Date(2026, 11, 19, 12, 41, 3));
  assert.equal(file.name, 'pasted-20261219-124103.txt');
  assert.equal(file.type, 'text/plain');
  assert.equal(await file.text(), 'ERROR one\nERROR two\n');
});

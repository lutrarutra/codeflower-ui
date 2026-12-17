import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, boardColumns, chatPhase, joinPair, listed, nextUp, older, pairs, partnerOf, RECENT_MS, same, step, type FocusChat } from '../src/web/lib/focusList.ts';

Reflect.set(globalThis, '$state', Object.assign(<T>(value: T) => value, { snapshot: <T>(value: T): T => structuredClone(value) }));
const { shownFiles } = await import('../src/web/lib/chatSession.svelte.ts');

const NOW = 10 * RECENT_MS;

function chat(key: string, fields: Partial<FocusChat> = {}): FocusChat {
  return { workerId: 'w', key, title: key, sandbox: 'box', phase: 'idle', since: NOW, pinned: false, unseen: false, ...fields };
}

const keys = (chats: FocusChat[] | undefined) => (chats ?? []).map((one) => one.key);

test('an open chat says its phase; the others go by the poll', () => {
  assert.equal(chatPhase('ready', { key: 'a', title: '', state: 'working' }), 'idle');
  assert.equal(chatPhase('waiting', undefined), 'waiting');
  assert.equal(chatPhase(undefined, { key: 'a', title: '', state: 'working' }), 'working');
  assert.equal(chatPhase('offline', { key: 'a', title: '', state: 'waiting' }), 'waiting');
  assert.equal(chatPhase(undefined, undefined), 'idle');
  // A ready chat still works on a background command or subagent.
  assert.equal(chatPhase('ready', { key: 'a', title: '', state: 'working', turn: false }), 'working');
  assert.equal(chatPhase('ready', { key: 'a', title: '', state: 'waiting', turn: false }), 'waiting');
});

test('waiting chats come first, longest waiting first, then working, done and idle ones', () => {
  const groups = arrange(
    [
      chat('idle', { updatedAt: NOW - 1000 }),
      chat('working', { phase: 'working', since: NOW - 5000 }),
      chat('late', { phase: 'waiting', since: NOW - 1000 }),
      chat('done', { unseen: true }),
      chat('early', { phase: 'waiting', since: NOW - 9000 })
    ],
    NOW
  );
  assert.deepEqual(
    groups.map((group) => group.id),
    ['waiting', 'working', 'done', 'idle']
  );
  assert.deepEqual(keys(groups[0]?.chats), ['early', 'late']);
});

test('idle chats stay listed while recent, pinned or unseen', () => {
  const old = NOW - RECENT_MS - 1;
  assert.equal(listed(chat('a', { since: old, updatedAt: old }), NOW), false);
  assert.equal(listed(chat('a', { since: old, updatedAt: NOW - 1000 }), NOW), true);
  assert.equal(listed(chat('a', { since: old, pinned: true }), NOW), true);
  assert.equal(listed(chat('a', { since: old, unseen: true }), NOW), true);
  assert.equal(listed(chat('a', { since: old, phase: 'working' }), NOW), true);
});

test('pinned idle chats come before the other idle ones', () => {
  const groups = arrange([chat('recent', { updatedAt: NOW }), chat('pinned', { since: 0, pinned: true })], NOW);
  assert.deepEqual(keys(groups[0]?.chats), ['pinned', 'recent']);
});

test('the chat shown stays listed, however old', () => {
  const old = chat('old', { since: 0 });
  assert.deepEqual(keys(arrange([old], NOW)[0]?.chats), []);
  assert.deepEqual(keys(arrange([old], NOW, { workerId: 'w', key: 'old' })[0]?.chats), ['old']);
});

test('the older chats are those left out, the latest first, never the one shown', () => {
  const chats = [
    chat('recent', { updatedAt: NOW }),
    chat('oldest', { since: 0 }),
    chat('old', { since: 0, updatedAt: RECENT_MS }),
    chat('shown', { since: 0 }),
    chat('pinned', { since: 0, pinned: true })
  ];
  assert.deepEqual(keys(older(chats, NOW, { workerId: 'w', key: 'shown' })), ['old', 'oldest']);
});

test('next is the chat waiting longest, else the first done one, never the current one', () => {
  const groups = arrange(
    [chat('a', { phase: 'waiting', since: 1 }), chat('b', { phase: 'waiting', since: 2 }), chat('d', { unseen: true }), chat('w', { phase: 'working' })],
    NOW
  );
  assert.equal(nextUp(groups, null)?.key, 'a');
  assert.equal(nextUp(groups, { workerId: 'w', key: 'a' })?.key, 'b');
  const doneOnly = arrange([chat('d', { unseen: true }), chat('w', { phase: 'working' })], NOW);
  assert.equal(nextUp(doneOnly, null)?.key, 'd');
  assert.equal(nextUp(doneOnly, { workerId: 'w', key: 'd' }), undefined);
});

test("next skips chats whose computer does not answer; they stay listed", () => {
  const groups = arrange(
    [chat('far', { phase: 'waiting', since: NOW - 5000, unreachable: true }), chat('near', { phase: 'waiting', since: NOW - 1000 })],
    NOW
  );
  assert.deepEqual(keys(groups[0]?.chats), ['far', 'near']);
  assert.equal(nextUp(groups, null)?.key, 'near');
  assert.equal(nextUp(groups, { workerId: 'w', key: 'near' }), undefined);
});

test('stepping follows the list and stops at its ends', () => {
  const groups = arrange([chat('a', { phase: 'waiting' }), chat('b', { phase: 'working' })], NOW);
  assert.equal(step(groups, null, 1)?.key, 'a');
  assert.equal(step(groups, { workerId: 'w', key: 'a' }, 1)?.key, 'b');
  assert.equal(step(groups, { workerId: 'w', key: 'b' }, 1)?.key, 'b');
  assert.equal(step(groups, { workerId: 'w', key: 'a' }, -1)?.key, 'a');
});

test('shown files keep the latest last, each once', () => {
  const entries = [
    { t: '1', kind: 'show' as const, files: ['/a.png', '/b.html'] },
    { t: '2', kind: 'user' as const, text: 'x' },
    { t: '3', kind: 'show' as const, files: ['/a.png'] }
  ];
  assert.deepEqual(shownFiles(entries as never, []), ['/b.html', '/a.png']);
  assert.deepEqual(shownFiles([{ t: '4', kind: 'show', files: ['/b.html'] }], ['/b.html', '/a.png']), ['/a.png', '/b.html']);
});

test('an orchestrator and the chat it directs share one row, the more urgent phase showing', () => {
  const sessions = [
    { key: 'claude-o', role: 'orchestrator', executor: 'dsh-e' },
    { key: 'claude-old', role: 'orchestrator', executor: 'dsh-x', disconnected: true },
    { key: 'claude-second', role: 'orchestrator', executor: 'dsh-e' },
    { key: 'dsh-e' },
    { key: 'dsh-x' }
  ];
  assert.deepEqual([...pairs(sessions)], [['claude-o', 'dsh-e'], ['claude-second', 'dsh-e']]);
  assert.equal(partnerOf(sessions, 'claude-o'), 'dsh-e');
  assert.equal(partnerOf(sessions, 'dsh-e'), 'claude-o');
  assert.equal(partnerOf(sessions, 'dsh-x'), undefined);
  const row = (key: string, phase: FocusChat['phase'], since: number, waitingFor?: FocusChat['waitingFor']): FocusChat => ({
    workerId: 'w',
    key,
    title: key,
    sandbox: 's',
    phase,
    since,
    pinned: false,
    unseen: false,
    ...(waitingFor ? { waitingFor } : {})
  });
  // The executor waits for a permission while the orchestrator waits on it: the row needs the user.
  const joined = joinPair(row('claude-o', 'working', 1), row('dsh-e', 'waiting', 5, 'permission'));
  assert.equal(joined.phase, 'waiting');
  assert.equal(joined.waitingFor, 'permission');
  assert.equal(joined.since, 5);
  assert.deepEqual(joined.partner, { key: 'dsh-e', title: 'dsh-e', phase: 'waiting', waitingFor: 'permission' });
  // The executor working for it, the orchestrator waiting for the user: the orchestrator's state.
  assert.equal(joinPair(row('claude-o', 'waiting', 1, 'question'), row('dsh-e', 'working', 5)).waitingFor, 'question');
  // The executor's chat is the row's too.
  assert.equal(same(joined, { workerId: 'w', key: 'dsh-e' }), true);
});

test('the board by status keeps all four columns, each in the list order', () => {
  const groups = arrange([chat('wait', { phase: 'waiting', since: NOW - 5 }), chat('run', { phase: 'working' }), chat('seen', { updatedAt: NOW })], NOW);
  const columns = boardColumns(groups, 'status');
  assert.deepEqual(
    columns.map((column) => [column.id, column.cards.map((card) => card.chat.key)]),
    [
      ['waiting', ['wait']],
      ['working', ['run']],
      ['done', []],
      ['idle', ['seen']]
    ]
  );
  assert.equal(columns[0]!.label, 'Needs you');
});

test('the board by sandbox puts the sandboxes that need the user first, their chats in the list order', () => {
  const groups = arrange(
    [
      chat('a-idle', { sandbox: 'a', updatedAt: NOW }),
      chat('b-run', { sandbox: 'b', phase: 'working' }),
      chat('b-wait', { sandbox: 'b', phase: 'waiting' }),
      chat('a-done', { sandbox: 'a', unseen: true })
    ],
    NOW
  );
  const columns = boardColumns(groups, 'sandbox');
  assert.deepEqual(
    columns.map((column) => [column.id, column.cards.map((card) => card.chat.key), column.needs]),
    [
      ['b', ['b-wait', 'b-run'], 1],
      ['a', ['a-done', 'a-idle'], 1]
    ]
  );
  // A finished chat keeps its group on the card, so it shows apart from an idle one.
  assert.equal(columns[1]!.cards[0]!.group, 'done');
});

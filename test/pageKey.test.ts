import assert from 'node:assert/strict';
import test from 'node:test';
import { hasPageKey, keepPageKey, keyFromInput, keyHeaders, takePageKey } from '../src/web/lib/pageKey.ts';

function place(search: string, stored: Record<string, string> = {}) {
  const replaced: string[] = [];
  return {
    replaced,
    stored,
    location: { search, pathname: '/', hash: '#chat' },
    history: { replaceState: (_data: unknown, _unused: string, url: string) => void replaced.push(url) },
    storage: { getItem: (name: string) => stored[name] ?? null, setItem: (name: string, value: string) => void (stored[name] = value) }
  };
}

test('takes the key out of the address, keeping the rest of the query', () => {
  const at = place('?key=s3cret&quit=1');
  assert.equal(takePageKey(at), 's3cret');
  assert.deepEqual(at.replaced, ['/?quit=1#chat']);
  assert.equal(at.stored['codeflower-key'], 's3cret');
  assert.deepEqual(keyHeaders(), { Authorization: 'Bearer s3cret' });
});

test('uses the kept key when the address has none, and leaves the address alone', () => {
  const at = place('', { 'codeflower-key': 'kept' });
  assert.equal(takePageKey(at), 'kept');
  assert.deepEqual(at.replaced, []);
  assert.equal(takePageKey(place('')), null);
  assert.deepEqual(keyHeaders(), {});
});

test('finds the key in a pasted link from any host, in a codeflower:// line, or alone', () => {
  assert.equal(keyFromInput('  http://10.20.3.17:41234/?key=Qm9%2Bx&quit=1#chat\n'), 'Qm9+x');
  assert.equal(keyFromInput('http://localhost:8080/?quit=1&key=abc'), 'abc');
  assert.equal(keyFromInput('codeflower://10.20.3.17:41234?token=t0k'), 't0k');
  assert.equal(keyFromInput('s3cret'), 's3cret');
  // A link without a key, or words, give none.
  assert.equal(keyFromInput('http://127.0.0.1:7720/'), '');
  assert.equal(keyFromInput('the key is'), '');
  assert.equal(keyFromInput('   '), '');
});

test('keeps a key the user gave, as the address would have', () => {
  const stored: Record<string, string> = {};
  takePageKey(place(''));
  assert.equal(hasPageKey(), false);
  keepPageKey('given', { setItem: (name, value) => void (stored[name] = value) });
  assert.equal(stored['codeflower-key'], 'given');
  assert.equal(hasPageKey(), true);
  assert.deepEqual(keyHeaders(), { Authorization: 'Bearer given' });
});

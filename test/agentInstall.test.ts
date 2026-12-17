import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentState } from '../src/client/workerConnection.ts';
import { installView } from '../src/web/lib/agentInstall.ts';

const agent = (fields: Partial<AgentState>): AgentState =>
  ({ id: 'codex', name: 'Codex', signedIn: false, credentials: 'agent', running: false, restartPending: false, capabilities: {}, ...fields }) as AgentState;

test('an agent that can run shows no install', () => {
  assert.equal(installView(agent({})), undefined);
});

test('an agent the sandbox cannot install says why, as before', () => {
  assert.deepEqual(installView(agent({ unavailable: 'Claude Code is not installed.' })), {
    tag: "can't run here",
    detail: 'Claude Code is not installed.',
    canInstall: false,
    installing: false
  });
  const view = installView(agent({ unavailable: 'run codeflower agents install codex', install: { available: false, version: '1.0', state: 'none' } }));
  assert.equal(view?.canInstall, false);
  assert.equal(view?.detail, 'run codeflower agents install codex');
});

test('an installable agent offers Install, shows its progress, and its error with Install again', () => {
  const missing = installView(agent({ unavailable: 'x', install: { available: true, version: '0.177.4', state: 'none' } }));
  assert.deepEqual(missing, { tag: 'not installed', detail: 'Codex 0.177.4 is not installed in this sandbox yet.', canInstall: true, installing: false });

  const halfway = installView(
    agent({ unavailable: 'x', install: { available: true, version: '0.177.4', state: 'installing', received: 50 * 2 ** 20, total: 100 * 2 ** 20 } })
  );
  assert.equal(halfway?.detail, 'Installing Codex 0.177.4… 50 MB of 100 MB');
  assert.equal(halfway?.fraction, 0.5);
  assert.equal(halfway?.canInstall, false);
  const starting = installView(agent({ unavailable: 'x', install: { available: true, version: '1', state: 'installing' } }));
  assert.equal(starting?.fraction, undefined);
  assert.equal(starting?.detail, 'Installing Codex 1…');

  const failed = installView(agent({ unavailable: 'x', install: { available: true, version: '1', state: 'error', message: 'no internet' } }));
  assert.equal(failed?.detail, 'Could not install Codex: no internet');
  assert.equal(failed?.canInstall, true);
});

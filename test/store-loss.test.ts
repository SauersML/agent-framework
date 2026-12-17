/**
 * Chronicle says to one open only that a store has lost records it had
 * promised to keep (`recovery().missing`, after 0.8.1). create() passes the
 * sentence on word for word: on stderr at once, so that a create() that fails
 * has said it too, and as an ops alert once the framework is there.
 * agent-framework-recover says it on stderr.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsStore } from '@animalabs/chronicle';
import { AgentFramework, createOfflineRecoveryBranch } from '../src/index.js';
import type { FrameworkConfig } from '../src/types/framework.js';
import { MockMembrane } from './helpers/mock-membrane.js';

const LOSS = '3 records after the last sync are gone, which this store had promised were kept.';
/** What chronicle 0.8.1 reports after a kill during a write. */
const KILLED = {
  truncatedAt: 900, droppedBytes: 124, validRecords: 9, unregisteredStates: [], undecodableStateUpdates: 0, updatesOnMissingBranches: 0,
};

type Alert = (kind: string, agentName: string, message: string) => void;

/** What a start says of its store, on stderr and as alerts, where chronicle's report is `report`. */
async function said(report: unknown, start: (storePath: string) => Promise<void>): Promise<{ lines: string[]; alerts: string[][] }> {
  const lines: string[] = [];
  const alerts: string[][] = [];
  const store = JsStore.prototype as unknown as { recovery: () => unknown };
  const framework = AgentFramework.prototype as unknown as { opsAlert: Alert };
  const { recovery } = store;
  const { opsAlert } = framework;
  const { error } = console;
  const dir = mkdtempSync(join(tmpdir(), 'store-loss-'));
  store.recovery = () => report;
  framework.opsAlert = (...alert) => { alerts.push(alert); };
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    await start(join(dir, 'store'));
  } finally {
    console.error = error;
    framework.opsAlert = opsAlert;
    store.recovery = recovery;
    rmSync(dir, { recursive: true, force: true });
  }
  return { lines: lines.filter((line) => line.startsWith('[store]')), alerts: alerts.filter(([kind]) => kind === 'store-loss') };
}

const create = (store: Pick<FrameworkConfig, 'store' | 'storePath'>): Promise<AgentFramework> => AgentFramework.create({
  ...store,
  membrane: new MockMembrane().asMembrane(),
  agents: [{ name: 'agent', model: 'test-model', systemPrompt: 'test' }],
  modules: [],
});

const started = async (storePath: string): Promise<void> => (await create({ storePath })).stop();

test('a loss that chronicle reports is said on stderr and raised as an ops alert, in its own words', async () => {
  assert.deepEqual(await said({ ...KILLED, missing: LOSS }, started), {
    lines: [`[store] ${LOSS}`],
    alerts: [['store-loss', 'framework', LOSS]],
  });
});

for (const [what, report] of [
  ['a store with nothing to recover', null],
  ["an ordinary kill, from a chronicle that can't tell a loss", KILLED],
  ['an ordinary kill, from one that can', { ...KILLED, missing: null }],
] as const) {
  test(`${what} is no loss`, async () => {
    assert.deepEqual(await said(report, started), { lines: [], alerts: [] });
  });
}

test('a create() that fails has said it on stderr', async () => {
  const { lines } = await said({ ...KILLED, missing: LOSS }, async (storePath) => {
    const store = JsStore.prototype as unknown as { registerState: () => void };
    const { registerState } = store;
    store.registerState = () => { throw new Error('no space left on device'); };
    try {
      await assert.rejects(create({ storePath }), /no space left on device/);
    } finally {
      store.registerState = registerState;
    }
  });
  assert.deepEqual(lines, [`[store] ${LOSS}`]);
});

test('agent-framework-recover says it before anything else, so also when it fails', async () => {
  const heard = await said({ ...KILLED, missing: LOSS }, (storePath) => assert.rejects(
    createOfflineRecoveryBranch({ storePath, agentName: 'agent', messages: 1, dryRun: true }), /history has 0/));
  assert.deepEqual(heard, { lines: [`[store] ${LOSS}`], alerts: [] });
});

test("a store that the caller opened is the caller's to report", async () => {
  const quiet = await said({ ...KILLED, missing: LOSS }, async (path) => {
    const store = JsStore.openOrCreate({ path });
    await (await create({ store })).stop();
    store.close();
  });
  assert.deepEqual(quiet, { lines: [], alerts: [] });
});

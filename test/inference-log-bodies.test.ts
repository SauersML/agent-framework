import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsStore } from '@animalabs/chronicle';
import type { NormalizedResponse } from '@animalabs/membrane';
import { AgentFramework } from '../src/index.js';
import type { FrameworkConfig } from '../src/types/framework.js';
import { createMockResponse, MockMembrane } from './helpers/mock-membrane.js';

const NO_PIECES = 'storeBlobAsync' in JsStore.prototype ? false : 'chronicle 0.6 stores each body whole';

const blobFiles = (storePath: string): string[] => (readdirSync(join(storePath, 'blobs'), { recursive: true }) as string[])
  .map((name) => join(storePath, 'blobs', name))
  .filter((path) => statSync(path).isFile());

/** The store's blob files that hold `text`. */
const blobsHolding = (storePath: string, text: string): string[] =>
  blobFiles(storePath).filter((path) => readFileSync(path).includes(text));

/** Resolves once every body logged so far is stored: chronicle takes them in order. */
const stored = (framework: AgentFramework): Promise<unknown> | undefined =>
  (framework.getStore() as { storeBlobAsync?(content: Buffer, contentType: string): Promise<unknown> })
    .storeBlobAsync?.(Buffer.from('last'), 'text/plain');

const open = (store: Pick<FrameworkConfig, 'store' | 'storePath'>, membrane = new MockMembrane()): Promise<AgentFramework> =>
  AgentFramework.create({ ...store, membrane: membrane.asMembrane(), agents: [], modules: [], syncIntervalMs: 0 });

/** Logs one inference, as the end of each does. */
const log = (framework: AgentFramework, bodies: { request: unknown; response?: unknown }): void =>
  (framework as unknown as { logInference(entry: object): void }).logInference({
    timestamp: 0, agentName: 'worker', requestId: 'r', success: true, durationMs: 1, ...bodies,
  });

const bodiesOf = (framework: AgentFramework, sequence: number, resolve = true): { request: any; response: any } => {
  const { request, response } = framework.getInferenceLog(sequence, resolve)!.entry;
  return { request, response };
};

/** 400 rows of about 1 KB, no two alike, with `tag` in each. */
const rows = (tag: string): object[] => Array.from({ length: 400 }, (_, row) => ({
  role: 'user', content: `${tag} ${Array.from({ length: 100 }, (_, word) => (row * 7919 + word * 104_729).toString(36)).join(' ')}`,
}));

it('a finished turn stores its context once in the inference log', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'af-inference-log-bodies-'));
  const storePath = join(dir, 'store.chronicle');
  const membrane = new MockMembrane();
  const framework = await open({ storePath }, membrane);
  try {
    const context = 'the-context '.repeat(2_000);
    const sent = { model: 'test-model', messages: [{ role: 'user', content: context }, { role: 'user', content: 'a later round' }] };
    const reply = { id: 'msg-1', stop_reason: 'end_turn' };
    framework.start();
    const logged = async (name: string, request: unknown) => {
      membrane.pushResponse(Object.assign(createMockResponse([{ type: 'text', text: 'Done.' }]), {
        raw: { request, response: reply },
      }) as NormalizedResponse);
      const { agent, contextManager } = await framework.createEphemeralAgent({
        name, model: 'test-model', systemPrompt: 'Do the task.', allowedTools: 'all', proseRouting: 'disabled',
      });
      contextManager.addMessage('user', [{ type: 'text', text: context }]);
      await framework.runEphemeralToCompletion(agent, contextManager);
      const { entries, total } = framework.queryInferenceLogs({ agentName: name });
      assert.equal(total, 1);
      await stored(framework);
      return framework.getInferenceLog(entries[0].sequence)!.entry;
    };

    const entry = await logged('worker', sent);
    assert.deepEqual(entry.request, sent, 'the last request sent, every round in it');
    assert.deepEqual(entry.response, { response: reply }, "the provider's reply, without the request again");
    assert.equal(blobsHolding(storePath, context).length, 1, 'one blob holds the context');

    const unnamed = await logged('other', null);
    assert.match(JSON.stringify((unnamed.request as { messages: unknown }).messages), /the-context/,
      'the compiled request, where the reply names none');
  } finally {
    await framework.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a request that repeats the one before stores only what is new, and both read back', { skip: NO_PIECES }, async () => {
  const storePath = mkdtempSync(join(tmpdir(), 'af-inference-log-pieces-'));
  const framework = await open({ storePath });
  try {
    const all = rows('row');
    const requests = [
      { system: 'You are a worker.', messages: all.slice(0, 399) },
      { system: 'You are a careful worker.', messages: all },
    ];
    const sizes: number[] = [];
    for (const [turn, request] of requests.entries()) {
      log(framework, { request });
      await stored(framework);
      assert.deepEqual(bodiesOf(framework, turn).request, request, `request ${turn} reads back`);
      sizes.push(blobFiles(storePath).reduce((sum, path) => sum + statSync(path).size, 0));
    }
    const [first, both] = sizes;
    assert.ok(both - first < first / 4, `the second request added ${both - first} bytes to ${first}`);
  } finally {
    await framework.stop();
    rmSync(storePath, { recursive: true, force: true });
  }
});

it('an entry says of its body that it is still being stored, or was not', async (t) => {
  const storePath = mkdtempSync(join(tmpdir(), 'af-inference-log-under-way-'));
  const framework = await open({ storePath });
  const printed = t.mock.method(console, 'error', () => {});
  try {
    let fail!: (error: Error) => void;
    const store = framework.getStore() as unknown as Record<'storeBlobAsync' | 'storeBlob', unknown>;
    store.storeBlobAsync = () => new Promise((_, reject) => { fail = reject; });
    log(framework, { request: { text: 'made-up-words '.repeat(2_000) } });
    const { blobId } = bodiesOf(framework, 0, false).request;
    assert.deepEqual(bodiesOf(framework, 0).request, { error: 'The body is still being stored', blobId });

    fail(new Error('no space left'));
    await new Promise(setImmediate);
    const missing = 'The body is missing: it was never stored, or its file is gone';
    assert.deepEqual(bodiesOf(framework, 0).request, { error: missing, blobId });

    // chronicle 0.6 throws at once, for one where the same body is there in pieces.
    store.storeBlobAsync = undefined;
    store.storeBlob = () => { throw new Error('a version it cannot read'); };
    log(framework, { request: { text: 'other-words '.repeat(2_000) } });
    await new Promise(setImmediate);
    assert.equal(bodiesOf(framework, 1).request.error, missing);

    const lines = printed.mock.calls.map(({ arguments: words }) => (words as unknown[]).join(' '));
    assert.deepEqual(lines.map((line) => line.replace(/[0-9a-f]{64}/, '#')), [
      "[inference-log] the body # wasn't stored: no space left",
      "[inference-log] the body # wasn't stored: a version it cannot read",
    ], 'each failure is said once, without the text of the body');
  } finally {
    await framework.stop();
    rmSync(storePath, { recursive: true, force: true });
  }
});

it('a stop waits for the bodies, and one that is lost or damaged later hides nothing else', { skip: NO_PIECES }, async () => {
  const storePath = mkdtempSync(join(tmpdir(), 'af-inference-log-stop-'));
  const turns = ['first', 'second'].map((turn) => ({
    request: { messages: rows(`request-${turn}`) }, response: { content: rows(`response-${turn}`) },
  }));
  try {
    const store = JsStore.openOrCreate({ path: storePath });
    let framework = await open({ store });
    // The second turn is logged while the stop waits for the first one's bodies.
    const pieces = store as unknown as { storeBlobAsync(...body: unknown[]): Promise<string> };
    const storeBlobAsync = pieces.storeBlobAsync.bind(store);
    const late = turns.slice(1);
    pieces.storeBlobAsync = async (...body) => {
      const id = await storeBlobAsync(...body);
      for (const turn of late.splice(0)) log(framework, turn);
      return id;
    };
    log(framework, turns[0]);
    const { blobId } = bodiesOf(framework, 0, false).request;
    await framework.stop();
    const last = framework.getInferenceLog(1, false)!.entry.response as { blobId: string };
    assert.ok(store.getBlob(last.blobId), 'the last body is stored when the stop is over, in a store the host has yet to close');
    store.close();

    unlinkSync(blobFiles(storePath).find((path) => path.endsWith(blobId))!);
    const [piece] = blobsHolding(storePath, 'response-second');
    const bytes = readFileSync(piece);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(piece, bytes);

    framework = await open({ storePath });
    const [first, second] = [bodiesOf(framework, 0), bodiesOf(framework, 1)];
    await framework.stop();
    assert.match(first.request.error, /is missing/);
    assert.deepEqual(first.response, turns[0].response);
    assert.deepEqual(second.request, turns[1].request);
    assert.match(second.response.error, /can't be read: /);
  } finally {
    rmSync(storePath, { recursive: true, force: true });
  }
});

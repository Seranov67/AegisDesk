import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUpstashLedger } from '@aegis/ledger-upstash';

const request = { treasuryId:'desk', intentId:'order', fingerprint:'a'.repeat(64), amountMicroUsd:5n, limitMicroUsd:10n, windowKey:'2026-12-04' };

test('adapter sends matching cluster keys and exact integer strings', async () => {
  let received;
  const ledger = createUpstashLedger({
    async eval(script, keys, args) { received = {script, keys, args}; return 'RESERVED'; },
    async get() { return null; }, async set() {},
  });
  assert.equal(await ledger.reserve(request), 'RESERVED');
  assert.ok(received.keys.every(key => key.startsWith('aegis:{desk}:')));
  assert.deepEqual(received.args, ['a'.repeat(64), '5', '10', '2026-12-04', String(Math.floor(Date.parse('2026-12-04T00:00:00Z') / 86400000))]);
});

test('adapter rejects unexpected response and malformed keys', async () => {
  let calls = 0;
  const ledger = createUpstashLedger({
    async eval() { calls++; return ['RESERVED']; },
    async get() { calls++; return null; }, async set() { calls++; },
  });
  await assert.rejects(() => ledger.reserve(request), /LEDGER_UNEXPECTED_REPLY/);
  await assert.rejects(() => ledger.pending('invalid:treasury'), /INVALID_RESERVE_REQUEST/);
  await assert.rejects(() => ledger.spent('desk', '2026-02-30'), /INVALID_WINDOW/);
  assert.equal(calls, 1);
});

const redisWith = (evalResult, getResult = null) => ({ async eval() { return evalResult; }, async get() { return getResult; }, async set() {} });
test('hold(): parses HMGET reply, tolerates numeric amounts, null when missing', async () => {
  const fp = 'b'.repeat(64);
  assert.deepEqual(await createUpstashLedger(redisWith([fp, 5, 'R'])).hold('desk', 'order'), { fingerprint: fp, amountMicroUsd: 5n, state: 'RESERVED' });
  assert.equal((await createUpstashLedger(redisWith([fp, '5', 'C'])).hold('desk', 'order')).state, 'CONFIRMED');
  assert.equal((await createUpstashLedger(redisWith([fp, '5', 'X'])).hold('desk', 'order')).state, 'RELEASED');
  assert.equal(await createUpstashLedger(redisWith([null, null, null])).hold('desk', 'order'), null);
});
test('hold(): malformed replies throw', async () => {
  for (const bad of ['R', [], ['zz', '5', 'R'], ['b'.repeat(64), 'x', 'R'], ['b'.repeat(64), '5', 'Q'], ['b'.repeat(64), '-5', 'R']])
    await assert.rejects(() => createUpstashLedger(redisWith(bad)).hold('desk', 'order'), /LEDGER_UNEXPECTED_REPLY/);
});
test('isLatched(): any stored latch value (string or number) counts; absent does not', async () => {
  assert.equal(await createUpstashLedger(redisWith(null, '1')).isLatched('desk'), true);
  assert.equal(await createUpstashLedger(redisWith(null, 1)).isLatched('desk'), true);
  assert.equal(await createUpstashLedger(redisWith(null, null)).isLatched('desk'), false);
});

test('claimSign: sends cluster keys, validates inputs, rejects unknown replies; hold parses SIGNING', async () => {
  let got; const fp = 'c'.repeat(64);
  const l = createUpstashLedger({ async eval(s, keys, args) { got = { keys, args }; return 'CLAIMED'; }, async get() { return null; }, async set() {} });
  assert.equal(await l.claimSign('desk', 'order', fp, 'worker-1'), 'CLAIMED');
  assert.ok(got.keys.every(x => x.startsWith('aegis:{desk}:'))); assert.deepEqual(got.args, [fp, 'worker-1']);
  await assert.rejects(() => l.claimSign('desk', 'order', 'zz', 'w'), /INVALID_CLAIM_REQUEST/);
  await assert.rejects(() => l.claimSign('desk', 'order', fp, 'w:1'), /INVALID_CLAIM_REQUEST/);
  await assert.rejects(() => createUpstashLedger(redisWith('OK')).claimSign('desk', 'order', fp, 'w'), /LEDGER_UNEXPECTED_REPLY/);
  assert.equal((await createUpstashLedger(redisWith([fp, '5', 'S'])).hold('desk', 'order')).state, 'SIGNING');
});

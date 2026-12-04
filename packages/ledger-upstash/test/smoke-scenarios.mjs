import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createUpstashLedger } from '../dist/index.js';

/**
 * Backend-agnostic ledger scenarios. `redis` needs eval/get/set/del (Upstash client or any adapter).
 * Uses a fresh treasury id and deletes every key it touched, even on failure.
 */
export async function runSmoke(redis, log = console.log) {
  const t = `smoke-${randomBytes(6).toString('hex')}`;
  const day = new Date().toISOString().slice(0, 10), nextDay = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const fp = c => c.repeat(64), L = createUpstashLedger(redis);
  const req = (o = {}) => ({ treasuryId: t, intentId: 'i1', fingerprint: fp('a'), amountMicroUsd: 10n, limitMicroUsd: 100n, windowKey: day, ...o });
  const keys = ['pending', 'latch', `spent:${day}`, `spent:${nextDay}`, ...Array.from({ length: 24 }, (_, i) => `intent:${['i1','i2','last','c1','c2','c3'].concat(Array.from({length:18},(_, j)=>`r${j}`))[i]}`)].map(x => `aegis:{${t}}:${x}`);
  const step = async (name, fn) => { await fn(); log(`ok  ${name}`); };
  let winnerId;
  let heldId;
  try {
    await step('reserve returns plain strings; replay and conflict', async () => {
      assert.equal(await L.reserve(req()), 'RESERVED');
      assert.equal(await L.reserve(req()), 'DUPLICATE_SAME');
      assert.equal(await L.reserve(req({ fingerprint: fp('b') })), 'FINGERPRINT_CONFLICT');
      assert.equal(await L.pending(t), 10n);
    });
    await step('hold() reply shape (array with fp/amt/st) and missing intent', async () => {
      assert.deepEqual(await L.hold(t, 'i1'), { fingerprint: fp('a'), amountMicroUsd: 10n, state: 'RESERVED' });
      assert.equal(await L.hold(t, 'nope'), null);
    });
    await step('claimSign: wrong fingerprint, then 8 concurrent claimants -> exactly one', async () => {
      assert.equal(await L.claimSign(t, 'i1', fp('c'), 'w0'), 'FINGERPRINT_MISMATCH');
      const r = await Promise.all(Array.from({ length: 8 }, (_, i) => L.claimSign(t, 'i1', fp('a'), `w${i + 1}`)));
      assert.equal(r.filter(x => x === 'CLAIMED').length, 1);
      assert.equal(r.filter(x => x === 'ALREADY_CLAIMED').length, 7);
      assert.equal((await L.hold(t, 'i1')).state, 'SIGNING');
    });
    await step('concurrent confirm: one CONFIRMED, rest ALREADY_CONFIRMED; sums exact', async () => {
      const c = { treasuryId: t, intentId: 'i1', actualMicroUsd:8n,receiptDigest:'a'.repeat(64),windowKey: day };
      const r = await Promise.all(Array.from({ length: 6 }, () => L.confirm(c)));
      assert.equal(r.filter(x => x === 'CONFIRMED').length, 1);
      assert.equal(r.filter(x => x === 'ALREADY_CONFIRMED').length, 5);
      assert.equal(await L.pending(t), 0n); assert.equal(await L.spent(t, day), 8n);
      assert.equal(await L.confirm({ ...c, actualMicroUsd: 9n }), 'INVALID_STATE');
      assert.equal(await L.isLatched(t), true);
    });
    // latch is on now; use a clean treasury state for budget races
    await redis.del(`aegis:{${t}}:latch`);
    await step('confirm before claim latches without releasing hold', async () => {
      assert.equal(await L.reserve(req({ intentId: 'c3', amountMicroUsd: 1n })), 'RESERVED');
      assert.equal(await L.confirm({ treasuryId: t, intentId: 'c3', actualMicroUsd:1n,receiptDigest:'a'.repeat(64),windowKey: day }), 'INVALID_STATE');
      assert.equal(await L.pending(t), 1n);
      assert.equal(await L.isLatched(t), true);
      await redis.del(`aegis:{${t}}:latch`);
      assert.equal(await L.release(t, 'c3'), 'RELEASED');
    });
    await step('race for the last budget: 12 reservers, exactly floor(remaining/amount) win', async () => {
      // spent=8, limit 100, amount 10 -> 9 fit (8+90=98), 12 compete
      const r = await Promise.all(Array.from({ length: 12 }, (_, i) => L.reserve(req({ intentId: `r${i}`, fingerprint: fp('d') }))));
      assert.equal(r.filter(x => x === 'RESERVED').length, 9);
      const winners = r.flatMap((outcome, index) => outcome === 'RESERVED' ? [`r${index}`] : []);
      [winnerId, heldId] = winners;
      assert.equal(r.filter(x => x === 'EXCEEDS_BUDGET').length, 3);
      assert.equal(await L.pending(t), 90n);
    });
    await step('release frees a hold once; a caller-chosen window is refused', async () => {
      assert.equal(await L.release(t, winnerId), 'RELEASED'); assert.equal(await L.release(t, winnerId), 'ALREADY_RELEASED');
      assert.equal(await L.pending(t), 80n);
      // spent(day)=8 + pending=80: only amounts <= 12 fit the limit of 100.
      assert.equal(await L.reserve(req({ intentId: 'last', windowKey: nextDay, amountMicroUsd: 21n })), 'WINDOW_MISMATCH');
      assert.equal(await L.reserve(req({ intentId: 'last', amountMicroUsd: 13n })), 'EXCEEDS_BUDGET');
      assert.equal(await L.reserve(req({ intentId: 'last', amountMicroUsd: 12n })), 'RESERVED');
    });
    await step('corrupt counter is refused without touching pending', async () => {
      assert.equal(await L.claimSign(t, heldId, fp('d'), 'worker'), 'CLAIMED');
      await redis.set(`aegis:{${t}}:spent:${day}`, '1.5');
      await assert.rejects(() => L.reserve(req({ intentId: 'c1' })));
      await assert.rejects(() => L.confirm({ treasuryId: t, intentId: heldId, actualMicroUsd:1n,receiptDigest:'a'.repeat(64),windowKey: day }));
      assert.equal(await L.pending(t), 92n);
    });
    await step('latch blocks reserve and claim', async () => {
      await L.latch(t);
      assert.equal(await L.reserve(req({ intentId: 'c2' })), 'LATCHED');
      assert.equal(await L.claimSign(t, heldId, fp('d'), 'w1'), 'LATCHED');
    });
  } finally {
    await redis.del(...keys);
  }
}

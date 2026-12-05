import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { claimForSigning, createMemoryLedger, proposeIntent } from '../../packages/core/dist/index.js';
import { getPolicy } from './server.mjs';

const source = process.argv[2] ?? 'fixture';
const snapshot = await getPolicy(source);
assert.equal(snapshot.ok, true, 'Policy unavailable. Rehearsal stopped.');
console.log('REHEARSAL: simulated transaction and receipt. In-memory ledger.');
console.log('Policy source:', snapshot.source);

const clock = new Date();
const now = () => clock;
const ledger = createMemoryLedger(now);
const deps = { ledger, now, approvals: { verify: async () => false } };
const intent = {
  id: 'rehearsal-wrap', treasuryId: 'demo', network: 'eip155:11155111',
  protocol: 'uniswap-trading-api', action: 'wrap', assetIn: 'ETH', assetOut: 'WETH',
  recipient: '0x0000000000000000000000000000000000000001',
  amountAtomic: 1_000_000_000_000_000n, feeCapAtomic: 100_000_000_000_000n,
  notionalMicroUsd: 3_000_000n, feeCapMicroUsd: 300_000n,
  slippageBps: 0, isDataPurchase: false, policyVersion: snapshot.policy.policyVersion,
  expiresAt: new Date(clock.getTime() + Math.min(60, snapshot.policy.maxIntentTtlSec) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
};

const reservation = await proposeIntent(deps, snapshot.policy, intent, 0);
assert.equal(reservation.state, 'RESERVED', JSON.stringify(reservation));
console.log('Reserved micro-USD:', (await ledger.pending(intent.treasuryId)).toString());

const claim = await claimForSigning(deps, snapshot.policy, intent, undefined, 0, 'rehearsal');
assert.equal(claim.ok, true, JSON.stringify(claim));
const receiptDigest = createHash('sha256').update('MOCK_WRAP:' + claim.fingerprint).digest('hex');
const windowKey = clock.toISOString().slice(0, 10);
const result = await ledger.confirm({
  treasuryId: intent.treasuryId, intentId: intent.id, windowKey,
  actualMicroUsd: 3_150_000n, receiptDigest,
});
assert.equal(result, 'CONFIRMED');
assert.equal(await ledger.pending(intent.treasuryId), 0n);
assert.equal(await ledger.spent(intent.treasuryId, windowKey), 3_150_000n);
console.log('Mock receipt settled. Pending: 0. Confirmed micro-USD: 3150000.');


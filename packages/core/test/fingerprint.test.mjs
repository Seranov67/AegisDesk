import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintIntent } from '@aegis/core';
const intent = {treasuryId:'desk',network:'hedera:testnet',protocol:'bonzo-testnet',action:'supply',assetIn:'HBAR',assetOut:'aHBAR',recipient:'0.0.123',amountAtomic:1n,feeCapAtomic:0n,feeCapMicroUsd:0n,notionalMicroUsd:1n,slippageBps:50,expiresAt:'2026-12-06T12:00:00Z',policyVersion:'v1'};
test('fingerprint is deterministic and binds each field', async()=>{
  const original = await fingerprintIntent(intent);
  assert.match(original,/^[0-9a-f]{64}$/);
  for (const [key,value] of Object.entries(intent)) {
    const changed = typeof value === 'bigint' ? value + 1n : typeof value === 'number' ? value + 1 : value + 'x';
    assert.notEqual(await fingerprintIntent({...intent,[key]:changed}),original,key);
  }
});
test('fingerprint rejects malformed or excessive amounts', async()=>{
  for (const patch of [{recipient:' '},{network:''},{amountAtomic:0n},{amountAtomic:1},{feeCapAtomic:-1n},{feeCapAtomic:10n**78n},{notionalMicroUsd:0n},{slippageBps:-1},{slippageBps:1.5},{slippageBps:10001}]) {
    await assert.rejects(()=>fingerprintIntent({...intent,...patch}),/INVALID_FINGERPRINT_INTENT/);
  }
});

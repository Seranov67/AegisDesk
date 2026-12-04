import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryLedger,reserveOutcomeToReason,MAX_LEDGER_MICRO_USD} from '@aegis/core';
const fp = c => c.repeat(64), W = '2026-12-04', T = 'treasury-1';
const NOW = () => new Date(`${W}T12:00:00Z`);
const req = (o = {}) => ({treasuryId:T,intentId:'i1',fingerprint:fp('a'),amountMicroUsd:25_000_000n,limitMicroUsd:150_000_000n,windowKey:W,...o});

test('reserve then same-fingerprint replay does not reserve twice',async()=>{const l=createMemoryLedger(NOW);assert.equal(await l.reserve(req()),'RESERVED');assert.equal(await l.reserve(req()),'DUPLICATE_SAME');assert.equal(await l.pending(T),25_000_000n);assert.equal(await l.spent(T,W),0n)});
test('reused id with different fingerprint conflicts',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());assert.equal(await l.reserve(req({fingerprint:fp('b')})),'FINGERPRINT_CONFLICT')});
test('budget boundary: equality allowed, +1 refused',async()=>{const l=createMemoryLedger(NOW);assert.equal(await l.reserve(req({intentId:'a',amountMicroUsd:150_000_000n})),'RESERVED');assert.equal(await l.reserve(req({intentId:'b',amountMicroUsd:1n})),'EXCEEDS_BUDGET');const l2=createMemoryLedger(NOW);await l2.reserve(req({intentId:'a',amountMicroUsd:125_000_000n}));assert.equal(await l2.reserve(req({intentId:'b'})),'RESERVED');assert.equal(await l2.reserve(req({intentId:'c',amountMicroUsd:1n})),'EXCEEDS_BUDGET')});
test('two racing requests for the last budget: exactly one wins',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req({intentId:'seed',amountMicroUsd:125_000_000n}));const r=await Promise.all([l.reserve(req({intentId:'x'})),l.reserve(req({intentId:'y',fingerprint:fp('c')}))]);assert.deepEqual(r.filter(x=>x==='RESERVED').length,1);assert.equal(await l.pending(T),150_000_000n)});
test('refused reservation leaves no trace and id stays usable',async()=>{const l=createMemoryLedger(NOW);assert.equal(await l.reserve(req({amountMicroUsd:151_000_000n})),'EXCEEDS_BUDGET');assert.equal(await l.reserve(req()),'RESERVED')});
test('latch blocks everything, including replays',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());await l.latch(T);assert.equal(await l.reserve(req()),'LATCHED');assert.equal(await l.reserve(req({intentId:'n'})),'LATCHED');assert.equal(await createMemoryLedger(NOW).reserve(req({treasuryId:'other'})),'RESERVED')});
test('unresolved hold from a previous day still counts in the next day (regression)',async()=>{let now=new Date(`${W}T12:00:00Z`);const l=createMemoryLedger(()=>now);await l.reserve(req({amountMicroUsd:150_000_000n}));now=new Date('2026-12-05T12:00:00Z');assert.equal(await l.reserve(req({intentId:'n',windowKey:'2026-12-05',amountMicroUsd:1n})),'EXCEEDS_BUDGET')});
test('confirmed spend rolls off with the window, pending does not',async()=>{let now=new Date(`${W}T12:00:00Z`);const l=createMemoryLedger(()=>now);await l.reserve(req({amountMicroUsd:150_000_000n}));await l.claimSign(T,'i1',fp('a'),'w1');assert.equal(await l.confirm({treasuryId:T,intentId:'i1',actualMicroUsd:150_000_000n,receiptDigest:'a'.repeat(64),windowKey:W}),'CONFIRMED');assert.equal(await l.pending(T),0n);assert.equal(await l.reserve(req({intentId:'n',windowKey:W,amountMicroUsd:1n})),'EXCEEDS_BUDGET');now=new Date('2026-12-05T12:00:00Z');assert.equal(await l.reserve(req({intentId:'n',windowKey:'2026-12-05',amountMicroUsd:150_000_000n})),'RESERVED')});
test('invalid requests throw',async()=>{const l=createMemoryLedger(NOW);for(const bad of [{amountMicroUsd:0n},{amountMicroUsd:-1n},{amountMicroUsd:25},{amountMicroUsd:MAX_LEDGER_MICRO_USD+1n},{limitMicroUsd:0n},{fingerprint:'abc'},{intentId:''},{intentId:'a:b'},{treasuryId:'x y'},{windowKey:'2026-12-4'}]) await assert.rejects(()=>l.reserve(req(bad)),/INVALID_RESERVE_REQUEST/)});
test('outcome to reason: only RESERVED is NONE',()=>{assert.equal(reserveOutcomeToReason('RESERVED'),'NONE');assert.equal(reserveOutcomeToReason('EXCEEDS_BUDGET'),'EXCEEDS_DAILY_BUDGET');assert.equal(reserveOutcomeToReason('WINDOW_MISMATCH'),'INTENT_EXPIRED');for(const o of ['DUPLICATE_SAME','FINGERPRINT_CONFLICT','LATCHED']) assert.equal(reserveOutcomeToReason(o),'DUPLICATE_OR_LATCHED_INTENT')});

const C = (o={}) => ({treasuryId:T,intentId:'i1',actualMicroUsd:25_000_000n,receiptDigest:'a'.repeat(64),windowKey:W,...o});
test('confirm moves hold to spend, is idempotent, conflicting evidence latches',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());await l.claimSign(T,'i1',fp('a'),'w1');assert.equal(await l.confirm(C()),'CONFIRMED');assert.equal(await l.spent(T,W),25_000_000n);assert.equal(await l.pending(T),0n);assert.equal(await l.confirm(C()),'ALREADY_CONFIRMED');assert.equal(await l.spent(T,W),25_000_000n);assert.equal(await l.confirm(C({actualMicroUsd:1n})),'INVALID_STATE');assert.equal(await l.reserve(req({intentId:'z'})),'LATCHED')});
test('revert with fee: confirm with actual below hold frees the rest; zero fee allowed',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());await l.claimSign(T,'i1',fp('a'),'w1');assert.equal(await l.confirm(C({actualMicroUsd:0n})),'CONFIRMED');assert.equal(await l.pending(T),0n);assert.equal(await l.spent(T,W),0n)});
test('overrun records full actual spend and latches',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());await l.claimSign(T,'i1',fp('a'),'w1');assert.equal(await l.confirm(C({actualMicroUsd:30_000_000n})),'CONFIRMED_OVERRUN');assert.equal(await l.spent(T,W),30_000_000n);assert.equal(await l.reserve(req({intentId:'z'})),'LATCHED')});
test('release frees the hold once; contradicting settlement latches',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());assert.equal(await l.release(T,'i1'),'RELEASED');assert.equal(await l.pending(T),0n);assert.equal(await l.release(T,'i1'),'ALREADY_RELEASED');assert.equal(await l.pending(T),0n);assert.equal(await l.confirm(C()),'INVALID_STATE');assert.equal(await l.reserve(req({intentId:'z'})),'LATCHED');const l2=createMemoryLedger(NOW);await l2.reserve(req());await l2.claimSign(T,'i1',fp('a'),'w1');await l2.confirm(C());assert.equal(await l2.release(T,'i1'),'INVALID_STATE')});
test('indeterminate: no settle call keeps the hold indefinitely',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req({amountMicroUsd:150_000_000n}));assert.equal(await l.pending(T),150_000_000n);assert.equal(await l.reserve(req({intentId:'n',windowKey:W,amountMicroUsd:1n})),'EXCEEDS_BUDGET')});
test('settle on unknown intent and invalid confirm inputs',async()=>{const l=createMemoryLedger(NOW);assert.equal(await l.confirm(C()),'NOT_FOUND');assert.equal(await l.release(T,'nope'),'NOT_FOUND');for(const bad of [{actualMicroUsd:-1n},{actualMicroUsd:1},{actualMicroUsd:MAX_LEDGER_MICRO_USD+1n},{windowKey:'x'}]) await assert.rejects(()=>l.confirm(C(bad)),/INVALID_CONFIRM_REQUEST/);await assert.rejects(()=>l.release('a b','i1'),/INVALID_RESERVE_REQUEST/)});

test('confirmed intent ignores later window claims; a different amount is conflicting evidence',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());await l.claimSign(T,'i1',fp('a'),'w1');await l.confirm(C());assert.equal(await l.confirm(C({windowKey:'2026-12-05'})),'ALREADY_CONFIRMED');assert.equal(await l.isLatched(T),false);const l2=createMemoryLedger(NOW);await l2.reserve(req());await l2.claimSign(T,'i1',fp('a'),'w1');await l2.confirm(C());assert.equal(await l2.confirm(C({actualMicroUsd:26_000_000n})),'INVALID_STATE');assert.equal(await l2.isLatched(T),true);assert.equal(await l2.reserve(req({intentId:'next'})),'LATCHED')});

test('invalid calendar dates and treasury identifiers are rejected',async()=>{const l=createMemoryLedger(NOW);await assert.rejects(()=>l.reserve(req({windowKey:'2026-02-30'})),/INVALID_RESERVE_REQUEST/);await assert.rejects(()=>l.confirm(C({windowKey:'2026-13-01'})),/INVALID_CONFIRM_REQUEST/);await assert.rejects(()=>l.latch('a:b'),/INVALID_RESERVE_REQUEST/)});

test('hold() and isLatched() expose real intent state',async()=>{const l=createMemoryLedger(NOW);assert.equal(await l.hold(T,'i1'),null);await l.reserve(req());assert.deepEqual(await l.hold(T,'i1'),{fingerprint:fp('a'),amountMicroUsd:25_000_000n,state:'RESERVED'});await l.claimSign(T,'i1',fp('a'),'w1');await l.confirm(C());assert.equal((await l.hold(T,'i1')).state,'CONFIRMED');await l.reserve(req({intentId:'i2'}));await l.release(T,'i2');assert.equal((await l.hold(T,'i2')).state,'RELEASED');assert.equal(await l.isLatched(T),false);await l.latch(T);assert.equal(await l.isLatched(T),true);await assert.rejects(()=>l.hold('a b','i1'),/INVALID_RESERVE_REQUEST/)});

test('claimSign is one-shot, fingerprint-bound, blocked by latch, and settles from SIGNING',async()=>{
  const l=createMemoryLedger(NOW);
  assert.equal(await l.claimSign(T,'i1',fp('a'),'w1'),'NOT_FOUND');
  await l.reserve(req());
  assert.equal(await l.claimSign(T,'i1',fp('b'),'w1'),'FINGERPRINT_MISMATCH');
  const r=await Promise.all(['w1','w2','w3','w4'].map(w=>l.claimSign(T,'i1',fp('a'),w)));
  assert.equal(r.filter(x=>x==='CLAIMED').length,1);assert.equal(r.filter(x=>x==='ALREADY_CLAIMED').length,3);
  assert.equal(await l.claimSign(T,'i1',fp('a'),'w1'),'ALREADY_CLAIMED');
  assert.equal((await l.hold(T,'i1')).state,'SIGNING');assert.equal(await l.pending(T),25_000_000n);
  assert.equal(await l.reserve(req()),'DUPLICATE_SAME');
  assert.equal(await l.confirm(C()),'CONFIRMED');assert.equal(await l.claimSign(T,'i1',fp('a'),'w9'),'NOT_RESERVED');
  const l2=createMemoryLedger(NOW);await l2.reserve(req());await l2.claimSign(T,'i1',fp('a'),'w1');assert.equal(await l2.release(T,'i1'),'INVALID_STATE');assert.equal(await l2.pending(T),25_000_000n);assert.equal((await l2.hold(T,'i1')).state,'SIGNING');
  const l3=createMemoryLedger(NOW);await l3.reserve(req());await l3.latch(T);assert.equal(await l3.claimSign(T,'i1',fp('a'),'w1'),'LATCHED');
  for (const bad of [['a b','i1',fp('a'),'w'],[T,'i1','abc','w'],[T,'i1',fp('a'),'w:1'],[T,'i1',fp('a'),'']]) await assert.rejects(()=>l3.claimSign(...bad),/INVALID_/);
});

test('confirm before signing latches and preserves pending',async()=>{const l=createMemoryLedger(NOW);await l.reserve(req());assert.equal(await l.confirm(C()),'INVALID_STATE');assert.equal(await l.pending(T),25_000_000n);assert.equal(await l.isLatched(T),true)});

test('reserve and confirm require the ledger-authoritative day',async()=>{
  let now=new Date(`${W}T12:00:00Z`);const l=createMemoryLedger(()=>now);
  assert.equal(await l.reserve(req({windowKey:'2026-12-05'})),'WINDOW_MISMATCH');
  assert.equal(await l.reserve(req({windowKey:'2026-12-03'})),'WINDOW_MISMATCH');
  assert.equal(await l.reserve(req()),'RESERVED');
  await l.claimSign(T,'i1',fp('a'),'w1');
  assert.equal(await l.confirm(C({windowKey:'2026-12-05'})),'WINDOW_MISMATCH');
  assert.equal((await l.hold(T,'i1')).state,'SIGNING');assert.equal(await l.isLatched(T),false);assert.equal(await l.pending(T),25_000_000n);
  now=new Date('2026-12-05T00:00:00Z');
  assert.equal(await l.confirm(C({windowKey:'2026-12-05'})),'CONFIRMED');
  assert.equal(await l.spent(T,W),0n);assert.equal(await l.spent(T,'2026-12-05'),25_000_000n);
  now=new Date('2026-12-06T00:00:00Z');
  assert.equal(await l.confirm(C({windowKey:'2026-12-06'})),'ALREADY_CONFIRMED');
});
test('an unusable ledger clock fails closed',async()=>{const l=createMemoryLedger(()=>new Date('invalid'));assert.equal(await l.reserve(req()),'WINDOW_MISMATCH')});

test('equal amount with different receipt identity latches without changing spend', async () => {
  const ledger = createMemoryLedger(NOW);
  await ledger.reserve(req());
  await ledger.claimSign(T, 'i1', fp('a'), 'w1');
  assert.equal(await ledger.confirm(C()), 'CONFIRMED');
  assert.equal(await ledger.confirm(C({receiptDigest:'b'.repeat(64)})), 'INVALID_STATE');
  assert.equal(await ledger.spent(T, W), C().actualMicroUsd);
  assert.equal(await ledger.isLatched(T), true);
});

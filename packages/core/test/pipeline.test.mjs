import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePolicy,createMemoryLedger,fingerprintIntent,proposeIntent,approveIntent,assertSignable} from '@aegis/core';
const records = {'aegis.policy.killSwitch':'false','aegis.policy.maxTradeMicroUsd':'25000000','aegis.policy.approvalCeilingMicroUsd':'200000000','aegis.policy.dailyBudgetMicroUsd':'150000000','aegis.policy.maxX402FeeMicroUsd':'100000','aegis.policy.maxSlippageBps':'100','aegis.policy.priceMaxAgeSec':'60','aegis.policy.allowedProtocols':'bonzo-testnet,hedera-x402-feed','aegis.policy.policyVersion':'v1','aegis.policy.allowedNetworks':'hedera:testnet','aegis.policy.maxIntentTtlSec':'300','aegis.policy.approvalMaxAgeSec':'900'};
const policy = parsePolicy(records);
const NOW = new Date('2026-12-04T12:00:00Z'), T = 'desk';
const intent = (o={}) => ({id:'i1',protocol:'bonzo-testnet',notionalMicroUsd:10_000_000n,slippageBps:50,isDataPurchase:false,treasuryId:T,network:'hedera:testnet',action:'supply',assetIn:'HBAR',assetOut:'aHBAR',recipient:'0.0.123',amountAtomic:100n,feeCapAtomic:1n,feeCapMicroUsd:0n,expiresAt:'2026-12-04T12:03:00Z',policyVersion:'v1',...o});
const mk = (verify = async()=>true, now = NOW) => ({ledger:createMemoryLedger(()=>NOW),approvals:{verify},now:()=>now});
const approval = async (i,o={}) => ({intentId:i.id,fingerprint:await fingerprintIntent(i),approverId:'ops',approvedAt:'2026-12-04T11:59:00Z',expiresAt:'2026-12-04T12:10:00Z',proof:'sig',...o});
const BIG = {notionalMicroUsd:30_000_000n,amountAtomic:300n};

test('policy parsing includes the binding fields',()=>{assert.equal(policy.policyVersion,'v1');assert.deepEqual(policy.allowedNetworks,['hedera:testnet'])});
test('small intent: evaluate then reserve, hold matches fingerprint',async()=>{
  const d=mk(), i=intent(), r=await proposeIntent(d,policy,i,5);
  assert.equal(r.state,'RESERVED'); assert.equal(r.fingerprint,await fingerprintIntent(i));
  assert.equal(await d.ledger.pending(T),10_000_000n);
  assert.deepEqual(await d.ledger.hold(T,'i1'),{fingerprint:r.fingerprint,amountMicroUsd:10_000_000n,state:'RESERVED'});
});
test('replay is rejected, never reported as a fresh reservation',async()=>{const d=mk();await proposeIntent(d,policy,intent(),5);const r=await proposeIntent(d,policy,intent(),5);assert.equal(r.state,'REJECTED');assert.equal(r.reason,'DUPLICATE_OR_LATCHED_INTENT');assert.equal(await d.ledger.pending(T),10_000_000n)});
test('same id with different terms conflicts',async()=>{const d=mk();await proposeIntent(d,policy,intent(),5);const r=await proposeIntent(d,policy,intent({recipient:'0.0.999'}),5);assert.equal(r.reason,'DUPLICATE_OR_LATCHED_INTENT')});
test('above autonomous limit escalates without reserving',async()=>{const d=mk(),r=await proposeIntent(d,policy,intent(BIG),5);assert.equal(r.state,'AWAITING_HUMAN');assert.equal(await d.ledger.pending(T),0n)});
test('evaluate rejections pass through (stale price, slippage, protocol)',async()=>{const d=mk();assert.equal((await proposeIntent(d,policy,intent(),61)).reason,'PRICE_STALE');assert.equal((await proposeIntent(d,policy,intent({slippageBps:101}),5)).reason,'SLIPPAGE_EXCEEDS_POLICY');assert.equal((await proposeIntent(d,null,intent(),5)).reason,'ENS_UNAVAILABLE_OR_INVALID');assert.equal(await d.ledger.pending(T),0n)});
test('binding checks: network, epoch, expiry, ttl, malformed fields',async()=>{
  const d=mk();
  for (const [patch,reason] of [[{network:'eip155:1'},'NETWORK_NOT_ALLOWLISTED'],[{policyVersion:'v2'},'ENS_EPOCH_CHANGED'],[{expiresAt:'2026-12-04T11:59:59Z'},'INTENT_EXPIRED'],[{expiresAt:'2026-12-04T12:05:01Z'},'INVALID_INPUT'],[{expiresAt:'tomorrow'},'INVALID_INPUT'],[{recipient:' '},'INVALID_INPUT'],[{id:'a:b'},'INVALID_INPUT']]) assert.equal((await proposeIntent(d,policy,intent(patch),5)).reason,reason,Object.keys(patch)[0]);
  assert.equal(await d.ledger.pending(T),0n);
});
test('racing proposals for the last budget: exactly one reserved',async()=>{
  const d=mk();await proposeIntent(d,policy,intent({id:'seed',notionalMicroUsd:25_000_000n,amountAtomic:250n}),5);
  for (const id of ['s2','s3','s4','s5']) await proposeIntent(d,policy,intent({id,notionalMicroUsd:25_000_000n,amountAtomic:250n}),5);
  const rs=await Promise.all(['x','y'].map(id=>proposeIntent(d,policy,intent({id,notionalMicroUsd:25_000_000n,amountAtomic:BigInt(id==='x'?1:2)}),5)));
  assert.equal(rs.filter(r=>r.state==='RESERVED').length,1);assert.equal(await d.ledger.pending(T),150_000_000n);
});

test('approval flow: valid approval reserves; autonomous-size intents need none',async()=>{
  const d=mk(),i=intent(BIG);
  assert.equal((await approveIntent(d,policy,i,await approval(i),5)).state,'RESERVED');
  assert.equal(await d.ledger.pending(T),30_000_000n);
  const small=intent({id:'s'});assert.equal((await approveIntent(d,policy,small,await approval(small),5)).reason,'INVALID_INPUT');
});
test('approval must be authentic, bound, fresh, and in time',async()=>{
  const i=intent(BIG), good=await approval(i);
  const cases=[[mk(async()=>false),good],[mk(async()=>{throw new Error('x')}),good],[mk(),{...good,fingerprint:'0'.repeat(64)}],[mk(),{...good,intentId:'other'}],[mk(),{...good,expiresAt:'2026-12-04T12:00:00Z'}],[mk(),{...good,approvedAt:'2026-12-04T12:00:01Z'}],[mk(),{...good,approvedAt:'2026-12-04T11:00:00Z',expiresAt:'2026-12-04T12:30:00Z'}],[mk(),{...good,approverId:' '}],[mk(),{...good,proof:''}],[mk(),undefined]];
  for (const [d,a] of cases) {assert.deepEqual([(await approveIntent(d,policy,i,a,5)).reason,await d.ledger.pending(T)],['APPROVAL_INVALID',0n])}
  const changed=intent({...BIG,recipient:'0.0.999'});assert.equal((await approveIntent(mk(),policy,changed,good,5)).reason,'APPROVAL_INVALID');
});
test('approval cannot override the hard ceiling or budget',async()=>{const d=mk(),i=intent({notionalMicroUsd:200_000_001n,amountAtomic:5n});assert.equal((await approveIntent(d,policy,i,await approval(i),5)).reason,'EXCEEDS_HARD_CEILING')});

test('assertSignable: reserved intent with matching terms passes',async()=>{const d=mk(),i=intent();await proposeIntent(d,policy,i,5);const s=await assertSignable(d,policy,i,undefined,5);assert.equal(s.ok,true);assert.equal(s.fingerprint,await fingerprintIntent(i))});
test('assertSignable: no hold, changed calldata terms, wrong amount',async()=>{
  const d=mk(),i=intent();assert.equal((await assertSignable(d,policy,i,undefined,5)).reason,'INVALID_INPUT');
  await proposeIntent(d,policy,i,5);
  for (const patch of [{recipient:'0.0.999'},{amountAtomic:101n},{feeCapAtomic:2n},{slippageBps:51},{assetOut:'x'},{notionalMicroUsd:11_000_000n}]) assert.equal((await assertSignable(d,policy,{...i,...patch},undefined,5)).reason,'CALLDATA_MISMATCH',Object.keys(patch)[0]);
});
test('assertSignable: settled, released or latched holds are not signable',async()=>{
  const i=intent();
  let d=mk();await proposeIntent(d,policy,i,5);await d.ledger.release(T,'i1');assert.equal((await assertSignable(d,policy,i,undefined,5)).reason,'DUPLICATE_OR_LATCHED_INTENT');
  d=mk();await proposeIntent(d,policy,i,5);await d.ledger.confirm({treasuryId:T,intentId:'i1',actualMicroUsd:1n,receiptDigest:'a'.repeat(64),windowKey:'2026-12-04'});assert.equal((await assertSignable(d,policy,i,undefined,5)).ok,false);
  d=mk();await proposeIntent(d,policy,i,5);await d.ledger.latch(T);assert.equal((await assertSignable(d,policy,i,undefined,5)).reason,'DUPLICATE_OR_LATCHED_INTENT');
});
test('assertSignable: expiry, stale quote, policy change, kill switch',async()=>{
  const i=intent(),d=mk();await proposeIntent(d,policy,i,5);
  assert.equal((await assertSignable({...d,now:()=>new Date('2026-12-04T12:03:00Z')},policy,i,undefined,5)).reason,'INTENT_EXPIRED');
  assert.equal((await assertSignable(d,policy,i,undefined,61)).reason,'PRICE_STALE');
  assert.equal((await assertSignable(d,{...policy,policyVersion:'v2'},i,undefined,5)).reason,'ENS_EPOCH_CHANGED');
  assert.equal((await assertSignable(d,{...policy,killSwitch:true},i,undefined,5)).reason,'ENS_UNAVAILABLE_OR_INVALID');
  assert.equal((await assertSignable(d,{...policy,slippageBps:1,maxSlippageBps:10},i,undefined,5)).reason,'SLIPPAGE_EXCEEDS_POLICY');
  assert.equal((await assertSignable(d,null,i,undefined,5)).reason,'ENS_UNAVAILABLE_OR_INVALID');
});
test('assertSignable: escalated intent needs a fresh bound approval at signing time too',async()=>{
  const d=mk(),i=intent(BIG),a=await approval(i);await approveIntent(d,policy,i,a,5);
  assert.equal((await assertSignable(d,policy,i,undefined,5)).reason,'APPROVAL_INVALID');
  assert.equal((await assertSignable(d,policy,i,{...a,fingerprint:'1'.repeat(64)},5)).reason,'APPROVAL_INVALID');
  assert.equal((await assertSignable({...d,now:()=>new Date('2026-12-04T12:02:00Z')},policy,i,a,5)).ok,true);
  assert.equal((await assertSignable({...d,approvals:{verify:async()=>false}},policy,i,a,5)).reason,'APPROVAL_INVALID');
});
test('assertSignable: own hold does not count against its own budget',async()=>{
  const d=mk(),i=intent({notionalMicroUsd:25_000_000n,amountAtomic:250n});
  for (const id of ['a','b','c','d','e']) await proposeIntent(d,policy,intent({id,notionalMicroUsd:25_000_000n,amountAtomic:BigInt(id.charCodeAt(0))}),5);
  await proposeIntent(d,policy,i,5);assert.equal(await d.ledger.pending(T),150_000_000n);
  assert.equal((await assertSignable(d,policy,i,undefined,5)).ok,true);
});

test('signability rejects inconsistent pending total', async () => {
  const deps = mk();
  const ledger = deps.ledger;
  const item = intent();
  const proposed = await proposeIntent(deps, policy, item, 0);
  assert.equal(proposed.state, 'RESERVED');
  const inconsistent = { ...ledger, pending: async () => 0n };
  const result = await assertSignable({ ...deps, ledger: inconsistent }, policy, item, undefined, 0);
  assert.equal(result.ok, false);
});

import {claimForSigning} from '@aegis/core';
test('claimForSigning: exactly one of several executors wins the hold; retries are refused',async()=>{
  const d=mk(),i=intent();await proposeIntent(d,policy,i,5);
  const rs=await Promise.all(['w1','w2','w3'].map(w=>claimForSigning(d,policy,i,undefined,5,w)));
  assert.equal(rs.filter(r=>r.ok).length,1);
  assert.ok(rs.filter(r=>!r.ok).every(r=>r.reason==='DUPLICATE_OR_LATCHED_INTENT'));
  assert.equal((await claimForSigning(d,policy,i,undefined,5,'w1')).reason,'DUPLICATE_OR_LATCHED_INTENT');
  assert.equal((await d.ledger.hold(T,'i1')).state,'SIGNING');assert.equal(await d.ledger.pending(T),10_000_000n);
});
test('claimForSigning: failed preflight never claims; escalated intent needs approval',async()=>{
  const d=mk(),i=intent();await proposeIntent(d,policy,i,5);
  assert.equal((await claimForSigning(d,policy,{...i,recipient:'0.0.999'},undefined,5,'w1')).reason,'CALLDATA_MISMATCH');
  assert.equal((await claimForSigning(d,policy,i,undefined,61,'w1')).reason,'PRICE_STALE');
  assert.equal((await d.ledger.hold(T,'i1')).state,'RESERVED');
  const e=mk(),b=intent(BIG),a=await approval(b);await approveIntent(e,policy,b,a,5);
  assert.equal((await claimForSigning(e,policy,b,undefined,5,'w1')).reason,'APPROVAL_INVALID');
  assert.equal((await e.ledger.hold(T,'i1')).state,'RESERVED');
  assert.equal((await claimForSigning(e,policy,b,a,5,'w1')).ok,true);
});
test('claimForSigning: ledger error means no signing',async()=>{
  const d=mk(),i=intent();await proposeIntent(d,policy,i,5);
  await assert.rejects(()=>claimForSigning({...d,ledger:{...d.ledger,claimSign:async()=>{throw new Error('LEDGER_UNEXPECTED_REPLY')}}},policy,i,undefined,5,'w1'),/LEDGER_UNEXPECTED_REPLY/);
});

test('fee cap is bound and reserved with notional; settlement within cap is not an overrun',async()=>{
  const d=mk(),i=intent({feeCapMicroUsd:1_000_000n});
  const proposal=await proposeIntent(d,policy,i,5);
  assert.equal(proposal.state,'RESERVED');
  assert.equal(await d.ledger.pending(T),11_000_000n);
  assert.equal((await assertSignable(d,policy,{...i,feeCapMicroUsd:500_000n},undefined,5)).reason,'CALLDATA_MISMATCH');
  assert.equal((await claimForSigning(d,policy,i,undefined,5,'worker')).ok,true);
  assert.equal(await d.ledger.confirm({treasuryId:T,intentId:i.id,actualMicroUsd:10_500_000n,receiptDigest:'a'.repeat(64),windowKey:'2026-12-04'}),'CONFIRMED');
});

test('claim refuses expiry during approval verification and preserves reservation',async()=>{
  let now=new Date('2026-12-04T12:00:00Z');
  let advance=false;
  const d={ledger:createMemoryLedger(()=>NOW),approvals:{verify:async()=>{if(advance) now=new Date('2026-12-04T12:00:02Z');return true}},now:()=>now};
  const i=intent({...BIG,expiresAt:'2026-12-04T12:00:01Z'});
  const a=await approval(i,{expiresAt:'2026-12-04T12:00:01Z'});
  assert.equal((await approveIntent(d,policy,i,a,5)).state,'RESERVED');
  advance=true;
  assert.equal((await claimForSigning(d,policy,i,a,5,'w1')).ok,false);
  assert.equal((await d.ledger.hold(T,i.id)).state,'RESERVED');
});
test('claim expiring during ledger call latches and keeps signing hold',async()=>{
  let now=new Date('2026-12-04T12:00:00Z');
  const d={...mk(),now:()=>now}; const i=intent({expiresAt:'2026-12-04T12:00:01Z'});
  await proposeIntent(d,policy,i,5); const claim=d.ledger.claimSign;
  d.ledger.claimSign=async (...args)=>{const result=await claim(...args);now=new Date('2026-12-04T12:00:02Z');return result};
  assert.equal((await claimForSigning(d,policy,i,undefined,5,'w1')).ok,false);
  assert.equal((await d.ledger.hold(T,i.id)).state,'SIGNING'); assert.equal(await d.ledger.isLatched(T),true);
});

test('claim refuses when approval alone expires during verification',async()=>{
  let now=new Date('2026-12-04T12:00:00Z'), advance=false;
  const d={ledger:createMemoryLedger(()=>NOW),approvals:{verify:async()=>{if(advance) now=new Date('2026-12-04T12:00:02Z');return true}},now:()=>now};
  const i=intent(BIG), a=await approval(i,{expiresAt:'2026-12-04T12:00:01Z'});
  assert.equal((await approveIntent(d,policy,i,a,5)).state,'RESERVED'); advance=true;
  assert.equal((await claimForSigning(d,policy,i,a,5,'w1')).ok,false);
  assert.equal((await d.ledger.hold(T,i.id)).state,'RESERVED');
});

test('approval reserve uses snapshot despite caller mutation during verification',async()=>{
  const i=intent(BIG), a=await approval(i); let observed;
  const d=mk(async value=>{ observed=value; i.notionalMicroUsd=1n; i.recipient='changed'; a.proof='changed'; return true; });
  const r=await approveIntent(d,policy,i,a,5);
  assert.equal(r.state,'RESERVED'); assert.equal(await d.ledger.pending(T),30_000_000n);
  assert.equal(observed.proof,'sig'); assert.equal(Object.isFrozen(observed),true);
});

test('approval that expires during verification does not create a reserve',async()=>{
  let now=new Date('2026-12-04T12:00:00Z');
  const i=intent(BIG), a=await approval(i,{expiresAt:'2026-12-04T12:00:01Z'});
  const d={ledger:createMemoryLedger(()=>NOW),now:()=>now,approvals:{verify:async()=>{now=new Date('2026-12-04T12:00:02Z');return true}}};
  assert.equal((await approveIntent(d,policy,i,a,5)).reason,'APPROVAL_INVALID');
  assert.equal(await d.ledger.pending(T),0n);
});

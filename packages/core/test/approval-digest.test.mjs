import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifiedApprovalDigest } from '../dist/approval-digest.js';
const source = {intentId:'order',fingerprint:'a'.repeat(64),approverId:'operator',approvedAt:'2026-12-04T12:00:00Z',expiresAt:'2026-12-04T12:05:00Z',proof:'signed-proof'};
const allow = {verify:async()=>true};
test('approval digest binds treasury and every approval field',async()=>{
  const baseline=await verifiedApprovalDigest('desk',source,allow); assert.match(baseline,/^[0-9a-f]{64}$/);
  assert.notEqual(await verifiedApprovalDigest('other',source,allow),baseline);
  for(const [key,value] of Object.entries({intentId:'other',fingerprint:'b'.repeat(64),approverId:'other',approvedAt:'2026-12-04T12:00:01Z',expiresAt:'2026-12-04T12:04:00Z',proof:'other'})) assert.notEqual(await verifiedApprovalDigest('desk',{...source,[key]:value},allow),baseline,key);
});
test('rejected verifier, malformed fields and mutation cannot produce an unverified digest',async()=>{
  assert.equal(await verifiedApprovalDigest('desk',source,{verify:async()=>false}),null);
  assert.equal(await verifiedApprovalDigest('desk',{...source,expiresAt:source.approvedAt},allow),null);
  const mutable={...source}, expected=await verifiedApprovalDigest('desk',mutable,allow);
  const actual=await verifiedApprovalDigest('desk',mutable,{verify:async snapshot=>{mutable.proof='changed'; assert.equal(Object.isFrozen(snapshot),true);return true}});
  assert.equal(actual,expected);
});

test('verifier receives immutable treasury context and can reject cross-treasury replay',async()=>{
  const verifier={verify:async (approval,context)=>{assert.equal(Object.isFrozen(context),true); return context.treasuryId==='desk'}};
  assert.match(await verifiedApprovalDigest('desk',source,verifier),/^[0-9a-f]{64}$/);
  assert.equal(await verifiedApprovalDigest('other',source,verifier),null);
});

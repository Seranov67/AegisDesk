import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reserveApprovedV2,claimApprovedV2 } from '../dist/experimental-v2-flow.js';
const req={treasuryId:'desk',intentId:'order',fingerprint:'a'.repeat(64),amountMicroUsd:5n,limitMicroUsd:10n,windowKey:'2026-12-04'};
const approval={intentId:'order',fingerprint:req.fingerprint,approverId:'person',approvedAt:'2026-12-04T12:00:00Z',expiresAt:'2026-12-04T12:05:00Z',proof:'proof'};
test('v2 flow verifies the same bound approval for reserve and claim',async()=>{
 let stored,called=0;const adapter={reserve:async(r,m)=>{stored=m.approval.proofDigest;called++;return 'RESERVED'},claim:async(t,i,f,c,d)=>d===stored?'CLAIMED':'APPROVAL_MISMATCH'};
 const verifier={verify:async(a,c)=>a.proof==='proof' && c.treasuryId==='desk'};
 assert.equal(await reserveApprovedV2(adapter,verifier,req,'2026-12-04T12:03:00Z',approval),'RESERVED');
 assert.equal(await claimApprovedV2(adapter,verifier,req,approval,'worker'),'CLAIMED');
 assert.equal(await claimApprovedV2(adapter,verifier,req,{...approval,proof:'changed'},'worker'),'APPROVAL_INVALID');
 assert.equal(await reserveApprovedV2(adapter,verifier,{...req,intentId:'other'},'2026-12-04T12:03:00Z',approval),'APPROVAL_INVALID');
 assert.equal(called,1);
});
test('v2 flow retains snapshot during async verification and rejects failures',async()=>{
 const original={...approval}, mutable={...req}; let captured;
 const verifier={verify:async()=>{mutable.intentId='changed';original.proof='changed';return true}};
 const adapter={reserve:async(r,m)=>{captured={r,m};return 'RESERVED'},claim:async()=>{throw Error('offline')}};
 assert.equal(await reserveApprovedV2(adapter,verifier,mutable,'2026-12-04T12:03:00Z',original),'RESERVED');
 assert.equal(captured.r.intentId,'order');
 assert.equal(await claimApprovedV2(adapter,{verify:async()=>false},req,approval,'worker'),'APPROVAL_INVALID');
 assert.equal(await claimApprovedV2(adapter,{verify:async()=>true},req,approval,'worker'),'UNKNOWN_OUTCOME');
});

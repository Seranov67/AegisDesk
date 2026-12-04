import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExperimentalV2 } from '../dist/experimental-v2.js';
const req={treasuryId:'desk',intentId:'order',fingerprint:'a'.repeat(64),amountMicroUsd:5n,limitMicroUsd:10n,windowKey:'2026-12-04'};
test('v2 forwards bound metadata and fail-closed replies',async()=>{
 let call; const ledger=createExperimentalV2({eval:async(s,k,a)=>{call={k,a};return 'RESERVED'},get:async()=>null,set:async()=>{}});
 const metadata={intentExpiresAtMs:1999999999999,approval:{mode:'required',approvedAtMs:1,expiresAtMs:1999999999998,proofDigest:'b'.repeat(64)}};
 assert.equal(await ledger.reserve(req,metadata),'RESERVED'); assert.equal(call.a[7],metadata.approval.proofDigest); assert.equal(call.a[4],'required');
 assert.ok(call.k.every(x=>x.startsWith('aegis:{desk}:')));
 await assert.rejects(()=>ledger.reserve(req,{intentExpiresAtMs:10,approval:{mode:'required',approvedAtMs:11,expiresAtMs:12,proofDigest:'b'.repeat(64)}}),/INVALID_METADATA/);
 const invalid=createExperimentalV2({eval:async()=> 'UNKNOWN',get:async()=>null,set:async()=>{}});
 await assert.rejects(()=>invalid.claim('desk','order',req.fingerprint,'worker','',10n,'2026-12-04'),/LEDGER_UNEXPECTED_REPLY/);
});

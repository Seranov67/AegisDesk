import { test } from 'node:test';import assert from 'node:assert/strict';
import { approvalSigningPayload,createP256ApprovalVerifier } from '../dist/p256-verifier.js';
import { verifiedApprovalDigest } from '../dist/approval-digest.js';
test('P-256 verifier rejects tampering, wrong treasury and unknown approver',async()=>{
 const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const publicJwk=await crypto.subtle.exportKey('jwk',keys.publicKey);
 const a={intentId:'order',fingerprint:'a'.repeat(64),approverId:'operator',approvedAt:'2026-12-04T12:00:00Z',expiresAt:'2026-12-04T12:05:00Z',proof:''};
 const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,approvalSigningPayload('desk',a));
 a.proof=Buffer.from(signature).toString('hex'); const verifier=createP256ApprovalVerifier({operator:publicJwk});
 assert.match(await verifiedApprovalDigest('desk',a,verifier),/^[0-9a-f]{64}$/);
 assert.equal(await verifiedApprovalDigest('other',a,verifier),null);
 assert.equal(await verifiedApprovalDigest('desk',{...a,intentId:'other'},verifier),null);
 assert.equal(await verifiedApprovalDigest('desk',{...a,approverId:'unknown'},verifier),null);
 assert.equal(await verifiedApprovalDigest('desk',{...a,proof:'00'.repeat(64)},verifier),null);
});

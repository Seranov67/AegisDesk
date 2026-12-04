// Dedicated disposable Upstash test database only. Never prints credentials.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { createExperimentalV2 } from '../dist/experimental-v2.js';
import { guardedApprovalReserveV2,guardedApprovalClaimV2 } from '../dist/experimental-v2-guard.js';
import { fingerprintIntent,approvalSigningPayload,createP256ApprovalVerifier } from '@aegis/core';
const {UPSTASH_REDIS_REST_URL:url,UPSTASH_REDIS_REST_TOKEN:token}=process.env;
if(!url || !token || !url.startsWith('https://')) throw Error('Configure HTTPS Upstash REST URL and token in the environment');
const client=new Redis({url,token,automaticDeserialization:false});
const adapter=createExperimentalV2(client),t='v2-smoke-'+randomBytes(12).toString('hex'),id='order';
const now=Math.floor(Date.now()/1000)*1000,fmt=x=>new Date(x).toISOString().replace('.000Z','Z'),day=new Date(now).toISOString().slice(0,10);
const key=x=>`aegis:{${t}}:${x}`,keys=[key('pending'),key('latch'),key('spent:'+day),key('intent:'+id)];
const p={killSwitch:false,maxTradeMicroUsd:5_000_000n,approvalCeilingMicroUsd:25_000_000n,dailyBudgetMicroUsd:50_000_000n,maxX402FeeMicroUsd:100_000n,maxSlippageBps:100,priceMaxAgeSec:60,allowedProtocols:['uniswap-trading-api'],policyVersion:'v1',allowedNetworks:['eip155:11155111'],maxIntentTtlSec:300,approvalMaxAgeSec:300};
const i={id,treasuryId:t,network:'eip155:11155111',protocol:'uniswap-trading-api',action:'swap',assetIn:'ETH',assetOut:'WETH',recipient:'demo',amountAtomic:1n,feeCapAtomic:1n,feeCapMicroUsd:1n,notionalMicroUsd:10_000_000n,slippageBps:50,isDataPurchase:false,expiresAt:fmt(now+120000),policyVersion:'v1'};
const a={intentId:id,fingerprint:await fingerprintIntent(i),approverId:'operator',approvedAt:fmt(now-1000),expiresAt:fmt(now+60000),proof:''};
const signing=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
a.proof=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signing.privateKey,approvalSigningPayload(t,a))).toString('hex');
const verifier=createP256ApprovalVerifier({operator:await crypto.subtle.exportKey('jwk',signing.publicKey)});
try {
 assert.equal(await guardedApprovalReserveV2(adapter,verifier,p,i,a,new Date(now),1),'RESERVED');
 assert.equal(await guardedApprovalClaimV2(adapter,verifier,p,i,{...a,proof:'00'.repeat(64)},new Date(now),1,'w'),'APPROVAL_INVALID');
 const claims=await Promise.all(Array.from({length:8},(_,n)=>guardedApprovalClaimV2(adapter,verifier,p,i,a,new Date(now),1,'w'+n)));
 assert.equal(claims.filter(x=>x==='CLAIMED').length,1);
 assert.equal(await client.get(key('pending')),'10000001');
 console.log('Upstash v2 smoke passed: signed approval, rejection, atomic claim');
} finally {
 await client.del(...keys);
 const remaining=await Promise.all(keys.map(k=>client.exists(k)));
 if(remaining.some(Boolean)) throw Error('Test key cleanup could not be verified');
 console.log('Test key cleanup verified');
}

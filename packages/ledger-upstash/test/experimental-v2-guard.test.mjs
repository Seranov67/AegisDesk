import { test } from 'node:test';import assert from 'node:assert/strict';
import { fingerprintIntent } from '@aegis/core';
import { guardedApprovalReserveV2,guardedApprovalClaimV2 } from '../dist/experimental-v2-guard.js';
const policy={killSwitch:false,maxTradeMicroUsd:5_000_000n,approvalCeilingMicroUsd:25_000_000n,dailyBudgetMicroUsd:50_000_000n,maxX402FeeMicroUsd:100_000n,maxSlippageBps:100,priceMaxAgeSec:60,allowedProtocols:['uniswap-trading-api'],policyVersion:'v1',allowedNetworks:['eip155:11155111'],maxIntentTtlSec:300,approvalMaxAgeSec:300};
const intent={id:'i',treasuryId:'desk',network:'eip155:11155111',protocol:'uniswap-trading-api',action:'swap',assetIn:'ETH',assetOut:'WETH',recipient:'demo',amountAtomic:1n,feeCapAtomic:1n,feeCapMicroUsd:1n,notionalMicroUsd:10_000_000n,slippageBps:50,isDataPurchase:false,expiresAt:'2026-12-04T12:03:00Z',policyVersion:'v1'};
test('guarded v2 rejects policy and approval failures before ledger',async()=>{
 let calls=0;const adapter={reserve:async()=>{calls++;return 'RESERVED'},claim:async()=>{throw Error()}};const verifier={verify:async()=>true};
 const a={intentId:'i',fingerprint:await fingerprintIntent(intent),approverId:'operator',approvedAt:'2026-12-04T11:59:00Z',expiresAt:'2026-12-04T12:02:00Z',proof:'sample'}; const now=new Date('2026-12-04T12:00:00Z');
 assert.equal(await guardedApprovalReserveV2(adapter,verifier,policy,{...intent,network:'eip155:1'},a,now,1),'NETWORK_NOT_ALLOWLISTED');
 assert.equal(await guardedApprovalReserveV2(adapter,verifier,policy,intent,{...a,proof:''},now,1),'APPROVAL_INVALID');
 assert.equal(await guardedApprovalReserveV2(adapter,verifier,policy,intent,a,now,61),'PRICE_STALE');assert.equal(calls,0);
 assert.equal(await guardedApprovalReserveV2(adapter,verifier,policy,intent,a,now,1),'RESERVED');assert.equal(calls,1);
});

test('claim preflight refuses changed policy, stale price and expired approval before ledger',async()=>{
 let calls=0;const adapter={reserve:async()=>{throw Error()},claim:async()=>{calls++;return 'CLAIMED'}};const verifier={verify:async()=>true};
 const a={intentId:'i',fingerprint:await fingerprintIntent(intent),approverId:'operator',approvedAt:'2026-12-04T11:59:00Z',expiresAt:'2026-12-04T12:02:00Z',proof:'sample'};const now=new Date('2026-12-04T12:00:00Z');
 assert.equal(await guardedApprovalClaimV2(adapter,verifier,{...policy,policyVersion:'v2'},intent,a,now,1,'w'),'ENS_EPOCH_CHANGED');
 assert.equal(await guardedApprovalClaimV2(adapter,verifier,policy,intent,a,now,61,'w'),'PRICE_STALE');
 assert.equal(await guardedApprovalClaimV2(adapter,verifier,policy,intent,{...a,expiresAt:'2026-12-04T12:00:00Z'},now,1,'w'),'APPROVAL_INVALID');
 assert.equal(calls,0);assert.equal(await guardedApprovalClaimV2(adapter,verifier,policy,intent,a,now,1,'w'),'CLAIMED');assert.equal(calls,1);
});

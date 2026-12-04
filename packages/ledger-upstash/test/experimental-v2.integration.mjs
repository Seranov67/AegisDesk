import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { createExperimentalV2 } from '../dist/experimental-v2.js';
import { reserveApprovedV2, claimApprovedV2 } from '../dist/experimental-v2-flow.js';
import { guardedApprovalReserveV2, guardedApprovalClaimV2 } from '../dist/experimental-v2-guard.js';
import { fingerprintIntent,createP256ApprovalVerifier,approvalSigningPayload } from '@aegis/core';

// Local isolated Redis only. Each command uses a new connection and returns RESP simple values.
const port = Number(process.env.AEGIS_TEST_REDIS_PORT || '16380');
function command(...items) {
  const wire='*'+items.length+'\r\n'+items.map(x=>{const v=String(x);return '$'+Buffer.byteLength(v)+'\r\n'+v+'\r\n'}).join('');
  return new Promise((resolve,reject)=>{
    const socket=net.connect({host:'127.0.0.1',port}); let data=Buffer.alloc(0);
    socket.setTimeout(5000,()=>socket.destroy(new Error('Redis timeout')));
    socket.on('connect',()=>socket.write(wire)); socket.on('error',reject);
    socket.on('data',chunk=>{data=Buffer.concat([data,chunk]);const pos=data.indexOf('\r\n');if(pos<0)return;
      const tag=String.fromCharCode(data[0]), head=data.subarray(1,pos).toString();
      if(tag==='-'){socket.destroy();return reject(new Error(head))}
      if(tag==='+'||tag===':'){socket.end();return resolve(tag===':'?Number(head):head)}
      if(tag==='$'){const n=Number(head);if(n===-1){socket.end();return resolve(null)}if(data.length<pos+2+n+2)return;const value=data.subarray(pos+2,pos+2+n).toString();socket.end();return resolve(value)}
      socket.destroy();reject(new Error('Unexpected Redis response'));
    });
  });
}
const redis={eval:(script,keys,args)=>command('EVAL',script,keys.length,...keys,...args),get:key=>command('GET',key),set:(key,value)=>command('SET',key,value)};
test('v2 adapter with Redis 7 enforces approval digest and preserves legacy hold',async()=>{
  const t='integration-'+randomBytes(8).toString('hex');const keys=[];const key=x=>`aegis:{${t}}:${x}`;
  const id='order', legacy='legacy', fp='a'.repeat(64), proof='b'.repeat(64);
  keys.push(key('pending'),key('latch'),key(`spent:${day}`),key('intent:'+id),key('intent:'+legacy));
  const ledger=createExperimentalV2(redis);const now=Date.now();const day=new Date().toISOString().slice(0,10);
  try {
    assert.equal(await ledger.reserve({treasuryId:t,intentId:id,fingerprint:fp,amountMicroUsd:5n,limitMicroUsd:10n,windowKey:day}, {intentExpiresAtMs:now+120000,approval:{mode:'required',approvedAtMs:now-1000,expiresAtMs:now+60000,proofDigest:proof}}),'RESERVED');
    assert.equal(await ledger.claim(t,id,fp,'worker','c'.repeat(64),10n,day),'APPROVAL_MISMATCH');
    const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
    assert.equal(await ledger.claim(t,id,fp,'worker',proof,10n,yesterday),'WINDOW_MISMATCH');
    assert.equal(await command('HGET',key('intent:'+id),'st'),'R');
    await command('SET',key('pending'),'4');
    await assert.rejects(()=>ledger.claim(t,id,fp,'worker',proof,10n,day),/LEDGER_CORRUPT/);
    assert.equal(await command('HGET',key('intent:'+id),'st'),'R');
    await command('SET',key('pending'),'5');
    await command('SET',key(`spent:${day}`),'6');
    assert.equal(await ledger.claim(t,id,fp,'worker',proof,10n,day),'EXCEEDS_BUDGET');
    assert.equal(await command('HGET',key('intent:'+id),'st'),'R');
    await command('SET',key(`spent:${day}`),'0');
    const results=await Promise.all(Array.from({length:8},(_,n)=>ledger.claim(t,id,fp,'worker'+n,proof,10n,day)));
    assert.equal(results.filter(x=>x==='CLAIMED').length,1);assert.equal(results.filter(x=>x==='ALREADY_CLAIMED').length,7);
    assert.equal(await command('GET',key('pending')),'5');
    await command('HSET',key('intent:'+legacy),'fp',fp,'amt','1','st','R');
    assert.equal(await ledger.claim(t,legacy,fp,'worker','',10n,day),'INVALID_METADATA');
    assert.equal(await command('HGET',key('intent:'+legacy),'st'),'R');
  } finally { await command('DEL',...keys); }
});

test('verified approval flow binds reserve and claim through Redis',async()=>{
 const t='flow-'+randomBytes(8).toString('hex'), id='flow', fp='d'.repeat(64), key=x=>`aegis:{${t}}:${x}`;
 const keys=[key('pending'),key('latch'),key(`spent:${day}`),key('intent:'+id)];
 const fmt=ms=>new Date(ms).toISOString().replace('.000Z','Z'); const now=Math.floor(Date.now()/1000)*1000; const day=new Date(now).toISOString().slice(0,10);
 const req={treasuryId:t,intentId:id,fingerprint:fp,amountMicroUsd:5n,limitMicroUsd:10n,windowKey:day};
 const a={intentId:id,fingerprint:fp,approverId:'operator',approvedAt:fmt(now-1000),expiresAt:fmt(now+60000),proof:'sample'};
 const verifier={verify:async(value,context)=>value.proof==='sample'&&context.treasuryId===t}; const adapter=createExperimentalV2(redis);
 try {
  assert.equal(await reserveApprovedV2(adapter,verifier,req,fmt(now+120000),a),'RESERVED');
  assert.equal(await claimApprovedV2(adapter,verifier,req,{...a,proof:'tampered'},'w'),'APPROVAL_INVALID');
  assert.equal(await command('HGET',key('intent:'+id),'st'),'R');
  assert.equal(await claimApprovedV2(adapter,verifier,req,a,'w'),'CLAIMED');
  assert.equal(await command('GET',key('pending')),'5');
 } finally {await command('DEL',...keys)}
});

test('policy guard to Redis reserve and bound claim',async()=>{
 const t='guard-'+randomBytes(8).toString('hex'),id='order',now=Math.floor(Date.now()/1000)*1000,fmt=x=>new Date(x).toISOString().replace('.000Z','Z'),day=new Date(now).toISOString().slice(0,10);
 const key=x=>`aegis:{${t}}:${x}`,keys=[key('pending'),key('latch'),key('spent:'+day),key('intent:'+id)];
 const p={killSwitch:false,maxTradeMicroUsd:5_000_000n,approvalCeilingMicroUsd:25_000_000n,dailyBudgetMicroUsd:50_000_000n,maxX402FeeMicroUsd:100_000n,maxSlippageBps:100,priceMaxAgeSec:60,allowedProtocols:['uniswap-trading-api'],policyVersion:'v1',allowedNetworks:['eip155:11155111'],maxIntentTtlSec:300,approvalMaxAgeSec:300};
 const i={id,treasuryId:t,network:'eip155:11155111',protocol:'uniswap-trading-api',action:'swap',assetIn:'ETH',assetOut:'WETH',recipient:'demo',amountAtomic:1n,feeCapAtomic:1n,feeCapMicroUsd:1n,notionalMicroUsd:10_000_000n,slippageBps:50,isDataPurchase:false,expiresAt:fmt(now+120000),policyVersion:'v1'};
 const fp=await fingerprintIntent(i),a={intentId:id,fingerprint:fp,approverId:'person',approvedAt:fmt(now-1000),expiresAt:fmt(now+60000),proof:'sample'},req={treasuryId:t,intentId:id,fingerprint:fp,amountMicroUsd:10000001n,limitMicroUsd:50000000n,windowKey:day};
 const signingKeys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const publicKey=await crypto.subtle.exportKey('jwk',signingKeys.publicKey);
 a.proof=Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signingKeys.privateKey,approvalSigningPayload(t,a))).toString('hex');
 const adapter=createExperimentalV2(redis),verifier=createP256ApprovalVerifier({person:publicKey});
 try {
  assert.equal(await guardedApprovalReserveV2(adapter,verifier,p,{...i,network:'eip155:1'},a,new Date(now),1),'NETWORK_NOT_ALLOWLISTED');
  assert.equal(await command('EXISTS',key('intent:'+id)),0);
  assert.equal(await guardedApprovalReserveV2(adapter,verifier,p,i,a,new Date(now),1),'RESERVED');
  assert.equal(await guardedApprovalClaimV2(adapter,verifier,{...p,policyVersion:'v2'},i,a,new Date(now),1,'worker'),'ENS_EPOCH_CHANGED');
  assert.equal(await guardedApprovalClaimV2(adapter,verifier,p,i,{...a,proof:'00'.repeat(64)},new Date(now),1,'worker'),'APPROVAL_INVALID');
  assert.equal(await guardedApprovalClaimV2(adapter,verifier,p,i,a,new Date(now),1,'worker'),'CLAIMED');
  assert.equal(await command('GET',key('pending')),'10000001');
 } finally {await command('DEL',...keys)}
});

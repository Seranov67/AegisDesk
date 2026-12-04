import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePolicy,evaluate,transition} from '@aegis/core';
const records = {'aegis.policy.killSwitch':'false','aegis.policy.maxTradeMicroUsd':'25000000','aegis.policy.approvalCeilingMicroUsd':'200000000','aegis.policy.dailyBudgetMicroUsd':'150000000','aegis.policy.maxX402FeeMicroUsd':'100000','aegis.policy.maxSlippageBps':'100','aegis.policy.priceMaxAgeSec':'60','aegis.policy.allowedProtocols':'bonzo-testnet,hedera-x402-feed','aegis.policy.policyVersion':'v1','aegis.policy.allowedNetworks':'hedera:testnet,eip155:11155111','aegis.policy.maxIntentTtlSec':'300','aegis.policy.approvalMaxAgeSec':'900'};
const p = parsePolicy(records);
const intent = {id:'1',protocol:'bonzo-testnet',notionalMicroUsd:25000000n,slippageBps:100,isDataPurchase:false};
test('policy parses exact valid records',()=>assert.ok(p));
for (const [key,value] of [['killSwitch','true'],['killSwitch',''],['maxTradeMicroUsd','0'],['maxTradeMicroUsd','1.2'],['approvalCeilingMicroUsd','1'],['maxSlippageBps','501'],['priceMaxAgeSec','301'],['allowedProtocols','*'],['allowedProtocols','bonzo-testnet,bonzo-testnet'],['policyVersion','v 1'],['allowedNetworks','hedera'],['allowedNetworks','hedera:testnet,hedera:testnet'],['maxIntentTtlSec','3601'],['approvalMaxAgeSec','0']]) test(`invalid ${key}=${value} fails closed`,()=>assert.equal(parsePolicy({...records,[`aegis.policy.${key}`]:value}),null));
test('each missing record fails closed',()=>{for(const key of Object.keys(records)){const copy={...records};delete copy[key];assert.equal(parsePolicy(copy),null,key)}});
test('autonomous threshold inclusive',()=>assert.equal(evaluate(p,intent,0n,60,false).decision,'AUTONOMOUS_EXECUTE'));
test('above autonomous threshold requires approval',()=>assert.equal(evaluate(p,{...intent,notionalMicroUsd:25000001n},0n,0,false).decision,'ESCALATE_HUMAN_APPROVAL'));
test('ceiling checked before budget',()=>assert.equal(evaluate(p,{...intent,notionalMicroUsd:200000001n},0n,0,false).reason,'EXCEEDS_HARD_CEILING'));
test('budget includes reservations',()=>assert.equal(evaluate(p,intent,125000001n,0,false).reason,'EXCEEDS_DAILY_BUDGET'));
test('budget equality permitted',()=>assert.equal(evaluate(p,intent,125000000n,0,false).decision,'AUTONOMOUS_EXECUTE'));
test('stale and invalid prices fail closed',()=>{for(const age of [61,-1,NaN,Infinity]) assert.equal(evaluate(p,intent,0n,age,false).reason,'PRICE_STALE')});
test('duplicate fails closed',()=>assert.equal(evaluate(p,intent,0n,0,true).reason,'DUPLICATE_OR_LATCHED_INTENT'));
test('unknown protocol fails closed',()=>assert.equal(evaluate(p,{...intent,protocol:'uniswap-trading-api'},0n,0,false).reason,'PROTOCOL_NOT_ALLOWLISTED'));
test('slippage fails closed',()=>assert.equal(evaluate(p,{...intent,slippageBps:101},0n,0,false).reason,'SLIPPAGE_EXCEEDS_POLICY'));
test('x402 price cap enforced',()=>assert.equal(evaluate(p,{...intent,protocol:'hedera-x402-feed',isDataPurchase:true,notionalMicroUsd:100001n},0n,0,false).reason,'X402_TERMS_VIOLATION'));
test('invalid input fails closed',()=>{for(const i of [{...intent,notionalMicroUsd:0n},{...intent,slippageBps:NaN},{...intent,slippageBps:-1}]) assert.equal(evaluate(p,i,0n,0,false).reason,'INVALID_INPUT');assert.equal(evaluate(p,intent,-1n,0,false).reason,'INVALID_INPUT')});
test('missing policy fails closed',()=>assert.equal(evaluate(null,intent,0n,0,false).decision,'FAIL_CLOSED_REJECT'));
test('valid state path',()=>{assert.equal(transition('PROPOSED','RESERVED',{verdict:'AUTONOMOUS_EXECUTE'}),'RESERVED');assert.equal(transition('SUBMITTED','EXECUTED',{evidence:{kind:'RECEIPT_SUCCESS',ref:'tx'}}),'EXECUTED')});
test('uncertain execution remains latched',()=>{assert.equal(transition('SIGNED','INDETERMINATE_LATCHED'),'INDETERMINATE_LATCHED');for(const state of ['RESERVED','EXECUTED','EXECUTION_FAILED']) assert.throws(()=>transition('INDETERMINATE_LATCHED',state))});
test('approval cannot skip reservation',()=>assert.throws(()=>transition('AWAITING_HUMAN','EXECUTED')));

test('x402 flag cannot bypass the fee limit',()=>{for(const flag of [false,undefined,null,0,'false']) assert.equal(evaluate(p,{...intent,protocol:'hedera-x402-feed',isDataPurchase:flag,notionalMicroUsd:100001n},0n,0,false).decision,'FAIL_CLOSED_REJECT')});
test('data purchase cannot use another protocol',()=>assert.equal(evaluate(p,{...intent,isDataPurchase:true},0n,0,false).reason,'INVALID_INPUT'));
test('valid x402 fee at cap passes',()=>assert.equal(evaluate(p,{...intent,protocol:'hedera-x402-feed',isDataPurchase:true,notionalMicroUsd:100000n},0n,0,false).decision,'AUTONOMOUS_EXECUTE'));

test('malformed inputs fail closed before evaluation',()=>{for(const value of [undefined,null,NaN,'100',0,{},false]) assert.equal(evaluate(p,{...intent,notionalMicroUsd:value},0n,0,false).decision,'FAIL_CLOSED_REJECT');for(const value of [undefined,null,0,'0',{}]) assert.equal(evaluate(p,intent,value,0,false).decision,'FAIL_CLOSED_REJECT');for(const value of [undefined,null,0,'false']) assert.equal(evaluate(p,intent,0n,0,value).decision,'FAIL_CLOSED_REJECT');for(const value of ['', ' ',undefined,null]) assert.equal(evaluate(p,{...intent,id:value},0n,0,false).decision,'FAIL_CLOSED_REJECT')});
test('malformed policy fails closed',()=>{for(const bad of [{...p,killSwitch:undefined},{...p,maxTradeMicroUsd:undefined},{...p,allowedProtocols:['*']},{...p,priceMaxAgeSec:NaN}]) assert.equal(evaluate(bad,intent,0n,0,false).decision,'FAIL_CLOSED_REJECT')});
test('non-string ENS records fail closed',()=>{for(const value of [null,3,{},[]]) assert.equal(parsePolicy({...records,'aegis.policy.allowedProtocols':value}),null)});

test('sparse protocol allowlist is invalid',()=>{const allowed=['bonzo-testnet'];allowed.length=2;assert.equal(evaluate({...p,allowedProtocols:allowed},intent,0n,0,false).decision,'FAIL_CLOSED_REJECT')});
test('x402 mismatched flag is rejected even below the fee cap',()=>assert.equal(evaluate(p,{...intent,protocol:'hedera-x402-feed',isDataPurchase:false,notionalMicroUsd:1n},0n,0,false).reason,'INVALID_INPUT'));

test('invalid state cannot access object prototype transitions',()=>{for(const value of ['toString','constructor','__proto__']) assert.throws(()=>transition(value,'RESERVED'),/^Error: Invalid transition:/)});
test('malformed purchase is rejected even with stale price',()=>assert.equal(evaluate(p,{...intent,protocol:'hedera-x402-feed',isDataPurchase:false},0n,1000,false).reason,'INVALID_INPUT'));
test('inherited ENS records are rejected',()=>assert.equal(parsePolicy(Object.create(records)),null));

test('state transitions reject non-string state values',()=>{assert.throws(()=>transition(['PROPOSED'],'RESERVED'));assert.throws(()=>transition('PROPOSED',['RESERVED']));assert.throws(()=>transition(Object.create(null),'RESERVED'),/states must be strings/);assert.throws(()=>transition('PROPOSED',Symbol()),/states must be strings/)});

test('numeric ENS values reject leading spaces and plus signs',()=>{
  assert.equal(parsePolicy({...records,'aegis.policy.maxSlippageBps':' 100'}),null);
  assert.equal(parsePolicy({...records,'aegis.policy.priceMaxAgeSec':'+5'}),null);
});
test('allowlist permits whitespace around known protocol names',()=>{
  assert.deepEqual(parsePolicy({...records,'aegis.policy.allowedProtocols':'bonzo-testnet , hedera-x402-feed'})?.allowedProtocols,['bonzo-testnet','hedera-x402-feed']);
});

test('escalation cannot bypass approval',()=>{assert.throws(()=>transition('PROPOSED','RESERVED',{verdict:'ESCALATE_HUMAN_APPROVAL'}));assert.throws(()=>transition('AWAITING_HUMAN','RESERVED'));assert.equal(transition('AWAITING_HUMAN','RESERVED',{approved:true}),'RESERVED')});
test('terminal execution requires matching evidence',()=>{assert.throws(()=>transition('RESERVED','EXECUTION_FAILED'));assert.throws(()=>transition('SUBMITTED','EXECUTION_FAILED',{evidence:{kind:'RECEIPT_REVERT',ref:''}}));assert.equal(transition('SUBMITTED','EXECUTION_FAILED',{evidence:{kind:'RECEIPT_REVERT',ref:'tx'}}),'EXECUTION_FAILED');assert.throws(()=>transition('SUBMITTED','EXECUTED',{evidence:{kind:'RECEIPT_REVERT',ref:'tx'}}))});

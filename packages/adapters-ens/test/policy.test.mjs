import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnsPolicyReader, POLICY_KEYS } from '@aegis/adapters-ens';
import { evaluate } from '@aegis/core';

const records = {killSwitch:'false',maxTradeMicroUsd:'25000000',approvalCeilingMicroUsd:'200000000',dailyBudgetMicroUsd:'150000000',maxX402FeeMicroUsd:'100000',maxSlippageBps:'100',priceMaxAgeSec:'60',allowedProtocols:'bonzo-testnet',policyVersion:'v1',allowedNetworks:'hedera:testnet',maxIntentTtlSec:'300',approvalMaxAgeSec:'900'};
const makeClient = () => ({
  async getChainId(){return 11155111}, async getBlockNumber(){return 123n},
  async getBlock({blockNumber}){assert.equal(blockNumber,123n);return {hash:'0xabc'}},
  async getEnsText({name,key,blockNumber}){assert.equal(name,'aegis.eth');assert.equal(blockNumber,123n);return records[key.slice('aegis.policy.'.length)] ?? null},
});
const intent = {id:'1',protocol:'bonzo-testnet',notionalMicroUsd:20000000n,slippageBps:10,isDataPurchase:false};

test('reads live records again and changed policy changes guard verdict', async()=>{
  const read=createEnsPolicyReader(makeClient());
  const first=await read('aegis.eth'); assert.equal(first.ok,true);
  assert.equal(evaluate(first.policy,intent,0n,0,false).decision,'AUTONOMOUS_EXECUTE');
  records.maxTradeMicroUsd='10000000';
  try {const second=await read('aegis.eth');assert.equal(second.ok,true);assert.notEqual(second.policy.policyVersion,first.policy.policyVersion);assert.equal(second.onchainPolicyVersion,first.onchainPolicyVersion);assert.equal(evaluate(second.policy,intent,0n,0,false).decision,'ESCALATE_HUMAN_APPROVAL');}
  finally {records.maxTradeMicroUsd='25000000'}
});
test('missing record, RPC failure, wrong chain and block reorg fail closed',async()=>{
  for(const client of [
    {...makeClient(),getEnsText:async()=>null},
    {...makeClient(),getEnsText:async()=>{throw Error('rpc')}},
    {...makeClient(),getChainId:async()=>1},
    {...makeClient(),getBlock:(()=>{let n=0;return async()=>({hash:++n===1?'0x1':'0x2'})})()},
  ]) assert.deepEqual(await createEnsPolicyReader(client)('aegis.eth'),{ok:false,reason:'ENS_UNAVAILABLE_OR_INVALID'});
});
test('all required keys are unique and queried',async()=>{assert.equal(new Set(POLICY_KEYS).size,12);let calls=0;const client=makeClient();const get=client.getEnsText;client.getEnsText=async args=>{calls++;return get(args)};await createEnsPolicyReader(client)('aegis.eth');assert.equal(calls,12)});

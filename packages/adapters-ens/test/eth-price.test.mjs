import {test} from 'node:test';import assert from 'node:assert/strict';
import {readEthPrice} from '../dist/eth-price.js';
const good=()=>({getChainId:async()=>11155111,getBlockNumber:async()=>7n,getBlock:async()=>({hash:'0xabc',timestamp:1000n}),readDecimals:async()=>8,readRound:async()=>({roundId:1n,answer:200000000000n,updatedAt:990n})});
test('price rounds notional up and binds a block snapshot',async()=>{const p=await readEthPrice(good(),1000000000000000n,1000,60);assert.equal(p.ok,true);assert.equal(p.notionalMicroUsd,2000000n);assert.equal(p.ageSec,10);assert.equal((await readEthPrice(good(),1n,1000,60)).notionalMicroUsd,1n)});
test('price rejects stale, wrong chain, reorg and invalid data',async()=>{
 for(const [patch,now] of [[{getChainId:async()=>1},1000],[{readRound:async()=>({roundId:1n,answer:0n,updatedAt:990n})},1000],[{readRound:async()=>({roundId:1n,answer:1n,updatedAt:900n})},1000],[{readRound:async()=>({roundId:1n,answer:1n,updatedAt:1001n})},1000],[{},1100],[{readDecimals:async()=>19},1000]]) assert.equal((await readEthPrice({...good(),...patch},1n,now,60)).ok,false);
 let n=0;const reader={...good(),getBlock:async()=>({hash:++n===1?'a':'b',timestamp:1000n})};assert.equal((await readEthPrice(reader,1n,1000,60)).ok,false);
});

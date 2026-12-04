import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';

/** Read-only ETH/USD testnet price. Never use as signing authorization. */
export const SEPOLIA_ETH_USD = '0x694AA1769357215DE4FAC081bf1f309aDC325306' as const;
export interface PriceReader {
  getChainId():Promise<number>;
  getBlockNumber():Promise<bigint>;
  getBlock(args:{blockNumber:bigint}):Promise<{hash:string|null;timestamp:bigint}>;
  readDecimals(blockNumber:bigint):Promise<number>;
  readRound(blockNumber:bigint):Promise<{roundId:bigint;answer:bigint;updatedAt:bigint}>;
}
const abi=[
  {type:'function',name:'decimals',stateMutability:'view',inputs:[],outputs:[{type:'uint8'}]},
  {type:'function',name:'latestRoundData',stateMutability:'view',inputs:[],outputs:[{type:'uint80'},{type:'int256'},{type:'uint256'},{type:'uint256'},{type:'uint80'}]},
] as const;
export function createSepoliaEthPriceReader(rpcUrl:string):PriceReader {
  if(!/^https:\/\//i.test(rpcUrl)) throw Error('HTTPS RPC URL required');
  const client=createPublicClient({chain:sepolia,transport:http(rpcUrl),ccipRead:false});
  return {
    getChainId:()=>client.getChainId(),getBlockNumber:()=>client.getBlockNumber(),
    getBlock:({blockNumber})=>client.getBlock({blockNumber}),
    readDecimals:(blockNumber)=>client.readContract({address:SEPOLIA_ETH_USD,abi,functionName:'decimals',blockNumber}),
    readRound:async(blockNumber)=>{const [roundId,answer,,updatedAt]=await client.readContract({address:SEPOLIA_ETH_USD,abi,functionName:'latestRoundData',blockNumber});return {roundId,answer,updatedAt};},
  };
}
export type PriceSnapshot = {ok:true; answer:bigint; decimals:number; updatedAt:bigint; blockNumber:bigint; blockHash:string; ageSec:number; notionalMicroUsd:bigint} | {ok:false;reason:'PRICE_UNAVAILABLE_OR_INVALID'};
export async function readEthPrice(reader:PriceReader,wei:bigint,nowSec:number,maxAgeSec:number):Promise<PriceSnapshot> {
  try {
    if(typeof wei!=='bigint'||wei<=0n||wei>10n**36n||!Number.isSafeInteger(nowSec)||nowSec<=0||!Number.isInteger(maxAgeSec)||maxAgeSec<1||maxAgeSec>3600) throw Error();
    if(await reader.getChainId()!==11155111) throw Error();
    const blockNumber=await reader.getBlockNumber(),before=await reader.getBlock({blockNumber});
    const [decimals,round]=await Promise.all([reader.readDecimals(blockNumber),reader.readRound(blockNumber)]);
    const after=await reader.getBlock({blockNumber});
    if(!before.hash || before.hash!==after.hash || before.timestamp!==after.timestamp || !Number.isInteger(decimals)||decimals<0||decimals>18||round.roundId<=0n||round.answer<=0n||round.answer>10n**30n||round.updatedAt<=0n) throw Error();
    const now=BigInt(nowSec);
    if(before.timestamp>now || now-before.timestamp>BigInt(maxAgeSec) || round.updatedAt>before.timestamp || now-round.updatedAt>BigInt(maxAgeSec)) throw Error();
    const numerator=wei*round.answer*1_000_000n, denominator=10n**18n*10n**BigInt(decimals);
    const notionalMicroUsd=(numerator+denominator-1n)/denominator;
    return {ok:true,answer:round.answer,decimals,updatedAt:round.updatedAt,blockNumber,blockHash:before.hash,ageSec:Number(now-round.updatedAt),notionalMicroUsd};
  } catch {return {ok:false,reason:'PRICE_UNAVAILABLE_OR_INVALID'};}
}

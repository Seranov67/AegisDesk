import { assertValidIds, assertValidReserveRequest, isLedgerId, isLedgerDay, type ReserveRequest } from '@aegis/core';
import type { RedisLike } from './index.js';

// Isolated experimental adapter: not used by the current pipeline and not safe for signing.
export const RESERVE_V2_LUA = `-- Experimental reserve contract. Caller authenticates approval and binds proof digest.
-- KEYS: intent, spent, pending, latch; ARGV: fingerprint, amount, limit,
-- intent expiry ms, mode (none|required), approval start, approval end, proof digest,
-- window day, window day number.
if #KEYS~=4 or #ARGV~=10 then return 'INVALID_ARGUMENT' end
for i=1,4 do for j=i+1,4 do if KEYS[i]==KEYS[j] then return 'INVALID_ARGUMENT' end end end
local function decimal(v,maxlen,allowzero)
  if type(v)~='string' or #v>maxlen then return false end
  if v=='0' then return allowzero end
  return string.match(v,'^[1-9][0-9]*$')~=nil
end
local function digest(v) return type(v)=='string' and #v==64 and string.match(v,'^[0-9a-f]+$')~=nil end
if not digest(ARGV[1]) or not decimal(ARGV[2],13,false) or not decimal(ARGV[3],13,false) or tonumber(ARGV[2])>1000000000000 or tonumber(ARGV[3])>1000000000000 or not decimal(ARGV[4],13,false) then return 'INVALID_METADATA' end
if ARGV[5]=='none' then
  if ARGV[6]~='' or ARGV[7]~='' or ARGV[8]~='' then return 'INVALID_METADATA' end
elseif ARGV[5]=='required' then
  if not decimal(ARGV[6],13,false) or not decimal(ARGV[7],13,false) or tonumber(ARGV[6])>=tonumber(ARGV[7]) or tonumber(ARGV[6])>=tonumber(ARGV[4]) or not digest(ARGV[8]) then return 'INVALID_METADATA' end
else return 'INVALID_METADATA' end
if redis.call('EXISTS',KEYS[4])==1 then return 'LATCHED' end
local old=redis.call('HGET',KEYS[1],'fp')
if old then if old==ARGV[1] then return 'DUPLICATE_SAME' else return 'FINGERPRINT_CONFLICT' end end
if redis.call('EXISTS',KEYS[1])==1 then return redis.error_reply('LEDGER_CORRUPT') end
local spent=redis.call('GET',KEYS[2]) or '0'; local pending=redis.call('GET',KEYS[3]) or '0'
if not decimal(spent,13,true) or not decimal(pending,13,true) or tonumber(spent)>1000000000000 or tonumber(pending)>1000000000000 then return redis.error_reply('LEDGER_CORRUPT') end
if tonumber(spent)+tonumber(pending)+tonumber(ARGV[2])>tonumber(ARGV[3]) then return 'EXCEEDS_BUDGET' end
local time=redis.call('TIME'); local now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
if now>=tonumber(ARGV[4]) then return 'INTENT_EXPIRED' end
if math.floor(tonumber(time[1])/86400)~=tonumber(ARGV[10]) or string.sub(KEYS[2],-10)~=ARGV[9] then return 'WINDOW_MISMATCH' end
if ARGV[5]=='required' and (now<tonumber(ARGV[6]) or now>=tonumber(ARGV[7])) then return 'APPROVAL_INVALID' end
redis.call('HSET',KEYS[1],'fp',ARGV[1],'amt',ARGV[2],'st','R','intentExpiryMs',ARGV[4],'approvalMode',ARGV[5])
if ARGV[5]=='required' then redis.call('HSET',KEYS[1],'approvedAtMs',ARGV[6],'approvalExpiryMs',ARGV[7],'proofDigest',ARGV[8]) end
redis.call('INCRBY',KEYS[3],ARGV[2])
return 'RESERVED'
`;
export const CLAIM_V2_LUA = `-- EXPERIMENTAL: caller must authenticate the exact approval represented by proof digest.
-- KEYS: intent, latch; ARGV: intent fingerprint, claimant, approval proof digest or empty.
if #KEYS~=4 or #ARGV~=5 then return 'INVALID_ARGUMENT' end
for i=1,4 do for j=i+1,4 do if KEYS[i]==KEYS[j] then return 'INVALID_ARGUMENT' end end end
local function digest(v) return type(v)=='string' and #v==64 and string.match(v,'^[0-9a-f]+$')~=nil end
if not digest(ARGV[1]) or #ARGV[2]<1 or #ARGV[2]>64 or not string.match(ARGV[2],'^[A-Za-z0-9._-]+$') then return 'INVALID_ARGUMENT' end
if redis.call('EXISTS',KEYS[2])==1 then return 'LATCHED' end
local h=redis.call('HMGET',KEYS[1],'fp','st','intentExpiryMs','approvalMode','approvedAtMs','approvalExpiryMs','proofDigest')
if not h[1] then return 'NOT_FOUND' end
if h[1]~=ARGV[1] then return 'FINGERPRINT_MISMATCH' end
if h[2]=='S' then return 'ALREADY_CLAIMED' end
if h[2]~='R' then return 'NOT_RESERVED' end
local function timestamp(x) return type(x)=='string' and #x<=13 and string.match(x,'^[1-9][0-9]*$')~=nil end
if not timestamp(h[3]) or (h[4]~='none' and h[4]~='required') then return 'INVALID_METADATA' end
if h[4]=='none' then
  if h[5] or h[6] or h[7] or ARGV[3]~='' then return 'INVALID_METADATA' end
else
  if not timestamp(h[5]) or not timestamp(h[6]) or tonumber(h[5])>=tonumber(h[6]) or not digest(h[7]) or not digest(ARGV[3]) then return 'INVALID_METADATA' end
  if h[7]~=ARGV[3] then return 'APPROVAL_MISMATCH' end
end
local t=redis.call('TIME'); local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
if now>=tonumber(h[3]) then return 'INTENT_EXPIRED' end
local function counter(v) return type(v)=='string' and (v=='0' or (#v<=13 and string.match(v,'^[1-9][0-9]*$')~=nil)) and tonumber(v)<=1000000000000 end
if not counter(ARGV[4]) or ARGV[4]=='0' or not counter(ARGV[5]) then return 'INVALID_ARGUMENT' end
if math.floor(tonumber(t[1])/86400)~=tonumber(ARGV[5]) then return 'WINDOW_MISMATCH' end
local spent=redis.call('GET',KEYS[3]) or '0'; local pending=redis.call('GET',KEYS[4]) or ''
local amount=redis.call('HGET',KEYS[1],'amt') or ''
if not counter(spent) or not counter(pending) or not counter(amount) or amount=='0' or tonumber(pending)<tonumber(amount) then return redis.error_reply('LEDGER_CORRUPT') end
if tonumber(spent)+tonumber(pending)>tonumber(ARGV[4]) then return 'EXCEEDS_BUDGET' end
if h[4]=='required' and (now<tonumber(h[5]) or now>=tonumber(h[6])) then return 'APPROVAL_INVALID' end
redis.call('HSET',KEYS[1],'st','S','claimant',ARGV[2])
return 'CLAIMED'
`;
export type V2Metadata = { intentExpiresAtMs: number; approval: { mode:'none' } | { mode:'required'; approvedAtMs:number; expiresAtMs:number; proofDigest:string } };
const ms = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0 && x <= 9_999_999_999_999;
const digest = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const k = (t:string, x:string) => `aegis:{${t}}:${x}`;
const reserveOut = new Set(['RESERVED','DUPLICATE_SAME','FINGERPRINT_CONFLICT','EXCEEDS_BUDGET','LATCHED','INVALID_METADATA','INVALID_ARGUMENT','INTENT_EXPIRED','APPROVAL_INVALID','WINDOW_MISMATCH']);
const claimOut = new Set(['CLAIMED','ALREADY_CLAIMED','NOT_RESERVED','FINGERPRINT_MISMATCH','NOT_FOUND','LATCHED','INVALID_METADATA','INVALID_ARGUMENT','INTENT_EXPIRED','APPROVAL_INVALID','APPROVAL_MISMATCH','EXCEEDS_BUDGET','WINDOW_MISMATCH']);

export function createExperimentalV2(redis:RedisLike) {
  async function run(script:string,keys:string[],args:string[],allowed:Set<string>) {
    const result=await redis.eval(script,keys,args);
    if(typeof result!=='string' || !allowed.has(result)) throw new Error('LEDGER_UNEXPECTED_REPLY');
    return result;
  }
  return {
    async reserve(req:ReserveRequest, metadata:V2Metadata):Promise<string> {
      assertValidReserveRequest(req);
      if (!metadata || !ms(metadata.intentExpiresAtMs) || !metadata.approval || typeof metadata.approval !== 'object') throw new Error('INVALID_METADATA');
      const a=metadata.approval;
      if (a.mode==='none') { if(Object.keys(a).length!==1) throw new Error('INVALID_METADATA'); }
      else if (a.mode!=='required' || !ms(a.approvedAtMs) || !ms(a.expiresAtMs) || a.approvedAtMs>=a.expiresAtMs || a.approvedAtMs>=metadata.intentExpiresAtMs || !digest(a.proofDigest)) throw new Error('INVALID_METADATA');
      const args=[req.fingerprint,req.amountMicroUsd.toString(),req.limitMicroUsd.toString(),String(metadata.intentExpiresAtMs),a.mode,a.mode==='required'?String(a.approvedAtMs):'',a.mode==='required'?String(a.expiresAtMs):'',a.mode==='required'?a.proofDigest:'',req.windowKey,String(Math.floor(Date.parse(req.windowKey+'T00:00:00Z')/86400000))];
      return run(RESERVE_V2_LUA,[k(req.treasuryId,`intent:${req.intentId}`),k(req.treasuryId,`spent:${req.windowKey}`),k(req.treasuryId,'pending'),k(req.treasuryId,'latch')],args,reserveOut);
    },
    async claim(treasuryId:string,intentId:string,fingerprint:string,claimant:string,proofDigest:string,limitMicroUsd:bigint,windowKey:string):Promise<string> {
      assertValidIds(treasuryId,intentId);
      if(!digest(fingerprint) || !isLedgerId(claimant) || (proofDigest!=='' && !digest(proofDigest)) || typeof limitMicroUsd!=='bigint' || limitMicroUsd<=0n || limitMicroUsd>1000000000000n || !isLedgerDay(windowKey)) throw new Error('INVALID_CLAIM_REQUEST');
      return run(CLAIM_V2_LUA,[k(treasuryId,`intent:${intentId}`),k(treasuryId,'latch'),k(treasuryId,`spent:${windowKey}`),k(treasuryId,'pending')],[fingerprint,claimant,proofDigest,limitMicroUsd.toString(),String(Math.floor(Date.parse(windowKey+'T00:00:00Z')/86400000))],claimOut);
    }
  };
}

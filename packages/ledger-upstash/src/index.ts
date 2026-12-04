import {
  assertValidConfirmRequest, assertValidIds, assertValidReserveRequest, isLedgerDay, isLedgerId,
  type BudgetLedger, type ClaimOutcome, type ConfirmRequest, type HoldInfo, type ReserveOutcome, type ReserveRequest, type SettleOutcome,
} from '@aegis/core';

/** Structural subset of `@upstash/redis` `Redis`; no runtime dependency here. */
export interface RedisLike {
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
  get(key: string): Promise<unknown>;
  set(key: string, value: string): Promise<unknown>;
}

/**
 * Atomic reservation. KEYS: 1=intent hash, 2=confirmed spend (window), 3=pending (no expiry), 4=latch.
 * ARGV: 1=fingerprint, 2=amount, 3=limit. Amounts are validated <= 10^12 by the caller, so tonumber() is exact.
 * Unresolved holds (`pending`) count regardless of age; only confirm/release remove them.
 */
export const RESERVE_LUA = `
if #KEYS ~= 4 or #ARGV ~= 5 then return 'INVALID_ARGUMENT' end
if redis.call('EXISTS', KEYS[4]) == 1 then return 'LATCHED' end
local fp = redis.call('HGET', KEYS[1], 'fp')
if fp then
  if fp == ARGV[1] then return 'DUPLICATE_SAME' end
  return 'FINGERPRINT_CONFLICT'
end
if redis.call('EXISTS', KEYS[1]) == 1 then return redis.error_reply('LEDGER_CORRUPT') end
-- ARGV[4] is the claimed UTC day, ARGV[5] its day number; both must match store time and the spent key.
local t = redis.call('TIME')
if tonumber(ARGV[5]) ~= math.floor(tonumber(t[1]) / 86400) or string.sub(KEYS[2], -10) ~= ARGV[4] then return 'WINDOW_MISMATCH' end
local spentRaw = redis.call('GET', KEYS[2]) or '0'
local pendingRaw = redis.call('GET', KEYS[3]) or '0'
local canonical = function(v) return v == '0' or (type(v) == 'string' and string.match(v, '^[1-9][0-9]*$') ~= nil) end
if not canonical(spentRaw) or not canonical(pendingRaw) then return redis.error_reply('LEDGER_CORRUPT') end
local spent = tonumber(spentRaw)
local pend = tonumber(pendingRaw)
if not spent or not pend or spent < 0 or pend < 0 or spent ~= math.floor(spent) or pend ~= math.floor(pend) or spent > 1000000000000 or pend > 1000000000000 then return redis.error_reply('LEDGER_CORRUPT') end
if spent + pend + tonumber(ARGV[2]) > tonumber(ARGV[3]) then return 'EXCEEDS_BUDGET' end
redis.call('HSET', KEYS[1], 'fp', ARGV[1], 'amt', ARGV[2], 'st', 'R')
redis.call('INCRBY', KEYS[3], ARGV[2])
return 'RESERVED'
`;

/** KEYS: 1=intent, 2=confirmed spend (window), 3=pending, 4=latch. ARGV: 1=actual, 2=day, 3=day number. */
export const CONFIRM_LUA = `
if #KEYS ~= 4 or #ARGV ~= 4 then return 'INVALID_ARGUMENT' end
if not ARGV[4] or #ARGV[4] ~= 64 or not string.match(ARGV[4], '^[0-9a-f]+$') then return redis.error_reply('INVALID_CONFIRM_REQUEST') end
local h = redis.call('HMGET', KEYS[1], 'amt', 'st', 'act', 'receiptDigest')
if not h[1] then return 'NOT_FOUND' end
if h[2] == 'C' then
  -- Spend was already attributed to the authoritative day of the first settlement; only the
  -- actual amount identifies a replay. A different amount is conflicting evidence.
  if h[3] == ARGV[1] and h[4] == ARGV[4] then return 'ALREADY_CONFIRMED' end
  redis.call('SET', KEYS[4], '1'); return 'INVALID_STATE'
end
if h[2] == 'X' or h[2] == 'R' then redis.call('SET', KEYS[4], '1'); return 'INVALID_STATE' end
local pendingRaw = redis.call('GET', KEYS[3]) or ''
local spentRaw = redis.call('GET', KEYS[2]) or '0'
local canonical = function(v) return v == '0' or (type(v) == 'string' and string.match(v, '^[1-9][0-9]*$') ~= nil) end
if not canonical(pendingRaw) or not canonical(spentRaw) or not canonical(h[1]) then return redis.error_reply('LEDGER_CORRUPT') end
local pend = tonumber(pendingRaw)
local spent = tonumber(spentRaw)
local hold = tonumber(h[1])
if h[2] ~= 'S' or not pend or not spent or not hold or hold <= 0 or pend < hold or spent < 0 or pend ~= math.floor(pend) or spent ~= math.floor(spent) or hold ~= math.floor(hold) or pend > 1000000000000 or spent > 1000000000000 or hold > 1000000000000 then return redis.error_reply('LEDGER_CORRUPT') end
-- Spend is attributed to the store-authoritative current UTC day, never a caller-chosen one.
local t = redis.call('TIME')
if tonumber(ARGV[3]) ~= math.floor(tonumber(t[1]) / 86400) or string.sub(KEYS[2], -10) ~= ARGV[2] then return 'WINDOW_MISMATCH' end
redis.call('DECRBY', KEYS[3], h[1])
redis.call('INCRBY', KEYS[2], ARGV[1])
redis.call('EXPIRE', KEYS[2], 172800)
redis.call('HSET', KEYS[1], 'st', 'C', 'act', ARGV[1], 'window', ARGV[2], 'receiptDigest', ARGV[4])
if tonumber(ARGV[1]) > tonumber(h[1]) then redis.call('SET', KEYS[4], '1'); return 'CONFIRMED_OVERRUN' end
return 'CONFIRMED'
`;

/** KEYS: 1=intent, 2=pending, 3=latch. */
export const RELEASE_LUA = `
local h = redis.call('HMGET', KEYS[1], 'amt', 'st')
if not h[1] then return 'NOT_FOUND' end
if h[2] == 'X' then return 'ALREADY_RELEASED' end
if h[2] == 'C' then redis.call('SET', KEYS[3], '1'); return 'INVALID_STATE' end
-- A claimed signer may still broadcast; reconciliation is not implemented.
if h[2] == 'S' then return 'INVALID_STATE' end
local pendingRaw = redis.call('GET', KEYS[2]) or ''
local canonical = function(v) return v == '0' or (type(v) == 'string' and string.match(v, '^[1-9][0-9]*$') ~= nil) end
if not canonical(pendingRaw) or not canonical(h[1]) then return redis.error_reply('LEDGER_CORRUPT') end
local pend = tonumber(pendingRaw)
local hold = tonumber(h[1])
if h[2] ~= 'R' or not pend or not hold or hold <= 0 or pend < hold or pend ~= math.floor(pend) or hold ~= math.floor(hold) or pend > 1000000000000 or hold > 1000000000000 then return redis.error_reply('LEDGER_CORRUPT') end
redis.call('DECRBY', KEYS[2], h[1])
redis.call('HSET', KEYS[1], 'st', 'X')
return 'RELEASED'
`;

/** KEYS: 1=intent, 2=latch. ARGV: 1=fingerprint, 2=claimant. One-shot RESERVED -> SIGNING. */
export const CLAIM_LUA = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 'LATCHED' end
local h = redis.call('HMGET', KEYS[1], 'fp', 'st')
if not h[1] then return 'NOT_FOUND' end
if h[1] ~= ARGV[1] then return 'FINGERPRINT_MISMATCH' end
if h[2] == 'S' then return 'ALREADY_CLAIMED' end
if h[2] ~= 'R' then return 'NOT_RESERVED' end
redis.call('HSET', KEYS[1], 'st', 'S', 'claimant', ARGV[2])
return 'CLAIMED'
`;

/** KEYS: 1=intent. Read-only. */
export const HOLD_LUA = `return redis.call('HMGET', KEYS[1], 'fp', 'amt', 'st')`;

const RESERVE_OUT = new Set<string>(['RESERVED', 'DUPLICATE_SAME', 'FINGERPRINT_CONFLICT', 'EXCEEDS_BUDGET', 'LATCHED', 'WINDOW_MISMATCH']);
const CLAIM_OUT = new Set<string>(['CLAIMED', 'ALREADY_CLAIMED', 'NOT_RESERVED', 'FINGERPRINT_MISMATCH', 'NOT_FOUND', 'LATCHED']);
const SETTLE_OUT = new Set<string>(['CONFIRMED', 'CONFIRMED_OVERRUN', 'ALREADY_CONFIRMED', 'RELEASED', 'ALREADY_RELEASED', 'NOT_FOUND', 'INVALID_STATE', 'WINDOW_MISMATCH']);
// {treasury} hash tag keeps all keys of one treasury in the same cluster slot.
const k = (t: string, rest: string) => `aegis:{${t}}:${rest}`;
const big = (v: unknown) => (v === null || v === undefined ? 0n : BigInt(String(v)));
const dayNum = (windowKey: string) => String(Math.floor(Date.parse(`${windowKey}T00:00:00Z`) / 86400000));

export function createUpstashLedger(redis: RedisLike): BudgetLedger {
  // Unexpected reply (never assume success) => throw; callers treat a throw as refusal and keep any hold.
  const run = async <T extends string>(script: string, keys: string[], args: string[], allowed: Set<string>): Promise<T> => {
    const out = await redis.eval(script, keys, args);
    if (typeof out !== 'string' || !allowed.has(out)) throw new Error('LEDGER_UNEXPECTED_REPLY');
    return out as T;
  };
  return {
    reserve(req: ReserveRequest): Promise<ReserveOutcome> {
      assertValidReserveRequest(req);
      const t = req.treasuryId;
      return run(RESERVE_LUA,
        [k(t, `intent:${req.intentId}`), k(t, `spent:${req.windowKey}`), k(t, 'pending'), k(t, 'latch')],
        [req.fingerprint, req.amountMicroUsd.toString(), req.limitMicroUsd.toString(), req.windowKey, dayNum(req.windowKey)], RESERVE_OUT);
    },
    async claimSign(treasuryId, intentId, fingerprint, claimantId): Promise<ClaimOutcome> {
      assertValidIds(treasuryId, intentId);
      if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint) || !isLedgerId(claimantId)) throw new Error('INVALID_CLAIM_REQUEST');
      return run(CLAIM_LUA, [k(treasuryId, `intent:${intentId}`), k(treasuryId, 'latch')], [fingerprint, claimantId], CLAIM_OUT);
    },
    confirm(req: ConfirmRequest): Promise<SettleOutcome> {
      assertValidConfirmRequest(req);
      const t = req.treasuryId;
      return run(CONFIRM_LUA,
        [k(t, `intent:${req.intentId}`), k(t, `spent:${req.windowKey}`), k(t, 'pending'), k(t, 'latch')],
        [req.actualMicroUsd.toString(), req.windowKey, dayNum(req.windowKey), req.receiptDigest], SETTLE_OUT);
    },
    release(treasuryId, intentId): Promise<SettleOutcome> {
      assertValidIds(treasuryId, intentId);
      return run(RELEASE_LUA, [k(treasuryId, `intent:${intentId}`), k(treasuryId, 'pending'), k(treasuryId, 'latch')], [], SETTLE_OUT);
    },
    async hold(treasuryId, intentId): Promise<HoldInfo | null> {
      assertValidIds(treasuryId, intentId);
      const out = await redis.eval(HOLD_LUA, [k(treasuryId, `intent:${intentId}`)], []);
      if (!Array.isArray(out) || out.length !== 3) throw new Error('LEDGER_UNEXPECTED_REPLY');
      const [fp, amt, st] = out as unknown[];
      if (fp === null || fp === undefined || fp === false) return null;
      const state = st === 'R' ? 'RESERVED' : st === 'S' ? 'SIGNING' : st === 'C' ? 'CONFIRMED' : st === 'X' ? 'RELEASED' : null;
      if (typeof fp !== 'string' || !/^[0-9a-f]{64}$/.test(fp) || !state || !/^[0-9]{1,13}$/.test(String(amt))) throw new Error('LEDGER_UNEXPECTED_REPLY');
      return { fingerprint: fp, amountMicroUsd: BigInt(String(amt)), state };
    },
    async isLatched(treasuryId) { assertValidIds(treasuryId, 'validation'); const v = await redis.get(k(treasuryId, 'latch')); return v !== null && v !== undefined; },
    async spent(treasuryId, windowKey) { assertValidIds(treasuryId, 'validation'); if (!isLedgerDay(windowKey)) throw new Error('INVALID_WINDOW'); return big(await redis.get(k(treasuryId, `spent:${windowKey}`))); },
    async pending(treasuryId) { assertValidIds(treasuryId, 'validation'); return big(await redis.get(k(treasuryId, 'pending'))); },
    async latch(treasuryId) { assertValidIds(treasuryId, 'validation'); await redis.set(k(treasuryId, 'latch'), '1'); },
  };
}

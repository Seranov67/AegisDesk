import type { RejectionReasonCode } from './index.js';

/** Upper bound keeps Redis Lua (IEEE-754 double) arithmetic exact: 10^12 << 2^53. */
export const MAX_LEDGER_MICRO_USD = 1_000_000_000_000n;

export type ReserveOutcome = 'RESERVED' | 'DUPLICATE_SAME' | 'FINGERPRINT_CONFLICT' | 'EXCEEDS_BUDGET' | 'LATCHED' | 'WINDOW_MISMATCH';

export type SettleOutcome = 'CONFIRMED' | 'CONFIRMED_OVERRUN' | 'ALREADY_CONFIRMED' | 'RELEASED' | 'ALREADY_RELEASED' | 'NOT_FOUND' | 'INVALID_STATE' | 'WINDOW_MISMATCH';

export type ClaimOutcome = 'CLAIMED' | 'ALREADY_CLAIMED' | 'NOT_RESERVED' | 'FINGERPRINT_MISMATCH' | 'NOT_FOUND' | 'LATCHED';

export interface ConfirmRequest {
  treasuryId: string;
  intentId: string;
  /** Verified actual spend incl. fees. Zero is allowed (e.g. no fee). A revert may still cost fees. */
  actualMicroUsd: bigint;
  /** SHA-256 digest of the canonical receipt identity, supplied by a trusted verifier. */
  receiptDigest: string;
  windowKey: string;
}

export interface ReserveRequest {
  treasuryId: string;
  intentId: string;
  /** sha256 hex of the canonical intent (network, asset, amount, recipient, fee cap, policy version). */
  fingerprint: string;
  amountMicroUsd: bigint;
  limitMicroUsd: bigint;
  /** Must equal the ledger's authoritative current UTC day; see `ConfirmRequest.windowKey`. */
  windowKey: string;
}

/**
 * RESERVED records a budget hold only; it does not authorize signing.
 * Budget = confirmed spend in the UTC-day window + ALL unresolved holds (any age) + the new amount.
 * A hold leaves `pending` only through `confirm` (verified receipt) or `release` (verified definitive
 * non-send). Indeterminate outcomes call neither: the hold stays and counts indefinitely.
 */
export interface HoldInfo { fingerprint: string; amountMicroUsd: bigint; state: 'RESERVED' | 'SIGNING' | 'CONFIRMED' | 'RELEASED' }

export interface BudgetLedger {
  reserve(req: ReserveRequest): Promise<ReserveOutcome>;
  /**
   * One-shot ledger claim only: RESERVED -> SIGNING if unlatched and the stored fingerprint matches. This is not authorization to sign.
   * Never re-entrant (even for the same claimant) and never expires: a crashed signer leaves the hold counting in SIGNING
   * until `confirm` with verified receipt; release from SIGNING is disabled. Throwing means the state is unknown: do not sign.
   */
  claimSign(treasuryId: string, intentId: string, fingerprint: string, claimantId: string): Promise<ClaimOutcome>;
  /**
   * Moves the hold into confirmed spend of the ledger-authoritative current UTC day
   * (`windowKey` must match it). Spend is attributed to the confirmation day, so a hold
   * reserved before midnight and settled after counts against the settlement day.
   * Actual > hold: records full actual and latches.
   */
  confirm(req: ConfirmRequest): Promise<SettleOutcome>;
  /** Frees a RESERVED hold only. SIGNING cannot be released until verified reconciliation exists. */
  release(treasuryId: string, intentId: string): Promise<SettleOutcome>;
  /** Confirmed spend recorded in this window. */
  spent(treasuryId: string, windowKey: string): Promise<bigint>;
  /** Sum of unresolved holds, regardless of age or window. */
  pending(treasuryId: string): Promise<bigint>;
  /** Current record of one intent (null if never reserved). `reserve` replays cannot tell a live hold from a settled one; this can. */
  hold(treasuryId: string, intentId: string): Promise<HoldInfo | null>;
  isLatched(treasuryId: string): Promise<boolean>;
  /** Treasury-wide latch: blocks all new reservations until manual reconciliation. */
  latch(treasuryId: string): Promise<void>;
}

const ID = /^[A-Za-z0-9._-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isLedgerDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};
export const isLedgerId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const SHA256 = /^[0-9a-f]{64}$/;

/** Fail-closed: throws instead of returning a permissive outcome. */
export function assertValidReserveRequest(r: ReserveRequest): void {
  const ok = !!r && typeof r === 'object' &&
    typeof r.treasuryId === 'string' && ID.test(r.treasuryId) &&
    typeof r.intentId === 'string' && ID.test(r.intentId) &&
    typeof r.fingerprint === 'string' && SHA256.test(r.fingerprint) &&
    isLedgerDay(r.windowKey) &&
    typeof r.amountMicroUsd === 'bigint' && r.amountMicroUsd > 0n && r.amountMicroUsd <= MAX_LEDGER_MICRO_USD &&
    typeof r.limitMicroUsd === 'bigint' && r.limitMicroUsd > 0n && r.limitMicroUsd <= MAX_LEDGER_MICRO_USD;
  if (!ok) throw new Error('INVALID_RESERVE_REQUEST');
}

export function assertValidConfirmRequest(r: ConfirmRequest): void {
  const ok = !!r && typeof r === 'object' &&
    typeof r.treasuryId === 'string' && ID.test(r.treasuryId) &&
    typeof r.intentId === 'string' && ID.test(r.intentId) &&
    isLedgerDay(r.windowKey) &&
    typeof r.receiptDigest === 'string' && SHA256.test(r.receiptDigest) &&
    typeof r.actualMicroUsd === 'bigint' && r.actualMicroUsd >= 0n && r.actualMicroUsd <= MAX_LEDGER_MICRO_USD;
  if (!ok) throw new Error('INVALID_CONFIRM_REQUEST');
}

export function assertValidIds(treasuryId: string, intentId: string): void {
  if (typeof treasuryId !== 'string' || !ID.test(treasuryId) || typeof intentId !== 'string' || !ID.test(intentId)) throw new Error('INVALID_RESERVE_REQUEST');
}

export function reserveOutcomeToReason(o: ReserveOutcome): RejectionReasonCode {
  if (o === 'RESERVED') return 'NONE';
  if (o === 'EXCEEDS_BUDGET') return 'EXCEEDS_DAILY_BUDGET';
  if (o === 'WINDOW_MISMATCH') return 'INTENT_EXPIRED';
  return 'DUPLICATE_OR_LATCHED_INTENT';
}

/**
 * Reference implementation with the same semantics as the Redis scripts. Single process only.
 * `now` is the ledger-authoritative clock (Redis `TIME` in production); it decides which UTC
 * day `windowKey` must name. Defaults to the wall clock.
 */
export function createMemoryLedger(now: () => Date = () => new Date()): BudgetLedger {
  type Rec = { fp: string; amt: bigint; st: 'R' | 'S' | 'C' | 'X'; act?: bigint; receiptDigest?: string; window?: string; claimant?: string };
  const intents = new Map<string, Rec>();
  const spentBy = new Map<string, bigint>();
  const pendingBy = new Map<string, bigint>();
  const latched = new Set<string>();
  const serverDay = (): string | null => {
    try {
      const t = now().getTime();
      return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
    } catch { return null; }
  };
  const ik = (t: string, i: string) => `${t}\u0000${i}`;
  return {
    async reserve(req) {
      assertValidReserveRequest(req);
      if (latched.has(req.treasuryId)) return 'LATCHED';
      const ex = intents.get(ik(req.treasuryId, req.intentId));
      if (ex) return ex.fp === req.fingerprint ? 'DUPLICATE_SAME' : 'FINGERPRINT_CONFLICT';
      if (serverDay() !== req.windowKey) return 'WINDOW_MISMATCH';
      const spent = spentBy.get(`${req.treasuryId}\u0000${req.windowKey}`) ?? 0n;
      const pend = pendingBy.get(req.treasuryId) ?? 0n;
      if (spent + pend + req.amountMicroUsd > req.limitMicroUsd) return 'EXCEEDS_BUDGET';
      intents.set(ik(req.treasuryId, req.intentId), { fp: req.fingerprint, amt: req.amountMicroUsd, st: 'R' });
      pendingBy.set(req.treasuryId, pend + req.amountMicroUsd);
      return 'RESERVED';
    },
    async claimSign(t, i, fingerprint, claimantId) {
      assertValidIds(t, i);
      if (typeof fingerprint !== 'string' || !SHA256.test(fingerprint) || !isLedgerId(claimantId)) throw new Error('INVALID_CLAIM_REQUEST');
      if (latched.has(t)) return 'LATCHED';
      const r = intents.get(ik(t, i));
      if (!r) return 'NOT_FOUND';
      if (r.fp !== fingerprint) return 'FINGERPRINT_MISMATCH';
      if (r.st === 'S') return 'ALREADY_CLAIMED';
      if (r.st !== 'R') return 'NOT_RESERVED';
      r.st = 'S'; r.claimant = claimantId;
      return 'CLAIMED';
    },
    async confirm(req) {
      assertValidConfirmRequest(req);
      const r = intents.get(ik(req.treasuryId, req.intentId));
      if (!r) return 'NOT_FOUND';
      if (r.st === 'C') { if (r.act === req.actualMicroUsd && r.receiptDigest === req.receiptDigest) return 'ALREADY_CONFIRMED'; latched.add(req.treasuryId); return 'INVALID_STATE'; }
      if (r.st === 'X' || r.st === 'R') { latched.add(req.treasuryId); return 'INVALID_STATE'; }
      if (serverDay() !== req.windowKey) return 'WINDOW_MISMATCH';
      pendingBy.set(req.treasuryId, (pendingBy.get(req.treasuryId) ?? 0n) - r.amt);
      const sk = `${req.treasuryId}\u0000${req.windowKey}`;
      spentBy.set(sk, (spentBy.get(sk) ?? 0n) + req.actualMicroUsd);
      r.st = 'C'; r.act = req.actualMicroUsd; r.receiptDigest = req.receiptDigest; r.window = req.windowKey;
      if (req.actualMicroUsd > r.amt) { latched.add(req.treasuryId); return 'CONFIRMED_OVERRUN'; }
      return 'CONFIRMED';
    },
    async release(treasuryId, intentId) {
      assertValidIds(treasuryId, intentId);
      const r = intents.get(ik(treasuryId, intentId));
      if (!r) return 'NOT_FOUND';
      if (r.st === 'X') return 'ALREADY_RELEASED';
      if (r.st === 'C') { latched.add(treasuryId); return 'INVALID_STATE'; }
      if (r.st === 'S') return 'INVALID_STATE';
      pendingBy.set(treasuryId, (pendingBy.get(treasuryId) ?? 0n) - r.amt);
      r.st = 'X';
      return 'RELEASED';
    },
    async hold(t, i) { assertValidIds(t, i); const r = intents.get(ik(t, i)); return r ? { fingerprint: r.fp, amountMicroUsd: r.amt, state: r.st === 'R' ? 'RESERVED' : r.st === 'S' ? 'SIGNING' : r.st === 'C' ? 'CONFIRMED' : 'RELEASED' } : null; },
    async isLatched(t) { assertValidIds(t, 'validation'); return latched.has(t); },
    async spent(t, w) { assertValidIds(t, 'validation'); if (!isLedgerDay(w)) throw new Error('INVALID_WINDOW'); return spentBy.get(`${t}\u0000${w}`) ?? 0n; },
    async pending(t) { assertValidIds(t, 'validation'); return pendingBy.get(t) ?? 0n; },
    async latch(t) { assertValidIds(t, 'validation'); latched.add(t); },
  };
}

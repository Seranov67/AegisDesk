import { evaluate, transition, type Intent, type Policy, type RejectionReasonCode, type Verdict } from './index.js';
import { fingerprintIntent, type FingerprintIntent } from './fingerprint.js';
import { MAX_LEDGER_MICRO_USD, isLedgerId, reserveOutcomeToReason, type BudgetLedger } from './ledger.js';

/** Economic fields (checked by `evaluate`) plus every field bound into the fingerprint. */
export interface ExecutionIntent extends Intent, Omit<FingerprintIntent, keyof Intent> {}

/** Human approval bound to one exact intent. Authenticity is delegated to the injected verifier. */
export interface Approval { intentId: string; fingerprint: string; approverId: string; approvedAt: string; expiresAt: string; proof: string }
export interface ApprovalVerifier { verify(approval: Approval): Promise<boolean> }

export interface PipelineDeps {
  ledger: BudgetLedger;
  approvals: ApprovalVerifier;
  /** Caller-supplied clock. Not store-authoritative yet (see README). */
  now: () => Date;
}

export type ProposeResult =
  | { state: 'REJECTED'; reason: RejectionReasonCode; fingerprint?: string }
  | { state: 'AWAITING_HUMAN'; fingerprint: string }
  | { state: 'RESERVED'; fingerprint: string };

export type SignCheck = { ok: true; fingerprint: string } | { ok: false; reason: RejectionReasonCode };

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const parseTime = (v: unknown): number | null => {
  if (typeof v !== 'string' || !ISO.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && new Date(t).toISOString().replace('.000Z', 'Z') === v ? t : null;
};

type Bound = { ok: true; fingerprint: string; nowMs: number; windowKey: string } | { ok: false; reason: RejectionReasonCode };
const fail = (reason: RejectionReasonCode): { ok: false; reason: RejectionReasonCode } => ({ ok: false, reason });

/** Shape, policy-epoch, network and expiry checks shared by every stage. Never throws on bad input. */
async function bind(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent): Promise<Bound> {
  if (!policy || typeof policy !== 'object' || typeof policy.policyVersion !== 'string' || !Array.isArray(policy.allowedNetworks) ||
      !Number.isInteger(policy.maxIntentTtlSec) || policy.maxIntentTtlSec < 1 || !Number.isInteger(policy.approvalMaxAgeSec) || policy.approvalMaxAgeSec < 1) {
    return fail('ENS_UNAVAILABLE_OR_INVALID');
  }
  let fingerprint: string;
  try { fingerprint = await fingerprintIntent(intent); } catch { return fail('INVALID_INPUT'); }
  if (!isLedgerId(intent.id) || !isLedgerId(intent.treasuryId) || intent.notionalMicroUsd + intent.feeCapMicroUsd > MAX_LEDGER_MICRO_USD) return fail('INVALID_INPUT');
  const nowMs = deps.now()?.getTime();
  if (!Number.isFinite(nowMs)) return fail('INVALID_INPUT');
  if (policy.policyVersion !== intent.policyVersion) return fail('ENS_EPOCH_CHANGED');
  if (!policy.allowedNetworks.includes(intent.network)) return fail('NETWORK_NOT_ALLOWLISTED');
  const expiresMs = parseTime(intent.expiresAt);
  if (expiresMs === null) return fail('INVALID_INPUT');
  if (expiresMs <= nowMs) return fail('INTENT_EXPIRED');
  if (expiresMs - nowMs > policy.maxIntentTtlSec * 1000) return fail('INVALID_INPUT');
  return { ok: true, fingerprint, nowMs, windowKey: new Date(nowMs).toISOString().slice(0, 10) };
}

async function approvalOk(deps: PipelineDeps, policy: Policy, approval: Approval | undefined, intent: ExecutionIntent, fingerprint: string, nowMs: number): Promise<boolean> {
  try {
    if (!approval || typeof approval !== 'object' || approval.intentId !== intent.id || approval.fingerprint !== fingerprint) return false;
    if (typeof approval.approverId !== 'string' || !approval.approverId.trim() || typeof approval.proof !== 'string' || !approval.proof) return false;
    const at = parseTime(approval.approvedAt), ex = parseTime(approval.expiresAt);
    if (at === null || ex === null || at > nowMs || ex <= nowMs || ex - at > policy.approvalMaxAgeSec * 1000) return false;
    return (await deps.approvals.verify(approval)) === true;
  } catch { return false; }
}

async function decide(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent, priceAgeSec: number):
  Promise<{ ok: true; fingerprint: string; nowMs: number; windowKey: string; verdict: Verdict } | { ok: false; reason: RejectionReasonCode }> {
  const b = await bind(deps, policy, intent);
  if (!b.ok) return b;
  const committed = (await deps.ledger.spent(intent.treasuryId, b.windowKey)) + (await deps.ledger.pending(intent.treasuryId));
  // Advisory read; `reserve` re-checks atomically. Duplicates are decided by the ledger, not here.
  return { ...b, verdict: evaluate(policy, intent, committed, priceAgeSec, false) };
}

async function reserveHold(deps: PipelineDeps, policy: Policy, intent: ExecutionIntent, fingerprint: string, windowKey: string): Promise<ProposeResult> {
  const outcome = await deps.ledger.reserve({
    treasuryId: intent.treasuryId, intentId: intent.id, fingerprint,
    amountMicroUsd: intent.notionalMicroUsd + intent.feeCapMicroUsd, limitMicroUsd: policy.dailyBudgetMicroUsd, windowKey,
  });
  // A replay (DUPLICATE_SAME) is never success here: resume via `assertSignable`, which reads the real hold state.
  if (outcome !== 'RESERVED') return { state: 'REJECTED', reason: reserveOutcomeToReason(outcome), fingerprint };
  return { state: 'RESERVED', fingerprint };
}

/** evaluate → (escalate | reserve). Ledger errors propagate: treat a throw as refusal, keep any hold. */
export async function proposeIntent(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent, priceAgeSec: number): Promise<ProposeResult> {
  const d = await decide(deps, policy, intent, priceAgeSec);
  if (!d.ok) return { state: 'REJECTED', reason: d.reason };
  if (d.verdict.decision === 'FAIL_CLOSED_REJECT') return { state: 'REJECTED', reason: d.verdict.reason, fingerprint: d.fingerprint };
  if (d.verdict.decision === 'ESCALATE_HUMAN_APPROVAL') {
    transition('PROPOSED', 'AWAITING_HUMAN', { verdict: d.verdict.decision });
    return { state: 'AWAITING_HUMAN', fingerprint: d.fingerprint };
  }
  transition('PROPOSED', 'RESERVED', { verdict: d.verdict.decision });
  return reserveHold(deps, policy as Policy, intent, d.fingerprint, d.windowKey);
}

/** AWAITING_HUMAN → RESERVED. Re-evaluates against current state; the approval must match this exact fingerprint. */
export async function approveIntent(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent, approval: Approval, priceAgeSec: number): Promise<ProposeResult> {
  const d = await decide(deps, policy, intent, priceAgeSec);
  if (!d.ok) return { state: 'REJECTED', reason: d.reason };
  if (d.verdict.decision === 'FAIL_CLOSED_REJECT') return { state: 'REJECTED', reason: d.verdict.reason, fingerprint: d.fingerprint };
  if (d.verdict.decision !== 'ESCALATE_HUMAN_APPROVAL') return { state: 'REJECTED', reason: 'INVALID_INPUT', fingerprint: d.fingerprint };
  if (!await approvalOk(deps, policy as Policy, approval, intent, d.fingerprint, d.nowMs)) return { state: 'REJECTED', reason: 'APPROVAL_INVALID', fingerprint: d.fingerprint };
  transition('AWAITING_HUMAN', 'RESERVED', { approved: true });
  return reserveHold(deps, policy as Policy, intent, d.fingerprint, d.windowKey);
}

/**
 * Experimental pre-sign check; separate reads are not an atomic signer claim. Do not connect to a signer.
 * `intent` MUST be rebuilt from the decoded transaction
 * (calldata/terms), not from the original proposal, so a mismatch shows up as CALLDATA_MISMATCH.
 * `priceAgeSec` is the age of the quote that produced that transaction.
 */
export async function assertSignable(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent, approval: Approval | undefined, priceAgeSec: number): Promise<SignCheck> {
  const b = await bind(deps, policy, intent);
  if (!b.ok) return b;
  const p = policy as Policy;
  if (await deps.ledger.isLatched(intent.treasuryId)) return fail('DUPLICATE_OR_LATCHED_INTENT');
  const hold = await deps.ledger.hold(intent.treasuryId, intent.id);
  if (!hold) return fail('INVALID_INPUT');
  if (hold.state !== 'RESERVED') return fail('DUPLICATE_OR_LATCHED_INTENT');
  if (hold.fingerprint !== b.fingerprint || hold.amountMicroUsd !== intent.notionalMicroUsd + intent.feeCapMicroUsd) return fail('CALLDATA_MISMATCH');
  // Re-check against the *current* policy with this hold excluded from the committed total.
  const pending = await deps.ledger.pending(intent.treasuryId);
  if (pending < hold.amountMicroUsd) return fail('INVALID_INPUT');
  const total = (await deps.ledger.spent(intent.treasuryId, b.windowKey)) + pending;
  const others = total - hold.amountMicroUsd;
  const verdict = evaluate(p, intent, others, priceAgeSec, false);
  if (verdict.decision === 'FAIL_CLOSED_REJECT') return fail(verdict.reason);
  if (verdict.decision === 'ESCALATE_HUMAN_APPROVAL' && !await approvalOk(deps, p, approval, intent, b.fingerprint, b.nowMs)) return fail('APPROVAL_INVALID');
  transition('RESERVED', 'SIGNED');
  return { ok: true, fingerprint: b.fingerprint };
}

/**
 * Preflight + atomic claim. Returns ok only for the single caller that wins `ledger.claimSign`; every other
 * executor (and any retry, including by the same claimant) is refused. The budget re-check in `assertSignable`
 * is advisory; the claim itself is atomic in the ledger. A throw means the claim state is unknown: do not sign,
 * and reconcile the intent manually (it may already be SIGNING).
 */
export async function claimForSigning(deps: PipelineDeps, policy: Policy | null, intent: ExecutionIntent, approval: Approval | undefined, priceAgeSec: number, claimantId: string): Promise<SignCheck> {
  const pre = await assertSignable(deps, policy, intent, approval, priceAgeSec);
  if (!pre.ok) return pre;
  const outcome = await deps.ledger.claimSign(intent.treasuryId, intent.id, pre.fingerprint, claimantId);
  if (outcome === 'CLAIMED') return pre;
  return fail(outcome === 'FINGERPRINT_MISMATCH' ? 'CALLDATA_MISMATCH' : outcome === 'NOT_FOUND' ? 'INVALID_INPUT' : 'DUPLICATE_OR_LATCHED_INTENT');
}

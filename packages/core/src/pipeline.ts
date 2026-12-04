import { evaluate, transition, type Intent, type Policy, type RejectionReasonCode, type Verdict } from './index.js';
import { fingerprintIntent, type FingerprintIntent } from './fingerprint.js';
import { MAX_LEDGER_MICRO_USD, isLedgerId, reserveOutcomeToReason, type BudgetLedger } from './ledger.js';
import { parseCanonicalIsoMs } from './iso-time.js';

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

const parseTime = parseCanonicalIsoMs;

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
  // Hold immutable snapshots across verifier and ledger awaits; the caller retains its objects.
  const snapshotIntent = Object.freeze({ ...intent });
  const snapshotApproval = Object.freeze({ ...approval });
  const snapshotPolicy = policy && Array.isArray(policy.allowedNetworks) && Array.isArray(policy.allowedProtocols) ? Object.freeze({ ...policy, allowedNetworks: Object.freeze([...policy.allowedNetworks]), allowedProtocols: Object.freeze([...policy.allowedProtocols]) }) : null;
  const d = await decide(deps, snapshotPolicy, snapshotIntent, priceAgeSec);
  if (!d.ok) return { state: 'REJECTED', reason: d.reason };
  if (d.verdict.decision === 'FAIL_CLOSED_REJECT') return { state: 'REJECTED', reason: d.verdict.reason, fingerprint: d.fingerprint };
  if (d.verdict.decision !== 'ESCALATE_HUMAN_APPROVAL') return { state: 'REJECTED', reason: 'INVALID_INPUT', fingerprint: d.fingerprint };
  if (!await approvalOk(deps, snapshotPolicy as Policy, snapshotApproval, snapshotIntent, d.fingerprint, d.nowMs)) return { state: 'REJECTED', reason: 'APPROVAL_INVALID', fingerprint: d.fingerprint };
  // Advisory recheck only; the store must enforce expiry atomically with reserve.
  const current = deps.now()?.getTime();
  const intentExpiry = parseTime(snapshotIntent.expiresAt), approvalExpiry = parseTime(snapshotApproval.expiresAt);
  if (!Number.isFinite(current) || intentExpiry === null || intentExpiry <= current || new Date(current).toISOString().slice(0, 10) !== d.windowKey) return { state: 'REJECTED', reason: 'INTENT_EXPIRED', fingerprint: d.fingerprint };
  if (approvalExpiry === null || approvalExpiry <= current) return { state: 'REJECTED', reason: 'APPROVAL_INVALID', fingerprint: d.fingerprint };
  transition('AWAITING_HUMAN', 'RESERVED', { approved: true });
  return reserveHold(deps, snapshotPolicy as Policy, snapshotIntent, d.fingerprint, d.windowKey);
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
  // Snapshot caller-owned fields before awaiting external verifier or ledger calls.
  const claimIntent = Object.freeze({ ...intent });
  const claimApproval = approval ? Object.freeze({ ...approval }) : undefined;
  const pre = await assertSignable(deps, policy, claimIntent, claimApproval, priceAgeSec);
  if (!pre.ok) return pre;
  // This is still advisory: only a store-authoritative, fenced signer can close
  // the race between this check, the claim and the actual signature.
  const stillFresh = (): boolean => {
    const nowMs = deps.now()?.getTime();
    const intentExpiry = parseTime(claimIntent.expiresAt);
    if (!Number.isFinite(nowMs) || intentExpiry === null || intentExpiry <= nowMs) return false;
    if (claimIntent.notionalMicroUsd > (policy as Policy).maxTradeMicroUsd) {
      const approvalExpiry = parseTime(claimApproval?.expiresAt);
      if (approvalExpiry === null || approvalExpiry <= nowMs) return false;
    }
    return true;
  };
  if (!stillFresh()) return fail('INTENT_EXPIRED');
  const outcome = await deps.ledger.claimSign(claimIntent.treasuryId, claimIntent.id, pre.fingerprint, claimantId);
  if (outcome === 'CLAIMED') {
    // Do not release an uncertain claim. Keep its hold and stop the treasury.
    if (!stillFresh()) { await deps.ledger.latch(claimIntent.treasuryId); return fail('INTENT_EXPIRED'); }
    return pre;
  }
  return fail(outcome === 'FINGERPRINT_MISMATCH' ? 'CALLDATA_MISMATCH' : outcome === 'NOT_FOUND' ? 'INVALID_INPUT' : 'DUPLICATE_OR_LATCHED_INTENT');
}

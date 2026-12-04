import { MAX_LEDGER_MICRO_USD } from './ledger.js';

export type ProtocolId = 'uniswap-trading-api' | 'bonzo-testnet' | 'saucerswap-v2' | 'hedera-x402-feed';
export interface Policy {
  killSwitch: boolean;
  maxTradeMicroUsd: bigint;
  approvalCeilingMicroUsd: bigint;
  dailyBudgetMicroUsd: bigint;
  maxX402FeeMicroUsd: bigint;
  maxSlippageBps: number;
  priceMaxAgeSec: number;
  allowedProtocols: readonly ProtocolId[];
  /** Bound into every fingerprint; a change invalidates reservations at signing time. */
  policyVersion: string;
  allowedNetworks: readonly string[];
  maxIntentTtlSec: number;
  approvalMaxAgeSec: number;
}
export interface Intent {
  id: string;
  protocol: ProtocolId;
  notionalMicroUsd: bigint;
  slippageBps: number;
  isDataPurchase: boolean;
}
export type Decision = 'AUTONOMOUS_EXECUTE' | 'ESCALATE_HUMAN_APPROVAL' | 'FAIL_CLOSED_REJECT';
export type RejectionReasonCode = 'NONE' | 'ENS_UNAVAILABLE_OR_INVALID' | 'INVALID_INPUT' | 'PRICE_STALE' | 'DUPLICATE_OR_LATCHED_INTENT' | 'PROTOCOL_NOT_ALLOWLISTED' | 'SLIPPAGE_EXCEEDS_POLICY' | 'X402_TERMS_VIOLATION' | 'EXCEEDS_HARD_CEILING' | 'EXCEEDS_DAILY_BUDGET' | 'NO_ROUTE' | 'LOCK_HELD' | 'ENS_EPOCH_CHANGED' | 'CALLDATA_MISMATCH' | 'NETWORK_NOT_ALLOWLISTED' | 'INTENT_EXPIRED' | 'APPROVAL_INVALID';
export interface Verdict { decision: Decision; reason: RejectionReasonCode; remainingMicroUsd: bigint }
const protocols = new Set<string>(['uniswap-trading-api','bonzo-testnet','saucerswap-v2','hedera-x402-feed']);

/** Missing or malformed ENS records never fall back to permissive defaults. */
export function parsePolicy(records: Record<string, string | undefined>): Policy | null {
  const get = (key: string) => { const fullKey = `aegis.policy.${key}`; const value = records && Object.hasOwn(records, fullKey) ? records[fullKey] : undefined; return typeof value === 'string' ? value : undefined; };
  const positive = (value: string | undefined): bigint | null => value && /^[1-9][0-9]{0,29}$/.test(value) && BigInt(value) <= MAX_LEDGER_MICRO_USD ? BigInt(value) : null;
  const maxTradeMicroUsd = positive(get('maxTradeMicroUsd'));
  const approvalCeilingMicroUsd = positive(get('approvalCeilingMicroUsd'));
  const dailyBudgetMicroUsd = positive(get('dailyBudgetMicroUsd'));
  const maxX402FeeMicroUsd = positive(get('maxX402FeeMicroUsd'));
  const slip = get('maxSlippageBps');
  const age = get('priceMaxAgeSec');
  const names = get('allowedProtocols')?.split(',').map(x => x.trim());
  const policyVersion = get('policyVersion');
  const networks = get('allowedNetworks')?.split(',').map(x => x.trim());
  const ttl = get('maxIntentTtlSec');
  const approvalAge = get('approvalMaxAgeSec');
  const boundedInt = (v: string | undefined, max: number) => !!v && /^[1-9][0-9]{0,5}$/.test(v) && Number(v) <= max;
  if (!policyVersion || !/^[A-Za-z0-9._-]{1,64}$/.test(policyVersion) || !networks?.length || networks.some(x => !/^[a-z0-9-]{3,8}:[A-Za-z0-9-]{1,32}$/.test(x)) || new Set(networks).size !== networks.length || !boundedInt(ttl, 3600) || !boundedInt(approvalAge, 3600)) return null;
  if (get('killSwitch') !== 'false' || maxTradeMicroUsd === null || approvalCeilingMicroUsd === null || dailyBudgetMicroUsd === null || maxX402FeeMicroUsd === null || approvalCeilingMicroUsd < maxTradeMicroUsd || !slip || !/^[1-9][0-9]*$/.test(slip) || Number(slip) > 500 || !age || !/^[1-9][0-9]*$/.test(age) || Number(age) < 5 || Number(age) > 300 || !names?.length || names.some(x => !protocols.has(x)) || new Set(names).size !== names.length) return null;
  return {killSwitch:false,maxTradeMicroUsd,approvalCeilingMicroUsd,dailyBudgetMicroUsd,maxX402FeeMicroUsd,maxSlippageBps:Number(slip),priceMaxAgeSec:Number(age),allowedProtocols:names as ProtocolId[],policyVersion,allowedNetworks:networks,maxIntentTtlSec:Number(ttl),approvalMaxAgeSec:Number(approvalAge)};
}

/** Pure evaluation; caller must reserve budget atomically before execution. */
export function evaluate(policy: Policy | null, intent: Intent, committedAndReserved: bigint, priceAgeSec: number, duplicate: boolean): Verdict {
  const reject = (reason: RejectionReasonCode, remainingMicroUsd = 0n): Verdict => ({decision:'FAIL_CLOSED_REJECT',reason,remainingMicroUsd});
  if (!policy || typeof policy !== 'object' || policy.killSwitch !== false || typeof policy.maxTradeMicroUsd !== 'bigint' || policy.maxTradeMicroUsd <= 0n || policy.maxTradeMicroUsd > MAX_LEDGER_MICRO_USD || typeof policy.approvalCeilingMicroUsd !== 'bigint' || policy.approvalCeilingMicroUsd < policy.maxTradeMicroUsd || policy.approvalCeilingMicroUsd > MAX_LEDGER_MICRO_USD || typeof policy.dailyBudgetMicroUsd !== 'bigint' || policy.dailyBudgetMicroUsd <= 0n || policy.dailyBudgetMicroUsd > MAX_LEDGER_MICRO_USD || typeof policy.maxX402FeeMicroUsd !== 'bigint' || policy.maxX402FeeMicroUsd <= 0n || policy.maxX402FeeMicroUsd > MAX_LEDGER_MICRO_USD || !Number.isInteger(policy.maxSlippageBps) || policy.maxSlippageBps < 1 || policy.maxSlippageBps > 500 || !Number.isInteger(policy.priceMaxAgeSec) || policy.priceMaxAgeSec < 5 || policy.priceMaxAgeSec > 300 || !Array.isArray(policy.allowedProtocols) || !policy.allowedProtocols.length || Array.from(policy.allowedProtocols).some(x => typeof x !== 'string' || !protocols.has(x)) || new Set(policy.allowedProtocols).size !== policy.allowedProtocols.length || typeof policy.policyVersion !== 'string' || !policy.policyVersion || policy.policyVersion.length > 80 || !Array.isArray(policy.allowedNetworks) || !policy.allowedNetworks.length || policy.allowedNetworks.some(x => typeof x !== 'string' || !x || x.length > 64) || new Set(policy.allowedNetworks).size !== policy.allowedNetworks.length || !Number.isInteger(policy.maxIntentTtlSec) || policy.maxIntentTtlSec < 1 || policy.maxIntentTtlSec > 3600 || !Number.isInteger(policy.approvalMaxAgeSec) || policy.approvalMaxAgeSec < 1 || policy.approvalMaxAgeSec > 3600) return reject('ENS_UNAVAILABLE_OR_INVALID');
  if (!intent || typeof intent !== 'object' || typeof intent.id !== 'string' || !intent.id.trim() || typeof intent.protocol !== 'string' || !protocols.has(intent.protocol) || typeof intent.notionalMicroUsd !== 'bigint' || intent.notionalMicroUsd <= 0n || typeof committedAndReserved !== 'bigint' || committedAndReserved < 0n || !Number.isInteger(intent.slippageBps) || intent.slippageBps < 0 || typeof duplicate !== 'boolean') return reject('INVALID_INPUT');
  const remaining = committedAndReserved < policy.dailyBudgetMicroUsd ? policy.dailyBudgetMicroUsd - committedAndReserved : 0n;
  const rejectWithRemaining = (reason: RejectionReasonCode): Verdict => reject(reason, remaining);
  if (typeof intent.isDataPurchase !== 'boolean' || intent.isDataPurchase !== (intent.protocol === 'hedera-x402-feed')) return rejectWithRemaining('INVALID_INPUT');
  if (!Number.isFinite(priceAgeSec) || priceAgeSec < 0 || priceAgeSec > policy.priceMaxAgeSec) return rejectWithRemaining('PRICE_STALE');
  if (duplicate) return rejectWithRemaining('DUPLICATE_OR_LATCHED_INTENT');
  if (!policy.allowedProtocols.includes(intent.protocol)) return rejectWithRemaining('PROTOCOL_NOT_ALLOWLISTED');
  if (intent.slippageBps > policy.maxSlippageBps) return rejectWithRemaining('SLIPPAGE_EXCEEDS_POLICY');
  if (intent.isDataPurchase && intent.notionalMicroUsd > policy.maxX402FeeMicroUsd) return rejectWithRemaining('X402_TERMS_VIOLATION');
  if (intent.notionalMicroUsd > policy.approvalCeilingMicroUsd) return rejectWithRemaining('EXCEEDS_HARD_CEILING');
  if (intent.notionalMicroUsd > remaining) return rejectWithRemaining('EXCEEDS_DAILY_BUDGET');
  return {decision: intent.notionalMicroUsd > policy.maxTradeMicroUsd ? 'ESCALATE_HUMAN_APPROVAL' : 'AUTONOMOUS_EXECUTE', reason:'NONE',remainingMicroUsd:remaining};
}

export type State = 'PROPOSED' | 'AWAITING_HUMAN' | 'RESERVED' | 'SIGNED' | 'SUBMITTED' | 'REJECTED' | 'EXECUTED' | 'EXECUTION_FAILED' | 'INDETERMINATE_LATCHED';
export type Evidence = { kind: 'RECEIPT_SUCCESS' | 'RECEIPT_REVERT' | 'DEFINITIVE_NOT_SENT'; ref: string };
export interface TransitionContext { verdict?: Decision; approved?: boolean; evidence?: Evidence }

/** Checks lifecycle shape only. Callers must authenticate approval and verify evidence. */
export function transition(from: State, to: State, ctx: TransitionContext = {}): State {
  if (typeof from !== 'string' || typeof to !== 'string') throw new Error('Invalid transition: states must be strings');
  const evidence = ctx?.evidence;
  const hasEvidence = (kind: Evidence['kind']) => evidence?.kind === kind && typeof evidence.ref === 'string' && evidence.ref.trim().length > 0;
  const valid =
    (from === 'PROPOSED' && to === 'REJECTED' && ctx.verdict === 'FAIL_CLOSED_REJECT') ||
    (from === 'PROPOSED' && to === 'AWAITING_HUMAN' && ctx.verdict === 'ESCALATE_HUMAN_APPROVAL') ||
    (from === 'PROPOSED' && to === 'RESERVED' && ctx.verdict === 'AUTONOMOUS_EXECUTE') ||
    (from === 'AWAITING_HUMAN' && to === 'REJECTED') ||
    (from === 'AWAITING_HUMAN' && to === 'RESERVED' && ctx.approved === true) ||
    (from === 'RESERVED' && to === 'SIGNED') ||
    (from === 'SIGNED' && to === 'SUBMITTED') ||
    ((from === 'SIGNED' || from === 'SUBMITTED') && to === 'INDETERMINATE_LATCHED') ||
    (from === 'SUBMITTED' && to === 'EXECUTED' && hasEvidence('RECEIPT_SUCCESS')) ||
    ((from === 'RESERVED' || from === 'SIGNED') && to === 'EXECUTION_FAILED' && hasEvidence('DEFINITIVE_NOT_SENT')) ||
    (from === 'SUBMITTED' && to === 'EXECUTION_FAILED' && hasEvidence('RECEIPT_REVERT'));
  if (!valid) throw new Error(`Invalid transition: ${from} -> ${to}`);
  return to;
}
export * from './ledger.js';
export * from './fingerprint.js';
export * from './pipeline.js';

export * from './approval-digest.js';

export * from './iso-time.js';

export * from './p256-verifier.js';

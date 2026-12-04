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
}
export interface Intent {
  id: string;
  protocol: ProtocolId;
  notionalMicroUsd: bigint;
  slippageBps: number;
  isDataPurchase: boolean;
}
export type Decision = 'AUTONOMOUS_EXECUTE' | 'ESCALATE_HUMAN_APPROVAL' | 'FAIL_CLOSED_REJECT';
export interface Verdict { decision: Decision; reason: string; remainingMicroUsd: bigint }
const protocols = new Set<string>(['uniswap-trading-api','bonzo-testnet','saucerswap-v2','hedera-x402-feed']);

/** Missing or malformed ENS records never fall back to permissive defaults. */
export function parsePolicy(records: Record<string, string | undefined>): Policy | null {
  const get = (key: string) => { const fullKey = `aegis.policy.${key}`; const value = records && Object.hasOwn(records, fullKey) ? records[fullKey] : undefined; return typeof value === 'string' ? value : undefined; };
  const positive = (value: string | undefined): bigint | null => value && /^[1-9][0-9]{0,29}$/.test(value) ? BigInt(value) : null;
  const maxTradeMicroUsd = positive(get('maxTradeMicroUsd'));
  const approvalCeilingMicroUsd = positive(get('approvalCeilingMicroUsd'));
  const dailyBudgetMicroUsd = positive(get('dailyBudgetMicroUsd'));
  const maxX402FeeMicroUsd = positive(get('maxX402FeeMicroUsd'));
  const slip = get('maxSlippageBps');
  const age = get('priceMaxAgeSec');
  const names = get('allowedProtocols')?.split(',').map(x => x.trim());
  if (get('killSwitch') !== 'false' || maxTradeMicroUsd === null || approvalCeilingMicroUsd === null || dailyBudgetMicroUsd === null || maxX402FeeMicroUsd === null || approvalCeilingMicroUsd < maxTradeMicroUsd || !slip || !/^[1-9][0-9]*$/.test(slip) || Number(slip) > 500 || !age || !/^[1-9][0-9]*$/.test(age) || Number(age) < 5 || Number(age) > 300 || !names?.length || names.some(x => !protocols.has(x)) || new Set(names).size !== names.length) return null;
  return {killSwitch:false,maxTradeMicroUsd,approvalCeilingMicroUsd,dailyBudgetMicroUsd,maxX402FeeMicroUsd,maxSlippageBps:Number(slip),priceMaxAgeSec:Number(age),allowedProtocols:names as ProtocolId[]};
}

/** Pure evaluation; caller must reserve budget atomically before execution. */
export function evaluate(policy: Policy | null, intent: Intent, committedAndReserved: bigint, priceAgeSec: number, duplicate: boolean): Verdict {
  const reject = (reason: string, remainingMicroUsd = 0n): Verdict => ({decision:'FAIL_CLOSED_REJECT',reason,remainingMicroUsd});
  if (!policy || typeof policy !== 'object' || policy.killSwitch !== false || typeof policy.maxTradeMicroUsd !== 'bigint' || policy.maxTradeMicroUsd <= 0n || typeof policy.approvalCeilingMicroUsd !== 'bigint' || policy.approvalCeilingMicroUsd < policy.maxTradeMicroUsd || typeof policy.dailyBudgetMicroUsd !== 'bigint' || policy.dailyBudgetMicroUsd <= 0n || typeof policy.maxX402FeeMicroUsd !== 'bigint' || policy.maxX402FeeMicroUsd <= 0n || !Number.isInteger(policy.maxSlippageBps) || policy.maxSlippageBps < 1 || policy.maxSlippageBps > 500 || !Number.isInteger(policy.priceMaxAgeSec) || policy.priceMaxAgeSec < 5 || policy.priceMaxAgeSec > 300 || !Array.isArray(policy.allowedProtocols) || !policy.allowedProtocols.length || Array.from(policy.allowedProtocols).some(x => typeof x !== 'string' || !protocols.has(x)) || new Set(policy.allowedProtocols).size !== policy.allowedProtocols.length) return reject('ENS_UNAVAILABLE_OR_INVALID');
  if (!intent || typeof intent !== 'object' || typeof intent.id !== 'string' || !intent.id.trim() || typeof intent.protocol !== 'string' || !protocols.has(intent.protocol) || typeof intent.notionalMicroUsd !== 'bigint' || intent.notionalMicroUsd <= 0n || typeof committedAndReserved !== 'bigint' || committedAndReserved < 0n || !Number.isInteger(intent.slippageBps) || intent.slippageBps < 0 || typeof duplicate !== 'boolean') return reject('INVALID_INPUT');
  const remaining = committedAndReserved < policy.dailyBudgetMicroUsd ? policy.dailyBudgetMicroUsd - committedAndReserved : 0n;
  const rejectWithRemaining = (reason: string): Verdict => reject(reason, remaining);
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

export type State = 'PROPOSED' | 'AWAITING_HUMAN' | 'RESERVED' | 'REJECTED' | 'EXECUTED' | 'EXECUTION_FAILED' | 'INDETERMINATE_LATCHED';
const transitions: Record<State, readonly State[]> = {PROPOSED:['REJECTED','AWAITING_HUMAN','RESERVED'],AWAITING_HUMAN:['REJECTED','RESERVED'],RESERVED:['EXECUTED','EXECUTION_FAILED','INDETERMINATE_LATCHED'],REJECTED:[],EXECUTED:[],EXECUTION_FAILED:[],INDETERMINATE_LATCHED:[]};
export function transition(from: State, to: State): State {
  if (typeof from !== 'string' || typeof to !== 'string') throw new Error('Invalid transition: states must be strings');
  if (!Object.hasOwn(transitions, from) || !transitions[from].includes(to)) throw new Error(`Invalid transition: ${from} -> ${to}`);
  return to;
}

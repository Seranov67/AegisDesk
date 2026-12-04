/** Immutable fields that must be bound to a reservation and later transaction checks. */
export interface FingerprintIntent {
  treasuryId: string;
  network: string;
  protocol: string;
  action: string;
  assetIn: string;
  assetOut: string;
  recipient: string;
  amountAtomic: bigint;
  feeCapAtomic: bigint;
  feeCapMicroUsd: bigint;
  /** Policy-side notional that the budget check and reservation were made for. */
  notionalMicroUsd: bigint;
  slippageBps: number;
  expiresAt: string;
  policyVersion: string;
}

/** Hash a versioned ordered tuple. Canonical identifier formats must be enforced by adapters. */
export async function fingerprintIntent(intent: FingerprintIntent): Promise<string> {
  const strings = [intent?.treasuryId, intent?.network, intent?.protocol, intent?.action,
    intent?.assetIn, intent?.assetOut, intent?.recipient, intent?.expiresAt, intent?.policyVersion];
  if (strings.some(value => typeof value !== 'string' || !value || value !== value.trim() || value.length > 256) ||
      typeof intent.amountAtomic !== 'bigint' || intent.amountAtomic <= 0n ||
      typeof intent.feeCapAtomic !== 'bigint' || intent.feeCapAtomic < 0n ||
      typeof intent.feeCapMicroUsd !== 'bigint' || intent.feeCapMicroUsd < 0n || intent.feeCapMicroUsd.toString().length > 78 ||
      typeof intent.notionalMicroUsd !== 'bigint' || intent.notionalMicroUsd <= 0n || intent.notionalMicroUsd.toString().length > 78 ||
      !Number.isInteger(intent.slippageBps) || intent.slippageBps < 0 || intent.slippageBps > 10_000 ||
      intent.amountAtomic.toString().length > 78 || intent.feeCapAtomic.toString().length > 78) {
    throw new Error('INVALID_FINGERPRINT_INTENT');
  }
  const canonical = JSON.stringify(['aegis-intent-v3', ...strings.slice(0, 7),
    intent.amountAtomic.toString(), intent.feeCapAtomic.toString(),
    intent.notionalMicroUsd.toString(), intent.feeCapMicroUsd.toString(), intent.slippageBps, ...strings.slice(7)]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

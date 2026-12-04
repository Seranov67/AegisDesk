/** Experimental metadata contract. Validation alone does not authenticate an approval. */
export type ClaimMetadata =
  | { intentExpiresAtMs: number; approval: { mode: 'none' } }
  | { intentExpiresAtMs: number; approval: { mode: 'required'; approvedAtMs: number; expiresAtMs: number; proofDigest: string } };

const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 9_999_999_999_999;

/** Reject legacy/malformed metadata. Input must come from an authenticated, immutable snapshot. */
export function validateClaimMetadata(input: unknown): ClaimMetadata | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  if (!timestamp(record.intentExpiresAtMs) || !record.approval || typeof record.approval !== 'object' || Array.isArray(record.approval)) return null;
  const approval = record.approval as Record<string, unknown>;
  if (approval.mode === 'none') {
    if (Object.keys(approval).length !== 1) return null;
    return { intentExpiresAtMs: record.intentExpiresAtMs, approval: { mode: 'none' } };
  }
  if (approval.mode !== 'required' || !timestamp(approval.approvedAtMs) || !timestamp(approval.expiresAtMs) || approval.approvedAtMs >= approval.expiresAtMs || typeof approval.proofDigest !== 'string' || !/^[0-9a-f]{64}$/.test(approval.proofDigest)) return null;
  return { intentExpiresAtMs: record.intentExpiresAtMs, approval: { mode: 'required', approvedAtMs: approval.approvedAtMs, expiresAtMs: approval.expiresAtMs, proofDigest: approval.proofDigest } };
}

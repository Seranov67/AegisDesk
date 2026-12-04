import type { Approval } from './pipeline.js';
import { isLedgerId } from './ledger.js';
import { parseCanonicalIsoMs } from './iso-time.js';

/** Verifier must authenticate the treasury and every approval field against trusted credentials. */
export interface TreasuryApprovalVerifier { verify(approval: Readonly<Approval>, context: Readonly<{treasuryId: string}>): Promise<boolean> }

/** Experimental immutable receipt of a verifier result; hashing does not prove authenticity. */
export async function verifiedApprovalDigest(treasuryId: string, input: Approval, verifier: TreasuryApprovalVerifier): Promise<string | null> {
  try {
    if (!isLedgerId(treasuryId) || !input || typeof input !== 'object') return null;
    const a = Object.freeze({ intentId: input.intentId, fingerprint: input.fingerprint, approverId: input.approverId, approvedAt: input.approvedAt, expiresAt: input.expiresAt, proof: input.proof });
    const iso = (v: unknown): v is string => typeof v === 'string' && parseCanonicalIsoMs(v) !== null;
    if (!isLedgerId(a.intentId) || typeof a.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(a.fingerprint) || typeof a.approverId !== 'string' || !a.approverId.trim() || a.approverId.length > 256 || typeof a.proof !== 'string' || !a.proof || a.proof.length > 16384 || !iso(a.approvedAt) || !iso(a.expiresAt) || parseCanonicalIsoMs(a.approvedAt)! >= parseCanonicalIsoMs(a.expiresAt)!) return null;
    if (await verifier.verify(a, Object.freeze({ treasuryId })) !== true) return null;
    const payload = JSON.stringify(['aegis-verified-approval-v1', treasuryId, a.intentId, a.fingerprint, a.approverId, a.approvedAt, a.expiresAt, a.proof]);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
    return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2,'0')).join('');
  } catch { return null; }
}

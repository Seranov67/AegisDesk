import { verifiedApprovalDigest, parseCanonicalIsoMs, type TreasuryApprovalVerifier } from '@aegis/core';
import type { Approval, ReserveRequest } from '@aegis/core';
import type { V2Metadata } from './experimental-v2.js';

/** Experimental only: no signing authorization, replay protection or trusted transaction evidence. */
export interface V2Adapter {
  reserve(req: ReserveRequest, metadata: V2Metadata): Promise<string>;
  claim(treasuryId: string, intentId: string, fingerprint: string, claimant: string, proofDigest: string, limitMicroUsd: bigint, windowKey: string): Promise<string>;
}
const parseCanonical = parseCanonicalIsoMs;
function snapshot(req: ReserveRequest, approval: Approval) {
  // Explicit fields prevent unexpected getters or later object mutation from changing verified values.
  return { req: Object.freeze({treasuryId:req.treasuryId,intentId:req.intentId,fingerprint:req.fingerprint,amountMicroUsd:req.amountMicroUsd,limitMicroUsd:req.limitMicroUsd,windowKey:req.windowKey}),
    approval: Object.freeze({intentId:approval.intentId,fingerprint:approval.fingerprint,approverId:approval.approverId,approvedAt:approval.approvedAt,expiresAt:approval.expiresAt,proof:approval.proof}) };
}
async function verified(req:ReserveRequest, approval:Approval, verifier:TreasuryApprovalVerifier) {
  if (req.intentId!==approval.intentId || req.fingerprint!==approval.fingerprint) return null;
  const start=parseCanonical(approval.approvedAt), end=parseCanonical(approval.expiresAt);
  if (start===null || end===null || start>=end) return null;
  const proofDigest=await verifiedApprovalDigest(req.treasuryId,approval,verifier);
  return proofDigest ? {approvedAtMs:start,expiresAtMs:end,proofDigest} : null;
}
export async function reserveApprovedV2(adapter:V2Adapter, verifier:TreasuryApprovalVerifier, request:ReserveRequest, intentExpiry:string, approval:Approval):Promise<string> {
  try {
    const snap=snapshot(request,approval), expiry=parseCanonical(intentExpiry);
    if(expiry===null)return 'INVALID_INPUT';
    const a=await verified(snap.req,snap.approval,verifier);
    if(!a)return 'APPROVAL_INVALID';
    return await adapter.reserve(snap.req,{intentExpiresAtMs:expiry,approval:{mode:'required',...a}});
  } catch { return 'UNKNOWN_OUTCOME'; }
}
export async function claimApprovedV2(adapter:V2Adapter, verifier:TreasuryApprovalVerifier, request:ReserveRequest, approval:Approval, claimant:string):Promise<string> {
  try {
    const snap=snapshot(request,approval), a=await verified(snap.req,snap.approval,verifier);
    if(!a)return 'APPROVAL_INVALID';
    return await adapter.claim(snap.req.treasuryId,snap.req.intentId,snap.req.fingerprint,claimant,a.proofDigest,snap.req.limitMicroUsd,snap.req.windowKey);
  } catch { return 'UNKNOWN_OUTCOME'; }
}

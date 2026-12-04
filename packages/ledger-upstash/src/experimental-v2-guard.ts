import { evaluate, fingerprintIntent, parseCanonicalIsoMs } from '@aegis/core';
import type { Approval, ExecutionIntent, Policy, TreasuryApprovalVerifier } from '@aegis/core';
import { reserveApprovedV2, claimApprovedV2, type V2Adapter } from './experimental-v2-flow.js';

/** Experimental: caller must provide a trusted policy, price age and clock; not a signing authorization. */
export async function guardedApprovalReserveV2(adapter:V2Adapter, verifier:TreasuryApprovalVerifier, policy:Policy, intent:ExecutionIntent, approval:Approval, now:Date, priceAgeSec:number):Promise<string> {
  try {
    const i=Object.freeze({...intent}); const a=Object.freeze({...approval});
    const p=Object.freeze({...policy,allowedNetworks:Object.freeze([...policy.allowedNetworks]),allowedProtocols:Object.freeze([...policy.allowedProtocols])});
    if (typeof p.policyVersion!=='string' || !p.policyVersion || !Number.isInteger(p.maxIntentTtlSec) || p.maxIntentTtlSec<1 || !Number.isInteger(p.approvalMaxAgeSec) || p.approvalMaxAgeSec<1) return 'ENS_UNAVAILABLE_OR_INVALID';
    const nowMs=now.getTime(), expiry=parseCanonicalIsoMs(i.expiresAt), approved=parseCanonicalIsoMs(a.approvedAt), approvalExpiry=parseCanonicalIsoMs(a.expiresAt);
    if (!Number.isFinite(nowMs) || expiry===null || approved===null || approvalExpiry===null) return 'INVALID_INPUT';
    if (expiry<=nowMs || expiry-nowMs>p.maxIntentTtlSec*1000) return 'INTENT_EXPIRED';
    if (approved>nowMs || approvalExpiry<=nowMs || approvalExpiry-approved>p.approvalMaxAgeSec*1000) return 'APPROVAL_INVALID';
    if (i.policyVersion!==p.policyVersion) return 'ENS_EPOCH_CHANGED';
    if (!p.allowedNetworks.includes(i.network)) return 'NETWORK_NOT_ALLOWLISTED';
    const verdict=evaluate(p,i,0n,priceAgeSec,false);
    if (verdict.decision==='FAIL_CLOSED_REJECT') return verdict.reason;
    if (verdict.decision!=='ESCALATE_HUMAN_APPROVAL') return 'INVALID_INPUT';
    const fingerprint=await fingerprintIntent(i);
    if (a.intentId!==i.id || a.fingerprint!==fingerprint) return 'APPROVAL_INVALID';
    return await reserveApprovedV2(adapter,verifier,{treasuryId:i.treasuryId,intentId:i.id,fingerprint,amountMicroUsd:i.notionalMicroUsd+i.feeCapMicroUsd,limitMicroUsd:p.dailyBudgetMicroUsd,windowKey:new Date(nowMs).toISOString().slice(0,10)},i.expiresAt,a);
  } catch { return 'REFUSED'; }
}


/** Advisory pre-claim recheck only. Signer fencing and trusted current inputs remain mandatory. */
export async function guardedApprovalClaimV2(adapter:V2Adapter, verifier:TreasuryApprovalVerifier, policy:Policy, intent:ExecutionIntent, approval:Approval, now:Date, priceAgeSec:number, claimant:string):Promise<string> {
  try {
    const i=Object.freeze({...intent}), a=Object.freeze({...approval});
    const p=Object.freeze({...policy,allowedNetworks:Object.freeze([...policy.allowedNetworks]),allowedProtocols:Object.freeze([...policy.allowedProtocols])});
    if(typeof p.policyVersion!=='string' || !p.policyVersion || !Number.isInteger(p.maxIntentTtlSec) || p.maxIntentTtlSec<1 || !Number.isInteger(p.approvalMaxAgeSec) || p.approvalMaxAgeSec<1) return 'ENS_UNAVAILABLE_OR_INVALID';
    const nowMs=now.getTime(),expiry=parseCanonicalIsoMs(i.expiresAt),start=parseCanonicalIsoMs(a.approvedAt),end=parseCanonicalIsoMs(a.expiresAt);
    if(!Number.isFinite(nowMs)||expiry===null||start===null||end===null) return 'INVALID_INPUT';
    if(expiry<=nowMs || expiry-nowMs>p.maxIntentTtlSec*1000) return 'INTENT_EXPIRED';
    if(start>nowMs || end<=nowMs || end-start>p.approvalMaxAgeSec*1000) return 'APPROVAL_INVALID';
    if(i.policyVersion!==p.policyVersion) return 'ENS_EPOCH_CHANGED';
    if(!p.allowedNetworks.includes(i.network)) return 'NETWORK_NOT_ALLOWLISTED';
    const verdict=evaluate(p,i,0n,priceAgeSec,false);
    if(verdict.decision==='FAIL_CLOSED_REJECT') return verdict.reason;
    if(verdict.decision!=='ESCALATE_HUMAN_APPROVAL') return 'INVALID_INPUT';
    const fingerprint=await fingerprintIntent(i);
    if(a.intentId!==i.id || a.fingerprint!==fingerprint) return 'APPROVAL_INVALID';
    return await claimApprovedV2(adapter,verifier,{treasuryId:i.treasuryId,intentId:i.id,fingerprint,amountMicroUsd:i.notionalMicroUsd+i.feeCapMicroUsd,limitMicroUsd:p.dailyBudgetMicroUsd,windowKey:new Date(nowMs).toISOString().slice(0,10)},a,claimant);
  } catch { return 'REFUSED'; }
}

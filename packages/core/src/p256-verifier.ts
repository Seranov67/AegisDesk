import type { TreasuryApprovalVerifier } from './approval-digest.js';
import type { Approval } from './pipeline.js';

/** Versioned domain for a demo P-256 signature. All identity and policy-binding fields are signed. */
export function approvalSigningPayload(treasuryId:string, approval:Readonly<Approval>):Uint8Array {
  return new TextEncoder().encode(JSON.stringify(['aegis-approval-p256-v1',treasuryId,approval.intentId,approval.fingerprint,approval.approverId,approval.approvedAt,approval.expiresAt]));
}

/** Trusted key map must be configured out of band; there is no signer or key management here. */
export function createP256ApprovalVerifier(keys:Readonly<Record<string,JsonWebKey>>):TreasuryApprovalVerifier {
  const keyMap = Object.fromEntries(Object.entries(keys).map(([id,key])=>[id,Object.freeze({...key})]));
  return { async verify(approval, context) {
    try {
      if (!Object.hasOwn(keyMap,approval.approverId) || typeof approval.proof!=='string' || !/^[0-9a-f]{128}$/.test(approval.proof)) return false;
      const jwk=keyMap[approval.approverId];
      if(!jwk || jwk.kty!=='EC' || jwk.crv!=='P-256' || typeof jwk.x!=='string' || typeof jwk.y!=='string' || jwk.d!==undefined) return false;
      const bytes=Uint8Array.from(approval.proof.match(/../g)!,hex=>parseInt(hex,16));
      const key=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
      return await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,new Uint8Array(bytes).buffer,new Uint8Array(approvalSigningPayload(context.treasuryId,approval)).buffer);
    } catch { return false; }
  }};
}

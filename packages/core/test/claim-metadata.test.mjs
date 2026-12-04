import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateClaimMetadata } from '../dist/claim-metadata.js';

test('claim metadata rejects legacy records and invalid approval windows', () => {
  for (const value of [null, {}, {intentExpiresAtMs:1}, {intentExpiresAtMs:0,approval:{mode:'none'}}, {intentExpiresAtMs:1,approval:{mode:'none',expiresAtMs:2}}, {intentExpiresAtMs:1,approval:{mode:'required',approvedAtMs:2,expiresAtMs:2,proofDigest:'a'.repeat(64)}}, {intentExpiresAtMs:1,approval:{mode:'required',approvedAtMs:1,expiresAtMs:2,proofDigest:'x'.repeat(64)}}]) assert.equal(validateClaimMetadata(value), null);
});
test('claim metadata returns a detached snapshot for both approval modes', () => {
  const input={intentExpiresAtMs:100,approval:{mode:'required',approvedAtMs:1,expiresAtMs:90,proofDigest:'a'.repeat(64)}};
  const result=validateClaimMetadata(input); assert.deepEqual(result,input); input.approval.expiresAtMs=200; assert.equal(result.approval.expiresAtMs,90);
  assert.deepEqual(validateClaimMetadata({intentExpiresAtMs:100,approval:{mode:'none'}}),{intentExpiresAtMs:100,approval:{mode:'none'}});
});

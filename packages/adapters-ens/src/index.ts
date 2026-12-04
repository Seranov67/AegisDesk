import { parsePolicy, type Policy } from '@aegis/core';
import { createPublicClient, http } from 'viem';
import { normalize } from 'viem/ens';
import { sepolia } from 'viem/chains';

export const POLICY_KEYS = [
  'killSwitch', 'maxTradeMicroUsd', 'approvalCeilingMicroUsd', 'dailyBudgetMicroUsd',
  'maxX402FeeMicroUsd', 'maxSlippageBps', 'priceMaxAgeSec', 'allowedProtocols',
  'policyVersion', 'allowedNetworks', 'maxIntentTtlSec', 'approvalMaxAgeSec',
] as const;

export interface EnsReader {
  getChainId(): Promise<number>;
  getBlockNumber(): Promise<bigint>;
  getBlock(args: { blockNumber: bigint }): Promise<{ hash: string | null }>;
  getEnsText(args: { name: string; key: string; blockNumber: bigint }): Promise<string | null>;
}

export type PolicyRead =
  | { ok: true; name: string; blockNumber: bigint; blockHash: string; onchainPolicyVersion: string; policy: Policy }
  | { ok: false; reason: 'ENS_UNAVAILABLE_OR_INVALID' };

/** Read every record at one Sepolia block. Offchain CCIP reads are disabled for this adapter. */
export function createEnsPolicyReader(client: EnsReader) {
  return async function readPolicy(input: string): Promise<PolicyRead> {
    try {
      if (typeof input !== 'string' || !input || input !== input.trim()) throw new Error('Invalid name');
      const name = normalize(input);
      if (!name || await client.getChainId() !== 11155111) throw new Error('Wrong network');
      const blockNumber = await client.getBlockNumber();
      const before = await client.getBlock({ blockNumber });
      if (!before.hash) throw new Error('Missing block hash');
      const values = await Promise.all(POLICY_KEYS.map(key => client.getEnsText({ name, key: `aegis.policy.${key}`, blockNumber })));
      const after = await client.getBlock({ blockNumber });
      if (before.hash !== after.hash) throw new Error('Block changed');
      const records: Record<string, string | undefined> = {};
      POLICY_KEYS.forEach((key, index) => { records[`aegis.policy.${key}`] = values[index] ?? undefined; });
      const policy = parsePolicy(records);
      if (!policy) throw new Error('Invalid policy');
      const canonical = JSON.stringify(['aegis-policy-v1', name, ...POLICY_KEYS.map((key, index) => [key, values[index]])]);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
      const version = 'sha256-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      return { ok: true, name, blockNumber, blockHash: before.hash, onchainPolicyVersion: policy.policyVersion, policy: { ...policy, policyVersion: version } };
    } catch {
      return { ok: false, reason: 'ENS_UNAVAILABLE_OR_INVALID' };
    }
  };
}

export function createSepoliaPolicyReader(rpcUrl: string) {
  if (!rpcUrl || !/^https:\/\//i.test(rpcUrl)) throw new Error('HTTPS RPC URL required');
  const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl), ccipRead: false });
  return createEnsPolicyReader(client);
}

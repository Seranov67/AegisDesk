# Experimental policy and approval flow

This is a testnet prototype, not a wallet or a signing authorization. `experimental-v2.ts` reserves a hold with metadata and checks budget, UTC day, expiry and proof digest in an atomic Redis claim. `experimental-v2-guard.ts` performs advisory policy checks before reserve and claim. `p256-verifier.ts` verifies an approval signed with a configured P-256 public key, binding treasury, intent, fingerprint, approver and validity window. Keys must be provisioned through a trusted channel; a digest does not by itself authenticate an approval.

Run `npx pnpm@12.3.4 test` for the core and adapter tests. The separately run `node --test packages/ledger-upstash/test/experimental-v2.integration.mjs` needs a disposable Redis 7 instance on `127.0.0.1:16380` (override with `AEGIS_TEST_REDIS_PORT`). It creates random test key prefixes and attempts to delete them on completion. Use an isolated database, not a production instance.

The integration test creates a temporary P-256 key pair in memory, signs an approval, checks the policy, reserves and claims against Redis, and rejects a tampered signature. No blockchain transaction is sent. The test does not establish trust in the caller-supplied policy, price, time or configured key, and does not test failover, Upstash or signer fencing.

The main pipeline remains separate. A claim is not a right to sign: the system has no fenced signer, authenticated receipt verification, trusted price source, or verified crash recovery. Never connect this flow to real funds. Legacy holds lacking metadata cannot be claimed through v2; reconciliation remains necessary. Release of a `SIGNING` hold is unsafe without definitive non-execution evidence and signer fencing.

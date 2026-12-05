# AegisDesk

Early-stage, testnet-only prototype for a policy-guarded DeFi agent for ETHGlobal Agentic Markets. It includes a policy evaluator, intent state machine, ENS reader, local pipeline and atomic Upstash budget ledger. **Wallet execution, receipt verification, Hedera integration and a live demo are not implemented. An experimental P-256 approval verifier exists but is not integrated into a production execution path. Do not use with real funds.**

## Development

Requires Node.js 22 and pnpm 12. Run `pnpm install --frozen-lockfile` and `pnpm test`. Policy limits use bigint micro-USD bounded by the ledger maximum (10^12). The pure guard alone cannot authorize or safely execute a transaction; trusted input provenance, transaction verification, audit, and reconciliation remain to be built.

## Budget ledger prototype

The Upstash ledger keeps three kinds of state per treasury: confirmed spend in a UTC calendar day (expiring daily keys), **unresolved holds that count regardless of age** (`pending`, no expiry), and a latch. The accounting day is never caller-chosen: `reserve` and `confirm` verify `windowKey` against store time (`redis.call('TIME')`) atomically and refuse a mismatch with `WINDOW_MISMATCH`. A budget check is `confirmed(day) + pending + amount <= limit`. A hold leaves `pending` only through `confirm` (verified receipt, actual spend including fees; an overrun is recorded in full and latches) or `release` (verified definitive non-send only). Spend is attributed to the **confirmation** day, so a hold reserved before midnight and settled after counts against the settlement day; a repeated `confirm` compares both the actual amount and receipt digest and stays idempotent across days. An indeterminate outcome calls neither, so its hold keeps counting and the intent stays latched. Contradicting settlements latch the treasury. Confirmed spend rolls off with the day; this is a fixed window, not a rolling 24 hours.

A successful reservation is only a recorded hold and does not authorize signing. Production approval authentication, receipt verification, store-authoritative pipeline time and signer fencing are not implemented, and this prototype must not be connected to a signer. A real Upstash smoke test passed; failover, persistence and failure recovery remain unverified. See the [reconciliation outline](docs/reconciliation.md) for unresolved signing claims.

## Local pipeline (evaluate → approve → reserve → pre-sign gate)

`proposeIntent` binds the intent to a v3 fingerprint (including notional, slippage and fee cap), checks policy epoch, network allowlist and expiry, runs `evaluate`, then either escalates or reserves. `approveIntent` accepts an `Approval` bound to that exact fingerprint (authenticity is delegated to an injected `ApprovalVerifier`). `assertSignable` is an experimental pre-sign check, not signing authorization: it needs the intent rebuilt from decoded calldata, re-evaluates against the *current* policy and quote age, requires a live `RESERVED` hold with an identical fingerprint, an unlatched treasury and, above the autonomous limit, a fresh approval. Time comes from the caller's clock; store-authoritative time, integration of authenticated approver signatures and signer fencing remain open. Its ledger reads are separate and can race with changes to the policy, budget or settlement. An atomic one-shot claim is implemented below; signer fencing and signer integration remain open.

`claimForSigning` runs the pre-sign checks and then `ledger.claimSign`, an atomic one-shot `RESERVED → SIGNING` transition (Lua on Redis). Exactly one executor wins; retries, even by the same claimant, are refused. The claim never expires: a crashed signer leaves the hold counting in `SIGNING` until `confirm` (verified receipt); releasing a SIGNING hold is disabled pending verified reconciliation. If the claim call throws, the state is unknown — do not sign, reconcile manually.

A claim prevents multiple claim records for the same intent, but does not revoke already signed bytes or prevent another service from attempting settlement after a claim; release from SIGNING is rejected. It is not a substitute for an authenticated, fenced signer and verified settlement evidence.

## ENS policy reader

`@aegis/adapters-ens` reads the twelve required policy text records from Sepolia at a single block, checks the block hash before and after, and rejects missing records, chain mismatch or RPC errors. CCIP Read is disabled in this prototype, so names requiring offchain resolution fail closed. A controlled testnet name, `aegisdesk.eth`, has been registered and its policy written and read back. The live policy produced autonomous, escalation and hard-ceiling rejection decisions in read-only guard checks. This snapshot does not authenticate an owner, pin a resolver epoch, or prevent a later policy change. It is not a signing authorization.

The ENS reader derives an internal SHA-256 policy version from the normalized name and all policy records, including the on-chain version record. Any record change invalidates a previously bound fingerprint; the original on-chain version remains available separately. Resolver ownership, freshness and signing-time fencing still require verification.

## AI assistance and provenance

Codex assisted with planning, implementation, documentation and review. Antigravity was used for review. Project notes record project-specific planning on December 2, before the event start. The earliest available Git commit is dated December 4. Original planning files and prompts from the Linux copy are currently unavailable. Available reconstructed material is dated December 4. Eligibility under From Scratch remains unconfirmed.

## Local demo

[Watch the AegisDesk demo (2:02)](https://youtu.be/Nmq0Xht2NeQ).

See [the guard simulator instructions](scripts/demo/README.md). After building, run the settlement rehearsal with:

```sh
node scripts/demo/settlement-rehearsal.mjs
```

The rehearsal uses an in-memory ledger and a simulated receipt. By default it reads an example policy. Pass `ens` with a configured `SEPOLIA_RPC_URL` to use read-only Sepolia policy records.

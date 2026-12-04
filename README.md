# AegisDesk

Early-stage, testnet-only prototype for a policy-guarded DeFi agent for ETHGlobal Agentic Markets. Currently it contains a deterministic policy evaluator and an intent state machine. **No wallet execution, network integrations, atomic budget reservation, deployment, or live demo is implemented. Do not use with real funds.**

## Development

Requires Node.js 22 and pnpm 12. Run `pnpm install --frozen-lockfile` and `pnpm test`. Policy limits use bigint micro-USD. The pure guard alone cannot authorize or safely execute a transaction; input provenance, atomic reservation, transaction verification, audit, and reconciliation remain to be built.

See [review workflow](docs/review-workflow.md) for coordinated Codex and Antigravity reviews. External evidence and partner requirements remain to be verified before submission.

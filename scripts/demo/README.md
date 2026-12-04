# Local guard simulator

Run `npx pnpm@12.3.4 build` followed by `node scripts/demo/server.mjs`, then open `http://127.0.0.1:4173`. The server binds only to localhost and is not a public deployment. Stop it with Ctrl+C. Run `node --test scripts/demo/demo.test.mjs` to check the HTTP simulation.

The default policy is a local example. For a read-only ENS policy, set `SEPOLIA_RPC_URL` to an HTTPS Sepolia RPC before starting the process, then choose the ENS source. The endpoint may receive the ENS lookup; do not put credentials in a URL shared with others. If the lookup fails, the simulator rejects the request and does not fall back to the fixture. A read-only check against a public Sepolia RPC on 2026-12-04 read the policy at block 12271009 and returned autonomous, approval and rejection decisions for $3, $10 and $26. No persistent RPC is configured in this copy.

The screen calls the actual core `evaluate` function. It assumes zero committed/pending spend and a fresh quote; it does not query or reserve a ledger, obtain a price, request approval, sign or send anything. Its result is not permission to trade. The ENS adapter's existing limitations remain applicable.

# Manual reconciliation for an uncertain signing claim

A `SIGNING` hold represents a claimed signing attempt; the current ledger does not establish whether a transaction was signed or submitted. Leave the hold in place while investigating. Do not retry signing, broadcast, or release based only on an RPC timeout or the passage of time.

Record the treasury and intent ID, fingerprint, claimant, transaction identifier if known, and the evidence sources without recording secrets. Identify the signed payload and query the relevant network or facilitator using authoritative transaction identifiers. Verify chain, sender, recipient, amounts, transaction status and finality using the appropriate network's documentation. Preserve the evidence and observed time.

Only after an authenticated operator and a verified network-specific procedure establish a final receipt may `confirm` record actual spending including fees. Only verified definitive non-send can justify `release`; a revert consumes fees and is settled with `confirm`. If the outcome, authorization or non-send evidence is uncertain, retain the hold and keep the treasury halted. Conflicting evidence or an overrun also requires the latch to remain active.

The current prototype has no authenticated reconciliation UI, receipt verifier, durable dispatch journal, or signer fencing. These steps are an operational outline, not implemented authorization for a live transaction. Account for possible service failure or stale restore before resuming.

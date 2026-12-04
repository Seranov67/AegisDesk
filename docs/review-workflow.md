# Two-reviewer workflow

Run agent reviews at two milestones: the initial architecture and the finished project. Between these milestones, implement and run appropriate tests without waiting for agent review after each change. Request an additional review when the user asks or a specific critical issue needs independent examination.

1. Write or update the specification, acceptance criteria and implementation plan. Keep the reviewed scope and unresolved assumptions explicit.
2. Capture the exact revision for both reviewers. Commit the relevant tracked files or create a clean isolated snapshot. Check `git status --short`; a commit ID alone does not cover modified, untracked or ignored files. Private planning documents are excluded from Git and require an explicitly selected, sanitized copy in each review snapshot; never copy credentials or `.env` files. Record a SHA-256 manifest of every supplied file, including sanitized documents outside Git, and have each reviewer confirm the same manifest.
3. Request independent read-only reviews in parallel: Codex reviewer requests `gpt-6.2-sol`; Antigravity requests `gemini-4-neon-low` and reports the model used. Give each the same revision, files, specification, acceptance criteria and request for prioritized findings with file/line, evidence, impact and uncertainty. Record requested and confirmed model separately. Separate agents do not prove different model providers; explicitly confirm that claim.
4. Neither reviewer edits files, switches branches, commits, runs destructive commands or sends transactions. An instruction alone is not a technical sandbox; configure permissions appropriately. Pause edits to shared files during review, or use separate worktrees/snapshots. Worktrees share Git metadata and do not include untracked or ignored content automatically.
5. The implementer adjudicates every finding, records dispositions, fixes accepted findings, runs appropriate tests and verifies corrections and requests a further review when a specific critical issue requires it. Mark unresolved blockers honestly; review does not guarantee safety.

## Prompt

```text
Review revision <commit/snapshot identifier> and the explicitly supplied spec and files.
Read only: do not edit, commit, execute transactions, publish, or change state.
Check correctness, security, failure recovery, acceptance criteria and meaningful tests.
Report prioritized findings with file/line, evidence, impact and uncertainty.
State the requested and, if available, confirmed model. Do not claim a live test that was not performed.
```

## Current state

The project has no real transaction execution or atomic budget store. Reviews must not treat the guard as authorization for a live transaction. Project-specific architecture documents under `.planning/` are local and ignored; use a separately curated copy for any review outside the original working directory.

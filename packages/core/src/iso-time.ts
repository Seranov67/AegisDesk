/**
 * Strict canonical UTC timestamp `YYYY-MM-DDTHH:mm:ssZ` -> epoch milliseconds, else null.
 * Rejects offsets, fractional seconds and non-canonical spellings so every stage agrees
 * on what a valid timestamp is. Shared by the pipeline, approval digests and ledger guards.
 */
export function parseCanonicalIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 && ms <= 9_999_999_999_999 && new Date(ms).toISOString().replace('.000Z', 'Z') === value ? ms : null;
}

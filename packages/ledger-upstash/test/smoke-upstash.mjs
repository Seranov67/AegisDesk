// Usage: UPSTASH_REDIS_REST_URL=... UPSTASH_REDIS_REST_TOKEN=... node packages/ledger-upstash/test/smoke-upstash.mjs
// Requires `@upstash/redis` (install in a throwaway dir or as a devDependency). Never prints the token.
import { runSmoke } from './smoke-scenarios.mjs';
const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env;
if (!url || !token) { console.error('Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN'); process.exit(2); }
if (!/^https:\/\//.test(url)) { console.error('URL must be https'); process.exit(2); }
const { Redis } = await import('@upstash/redis');
// Raw replies: no JSON auto-parsing of fingerprints or counters.
const client = new Redis({ url, token, automaticDeserialization: false });
const redis = {
  eval: (script, keys, args) => client.eval(script, keys, args),
  get: key => client.get(key),
  set: (key, value) => client.set(key, value),
  del: (...keys) => client.del(...keys),
};
await runSmoke(redis);
console.log('Upstash smoke passed');

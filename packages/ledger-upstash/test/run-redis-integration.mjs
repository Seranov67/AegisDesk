import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { RESERVE_LUA, CONFIRM_LUA, RELEASE_LUA, CLAIM_LUA } from '../dist/index.js';

const root = resolve(process.cwd());
const tmpRoot = resolve(root, '.tmp');
await import('node:fs/promises').then(fs => fs.mkdir(tmpRoot, { recursive: true }));
const dir = await mkdtemp(resolve(tmpRoot, 'redis-test-'));
try {
  for (const [name, script] of Object.entries({ reserve: RESERVE_LUA, confirm: CONFIRM_LUA, release: RELEASE_LUA, claim: CLAIM_LUA })) {
    await writeFile(resolve(dir, `${name}.lua`), script);
  }
  execFileSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp',
    '-v', `${dir}:/input:ro`, '-v', `${resolve(root, 'packages/ledger-upstash/test/redis-integration.sh')}:/test.sh:ro`,
    'redis:7-alpine', 'sh', '/test.sh'], { stdio: 'inherit' });
} finally {
  await rm(dir, { recursive: true, force: true });
}

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { integrationEnv } from './test-env';

/** Brings the test database up to date using the committed migrations. */
export default function setup() {
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    env: { ...process.env, ...integrationEnv() },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

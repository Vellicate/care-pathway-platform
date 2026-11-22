import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * Smoke test of the BUILT service (not the source): proves the bundle starts, serves the banner,
 * and refuses unsafe configurations for the right reason, not merely with a non-zero exit code.
 */
const BUNDLE = 'apps/api/dist/main.mjs';
if (!existsSync(BUNDLE)) {
  console.error(`smoke: ${BUNDLE} not found; run "npm run build" first.`);
  process.exit(1);
}

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`);
  if (!ok) failures.push(name);
};

function refuses(name: string, env: Record<string, string>, expected: RegExp): void {
  const r = spawnSync(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', timeout: 10_000 });
  const out = `${r.stdout}${r.stderr}`;
  check(`${name}: exits non-zero`, r.status === 1, `exit=${r.status}`);
  check(`${name}: says why`, /refusing to start/.test(out) && expected.test(out), out.slice(0, 300));
}

refuses('production without a gate reference', { APP_ENV: 'production', DATA_MODE: 'real' }, /REAL_DATA_GATE_REF/);
refuses('real data in staging', { APP_ENV: 'staging', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001' }, /only in production/);
refuses('production in synthetic mode', { APP_ENV: 'production' }, /synthetic mode/);
refuses('missing APP_ENV', {}, /APP_ENV/);

async function startsAndServes(): Promise<void> {
  const port = 18_000 + Math.floor(Math.random() * 1_000);
  const child = spawn(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', APP_ENV: 'test', PORT: String(port) }, stdio: 'ignore' });
  try {
    let res: Response | undefined;
    for (let i = 0; i < 40 && !res; i++) {
      try { res = await fetch(`http://127.0.0.1:${port}/readyz`); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    check('built service starts and answers /readyz', res?.status === 200);
    if (res) {
      const body = (await res.json()) as { dataMode?: string; banner?: string };
      check('readyz reports synthetic data mode', body.dataMode === 'synthetic');
      check('readyz carries the test banner', typeof body.banner === 'string' && body.banner.startsWith('TEST:'));
      check('synthetic header present', res.headers.get('x-data-mode') === 'synthetic');
    }
  } finally {
    child.kill('SIGTERM');
  }
}

await startsAndServes();
if (failures.length > 0) {
  console.error(`smoke: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('smoke: OK');

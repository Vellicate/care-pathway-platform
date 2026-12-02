import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, intakeInSandbox, networkIsolationAvailable, runSandboxed } from '../src/index.js';
import { makeDocx, makeZip } from './zipmaker.js';

let dir = ''; let worker = ''; let scratchRoot = '';
const script = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, body); return p; };
const base = (o: { script: string; timeoutMs?: number; maxOldSpaceMb?: number; maxStdoutBytes?: number; isolateNetwork?: boolean }) =>
  runSandboxed({ args: [], cwd: dir, timeoutMs: 5000, maxOldSpaceMb: 64, maxStdoutBytes: 100_000, ...o });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandbox-test-'));
  scratchRoot = join(dir, 'scratch'); mkdirSync(scratchRoot);
  worker = join(dir, 'intake-worker.mjs');
  await build({ entryPoints: [join(process.cwd(), 'packages/zip-intake/src/worker.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: worker, logLevel: 'silent' });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the sandbox process', () => {
  it('stops a process that runs too long', async () => {
    const r = await base({ script: script('loop.mjs', 'while (true) {}'), timeoutMs: 400 });
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(3000);
  });
  it('gives the process an empty environment: it cannot see the service\'s settings', async () => {
    process.env['CP_TEST_SECRET_SETTING'] = 'should-not-be-visible';
    const r = await base({ script: script('env.mjs', 'console.log(JSON.stringify(Object.keys(process.env)))') });
    delete process.env['CP_TEST_SECRET_SETTING'];
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([]);
    expect(r.stdout).not.toContain('should-not-be-visible');
  });
  it('cuts off a process that sends too much back', async () => {
    const r = await base({ script: script('flood.mjs', "process.stdout.write('x'.repeat(5_000_000))"), maxStdoutBytes: 10_000 });
    expect(r.outputTooLarge).toBe(true);
  });
  it('contains a process that tries to use too much JavaScript heap memory', async () => {
    // Heap objects (not Buffers) so the heap ceiling applies deterministically: the process aborts within a fraction of a second
    // on any machine, however much memory it has. (Off-heap Buffers are not limited by this flag; the importer bounds those with
    // its own size caps, and the platform's memory limit is the outer wall.)
    const r = await base({ script: script('hog.mjs', 'const a = []; while (true) a.push(new Array(1_000_000).fill(1));'), maxOldSpaceMb: 32, timeoutMs: 15_000 });
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).not.toBe(0);
    expect(r.durationMs).toBeLessThan(10_000);
  });
  it.skipIf(!networkIsolationAvailable())('has no network interfaces except loopback when the host allows isolation', async () => {
    const r = await base({ script: script('net.mjs', "import os from 'node:os'; console.log(JSON.stringify(Object.keys(os.networkInterfaces())))"), isolateNetwork: true });
    expect(r.networkIsolated).toBe(true);
    expect(JSON.parse(r.stdout).filter((n: string) => n !== 'lo')).toEqual([]);
  });
  it('says honestly when network isolation was not applied', async () => {
    const r = await base({ script: script('hello.mjs', "console.log('hi')"), isolateNetwork: false });
    expect(r.networkIsolated).toBe(false);
  });
});

describe('checking an upload in the sandbox', () => {
  const cfg = () => ({ workerPath: worker, scratchRoot, timeoutMs: 20_000 });
  it('accepts a good package and returns hashes', async () => {
    const zip = makeZip([{ name: 'Trauma/TRAUMA.docx', data: makeDocx() }, { name: 'manifest.json', data: Buffer.from('{}') }]);
    const { report, sandbox } = await intakeInSandbox(zip, TEST_TIER_LIMITS, cfg());
    expect(report.accepted).toBe(true);
    expect(report.files.map((f) => f.safe)).toEqual(['Trauma/TRAUMA.docx', 'manifest.json']);
    expect(report.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256 ?? ''))).toBe(true);
    expect(sandbox.timedOut).toBe(false);
  });
  it('refuses a hostile package with plain reasons', async () => {
    const zip = makeZip([{ name: '../evil.docx', data: makeDocx() }, { name: 'mail.eml', data: Buffer.from('x') }]);
    const { report } = await intakeInSandbox(zip, TEST_TIER_LIMITS, cfg());
    expect(report.accepted).toBe(false);
    expect(report.refusals.map((r) => r.code).sort()).toEqual(['EMAIL_FILE', 'PATH_ESCAPE']);
  });
  it('refuses an entry that lies about its size, quickly and without exhausting memory', async () => {
    const zip = makeZip([{ name: 'liar.docx', data: Buffer.alloc(40 * 1024 * 1024), lie: { uncompressedSize: 1000 } }]);
    const t = Date.now();
    const { report } = await intakeInSandbox(zip, TEST_TIER_LIMITS, cfg());
    expect(report.refusals.map((r) => r.code)).toContain('SIZE_MISMATCH');
    expect(Date.now() - t).toBeLessThan(10_000);
  });
  it('refuses a Word file with a macro', async () => {
    const zip = makeZip([{ name: 'a.docx', data: makeDocx([{ name: 'word/vbaProject.bin' }]) }]);
    const { report } = await intakeInSandbox(zip, TEST_TIER_LIMITS, cfg());
    expect(report.refusals.map((r) => r.code)).toContain('DOCX_ACTIVE_CONTENT');
  });
  it('leaves nothing behind in the scratch area, accepted or refused', async () => {
    await intakeInSandbox(makeZip([{ name: 'a.docx', data: makeDocx() }]), TEST_TIER_LIMITS, cfg());
    await intakeInSandbox(makeZip([{ name: 'x.eml', data: Buffer.from('x') }]), TEST_TIER_LIMITS, cfg());
    expect(readdirSync(scratchRoot)).toEqual([]);
  });
  it('treats a crash or a missing worker as a refusal, never an acceptance', async () => {
    const zip = makeZip([{ name: 'a.docx', data: makeDocx() }]);
    const { report } = await intakeInSandbox(zip, TEST_TIER_LIMITS, { workerPath: join(dir, 'does-not-exist.mjs'), scratchRoot });
    expect(report.accepted).toBe(false);
    expect(report.refusals[0]!.code).toBe('SANDBOX_FAILED');
    expect(report.refusals[0]!.message).toMatch(/refused/);
  });
  it('treats a timeout as a refusal', async () => {
    const { report, sandbox } = await intakeInSandbox(makeZip([{ name: 'a.docx', data: makeDocx() }]), TEST_TIER_LIMITS, { workerPath: script('slow.mjs', 'setTimeout(() => {}, 60000)'), scratchRoot, timeoutMs: 300 });
    expect(sandbox.timedOut).toBe(true);
    expect(report.accepted).toBe(false);
    expect(report.refusals[0]!.message).toMatch(/took too long/);
  });
  it('does not trust an answer that is not a report for this upload', async () => {
    const lying = script('lying.mjs', "console.log(JSON.stringify({ accepted: true, refusals: [], sha256: 'not-the-right-hash' }))");
    const { report } = await intakeInSandbox(makeZip([{ name: 'a.docx', data: makeDocx() }]), TEST_TIER_LIMITS, { workerPath: lying, scratchRoot });
    expect(report.accepted).toBe(false);
    expect(report.refusals[0]!.code).toBe('SANDBOX_FAILED');
  });
  it('worker file exists as built for these tests', () => expect(existsSync(worker)).toBe(true));
});

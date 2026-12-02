import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IntakeReport } from './inspect.js';
import type { IntakeLimits } from './limits.js';

/**
 * The sandbox for importer stages 2 and 3 (DP-04 section 1). What this enforces: a separate process; an EMPTY environment
 * (it cannot see database addresses, passwords or any setting of the service); a heap ceiling; a wall-clock limit; a hard
 * cap on what it can send back; a scratch folder that is deleted afterwards. What it enforces only when the host allows it:
 * no network (uses `unshare -n` if it works here). What it does NOT enforce: a read-only root and a disk quota; the
 * production platform must supply those (container policy). `networkIsolated` in the result says honestly which applies.
 */
export interface SandboxOptions {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOldSpaceMb: number;
  readonly maxStdoutBytes: number;
  readonly isolateNetwork?: boolean;
}
export interface SandboxResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly outputTooLarge: boolean;
  readonly networkIsolated: boolean;
  readonly durationMs: number;
}

let unshareOk: boolean | undefined;
/** Whether this host lets us start a process without network access. Probed once. */
export function networkIsolationAvailable(): boolean {
  if (unshareOk === undefined) {
    try { unshareOk = spawnSync('unshare', ['-n', 'true'], { timeout: 3000 }).status === 0; } catch { unshareOk = false; }
  }
  return unshareOk;
}

export function runSandboxed(o: SandboxOptions): Promise<SandboxResult> {
  const isolate = o.isolateNetwork === true && networkIsolationAvailable();
  const nodeArgs = [`--max-old-space-size=${o.maxOldSpaceMb}`, o.script, ...o.args];
  const [cmd, args] = isolate ? ['unshare', ['-n', '--', process.execPath, ...nodeArgs]] as const : [process.execPath, nodeArgs] as const;
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: o.cwd, env: {}, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = []; const err: Buffer[] = [];
    let outBytes = 0; let timedOut = false; let tooLarge = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, o.timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      outBytes += d.length;
      if (outBytes > o.maxStdoutBytes) { tooLarge = true; child.kill('SIGKILL'); return; }
      out.push(d);
    });
    child.stderr.on('data', (d: Buffer) => { if (Buffer.concat(err).length < 64 * 1024) err.push(d); });
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), exitCode: code, timedOut, outputTooLarge: tooLarge, networkIsolated: isolate, durationMs: Date.now() - started });
    };
    child.on('error', () => done(null));
    child.on('close', (code) => done(code));
  });
}

export interface IntakeOutcome {
  readonly report: IntakeReport;
  readonly sandbox: { readonly timedOut: boolean; readonly networkIsolated: boolean; readonly durationMs: number };
}

export interface IntakeSandboxConfig {
  readonly workerPath: string;
  readonly timeoutMs?: number;
  readonly maxOldSpaceMb?: number;
  readonly scratchRoot?: string;
  readonly isolateNetwork?: boolean;
}

function failedReport(sha: string, size: number, message: string): IntakeReport {
  return { accepted: false, sha256: sha, sizeBytes: size, counts: { entries: 0, files: 0, accepted: 0, ignored: 0 }, refusals: [{ code: 'SANDBOX_FAILED', message }], ignored: [], notes: [], files: [] };
}

/**
 * Check an upload inside the sandbox. The upload goes into a fresh scratch folder, the worker inspects and extracts it
 * there, and only a JSON report comes back. The scratch folder is deleted whatever happens. A crash, timeout or oversized
 * answer is a refusal, never an acceptance.
 */
export async function intakeInSandbox(zip: Buffer, limits: IntakeLimits, cfg: IntakeSandboxConfig, uploadName = ''): Promise<IntakeOutcome> {
  const { createHash } = await import('node:crypto');
  const sha = createHash('sha256').update(zip).digest('hex');
  const root = mkdtempSync(join(cfg.scratchRoot ?? tmpdir(), 'cp-intake-'));
  try {
    const input = join(root, 'input.zip');
    const files = join(root, 'files');
    mkdirSync(files, { mode: 0o700 });
    writeFileSync(input, zip, { mode: 0o600 });
    const r = await runSandboxed({
      script: cfg.workerPath, args: [input, files, JSON.stringify(limits), uploadName.slice(0, 120)], cwd: root, timeoutMs: cfg.timeoutMs ?? 30_000,
      maxOldSpaceMb: cfg.maxOldSpaceMb ?? 192, maxStdoutBytes: 2 * 1024 * 1024, ...(cfg.isolateNetwork !== undefined ? { isolateNetwork: cfg.isolateNetwork } : {}),
    });
    const meta = { timedOut: r.timedOut, networkIsolated: r.networkIsolated, durationMs: r.durationMs };
    const fail = (why: string) => ({ report: failedReport(sha, zip.length, `The check could not be completed safely (${why}), so the upload was refused.`), sandbox: meta });
    if (r.timedOut) return fail('it took too long');
    if (r.outputTooLarge) return fail('it produced too much output');
    if (r.exitCode !== 0) return fail('the checking process stopped unexpectedly');
    try {
      const report = JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as IntakeReport;
      if (typeof report.accepted !== 'boolean' || !Array.isArray(report.refusals) || report.sha256 !== sha) return fail('its answer was not understood');
      return { report, sandbox: meta };
    } catch {
      return fail('its answer was not understood');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

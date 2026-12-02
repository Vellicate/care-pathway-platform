import { readFileSync, statSync } from 'node:fs';
import type { IntakeLimits } from './limits.js';
import { runIntake } from './pipeline.js';

/**
 * Entry point of the sandboxed process. Arguments: <zip path> <scratch folder> <limits as JSON>.
 * It sees no environment, reads only the zip it is given, writes only under the scratch folder, and prints exactly one
 * line of JSON (the report). Exit code 0 means "the check ran" (whether or not the upload was accepted).
 */
function parseLimits(json: string): IntakeLimits {
  const v = JSON.parse(json) as Record<string, unknown>;
  const keys = ['maxCompressedBytes', 'maxUncompressedBytes', 'maxFiles', 'maxSingleFileBytes', 'maxRatio', 'maxDepth', 'maxPathLength'] as const;
  for (const k of keys) if (typeof v[k] !== 'number' || !Number.isFinite(v[k] as number) || (v[k] as number) <= 0) throw new Error(`bad limit ${k}`);
  return v as unknown as IntakeLimits;
}

try {
  const [zipPath, scratch, limitsJson, uploadName] = process.argv.slice(2);
  if (!zipPath || !scratch || !limitsJson) throw new Error('usage: worker <zip> <scratch> <limits>');
  const limits = parseLimits(limitsJson);
  // Refuse to even read a file bigger than the limit (the report would say so; the size check needs only the length).
  const size = statSync(zipPath).size;
  const zip = size > limits.maxCompressedBytes * 2 ? Buffer.alloc(0) : readFileSync(zipPath);
  const report = runIntake(zip, limits, scratch, { uploadName: (uploadName ?? '').slice(0, 120) });
  process.stdout.write(JSON.stringify(report) + '\n');
} catch (e) {
  process.stderr.write(`worker error: ${e instanceof Error ? e.name : 'unknown'}\n`);
  process.exit(2);
}

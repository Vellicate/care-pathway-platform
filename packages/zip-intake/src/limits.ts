const MB = 1024 * 1024;

/** Bump whenever a change could alter a report. A stored report is reused only for the same bytes, limits and version (AT-15). */
export const IMPORTER_VERSION = '2026.12.6';

/**
 * Intake limits (design pack DP-04 section 3.1, accepted under DQ-08; configurable per environment, ZIP-16).
 * The corpus sets the scale: 13.9 MB compressed, 16.5 MB uncompressed, largest Word file 0.35 MB.
 */
export interface IntakeLimits {
  readonly maxCompressedBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxFiles: number;
  readonly maxSingleFileBytes: number;
  /** Uncompressed size divided by compressed size, for any entry and for the whole archive. */
  readonly maxRatio: number;
  readonly maxDepth: number;
  readonly maxPathLength: number;
}

export const TEST_TIER_LIMITS: IntakeLimits = { maxCompressedBytes: 25 * MB, maxUncompressedBytes: 60 * MB, maxFiles: 400, maxSingleFileBytes: 10 * MB, maxRatio: 20, maxDepth: 3, maxPathLength: 200 };
export const PRODUCTION_LIMITS: IntakeLimits = { maxCompressedBytes: 100 * MB, maxUncompressedBytes: 400 * MB, maxFiles: 2000, maxSingleFileBytes: 50 * MB, maxRatio: 50, maxDepth: 5, maxPathLength: 260 };

/**
 * Implementation detail for review: the per-entry ratio rule ignores entries smaller than this, because a few
 * kilobytes of repetitive text can compress well and cannot harm anything. The archive-wide ratio and all size
 * limits still apply in full.
 */
export const RATIO_FLOOR_BYTES = 16 * 1024;

/** Limits for reading inside one Word file (a .docx is itself a ZIP). Proposals; XML compresses well, so the ratio is higher. */
export interface DocxLimits { readonly maxEntryBytes: number; readonly maxTotalBytes: number; readonly maxEntries: number; readonly maxRatio: number }
export const DOCX_LIMITS: DocxLimits = { maxEntryBytes: 30 * MB, maxTotalBytes: 100 * MB, maxEntries: 2000, maxRatio: 100 };

/** A nested ZIP is opened only to compare it with its sibling files, under tightened limits (PTH-01). */
export function nestedLimits(outer: IntakeLimits): IntakeLimits {
  return {
    maxCompressedBytes: outer.maxSingleFileBytes, maxUncompressedBytes: Math.min(outer.maxUncompressedBytes, 20 * MB), maxFiles: Math.min(outer.maxFiles, 200),
    maxSingleFileBytes: Math.min(outer.maxSingleFileBytes, 10 * MB), maxRatio: Math.min(outer.maxRatio, 10), maxDepth: outer.maxDepth, maxPathLength: outer.maxPathLength,
  };
}

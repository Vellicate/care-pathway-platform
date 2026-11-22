/**
 * Data classes (design pack DP-08 section 1). They describe how sensitive the content that
 * flows through a port is. Adapters declare the most sensitive class they may receive.
 */
export const DATA_CLASSES = ['public', 'synthetic', 'internal', 'derived_health', 'identifiable_health'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** Sensitivity, low to high. Synthetic content is fake by construction, so it ranks with public. */
const RANK: Record<DataClass, number> = {
  public: 0,
  synthetic: 0,
  internal: 1,
  derived_health: 2,
  identifiable_health: 3,
};

export function sensitivityRank(c: DataClass): number {
  return RANK[c];
}

export function mostSensitive(classes: readonly DataClass[]): number {
  return classes.reduce((max, c) => Math.max(max, RANK[c]), 0);
}

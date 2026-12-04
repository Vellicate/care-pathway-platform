import { describe, expect, it } from 'vitest';
import { InMemoryRuleStore, RuleError, assertReviewable, coverageProblems, definitionProblems, describeRule, evaluate, evaluateApproved, hashOf, parseDefinition, parseGolden, runGolden, totalRange, type GoldenCase, type RuleRecord, type ScoreDefinition } from '../src/index.js';

// All wording here is invented for these tests.
const raw = (over: Record<string, unknown> = {}) => ({
  kind: 'score', name: 'Test score', population: 'adult',
  components: [
    { id: 'alpha', label: 'Alpha', options: [{ id: 'a0', label: 'None', points: 0 }, { id: 'a1', label: 'Some', points: 1 }, { id: 'a2', label: 'Lots', points: 2 }] },
    { id: 'beta', label: 'Beta', options: [{ id: 'b0', label: 'Never', points: 0 }, { id: 'b1', label: 'Rarely', points: 1 }, { id: 'b2', label: 'Often', points: 2 }, { id: 'b3', label: 'Always', points: 3 }] },
    { id: 'gamma', label: 'Gamma', options: [{ id: 'g0', label: 'No', points: 0 }, { id: 'g1', label: 'Yes', points: 1 }] },
  ],
  bands: [{ id: 'low', from: 0, to: 2, label: 'Low' }, { id: 'mid', from: 3, to: 4, label: 'Middle' }, { id: 'high', from: 5, to: 6, label: 'High' }],
  ...over,
});
const def = (over: Record<string, unknown> = {}): ScoreDefinition => parseDefinition(raw(over));
const gold = (): GoldenCase[] => [
  { id: 'lowest', label: 'Everything at the bottom', answers: { alpha: 'a0', beta: 'b0', gamma: 'g0' }, expectedTotal: 0, expectedBand: 'low' },
  { id: 'middle', label: 'One of each', answers: { alpha: 'a1', beta: 'b1', gamma: 'g1' }, expectedTotal: 3, expectedBand: 'mid' },
  { id: 'highest', label: 'Everything at the top', answers: { alpha: 'a2', beta: 'b3', gamma: 'g1' }, expectedTotal: 6, expectedBand: 'high' },
];
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof RuleError ? e.code : 'other'; } };
const throwsMsg = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : ''; } };

describe('reading a rule definition', () => {
  it('accepts a complete score, and a draft whose points are not set yet', () => {
    expect(def().components).toHaveLength(3);
    const draft = def({ components: [{ id: 'alpha', label: 'Alpha', options: [{ id: 'a0', label: 'None', points: null }, { id: 'a1', label: 'Some', points: 1 }] }] });
    expect(draft.components[0]!.options[0]!.points).toBeNull();
  });
  it('refuses what is not a well-formed score, saying what is wrong', () => {
    const bad = (over: Record<string, unknown>) => throwsMsg(() => parseDefinition(raw(over)));
    expect(bad({ kind: 'dose' })).toMatch(/"kind" must be "score"/);
    expect(bad({ population: 'elderly' })).toMatch(/"population" must be one of/);
    expect(bad({ name: '' })).toMatch(/"name"/);
    expect(bad({ name: 'x'.repeat(121) })).toMatch(/"name"/);
    expect(bad({ extra: 1 })).toMatch(/Unknown field "extra"/);
    expect(bad({ components: [] })).toMatch(/1 to 12 components/);
    expect(bad({ components: [{ id: 'alpha', label: 'A', options: [{ id: 'a0', label: 'x', points: 0 }] }] })).toMatch(/2 to 20 options/);
    expect(bad({ components: [{ id: 'Bad Id', label: 'A', options: [{ id: 'a0', label: 'x', points: 0 }, { id: 'a1', label: 'y', points: 1 }] }] })).toMatch(/short id/);
    expect(bad({ components: [raw().components[0], raw().components[0]] })).toMatch(/Two components have the id/);
    expect(bad({ components: [{ id: 'alpha', label: 'A', options: [{ id: 'o', label: 'x', points: 0 }, { id: 'o', label: 'y', points: 1 }] }] })).toMatch(/Two options/);
    expect(bad({ components: [{ id: 'alpha', label: 'A', options: [{ id: 'o1', label: 'x', points: 1.5 }, { id: 'o2', label: 'y', points: 1 }] }] })).toMatch(/whole number/);
    expect(bad({ components: [{ id: 'alpha', label: 'A', options: [{ id: 'o1', label: 'x', points: 999 }, { id: 'o2', label: 'y', points: 1 }] }] })).toMatch(/whole number/);
    expect(bad({ components: [{ id: 'alpha', label: 'A\u0007', options: [{ id: 'o1', label: 'x', points: 0 }, { id: 'o2', label: 'y', points: 1 }] }] })).toMatch(/control characters/);
    expect(bad({ bands: [{ id: 'b', from: 5, to: 2, label: 'Backwards' }] })).toMatch(/starts above where it ends/);
    expect(bad({ bands: [{ id: 'b', from: 0, to: 1, label: 'A' }, { id: 'b', from: 2, to: 3, label: 'B' }] })).toMatch(/Two bands/);
    expect(bad({ source: { importId: 'x', candidateIds: [1] } })).toMatch(/"source" is not valid/);
    expect(code(() => parseDefinition('text'))).toBe('INVALID');
    expect(code(() => parseDefinition(null))).toBe('INVALID');
  });
  it('keeps the source of the rule when it is given', () => {
    expect(def({ source: { importId: 'imp1', candidateIds: ['c1', 'c2'] } }).source).toEqual({ importId: 'imp1', candidateIds: ['c1', 'c2'] });
  });
});

describe('what stops a definition being complete', () => {
  it('has nothing to say about a complete score', () => {
    expect(definitionProblems(def())).toEqual([]);
    expect(totalRange(def())).toEqual({ min: 0, max: 6 });
  });
  it('names each option without points, and cannot give a range until they are set', () => {
    const d = def({ components: [{ id: 'alpha', label: 'Alpha', options: [{ id: 'a0', label: 'None', points: null }, { id: 'a1', label: 'Some', points: 1 }] }], bands: [] });
    expect(definitionProblems(d)).toEqual(['"None" in "Alpha" has no points yet: give it points, or tick "Not an answer" if it is only a prompt.']);
    expect(totalRange(d)).toBeNull();
  });
  it('finds a gap, an overlap, and bands that start or end in the wrong place', () => {
    const p = (bands: unknown[]) => definitionProblems(def({ bands })).join(' | ');
    expect(p([{ id: 'a', from: 0, to: 1, label: 'A' }, { id: 'b', from: 3, to: 6, label: 'B' }])).toMatch(/No band covers the totals from 2 to 2/);
    expect(p([{ id: 'a', from: 0, to: 3, label: 'A' }, { id: 'b', from: 3, to: 6, label: 'B' }])).toMatch(/"A" and "B" overlap/);
    expect(p([{ id: 'a', from: 1, to: 6, label: 'A' }])).toMatch(/starts at 1, but the lowest possible total is 0/);
    expect(p([{ id: 'a', from: 0, to: 9, label: 'A' }])).toMatch(/ends at 9, but the highest possible total is 6/);
    expect(p([{ id: 'b', from: 3, to: 6, label: 'B' }, { id: 'a', from: 0, to: 2, label: 'A' }])).toBe(''); // order does not matter
  });
  it('allows a score with no bands: it then gives a total only', () => { expect(definitionProblems(def({ bands: [] }))).toEqual([]); });
});

describe('an option that is only a prompt', () => {
  // A list in a document often starts with its own name ("EYES") as a prompt: it is kept, but it is not an answer.
  const prompted = (over: Record<string, unknown> = {}) => def({ components: [
    { id: 'alpha', label: 'Block', options: [{ id: 'p', label: 'ALPHA', points: null, excluded: true }, { id: 'a0', label: 'None', points: 0 }, { id: 'a1', label: 'Some', points: 1 }, { id: 'a2', label: 'Lots', points: 2 }] },
    { id: 'beta', label: 'Block', options: [{ id: 'p', label: 'BETA', points: null, excluded: true }, { id: 'b0', label: 'No', points: 0 }, { id: 'b1', label: 'Yes', points: 3 }] },
  ], bands: [], ...over });
  it('is kept in the rule, but never counts and gives no points', () => {
    const d = prompted();
    expect(d.components[0]!.options[0]).toEqual({ id: 'p', label: 'ALPHA', points: null, excluded: true });
    expect(totalRange(d)).toEqual({ min: 0, max: 5 });
    expect(definitionProblems(d)).toEqual([]);
  });
  it('can never be chosen, in an answer or in a golden case', () => {
    const d = prompted();
    expect(throwsMsg(() => evaluate(d, { alpha: 'p', beta: 'b0' }))).toMatch(/"ALPHA" is not an answer to "Block"/);
    expect(evaluate(d, { alpha: 'a2', beta: 'b1' }).total).toBe(5);
    expect(throwsMsg(() => parseGolden([{ id: 'g', label: 'x', answers: { alpha: 'p', beta: 'b0' }, expectedTotal: 0, expectedBand: null }], d))).toMatch(/not an option of "Block"/);
  });
  it('cannot carry points, and a question left with fewer than two answers is not complete', () => {
    expect(throwsMsg(() => def({ components: [{ id: 'alpha', label: 'Block', options: [{ id: 'p', label: 'ALPHA', points: 1, excluded: true }, { id: 'a0', label: 'None', points: 0 }] }] }))).toMatch(/cannot have points/);
    expect(throwsMsg(() => def({ components: [{ id: 'alpha', label: 'Block', options: [{ id: 'p', label: 'ALPHA', points: null, excluded: 'yes' }, { id: 'a0', label: 'None', points: 0 }] }] }))).toMatch(/true or false/);
    const lone = def({ components: [{ id: 'alpha', label: 'Block', options: [{ id: 'p', label: 'ALPHA', points: null, excluded: true }, { id: 'a0', label: 'None', points: 0 }] }], bands: [] });
    expect(definitionProblems(lone)).toEqual(['"Block" needs at least two answers; only one is left.']);
    expect(totalRange(lone)).toEqual({ min: 0, max: 0 });
  });
  it('changes the identity of the version when it is ticked or unticked', () => {
    expect(hashOf(prompted(), [])).not.toBe(hashOf(def({ components: prompted().components.map((c) => ({ ...c, options: c.options.map((o) => ({ id: o.id, label: o.label, points: o.excluded ? 0 : o.points })) })), bands: [] }), []));
  });
});

describe('working out a score', () => {
  it('adds the points and finds the band', () => {
    expect(evaluate(def(), { alpha: 'a2', beta: 'b1', gamma: 'g1' })).toMatchObject({ total: 4, band: { id: 'mid' } });
    expect(evaluate(def({ bands: [] }), { alpha: 'a2', beta: 'b1', gamma: 'g1' })).toEqual({ total: 4, band: null });
  });
  it('never gives a partial or doubtful answer', () => {
    const d = def();
    expect(code(() => evaluate(d, { alpha: 'a0', beta: 'b0' }))).toBe('BAD_ANSWERS');
    expect(throwsMsg(() => evaluate(d, { alpha: 'a0', beta: 'b0' }))).toMatch(/"Gamma" has not been answered/);
    expect(throwsMsg(() => evaluate(d, { alpha: 'a0', beta: 'b0', gamma: 'g0', delta: 'x' }))).toMatch(/not a component/);
    expect(throwsMsg(() => evaluate(d, { alpha: 'zzz', beta: 'b0', gamma: 'g0' }))).toMatch(/not an option of "Alpha"/);
    expect(throwsMsg(() => evaluate(d, { alpha: 3, beta: 'b0', gamma: 'g0' }))).toMatch(/has not been answered/);
    expect(code(() => evaluate(d, null))).toBe('BAD_ANSWERS');
    expect(code(() => evaluate(d, ['a0']))).toBe('BAD_ANSWERS');
    const unset = def({ components: [{ id: 'alpha', label: 'Alpha', options: [{ id: 'a0', label: 'None', points: null }, { id: 'a1', label: 'Some', points: 1 }] }], bands: [] });
    expect(throwsMsg(() => evaluate(unset, { alpha: 'a0' }))).toMatch(/has no points/);
  });
});

describe('golden cases', () => {
  it('are read strictly against the definition', () => {
    const d = def();
    expect(parseGolden(gold(), d)).toHaveLength(3);
    const bad = (g: unknown) => throwsMsg(() => parseGolden(g, d));
    expect(bad('x')).toMatch(/list/);
    expect(bad([{ ...gold()[0], extra: 1 }])).toMatch(/Unknown field "extra"/);
    expect(bad([{ ...gold()[0], answers: { nothere: 'a0' } }])).toMatch(/not in the score/);
    expect(bad([{ ...gold()[0], answers: { alpha: 'zzz' } }])).toMatch(/not an option of "Alpha"/);
    expect(bad([{ ...gold()[0], expectedBand: 'nope' }])).toMatch(/band that does not exist/);
    expect(bad([{ ...gold()[0], expectedTotal: 1.5 }])).toMatch(/whole number/);
    expect(bad([gold()[0], gold()[0]])).toMatch(/Two golden cases/);
    expect(bad(Array.from({ length: 61 }, (_, i) => ({ ...gold()[0], id: `c${i}` })))).toMatch(/at most 60/);
  });
  it('pass when the machine agrees with the owner, and fail, saying why, when it does not', () => {
    const d = def();
    expect(runGolden(d, gold()).every((r) => r.pass)).toBe(true);
    const wrongTotal = runGolden(d, [{ ...gold()[1]!, expectedTotal: 4 }])[0]!;
    expect(wrongTotal).toMatchObject({ pass: false, actualTotal: 3 });
    expect(wrongTotal.reason).toBe('the total is 3, not 4');
    const wrongBand = runGolden(d, [{ ...gold()[1]!, expectedBand: 'high' }])[0]!;
    expect(wrongBand.reason).toBe('the band is Middle, not High');
    const unanswered = runGolden(d, [{ ...gold()[1]!, answers: { alpha: 'a1' } }])[0]!;
    expect(unanswered).toMatchObject({ pass: false, actualTotal: null });
    expect(unanswered.reason).toMatch(/has not been answered/);
  });
  it('must reach the lowest and highest totals, every band, and at least three cases', () => {
    const d = def();
    expect(coverageProblems(d, gold())).toEqual([]);
    expect(coverageProblems(d, gold().slice(0, 2)).join(' | ')).toMatch(/At least 3 golden cases are needed; there are 2/);
    expect(coverageProblems(d, gold().filter((g) => g.id !== 'lowest')).join(' | ')).toMatch(/lowest possible total, 0/);
    expect(coverageProblems(d, gold().filter((g) => g.id !== 'highest')).join(' | ')).toMatch(/highest possible total, 6/);
    expect(coverageProblems(d, [gold()[0]!, gold()[2]!, { ...gold()[2]!, id: 'again' }]).join(' | ')).toMatch(/band "Middle"/);
  });
});

describe('the identity of a version', () => {
  it('does not depend on the order of fields, and changes with any edit', () => {
    const d = def(); const g = gold();
    expect(hashOf(d, g)).toMatch(/^[0-9a-f]{64}$/);
    const reordered = JSON.parse(JSON.stringify({ ...d, population: d.population })) as ScoreDefinition;
    expect(hashOf(reordered, g)).toBe(hashOf(d, g));
    expect(hashOf(def({ name: 'Other' }), g)).not.toBe(hashOf(d, g));
    expect(hashOf(d, [{ ...g[0]!, expectedTotal: 1 }, ...g.slice(1)])).not.toBe(hashOf(d, g));
    expect(hashOf(d, g.slice(0, 2))).not.toBe(hashOf(d, g));
  });
});


describe('the life of a rule', () => {
  const T = 't1'; const OWNER = 'owner'; const REVIEWER = 'reviewer'; const OTHER = 'other';
  const make = async (golden = gold(), definition = def()) => { const store = new InMemoryRuleStore(); const rec = await store.create(T, { name: 'Test score', createdBy: OWNER, definition, golden, note: '' }); return { store, id: rec.id }; };
  const state = async (s: InMemoryRuleStore, id: string) => describeRule((await s.get(T, id))!);

  it('is a draft until it is complete and its golden cases pass', async () => {
    const { store, id } = await make([]);
    const s = await state(store, id);
    expect(s.state).toBe('draft');
    expect(s.problems.join(' ')).toMatch(/At least 3 golden cases/);
    const failing = await make([{ ...gold()[0]!, expectedTotal: 9 }, gold()[1]!, gold()[2]!]);
    expect((await state(failing.store, failing.id)).problems.join(' ')).toMatch(/golden case "Everything at the bottom" fails/);
  });
  it('is ready when complete, and may then be reviewed by someone other than its author', async () => {
    const { store, id } = await make();
    expect((await state(store, id)).state).toBe('ready');
    const rec = (await store.get(T, id))!;
    expect(assertReviewable(rec, 1, REVIEWER).version).toBe(1);
    expect(code(() => assertReviewable(rec, 1, OWNER))).toBe('NOT_ALLOWED');
    expect(code(() => assertReviewable(rec, 2, REVIEWER))).toBe('NOT_FOUND');
    const draft = await make([]);
    const notReady = (await draft.store.get(T, draft.id))!;
    expect(code(() => assertReviewable(notReady, 1, REVIEWER))).toBe('NOT_READY');
    await store.addVersion(T, { ruleId: id, definition: def(), golden: gold(), note: '', authoredBy: OWNER });
    const afterEdit = (await store.get(T, id))!;
    expect(code(() => assertReviewable(afterEdit, 1, REVIEWER))).toBe('NOT_READY'); // only the newest version can be reviewed
    expect(assertReviewable(afterEdit, 2, REVIEWER).version).toBe(2);
  });
  it('is approved for one exact version, and a newer version starts again while the approved one stays in use', async () => {
    const { store, id } = await make();
    await store.addReview(T, { ruleId: id, version: 1, decision: 'approve', note: 'checked', reviewedBy: REVIEWER });
    let s = await state(store, id);
    expect(s).toMatchObject({ state: 'approved' });
    expect(s.approved!.version).toBe(1);
    const v2 = await store.addVersion(T, { ruleId: id, definition: def({ name: 'Test score (edited)' }), golden: gold(), note: 'wording', authoredBy: OWNER });
    expect(v2.version).toBe(2);
    s = await state(store, id);
    expect(s.state).toBe('ready'); // the approval was for version 1's content
    expect(s.approved!.version).toBe(1); // and version 1 is still the one in use
    expect(evaluateApproved((await store.get(T, id))!, { alpha: 'a1', beta: 'b1', gamma: 'g1' })).toMatchObject({ version: 1, total: 3, band: { id: 'mid' } });
    await store.addReview(T, { ruleId: id, version: 2, decision: 'approve', note: '', reviewedBy: REVIEWER });
    expect((await state(store, id)).approved!.version).toBe(2);
  });
  it('shows a request for changes, and lets a later review of the same version stand', async () => {
    const { store, id } = await make();
    await store.addReview(T, { ruleId: id, version: 1, decision: 'changes_requested', note: 'thresholds?', reviewedBy: REVIEWER });
    expect((await state(store, id)).state).toBe('changes_requested');
    expect((await state(store, id)).approved).toBeNull();
    await store.addReview(T, { ruleId: id, version: 1, decision: 'approve', note: 'now fine', reviewedBy: OTHER });
    expect((await state(store, id)).state).toBe('approved');
  });
  it('cannot be reviewed by its own author, in the store either', async () => {
    const { store, id } = await make();
    await expect(store.addReview(T, { ruleId: id, version: 1, decision: 'approve', note: '', reviewedBy: OWNER })).rejects.toMatchObject({ code: 'NOT_ALLOWED' });
    await expect(store.addReview(T, { ruleId: id, version: 5, decision: 'approve', note: '', reviewedBy: REVIEWER })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('records the hash of the version reviewed, so a review cannot carry to other content', async () => {
    const { store, id } = await make();
    const r = await store.addReview(T, { ruleId: id, version: 1, decision: 'approve', note: '', reviewedBy: REVIEWER });
    expect(r.hash).toBe((await store.get(T, id))!.versions[0]!.hash);
  });
  it('refuses an unapproved rule, a rule whose approved version no longer passes, and bad answers', async () => {
    const { store, id } = await make();
    const unapproved = (await store.get(T, id))!;
    expect(code(() => evaluateApproved(unapproved, { alpha: 'a1', beta: 'b1', gamma: 'g1' }))).toBe('NOT_APPROVED');
    await store.addReview(T, { ruleId: id, version: 1, decision: 'approve', note: '', reviewedBy: REVIEWER });
    const approved = (await store.get(T, id))!;
    expect(evaluateApproved(approved, { alpha: 'a2', beta: 'b3', gamma: 'g1' })).toMatchObject({ total: 6, band: { id: 'high', label: 'High' }, population: 'adult' });
    expect(code(() => evaluateApproved(approved, { alpha: 'a1' }))).toBe('BAD_ANSWERS');
    const edit = (v: RuleRecord['versions'][number]) => ({ ...v, golden: [{ ...v.golden[0]!, expectedTotal: 5 }, ...v.golden.slice(1)] });
    // content changed after the review (the hash is recomputed): the approval no longer applies
    const changed: RuleRecord = { ...approved, versions: approved.versions.map((v) => { const e = edit(v); return { ...e, hash: hashOf(e.definition, e.golden) }; }) };
    expect(code(() => evaluateApproved(changed, { alpha: 'a1', beta: 'b1', gamma: 'g1' }))).toBe('NOT_APPROVED');
    // an approved version whose own golden cases fail (as if the checks had been tightened since): it is not used either
    const failing: RuleRecord = { ...approved, versions: approved.versions.map(edit) };
    expect(code(() => evaluateApproved(failing, { alpha: 'a1', beta: 'b1', gamma: 'g1' }))).toBe('GOLDEN_FAILED');
  });
});

describe('the in-memory store', () => {
  const T1 = 't1'; const T2 = 't2';
  it('numbers versions, keeps them in order, and isolates tenants', async () => {
    const s = new InMemoryRuleStore();
    const a = await s.create(T1, { name: 'A', createdBy: 'u', definition: def(), golden: gold(), note: '' });
    await s.addVersion(T1, { ruleId: a.id, definition: def(), golden: gold(), note: '', authoredBy: 'u' });
    expect((await s.get(T1, a.id))!.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(await s.get(T2, a.id)).toBeNull();
    expect(await s.list(T2, 10)).toEqual([]);
    await expect(s.addVersion(T2, { ruleId: a.id, definition: def(), golden: gold(), note: '', authoredBy: 'u' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const b = await s.create(T1, { name: 'B', createdBy: 'u', definition: def(), golden: gold(), note: '' });
    expect((await s.list(T1, 10)).map((r) => r.name)).toEqual(['B', 'A']);
    expect((await s.list(T1, 1)).map((r) => r.id)).toEqual([b.id]);
  });
});

/**
 * The synthetic people the test sign-in offers (tenant A). They must match the seeded synthetic users; a database test checks that.
 * A role is chosen by key, so the screen never accepts an arbitrary user id.
 */
export const UI_TENANT = 'a0000000-0000-4000-8000-000000000001';
export interface UiUser { readonly key: string; readonly label: string; readonly userId: string }
export const UI_USERS: readonly UiUser[] = [
  { key: 'author', label: 'Author (can confirm hubs and links)', userId: 'a0000000-0000-4000-8000-0000000000a2' },
  { key: 'clinical_owner', label: 'Clinical owner (can also decide section conflicts and duplicates)', userId: 'a0000000-0000-4000-8000-0000000000a3' },
  { key: 'second_reviewer', label: 'Second reviewer (can read, not decide)', userId: 'a0000000-0000-4000-8000-0000000000a4' },
];
const SHORT: Record<string, string> = { 'a0000000-0000-4000-8000-0000000000a2': 'Synthetic author', 'a0000000-0000-4000-8000-0000000000a3': 'Synthetic clinical owner', 'a0000000-0000-4000-8000-0000000000a4': 'Synthetic second reviewer' };
export const userLabel = (id: string): string => SHORT[id] ?? `User ending ${id.slice(-4)}`;

type Storage = { getToken(): string | null; getTeamToken(): string | null };
export type TerminalScope = Readonly<{ native: string | null; team: string | null }>;
const evidence = new WeakMap<object, TerminalScope>();
export function terminalScope(storage: Storage): TerminalScope {
  return { native: storage.getToken(), team: storage.getTeamToken() };
}
export function sameTerminalScope(a: TerminalScope, b: TerminalScope): boolean {
  return a.native === b.native && a.team === b.team;
}
export function markTerminalScope<T extends Error>(error: T, expected: TerminalScope): T {
  evidence.set(error, { ...expected });
  return error;
}
export function terminalScopeMatches(error: unknown, storage: Storage): boolean {
  if (!error || typeof error !== "object") return false;
  const expected = evidence.get(error);
  return !!expected && sameTerminalScope(expected, terminalScope(storage));
}

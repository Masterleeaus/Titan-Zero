import { AuthStorage } from "./auth-storage";
import { AuthUnavailableError } from "./auth-transport";
import TeamAuth, { type TeamData, type TeamLoginSnapshot, type TeamMemberData } from "./team-auth";

type LoginScope = Readonly<{ native: string | null; team: string | null; snapshot: TeamLoginSnapshot }>;
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();

export function captureTeamLoginScope(): LoginScope {
  try {
    const tokens = AuthStorage.captureLoginTokens();
    const snapshot = TeamAuth.captureLoginState();
    if (tokens.team !== snapshot.token) throw new AuthUnavailableError();
    return { ...tokens, snapshot };
  } catch {
    throw new AuthUnavailableError("Your browser could not verify the current session. Please try again.");
  }
}

export function persistTeamLogin(body: unknown, email: string, type: TeamData["type"], scope: LoginScope): TeamMemberData {
  const result = body as { token?: unknown; member?: { id?: unknown; email?: unknown }; team?: { id?: unknown; type?: unknown } } | null;
  if (!nonempty(result?.token) || !nonempty(result?.member?.id) || !nonempty(result.member.email) ||
      result.member.email.trim().toLowerCase() !== email.trim().toLowerCase() || !nonempty(result.team?.id) || result.team.type !== type) {
    throw new AuthUnavailableError("The sign-in response could not be verified. Please try again.");
  }
  const member = result.member as TeamMemberData;
  const team = result.team as TeamData;
  if (scope.team !== null || !TeamAuth.persistGuestLogin(result.token, member, team, scope.snapshot, scope.native, () => AuthStorage.captureLoginTokens().native)) {
    throw new AuthUnavailableError("Your browser could not save the team session or the session changed. Please try again.");
  }
  return member;
}

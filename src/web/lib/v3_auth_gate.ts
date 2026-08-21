// Décision d'auth pour les flags ?v3=*. whoami gagne toujours :
// checking/anon/error bloquent CockpitShell et le monolith, comme la route normale.

export type AuthState = "checking" | "anon" | "authed" | "error";
export type V3Flag = "" | "1" | "monolith";
export type V3AuthGate = "checking" | "login" | "preview" | "continue" | "auth_error";

export function classifyWhoami(res: {
  authenticated?: boolean;
  timed_out?: boolean;
  network_error?: boolean;
  httpStatus?: number;
  error?: string;
}): AuthState {
  if (res.authenticated === true && !res.timed_out) return "authed";
  const status = res.httpStatus ?? 0;
  if (status === 401) return "anon";
  if (res.timed_out || res.network_error || status >= 500 || status === 0) return "error";
  if (typeof res.error === "string" && res.error.length > 0 && status !== 200) return "error";
  return "anon";
}

export function resolveV3AuthGate(authState: AuthState, v3Flag: V3Flag): V3AuthGate {
  if (authState === "checking") return "checking";
  if (authState === "error") return "auth_error";
  if (authState === "anon") return "login";
  // CockpitShell n'est pas product-wired : ?v3=1 → UI fonctionnelle.
  // ?v3=monolith → preview explicitement non interactive.
  if (v3Flag === "monolith") return "preview";
  return "continue";
}

export function resolveClassroomAuthGate(
  authState: AuthState,
): "checking" | "login" | "classroom" | "auth_error" {
  if (authState === "checking") return "checking";
  if (authState === "error") return "auth_error";
  if (authState === "anon") return "login";
  return "classroom";
}

export function previewKeyboardInteractive(): boolean {
  return false;
}

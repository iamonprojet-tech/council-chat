// Spec 008 — machine d'état d'un run CLI observé par ses hooks.
//
// Chaque frontière de hook dit où en est la session, SANS lire le texte du
// modèle. Le `close` du processus reste l'autorité pour la fin (un `Stop` peut
// rejouer avec `stop_hook_active`, un `SessionEnd` peut ne jamais arriver si le
// processus est tué).

export type CliRunState =
  | "registered"
  | "started"
  | "working"
  | "waiting_permission"
  | "waiting_human"
  | "compacting"
  | "stopped"
  | "ended";

export const WAITING_STATES: ReadonlySet<CliRunState> = new Set(["waiting_permission", "waiting_human"]);

/**
 * État suivant pour (état courant, événement, payload), ou null si l'événement
 * ne change rien. `event` vaut un `hook_event_name`, `Status` (statusLine) ou
 * `close` (fin du processus, autoritaire).
 */
export function nextRunState(
  current: CliRunState,
  event: string,
  payload: Record<string, unknown>,
): CliRunState | null {
  if (current === "ended") return null;
  let next: CliRunState | null = null;
  switch (event) {
    case "SessionStart":
      next = "started";
      break;
    case "UserPromptSubmit":
    case "PreToolUse":
    case "PostToolUse":
    case "PostCompact":
      next = "working";
      break;
    case "Notification": {
      const type = payload.notification_type;
      if (type === "permission_prompt") next = "waiting_permission";
      else if (type === "idle_prompt" || type === "agent_needs_input") next = "waiting_human";
      break;
    }
    case "PreCompact":
      next = "compacting";
      break;
    case "Stop":
      if (payload.stop_hook_active !== true) next = "stopped";
      break;
    case "SessionEnd":
    case "close":
      next = "ended";
      break;
    default:
      next = null;
  }
  return next === current ? null : next;
}

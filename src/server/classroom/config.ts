import type { ClassroomConfig } from "./types.ts";

export const CLASSROOM_MAX_PROBLEMS = 100;
export const CLASSROOM_MAX_CALLS = 500;
export const CLASSROOM_TEST_MAX_CALLS = 30;
export const CLASSROOM_MIN_INDEPENDENT_JUDGES = 2;

export interface ClassroomConfigValidationDeps {
  connectorAvailable: (id: string) => boolean;
}

export type ClassroomConfigValidation =
  | { ok: true; config: ClassroomConfig; requiredCalls: number }
  | { ok: false; error: string };

function uniqueIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

function finiteInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.floor(value)
    : 0;
}

/**
 * Valide une nouvelle session avant tout appel aux abonnements.
 *
 * Le pipeline ne produit des candidats SFT/DPO qu'avec au moins deux juges
 * indépendants. Un connecteur ne peut donc jamais être professeur et juge dans
 * la même session. Cette règle évite de consommer du quota pour une session qui
 * serait ensuite rejetée par le filtre multi-juges.
 */
export function validateClassroomConfig(
  raw: unknown,
  deps: ClassroomConfigValidationDeps,
): ClassroomConfigValidation {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "config requis (object)" };
  }

  const input = raw as Record<string, unknown>;
  const teachers = uniqueIds(input.teachers);
  const judges = uniqueIds(input.judges);
  const test = input.test === true;
  let nProblems = finiteInteger(input.nProblems);
  let maxCalls = finiteInteger(input.maxCalls);

  if (teachers.length === 0) {
    return { ok: false, error: "au moins un professeur CLI est requis" };
  }
  if (judges.length < CLASSROOM_MIN_INDEPENDENT_JUDGES) {
    return {
      ok: false,
      error: `${CLASSROOM_MIN_INDEPENDENT_JUDGES} juges CLI indépendants minimum sont requis`,
    };
  }

  const judgeSet = new Set(judges);
  const overlap = teachers.find((teacher) => judgeSet.has(teacher));
  if (overlap) {
    return {
      ok: false,
      error: `le connecteur ${overlap} ne peut pas être professeur et juge dans la même session`,
    };
  }

  for (const id of [...teachers, ...judges]) {
    if (!deps.connectorAvailable(id)) {
      return {
        ok: false,
        error: `connecteur ${id} absent, désactivé ou non autorisé dans le conseil`,
      };
    }
  }

  if (nProblems < 3 || nProblems > CLASSROOM_MAX_PROBLEMS) {
    return {
      ok: false,
      error: `nProblems doit être compris entre 3 et ${CLASSROOM_MAX_PROBLEMS}`,
    };
  }
  if (test) nProblems = Math.min(nProblems, 3);

  const requiredCalls = nProblems * (teachers.length + judges.length);
  if (requiredCalls > CLASSROOM_MAX_CALLS) {
    return {
      ok: false,
      error:
        `le cursus demande au minimum ${requiredCalls} appels, au-dessus du plafond ` +
        `${CLASSROOM_MAX_CALLS}; réduis le nombre de problèmes ou d'agents`,
    };
  }
  if (test && requiredCalls > CLASSROOM_TEST_MAX_CALLS) {
    return {
      ok: false,
      error:
        `le mode canari demande ${requiredCalls} appels, au-dessus de sa limite ` +
        `${CLASSROOM_TEST_MAX_CALLS}; réduis le nombre d'agents`,
    };
  }
  if (maxCalls < requiredCalls || maxCalls > CLASSROOM_MAX_CALLS) {
    return {
      ok: false,
      error:
        `maxCalls doit être compris entre ${requiredCalls} (cursus demandé) et ` +
        `${CLASSROOM_MAX_CALLS}`,
    };
  }
  if (test) maxCalls = Math.min(maxCalls, CLASSROOM_TEST_MAX_CALLS);

  return {
    ok: true,
    requiredCalls,
    config: {
      teachers,
      judges,
      maxCalls,
      nProblems,
      sftConfig:
        typeof input.sftConfig === "object" && input.sftConfig
          ? input.sftConfig as Record<string, unknown>
          : undefined,
      dpoConfig:
        typeof input.dpoConfig === "object" && input.dpoConfig
          ? input.dpoConfig as Record<string, unknown>
          : undefined,
      skipTraining: test ? true : input.skipTraining === true,
      skipEval: test ? true : input.skipEval === true,
      test,
    },
  };
}

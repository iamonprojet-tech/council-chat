// Spec 025 « Courtier d'effets » : vocabulaire fermé et transitions pures (§2, §3.1, §3.2).
export type EffectStatus =
  | "proposee" | "approuvee" | "en_execution" | "executee" | "refusee" | "supersedee"
  | "revoquee" | "expiree" | "perimee" | "incertaine" | "a_trancher";
/** Statuts « vivants » : l'index unique sur `dedup_key` ne s'applique qu'à eux (§2.1). */
export const LIVE_EFFECT_STATUSES: readonly EffectStatus[] = ["proposee", "approuvee", "en_execution", "incertaine", "a_trancher"];
export type ExecutionState =
  | "reservee" | "appel_parti" | "reponse_recue" | "confirmee" | "echec_sans_effet"
  | "refusee" | "incertaine" | "reconciliee_presente" | "reconciliee_absente";

export const AUTHORIZATION_TYPES = ["individuelle", "programmee", "derivee"] as const;
export type AuthorizationType = (typeof AUTHORIZATION_TYPES)[number];
/** Vocabulaire unique des motifs (§3.3) : `refusal_code`, `status_reason` et audit. */
export const REASON_CODES = ["cible_modifiee", "signature", "enveloppe", "expiree", "halt", "gate", "epoque", "compte_change",
  "deja_fait", "deja_fait_par_un_tiers", "texte_refuse", "instance", "restauration", "arret_avant_appel", "reponse_perdue",
  "refus_service", "quota", "bail_perdu", "simulation", "regle_invalide", "workflow_non_qualifie"] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

const EFFECT_TRANSITIONS: Record<EffectStatus, readonly EffectStatus[]> = {
  proposee: ["approuvee", "refusee", "supersedee", "expiree", "perimee"],
  approuvee: ["en_execution", "revoquee", "expiree", "perimee"],
  en_execution: ["executee", "perimee", "refusee", "revoquee", "incertaine", "a_trancher"],
  incertaine: ["executee", "a_trancher"],
  a_trancher: ["approuvee"], // « Refaire » : nouvel accord humain (§3.2), jamais une reprise automatique
  executee: [], refusee: [], supersedee: [], revoquee: [], expiree: [], perimee: [],
};

// Aucune reprise ne revient vers `reservee` ou `appel_parti` (§3.2) ; `reservee → confirmee` = déjà observé.
const EXECUTION_TRANSITIONS: Record<ExecutionState, readonly ExecutionState[]> = {
  reservee: ["appel_parti", "confirmee", "echec_sans_effet", "refusee"],
  appel_parti: ["reponse_recue", "incertaine"],
  reponse_recue: ["confirmee", "echec_sans_effet", "incertaine"],
  incertaine: ["reconciliee_presente", "reconciliee_absente"],
  confirmee: [], echec_sans_effet: [], refusee: [], reconciliee_presente: [], reconciliee_absente: [],
};

export const canTransitionEffect = (from: EffectStatus, to: EffectStatus): boolean =>
  EFFECT_TRANSITIONS[from]?.includes(to) ?? false;
export const canTransitionExecution = (from: ExecutionState, to: ExecutionState): boolean =>
  EXECUTION_TRANSITIONS[from]?.includes(to) ?? false;

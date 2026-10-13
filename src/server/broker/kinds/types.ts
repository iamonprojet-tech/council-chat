// Spec 025 §4.1 : contrat d'un type d'effet (registre fermé). Aucun client générique : lectures GET sur les gabarits
// déclarés (`reads`), écriture sur le seul gabarit de l'effet (`write`) ; l'application des gabarits vient avec le worker.
import type { JsonValue } from "../../continuity/canonical.ts";
import type { OperationClass } from "../../continuity/operation-journal.ts";
import type { ToolCapability } from "../../mcp/gateway/tools_registry.ts";

export type Obj = Record<string, JsonValue>;
export interface TransportResponse { status: number; headers: Record<string, string>; body?: JsonValue }
export interface KindReadClient { get(path: string): Promise<TransportResponse> } // GET seulement (§4.1)
export interface KindWriteClient { post(path: string, body: JsonValue): Promise<TransportResponse> }
export type Revalidation = "compatible" | "effet_deja_observe" | "cible_modifiee" | "inconnu";
export type Presence = { kind: "present_avec_preuve"; ref: Obj; attribution: "notre_tentative" | "tiers" | "indice" }
  | { kind: "absence_observee" } | { kind: "inconnu" };
/** §7.3 : un refus bloque la proposition ; une alerte est affichée dans l'aperçu (domaine réel, destinataires). */
export interface TextFinding { level: "refus" | "alerte"; code: string; detail?: string }
/** Constat chez le service : depuis quand (création de la proposition ou départ de l'appel), par quel compte, avec quelle preuve reçue. */
export interface Observation { since: string; actor_id: number; ref?: Obj }

export interface EffectKind<P extends Obj = Obj, T extends Obj = Obj> {
  id: string; version: number; capabilities: ToolCapability[]; operationClass: OperationClass; standingRuleEligible: boolean;
  reads: RegExp[]; write: RegExp;
  parsePayload(raw: unknown): P; // schéma strict de cette version : tout champ inconnu ou mal typé lève
  resolveTarget(p: P, read: KindReadClient): Promise<T>;
  frozenTarget(t: T): Obj; dedupKey(p: P, t: T): string;
  preview(p: P, t: T): Obj; // pur, recalculé à chaque affichage (§7.1)
  textChecks(p: P, t: T): TextFinding[];
  revalidate(p: P, frozen: T, read: KindReadClient, at: Observation): Promise<Revalidation>;
  execute(p: P, t: T, write: KindWriteClient): Promise<TransportResponse>;
  interpret(r: TransportResponse): "succes" | "refus_certain" | "incertain"; // contrat documenté de l'endpoint
  presence(p: P, t: T, at: Observation, read: KindReadClient): Promise<Presence>;
  postCheck(p: P, frozen: T, read: KindReadClient): Promise<"conforme" | "divergence" | "inconnu">;
}

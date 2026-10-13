// Spec 025 §4.1 : contrat d'un type d'effet (registre fermé) ; les membres d'exécution arrivent avec les PR 4 à 6.
import type { JsonValue } from "../../continuity/canonical.ts";
import type { OperationClass } from "../../continuity/operation-journal.ts";
import type { ToolCapability } from "../../mcp/gateway/tools_registry.ts";

export type Obj = Record<string, JsonValue>;
export interface TransportResponse { status: number; headers: Record<string, string>; body?: JsonValue }
export interface KindReadClient { get(path: string): Promise<TransportResponse> } // GET seulement (§4.1)

export interface EffectKind<P extends Obj = Obj, T extends Obj = Obj> {
  id: string; version: number; capabilities: ToolCapability[]; operationClass: OperationClass; standingRuleEligible: boolean;
  parsePayload(raw: unknown): P; // schéma strict de cette version : tout champ inconnu ou mal typé lève
  resolveTarget(p: P, read: KindReadClient): Promise<T>;
  frozenTarget(t: T): Obj; dedupKey(p: P, t: T): string;
}

// Spec 025 §5.1 : outils de proposition du courtier. L'agent ne peut que PROPOSER : il reçoit un identifiant, un statut et un
// message statique, jamais l'aperçu, la cible résolue, l'empreinte ni l'autorisation. Le contexte d'origine (§5.2) est posé par le
// serveur dans le contexte d'appel de la gateway, jamais lu des arguments : absent = refus. Gate `broker.enabled` (défaut OFF) :
// connect() et isConnected() la reflètent, le registre reste PENDING ; le module du courtier n'est chargé qu'à l'appel.
import { getSetting } from "../../../db.ts";
import { currentGatewayCallContext } from "../call_context.ts";
import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";

export const BROKER_SERVER_ID = "broker" as McpServerId;
const MESSAGE = "Proposition déposée dans À valider. Rien n'est envoyé sans accord.";
const KINDS = new Map([["broker.propose_pr_comment", "github.pr_comment"], ["broker.propose_ci_rerun", "github.ci_rerun_failed"]]);
const enabled = (): boolean => getSetting("broker.enabled") === "1";

export class BrokerAdapter implements ToolAdapter {
  readonly id = BROKER_SERVER_ID;

  async connect(_config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    return enabled() ? { ok: true } : { ok: false, error: "courtier désactivé (réglage broker.enabled)" };
  }

  isConnected(): boolean {
    return enabled();
  }

  listTools(): ToolSpec[] {
    return [
      { name: "broker.propose_pr_comment", requiredScopes: [], description: "Propose un commentaire sur une pull request GitHub "
        + "{ repo: \"owner/name\", pr_number, body }. Rien n'est publié sans l'accord de Bibi ; rend effect_id." },
      { name: "broker.propose_ci_rerun", requiredScopes: [], description: "Propose de relancer les jobs en échec d'une exécution de CI "
        + "{ repo: \"owner/name\", run_id } d'un workflow qualifié. Rien n'est relancé sans l'accord de Bibi ; rend effect_id." },
      { name: "broker.effect_status", requiredScopes: [], description: "Statut d'une proposition déposée par cette conversation { effect_id }." },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    const origin = currentGatewayCallContext()?.origin;
    if (!enabled()) return { ok: false, error: "courtier désactivé" };
    if (origin === undefined) return { ok: false, error: "contexte" };
    const broker = await import("../../../broker/broker.ts");
    try {
      if (tool === "broker.effect_status") return { ok: true, data: broker.effectStatusForAgent(origin, args.effect_id) };
      const kind = KINDS.get(tool);
      if (kind === undefined) return { ok: false, error: `unknown tool "${tool}" for broker adapter` };
      const { effect_id, status } = await broker.proposeEffect(origin, { kind, payload: args });
      return { ok: true, data: { effect_id, status, message: MESSAGE } };
    } catch (err) {
      // Motif du vocabulaire fermé seulement (`texte_refuse` sans détail, §7.3) ; toute autre erreur reste opaque.
      return { ok: false, error: err instanceof broker.BrokerRefusal ? err.code : "proposition_refusee" };
    }
  }
}

// Tier 0 — connecteur mock déterministe.
// Sert au dev et aux tests : toujours disponible, aucune dépendance.
// Produit une réponse reproductible et streame mot à mot pour exercer l'UI.
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class MockConnector implements Connector {
  readonly id: string;
  readonly displayName: string;
  readonly tier = 0 as const;
  readonly kind = "mock";
  /**
   * PR-CLEANUP v0.89.2 : exclu du pool council UI. Reste utilisable par
   * tests, smoke, eval harness, et workflows en mode mock (via getConnector).
   */
  readonly hideFromCouncil = true;

  constructor(id = "mock", displayName = "Mock") {
    this.id = id;
    this.displayName = displayName;
  }

  requiresManualLogin(): boolean {
    return false;
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return { connectorId: this.id, internal: req };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const req = handle.internal as AskRequest;
    const text = this.compose(req);
    for (const token of text.split(/(\s+)/)) {
      if (req.signal?.aborted) return;
      yield { delta: token };
      await sleep(20);
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    return { ok: true, detail: "Connecteur mock — toujours disponible." };
  }

  /** Réponse déterministe, sensible au rôle de débat passé en `system`. */
  private compose(req: AskRequest): string {
    const sys = (req.system ?? "").toLowerCase();
    const head = `[${this.displayName}]`;
    const q = req.prompt.trim().slice(0, 180);

    // Si on lui demande un work order JSON, le mock en produit un valide
    // (utile pour tester tout le pipeline sans appel réseau réel).
    if (/work order/i.test(req.prompt) && /json/i.test(req.prompt)) {
      return JSON.stringify(
        {
          project_name: "projet-demo",
          project_path: "",
          goal: "Objectif déduit de la discussion du conseil.",
          executor: "claude-code",
          tasks: ["Analyser le besoin", "Implémenter", "Vérifier"],
          constraints: ["Rester strictement dans le dossier du projet"],
          files_to_create: ["NOTES.md"],
          files_to_modify: [],
          acceptance_criteria: ["NOTES.md existe et résume le travail effectué"],
          risk_level: "low",
          requires_human_approval: true,
        },
        null,
        2,
      );
    }
    if (sys.includes("critique") || sys.includes("réagis")) {
      return `${head} En réaction aux autres réponses : le point le plus solide ` +
        `est l'analyse du besoin ; le point faible est l'absence de critères ` +
        `de vérification mesurables. Je nuancerais la proposition sur « ${q} ».`;
    }
    if (sys.includes("synthèse") || sys.includes("juge")) {
      return `${head} Synthèse : les positions convergent sur l'essentiel. ` +
        `Décision recommandée — avancer par étapes, valider chaque étape, ` +
        `documenter les limites. Sujet : « ${q} ».`;
    }
    return `${head} Réponse simulée et déterministe. J'ai bien reçu la demande : ` +
      `« ${q} ». Ceci est un connecteur de test, sans appel réseau ni modèle réel.`;
  }
}

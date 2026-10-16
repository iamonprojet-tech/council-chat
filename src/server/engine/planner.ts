// Boby builder — Phase 1 PLAN : le council (plusieurs IA) découpe l'objectif.
//
// Découplé de l'orchestrateur (runBoss est trop couplé) : on parle directement
// aux connecteurs via sendMessage/fetchReply. Pattern « chef propose → auditeurs
// critiquent → chef synthétise » = la valeur « plusieurs IA bossent ensemble ».
// Le plan produit est du TEXTE qui guide ensuite la boucle agentique (Phase 2),
// pas un DAG rigide (décision Bibi : exécution libre plus puissante).
//
// Coût : Phase 1 = quelques appels council (OpenRouter). L'exécution Phase 2 reste
// gratuite (CLI Max). Le nombre d'auditeurs est capé.

import type { AskRequest, Connector } from "../connectors/types.ts";
import { chosenModel } from "../connectors/turn_models.ts";

const MAX_AUDITORS = 2;

async function askConnector(conn: Connector, prompt: string, signal?: AbortSignal): Promise<string> {
  const req: AskRequest = { prompt, history: [], signal, model: chosenModel(conn.id) };
  const handle = await conn.sendMessage(req);
  let out = "";
  for await (const chunk of conn.fetchReply(handle)) {
    if (signal?.aborted) break;
    if (chunk.delta) out += chunk.delta;
  }
  return out.trim();
}

export interface EnginePlan {
  plan: string;
  chefId: string;
  /** Auditeurs dont une critique non vide a été reçue. Les sollicités restent annoncés par onCast. */
  auditorIds: string[];
}

export interface RunEnginePlanOptions {
  goal: string;
  participants: Connector[];
  chefId?: string;
  signal?: AbortSignal;
  /** Callback de progression (streamé dans la bulle chat). */
  onProgress?: (line: string) => void;
  /** IA retenues (chef puis auditeurs), annoncées avant le premier appel. */
  onCast?: (ids: string[]) => void;
}

/**
 * Produit un plan d'exécution multi-IA pour `goal`. Renvoie le texte du plan
 * final consolidé. Lève si aucun participant utilisable.
 */
export async function runEnginePlan(opts: RunEnginePlanOptions): Promise<EnginePlan> {
  const ps = opts.participants.filter((p) => p.id !== "mock");
  if (ps.length === 0) throw new Error("aucun participant pour la planification");

  const chef = ps.find((p) => p.id === (opts.chefId ?? "claude")) ?? ps[0]!;
  const auditors = ps.filter((p) => p.id !== chef.id).slice(0, MAX_AUDITORS);
  const contributed = new Set<string>();
  const progress = opts.onProgress ?? (() => {});
  opts.onCast?.([chef.id, ...auditors.map((a) => a.id)]);

  // 1. CHEF propose un plan.
  progress(`\n  · ${chef.displayName} propose un plan…`);
  let plan = await askConnector(
    chef,
    `Objectif de Bibi : ${opts.goal}\n\n` +
      `Produis un PLAN D'EXÉCUTION concret, en étapes numérotées, qu'un agent ` +
      `autonome réalisera dans un dépôt git : quels fichiers créer/modifier, dans ` +
      `quel ordre, quelles vérifications. Bref et actionnable, pas de blabla.`,
    opts.signal,
  );

  // 2. AUDITEURS critiquent en parallèle.
  if (auditors.length > 0 && !opts.signal?.aborted) {
    progress(`\n  · ${auditors.map((a) => a.displayName).join(", ")} critiquent…`);
    const critiques = (
      await Promise.all(
        auditors.map((a) =>
          askConnector(
            a,
            `Plan proposé pour l'objectif « ${opts.goal} » :\n\n${plan}\n\n` +
              `Critique-le en 3 lignes MAX : angles morts, risques, ce qui manque. Concret.`,
            opts.signal,
          )
            .then((c) => { if (c) contributed.add(a.id); return c ? `[${a.displayName}] ${c}` : ""; })
            .catch(() => ""),
        ),
      )
    ).filter(Boolean);

    // 3. CHEF synthétise le plan final.
    if (critiques.length > 0 && !opts.signal?.aborted) {
      progress(`\n  · ${chef.displayName} consolide le plan final…`);
      plan = await askConnector(
        chef,
        `Objectif : ${opts.goal}\n\nTon plan initial :\n${plan}\n\n` +
          `Retours des auditeurs :\n${critiques.join("\n\n")}\n\n` +
          `Donne le PLAN FINAL consolidé en étapes numérotées actionnables, ` +
          `en intégrant les retours pertinents. Pas de méta-commentaire.`,
        opts.signal,
      );
    }
  }

  return { plan, chefId: chef.id, auditorIds: auditors.filter((a) => contributed.has(a.id)).map((a) => a.id) };
}

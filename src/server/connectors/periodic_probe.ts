// Test réel et léger de chaque IA : au démarrage, puis toutes les 12 minutes
// (la preuve d'une réponse vaut 15 min). Une IA déjà prouvée il y a moins de
// 6 minutes n'est pas retestée ; une IA non connectée échoue avant tout appel
// payant (préflight). BOBY_PROBE_INTERVAL_MS=0 désactive la boucle.
import { log } from "../logger.ts";
import { emitLive } from "../live.ts";
import { getEnabledConnectors, hasRecentInferenceSuccess, probeConnectorInference } from "./registry.ts";

const SKIP_IF_FRESH_MS = 6 * 60_000;

export async function probeConnectorsOnce(): Promise<void> {
  await Promise.all(
    getEnabledConnectors()
      .filter((c) => !hasRecentInferenceSuccess(c.id, SKIP_IF_FRESH_MS))
      .map((c) => probeConnectorInference(c).catch((e: unknown) => log("event", { msg: "connector.probe.error", id: c.id, error: String(e).slice(0, 200) }))),
  );
  // Sans cela l'écran gardait l'état du lancement : une IA non connectée restait « prête » et dans l'équipe par défaut.
  emitLive({ type: "connectors.changed" });
}

export function startConnectorProbes(): () => void {
  const interval = Number(process.env.BOBY_PROBE_INTERVAL_MS ?? 12 * 60_000);
  if (!(interval > 0)) return () => {};
  const first = setTimeout(() => void probeConnectorsOnce(), 15_000);
  const timer = setInterval(() => void probeConnectorsOnce(), interval);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}

// Vérification GRATUITE et périodique de chaque IA : présence, version, connexion de la CLI (préflight).
// Aucune demande d'inférence ici : une vraie demande consomme l'abonnement de l'utilisateur, elle ne part que
// d'un geste (« Tester », un message). Rien ne tourne pendant l'arrêt d'urgence.
// BOBY_PROBE_INTERVAL_MS=0 désactive la boucle.
import { log } from "../logger.ts";
import { emitLive } from "../live.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { connectorInfo, getEnabledConnectors } from "./registry.ts";

export async function probeConnectorsOnce(): Promise<void> {
  if (isAutonomyHalted()) return;
  await Promise.all(
    // Tier 2 = navigateur : jamais lancé sans demande.
    getEnabledConnectors().filter((c) => c.tier < 2).map((c) => connectorInfo(c, true).catch((e: unknown) => log("event", { msg: "connector.probe.error", id: c.id, error: String(e).slice(0, 200) }))),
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

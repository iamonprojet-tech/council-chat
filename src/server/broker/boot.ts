// Spec 025 §4.2 : façade unique de démarrage du courtier, seule importée par `index.ts` (§4.3). Gate OFF (`broker.enabled` ≠ 1) :
// rien n'est chargé ni démarré, aucune table créée (T-GATE-1). Gate ON : instance, binaire `gh` figé (refus s'il est douteux),
// jetons du courtier, hook du halt, reprise au premier passage puis un passage toutes les 5 s.
import { getSetting } from "../db.ts";

const TICK_MS = 5_000;
let started = false;

export async function bootBroker(log: (msg: string, err?: unknown) => void): Promise<boolean> {
  if (started || getSetting("broker.enabled") !== "1") return started;
  const [{ registerOnHalt }, ep, w, { brokerGithubToken }, gh, { sendPushFireAndForget }] = await Promise.all([import("../autonomy/halt.ts"),
    import("./epochs.ts"), import("./worker.ts"), import("./secrets.ts"), import("./gh_runner.ts"), import("../push/notify.ts")]);
  ep.ensureInstanceId();
  const ghPath = gh.resolveGhBinary();
  w.setWorkerDeps({ credential: brokerGithubToken, transport: (r) => gh.runGhApi({ ghPath, ...r }), notify: sendPushFireAndForget,
    writeRunning: () => gh.ghWriteRunning(ghPath) });
  registerOnHalt(w.onHalt); // accélère la révocation ; la garantie reste le constat du halt à chaque passage et au feu vert
  const pass = (): void => { w.tick().catch((err: unknown) => log("broker.tick.failed", err)); };
  setInterval(pass, TICK_MS).unref();
  pass();
  return (started = true);
}

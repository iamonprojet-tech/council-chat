// Spec 025 §4.2 : façade unique de démarrage du courtier, seule importée par `index.ts` (§4.3). Gate OFF (`broker.enabled` ≠ 1) :
// rien n'est chargé ni démarré, aucune table créée (T-GATE-1). Gate ON : instance, binaire `gh` figé (refus s'il est douteux),
// jetons du courtier, hook du halt, reprise au premier passage puis un passage toutes les 5 s.
import { getSetting } from "../db.ts";
import type { KindReadClient } from "./kinds/types.ts";

const TICK_MS = 5_000;
let started = false;

export async function bootBroker(log: (msg: string, err?: unknown) => void): Promise<boolean> {
  if (started || getSetting("broker.enabled") !== "1") return started;
  const [{ registerOnHalt }, ep, w, { brokerGithubToken, brokerGithubTokenVersion }, gh, { sendPushFireAndForget }, b, { readGithubAccount },
    ghRead] = await Promise.all([import("../autonomy/halt.ts"), import("./epochs.ts"), import("./worker.ts"), import("./secrets.ts"),
    import("./gh_runner.ts"), import("../push/notify.ts"), import("./broker.ts"), import("./github_account.ts"),
    import("../mcp/gateway/adapters/github_read.ts")]);
  ep.ensureInstanceId();
  const ghPath = gh.resolveGhBinary();
  w.setWorkerDeps({ credential: brokerGithubToken, transport: (r) => gh.runGhApi({ ghPath, ...r }), notify: sendPushFireAndForget,
    writeRunning: () => gh.ghWriteRunning(ghPath) });
  // Jeton de LECTURE (§6.1), relu à chaque requête (rotation) ; absent = refus, jamais de repli sur le jeton d'écriture ni sur `gh`.
  const reader = (allowed: (path: string) => boolean): KindReadClient => ({ get: (path) => {
    if (!allowed(path)) return Promise.reject(new Error("courtier: chemin hors gabarit"));
    const token = brokerGithubToken("read");
    return token === null ? Promise.reject(new Error("jeton_lecture_absent")) : gh.runGhApi({ ghPath, token: token.value, method: "GET", path });
  } });
  // Compte de l'enveloppe (§2.1) : identifiant et version du jeton d'ÉCRITURE, sans le déchiffrer (il n'est lu qu'en B4 et B4'),
  // identité GitHub lue avec le jeton de lecture du même compte (Q2) ; le worker la revérifie avec le jeton d'écriture (M16).
  b.setBrokerDeps({ read: reader(() => true), account: async () => {
    const write = brokerGithubTokenVersion("write");
    const who = write === null ? "compte_change" : await readGithubAccount(write, reader((path) => path === "/user"));
    if (typeof who !== "string") return who;
    throw who === "compte_change" ? new b.BrokerRefusal("compte_change") : new Error("courtier: compte illisible");
  } });
  ghRead.setGithubReadClient(reader((path) => ghRead.GITHUB_READ_PATHS.some((re) => re.test(path))));
  registerOnHalt(w.onHalt); // accélère la révocation ; la garantie reste le constat du halt à chaque passage et au feu vert
  const pass = (): void => { w.tick().catch((err: unknown) => log("broker.tick.failed", err)); };
  setInterval(pass, TICK_MS).unref();
  pass();
  return (started = true);
}

// Superviseur du serveur boby local : un seul démarrage à la fois, santé bornée
// à chaque lancement, relances espacées puis abandon, arrêt propre puis forcé.
// Sans Electron ni réseau : le lancement, la sonde de santé et le temps sont
// fournis par l'appelant (server-host.ts), pour être testés.

import { restartDelay as defaultDelay } from "./local-server.ts";

export interface ChildLike {
  kill(signal: "SIGTERM" | "SIGKILL"): unknown;
  once(event: "close", cb: (code: number | null, signal: string | null) => void): unknown;
}

export interface SupervisorDeps {
  /** Prépare puis lance le serveur ; `null` = impossible (déjà journalisé), on abandonne. */
  spawn(): Promise<ChildLike | null>;
  healthy(): Promise<boolean>;
  log(line: string): void;
  bootTimeoutMs: number;
  stopTimeoutMs: number;
  /** Pause entre deux sondes de santé. */
  pollMs: number;
  /** Au-delà, un serveur tombé repart avec un compteur d'échecs remis à zéro. */
  stableMs: number;
  restartDelay?: (failures: number) => number | null;
  now?: () => number;
}

export interface Supervisor {
  /** Vrai quand boby répond (déjà lancé, ou démarré ici). `onGiveUp` : relances épuisées. */
  ensure(onGiveUp: () => void): Promise<boolean>;
  /** Arrêt propre, forcé après `stopTimeoutMs` ; annule toute relance prévue. */
  stop(): Promise<void>;
  /** Un serveur lancé ici tourne, démarre ou va être relancé. */
  owns(): boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createSupervisor(d: SupervisorDeps): Supervisor {
  const delayFor = d.restartDelay ?? defaultDelay;
  const now = d.now ?? Date.now;
  let child: ChildLike | null = null;
  let starting: Promise<void> | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let stopping: Promise<void> | null = null;
  // Change à chaque arrêt demandé : un démarrage ou une sortie d'une génération passée est ignoré.
  let generation = 0;
  let gaveUp = false;
  let failures = 0;
  let giveUp: () => void = () => {};
  /** Lancement encore sous la surveillance de démarrage (watchBoot). */
  let booting: ChildLike | null = null;

  const abandon = (): void => {
    gaveUp = true;
    giveUp();
  };

  async function start(): Promise<void> {
    const gen = generation;
    const c = await d.spawn();
    if (gen !== generation) {
      // Arrêt demandé pendant le lancement : stopChild (qui attend ce démarrage) l'arrête comme les autres.
      child = c;
      return;
    }
    if (!c) return abandon();
    // Instant où ce lancement a répondu sain ; null tant qu'il ne l'a jamais été.
    const run = { readyAt: null as number | null };
    child = c;
    c.once("close", (code, signal) => {
      if (child === c) child = null;
      d.log(`[boby] serveur arrêté (${signal ?? `code ${code}`})`);
      if (gen !== generation) return;
      // Le compteur ne repart à zéro qu'après une vraie période saine, jamais pour un lancement raté.
      failures = run.readyAt !== null && now() - run.readyAt > d.stableMs ? 1 : failures + 1;
      const delay = delayFor(failures);
      if (delay === null) return abandon();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        launch();
      }, delay);
    });
    void watchBoot(c, gen, run);
  }

  // Chaque lancement, relances comprises, doit répondre à temps ; sinon il est arrêté (échec compté).
  async function watchBoot(c: ChildLike, gen: number, run: { readyAt: number | null }): Promise<void> {
    booting = c;
    try {
      await bootOrStop(c, gen, run);
    } finally {
      if (booting === c) booting = null;
    }
  }

  async function bootOrStop(c: ChildLike, gen: number, run: { readyAt: number | null }): Promise<void> {
    const deadline = now() + d.bootTimeoutMs;
    while (now() < deadline) {
      if (child !== c || gen !== generation) return;
      if (await d.healthy()) {
        run.readyAt = now();
        return;
      }
      await sleep(d.pollMs);
    }
    if (child !== c || gen !== generation) return;
    recycle(c, "[boby] serveur jamais prêt : arrêt");
  }

  /** Arrête un serveur qui ne répond pas ; sa fermeture compte comme un échec et déclenche la relance. */
  function recycle(c: ChildLike, why: string): void {
    d.log(why);
    c.kill("SIGTERM");
    // Sourd au SIGTERM (boucle bloquée) : forcé, la relance suit à la fermeture.
    setTimeout(() => child === c && c.kill("SIGKILL"), d.stopTimeoutMs);
  }

  function launch(): void {
    if (child || starting || restartTimer) return;
    starting = start()
      .catch((err: unknown) => {
        d.log(`[boby] démarrage impossible : ${err instanceof Error ? err.message : String(err)}`);
        abandon();
      })
      .finally(() => (starting = null));
  }

  async function stopChild(): Promise<void> {
    await starting;
    const c = child;
    if (!c) return;
    const closed = new Promise<void>((resolve) => c.once("close", () => resolve()));
    c.kill("SIGTERM");
    const timer = setTimeout(() => c.kill("SIGKILL"), d.stopTimeoutMs);
    await closed;
    clearTimeout(timer);
    if (child === c) child = null;
  }

  return {
    async ensure(onGiveUp) {
      const gen = generation;
      if (stopping) await stopping;
      if (gen !== generation) return false;
      if (await d.healthy()) return true;
      // Arrêt demandé (changement de cible) pendant la sonde : on ne démarre rien.
      if (gen !== generation) return false;
      giveUp = onGiveUp;
      if (!child && !starting && !restartTimer) {
        failures = 0;
        gaveUp = false;
      }
      // Notre serveur a déjà démarré mais ne répond plus : après un court sursis (il peut être
      // simplement occupé), on le relance plutôt que d'attendre sans fin.
      if (child && booting !== child) {
        for (let i = 0; i < 10; i++) {
          await sleep(d.pollMs);
          if (await d.healthy()) return true;
          if (gen !== generation) return false;
        }
        if (child && booting !== child) recycle(child, "[boby] serveur sans réponse : relance");
      }
      launch();
      // Pas d'échéance propre : chaque tentative est bornée (watchBoot) et les relances aussi (restartDelay).
      while (!gaveUp && gen === generation && (child || starting || restartTimer)) {
        if (await d.healthy()) return true;
        await sleep(d.pollMs);
      }
      return false;
    },
    stop() {
      generation++;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      const next = (stopping ?? Promise.resolve()).then(stopChild);
      const tracked: Promise<void> = next.finally(() => {
        if (stopping === tracked) stopping = null;
      });
      stopping = tracked;
      return tracked;
    },
    owns: () => child !== null || starting !== null || restartTimer !== null,
  };
}

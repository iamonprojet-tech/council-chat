// Spec 025 PR 6b (tests seulement) : faux GitHub partagé par un fichier entre le test et des workers enfants, et scénario d'un
// worker enfant tué (`SIGKILL`) ou suspendu (`SIGSTOP`) à un point donné. Aucun appel ni jeton réel.
import { readFileSync, writeFileSync } from "node:fs";
import type { TransportResponse } from "./kinds/types.ts";

type Req = { token: string; method: string; path: string; body?: any };
const ok = (body: unknown): TransportResponse => ({ status: 200, headers: {}, body: body as never });

/** Dépôt o/r, PR 221 ; état `{ now, comments }` dans `file`. `hook` voit chaque requête avant, et chaque POST après réception. */
export const fileGithub = (file: string, hook: (r: Req, after: boolean) => void = () => {}) => async (r: Req): Promise<TransportResponse> => {
  hook(r, false);
  const s = JSON.parse(readFileSync(file, "utf8")) as { now: number; comments: any[] };
  if (r.method === "POST") {
    const c = { id: 901 + s.comments.length, node_id: "IC", html_url: "https://github.com/o/r/pull/221#c", user: { id: 42 }, body: r.body.body,
      created_at: new Date(s.now).toISOString() };
    writeFileSync(file, JSON.stringify({ ...s, comments: [...s.comments, c] }));
    hook(r, true);
    return { status: 201, headers: {}, body: c };
  }
  if (r.path === "/user") return ok({ id: 42, login: "sami" });
  if (r.path === "/repos/o/r") return ok({ id: 9, full_name: "o/r", visibility: "private" });
  if (r.path === "/repos/o/r/pulls/221") return ok({ node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false,
    head: { sha: "a".repeat(40) }, base: { ref: "main" } });
  if (r.path.startsWith("/repos/o/r/issues/221/comments?")) return ok(r.path.endsWith("&page=1") ? s.comments : []);
  throw new Error(r.path);
};
export const credential = (k: "read" | "write") => ({ value: `t${k[0]}`, credential_id: `cred_${k[0]}`, version: 1 });

// Enfant : BROKER_CHILD = { file, stop, clock? } ; un passage du worker, arrêté brutalement au point `stop`.
if (process.env.BROKER_CHILD) {
  const { file, stop, clock } = JSON.parse(process.env.BROKER_CHILD) as { file: string; stop: string; clock?: number };
  const b = await import("./broker.ts"), w = await import("./worker.ts");
  const { GITHUB_PR_COMMENT } = await import("./kinds/github_pr_comment.ts");
  const halt = (signal: NodeJS.Signals) => process.kill(process.pid, signal);
  let armed = -1; // « après B5a » : deuxième transaction après la réponse (B5a puis B5b)
  b._setBrokerDepsForTest({ masterKey: () => Buffer.alloc(32, 7),
    now: () => { if (armed >= 0 && ++armed === 2) halt("SIGKILL"); return new Date(clock ?? Date.now()); } });
  if (stop === "avant_b5a") GITHUB_PR_COMMENT.ref = () => halt("SIGKILL") as never;
  w.setWorkerDeps({ credential, notify: () => {}, transport: fileGithub(file, (r, after) => {
    if ((stop === "lecture" && r.path === "/user") || (stop === "avant_post" && r.method === "POST" && !after)
      || (stop === "apres_post" && after)) halt("SIGKILL");
    if (stop === "apres_b5a" && after) armed = 0;
    if (stop === "pause" && r.path.includes("/comments?")) { writeFileSync(`${file}.pause`, ""); halt("SIGSTOP"); } // reprise par SIGCONT
    if (stop === "pause_post" && r.method === "POST" && !after) { writeFileSync(`${file}.pause`, ""); halt("SIGSTOP"); } // après le feu vert
  }) });
  await w.tick();
}

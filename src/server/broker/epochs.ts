// Spec 025 §3.6 : `instance_id`, `broker_seq` et `restore_epoch` vivent dans le coffre système, hors de la
// base et de ses sauvegardes ; `revocation_epoch` et `key_version` vivent en base.
import { randomBytes } from "node:crypto";
import { db } from "../db.ts";
import { getSecretStrict as getSecret, setSecret } from "../keychain.ts";
import "./schema.ts";

function readCounter(account: string): number {
  const raw = getSecret(account);
  if (raw === null) return 0;
  if (!/^(0|[1-9][0-9]{0,14})$/.test(raw)) throw new Error(`courtier: ${account} illisible`);
  return Number(raw);
}
function bumpCounter(account: string): number {
  const next = readCounter(account) + 1;
  setSecret(account, String(next));
  if (readCounter(account) !== next) throw new Error(`courtier: ${account} non enregistré`);
  return next;
}

export function getInstanceId(): string | null {
  const raw = getSecret("broker.instance_id");
  return raw !== null && /^[0-9a-f]{32}$/.test(raw) ? raw : null;
}
/** Tiré une seule fois à l'installation ; une valeur illisible n'est jamais remplacée en silence. */
export function ensureInstanceId(): string {
  if (getSecret("broker.instance_id") === null) setSecret("broker.instance_id", randomBytes(16).toString("hex"));
  const id = getInstanceId();
  if (id === null) throw new Error("courtier: instance_id illisible");
  return id;
}

/** `broker_seq` est incrémenté avant la transaction de réservation B3 et écrit dans l'exécution. */
export const readBrokerSeq = (): number => readCounter("broker.seq");
export const nextBrokerSeq = (): number => bumpCounter("broker.seq");
export const readRestoreEpoch = (): number => readCounter("broker.restore_epoch");
export const bumpRestoreEpoch = (): number => bumpCounter("broker.restore_epoch");

export const maxExecutionSeq = (): number => Number((db.prepare(`SELECT MAX(COALESCE((SELECT MAX(seq) FROM broker_executions), 0),
  COALESCE((SELECT value FROM broker_state WHERE name = 'seq_floor'), 0)) AS m`).get() as { m: number }).m);
/** Après un rembobinage constaté (époque déjà incrémentée) : la base accepte le compteur du coffre, ou le coffre remonte à la base. */
export const acceptBrokerSeq = (seq: number): void => {
  db.prepare("INSERT INTO broker_state (name, value) VALUES ('seq_floor', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value").run(seq);
};
export const raiseBrokerSeq = (seq: number): void => {
  setSecret("broker.seq", String(seq));
  if (readCounter("broker.seq") !== seq) throw new Error("courtier: broker.seq non enregistré");
};

// Rembobinage : tout écart coffre/base est une restauration, y compris l'écart de 1 d'un crash
// entre l'incrément et la transaction (choix conservateur : un nouvel accord, jamais un doublon).
export const isRewound = (vaultSeq: number, dbMaxSeq: number): boolean => vaultSeq !== dbMaxSeq;

function readState(name: "revocation_epoch" | "key_version"): number {
  const row = db.prepare("SELECT value FROM broker_state WHERE name = ?").get(name) as { value: number } | undefined;
  if (row === undefined) throw new Error(`courtier: ${name} absent`);
  return Number(row.value);
}

export const readRevocationEpoch = (): number => readState("revocation_epoch");
export const readKeyVersion = (): number => readState("key_version");
const bumpState = (names: string[]): Map<string, number> => new Map((db.prepare(
  `UPDATE broker_state SET value = value + 1 WHERE name IN (${names.map(() => "?").join(",")}) RETURNING name, value`,
).all(...names) as Array<{ name: string; value: number }>).map((r) => [r.name, Number(r.value)]));
export const bumpRevocationEpoch = (): number => bumpState(["revocation_epoch"]).get("revocation_epoch")!;
/** Rotation : nouvelle version de clé et nouvelle époque de révocation, en une seule instruction. */
export const rotateKeyVersion = (): number => bumpState(["key_version", "revocation_epoch"]).get("key_version")!;

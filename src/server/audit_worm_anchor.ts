// Ancrage WORM/R2 (immutabilité par BUCKET LOCK RULE, pas Object-Lock S3 par objet —
// R2 ne le supporte pas) de la TÊTE de la chaîne d'audit — la vraie
// tamper-evidence externe (dette n°1 CDC/AGENTS.md : HMAC seul protège tant que
// la clé reste hors d'une DB volée ; l'ancrage WORM rend une réécriture complète
// de la DB DÉTECTABLE par un tiers immuable).
//
// ⚠️ ÉTAT = INERTE + gated-OFF. Ce module :
//   - n'est importé NULLE PART en prod (dead-effect zéro tant que le wiring
//     index.ts n'est pas ajouté) ;
//   - ne touche JAMAIS au réseau ni à R2 tant que `WORM_R2_ENABLED=true` ET les
//     creds R2_* (Doppler) ne sont pas TOUS présents (double garde flag+creds) ;
//   - est FAIL-SAFE STRICT (à l'opposé de la vérif HMAC qui est fail-closed) :
//     une indisponibilité R2 ne doit JAMAIS bloquer/retarder la prod ni l'append
//     d'audit. `anchorCheckpoint()` ne throw jamais.
//   - est un OBSERVATEUR de la chaîne : il ne lit que la tête + un résumé, n'écrit
//     RIEN dans `audit_events`, ne participe pas à la chaîne (ne peut pas la casser).
//
// Activation (jour où Bibi câble) — NB (vérifié Codex/doc Cloudflare) : R2 N'A PAS
// d'Object-Lock S3 par objet. L'immutabilité vient d'une R2 BUCKET LOCK RULE posée
// par Bibi sur le prefix `audit-checkpoints/` (30j). Donc :
//   1. créer le bucket R2 + poser la bucket-lock rule (prefix audit-checkpoints/, 30j) ;
//   2. déposer R2_* dans Doppler + WORM_R2_ENABLED=true ;
//   3. le client `putObjectR2Anchor` (audit_worm_r2.ts) + le wiring `maybeStartWormAnchor`
//      (audit_worm_wire.ts, déjà branché dans index.ts, gated OFF) prennent le relais.
// `objectLockDays` ici = retention VOULUE (métadonnée informative) ; la règle bucket
// fait foi. Voir docs/CDC_BOBY.md + docs/RUNBOOK_WORM_R2.md.
//
// Aucune PII : le checkpoint ne contient AUCUN payload d'event (que des métadonnées
// re-vérifiables). Secrets jamais loggés ; comparaison éventuelle = timingSafeEqual.

export interface WormAnchorCheckpoint {
  tipRowid: number;
  tipEventHash: string;
  hmacActive: boolean;
  hmacFromRowid: number;
  genesisRowid: number;
  total: number;
  verifyOk: boolean;
  ts: string;
}

export interface WormAnchorConfig {
  enabled: boolean;
  bucket: string | null;
  endpoint: string | null;
  accountId: string | null;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  objectLockDays: number;
  keyPrefix: string;
}

export type WormAnchorStatus =
  | "disabled"          // flag OFF
  | "no-creds"          // flag ON mais un cred manque
  | "anchored"          // checkpoint poussé en WORM
  | "skipped-unchanged" // tête inchangée depuis le dernier ancrage (dédup)
  | "error";            // échec best-effort (jamais propagé)

export interface WormAnchorResult {
  status: WormAnchorStatus;
  objectKey: string | null;
  checkpoint: WormAnchorCheckpoint | null;
  error?: string;
}

export const DEFAULT_OBJECT_LOCK_DAYS = 30; // rétention voulue (appliquée par la R2 bucket-lock rule)
export const DEFAULT_KEY_PREFIX = "audit-checkpoints/";
export const DEFAULT_INTERVAL_MS = 3_600_000; // 1h, aligné cron memory_v2

function envFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  const v = env[key];
  return v === "true" || v === "1";
}
function envStr(env: NodeJS.ProcessEnv, key: string): string | null {
  const v = env[key];
  return v && v.length > 0 ? v : null;
}

// Lecture seule, env-first (R2_* via Doppler au runtime). `enabled` défaut false.
export function readWormAnchorConfig(env: NodeJS.ProcessEnv = process.env): WormAnchorConfig {
  const days = Number(env.WORM_R2_OBJECT_LOCK_DAYS);
  return {
    enabled: envFlag(env, "WORM_R2_ENABLED"),
    bucket: envStr(env, "R2_BUCKET"),
    endpoint: envStr(env, "R2_ENDPOINT"),
    accountId: envStr(env, "R2_ACCOUNT_ID"),
    accessKeyId: envStr(env, "R2_ACCESS_KEY_ID"),
    secretAccessKey: envStr(env, "R2_SECRET_ACCESS_KEY"),
    objectLockDays: Number.isFinite(days) && days > 0 ? days : DEFAULT_OBJECT_LOCK_DAYS,
    keyPrefix: envStr(env, "WORM_R2_KEY_PREFIX") ?? DEFAULT_KEY_PREFIX,
  };
}

export function hasAllCreds(cfg: WormAnchorConfig): boolean {
  return Boolean(cfg.bucket && cfg.accountId && cfg.accessKeyId && cfg.secretAccessKey);
}

// LE garde unique : actif SEULEMENT si flag ON ET tous les creds présents.
export function isAnchoringActive(cfg: WormAnchorConfig = readWormAnchorConfig()): boolean {
  return cfg.enabled === true && hasAllCreds(cfg);
}

// JSON déterministe (clés triées) → hashable + diffable. Zéro PII (que des métadonnées).
export function serializeCheckpoint(cp: WormAnchorCheckpoint): string {
  const obj: Record<string, unknown> = {};
  for (const k of Object.keys(cp).sort()) obj[k] = (cp as unknown as Record<string, unknown>)[k];
  return JSON.stringify(obj);
}

export interface ChainTip {
  rowid: number;
  eventHash: string | null;
}
export interface ChainMeta {
  hmacActive: boolean;
  hmacFromRowid: number;
  genesisRowid: number;
  total: number;
  verifyOk: boolean;
}

// PURE : construit le checkpoint à partir de la tête + métadonnées INJECTÉES (au
// câblage, depuis db.ts/verifyAuditChain). Retourne null si la chaîne est vide.
export function buildCheckpoint(tip: ChainTip | null, meta: ChainMeta, ts: string): WormAnchorCheckpoint | null {
  if (!tip || !tip.eventHash) return null;
  return {
    tipRowid: tip.rowid,
    tipEventHash: tip.eventHash,
    hmacActive: meta.hmacActive,
    hmacFromRowid: meta.hmacFromRowid,
    genesisRowid: meta.genesisRowid,
    total: meta.total,
    verifyOk: meta.verifyOk,
    ts,
  };
}

export interface AnchorDeps {
  // Implémentation réelle injectée au câblage (PutObject S3v4 SANS Object-Lock —
  // immutabilité = bucket-lock rule, cf. audit_worm_r2.ts). Par défaut = stub qui
  // throw (mais inatteignable tant que les creds sont absents).
  putObjectWorm?: (objectKey: string, body: string, objectLockDays: number, cfg: WormAnchorConfig) => Promise<void>;
  // Hash de la dernière tête ancrée (depuis settings) → dédup.
  lastAnchoredHash?: string | null;
}

async function putObjectWormStub(): Promise<void> {
  throw new Error("WORM R2 non câblé (creds absents) — stub, aucun client R2 instancié");
}

// Orchestrateur FAIL-SAFE : ne throw JAMAIS, ne bloque/retarde JAMAIS la prod.
// Court-circuite AVANT tout réseau si inactif. Dédup sur la tête inchangée.
export async function anchorCheckpoint(
  cp: WormAnchorCheckpoint | null,
  deps: AnchorDeps = {},
  cfg: WormAnchorConfig = readWormAnchorConfig(),
): Promise<WormAnchorResult> {
  try {
    if (!cfg.enabled) return { status: "disabled", objectKey: null, checkpoint: cp };
    if (!hasAllCreds(cfg)) return { status: "no-creds", objectKey: null, checkpoint: cp };
    if (!cp) return { status: "error", objectKey: null, checkpoint: null, error: "checkpoint vide (chaîne vide ?)" };
    if (deps.lastAnchoredHash && deps.lastAnchoredHash === cp.tipEventHash) {
      return { status: "skipped-unchanged", objectKey: null, checkpoint: cp };
    }
    const objectKey = `${cfg.keyPrefix}${cp.tipRowid}-${cp.tipEventHash.slice(0, 16)}.json`;
    const put = deps.putObjectWorm ?? putObjectWormStub;
    await put(objectKey, serializeCheckpoint(cp), cfg.objectLockDays, cfg);
    return { status: "anchored", objectKey, checkpoint: cp };
  } catch (e) {
    return { status: "error", objectKey: null, checkpoint: cp, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface SchedulerHandle {
  stop(): void;
}

// Scheduler observateur : .unref() (n'empêche jamais un shutdown), tick best-effort
// (try/catch). No-op effectif tant que le tick voit isAnchoringActive()=false.
export function startWormAnchorScheduler(
  tick: () => Promise<void>,
  intervalMs: number = DEFAULT_INTERVAL_MS,
): SchedulerHandle {
  const id = setInterval(() => {
    void tick().catch(() => { /* fail-safe : un tick raté n'arrête pas le scheduler */ });
  }, intervalMs);
  if (typeof (id as { unref?: () => void }).unref === "function") {
    (id as { unref: () => void }).unref();
  }
  return { stop: () => clearInterval(id) };
}

// Câblage de l'ancrage WORM (suite 11, 6-juin-2026). Relie l'orchestrateur PUR
// (audit_worm_anchor.ts) à la DB d'audit et au client R2 (audit_worm_r2.ts).
//
// État = GATED OFF. `maybeStartWormAnchor()` ne démarre RIEN tant que
// isAnchoringActive() est false (flag WORM_R2_ENABLED + creds R2_* absents). Et même
// si le scheduler tournait, `wormAnchorTick()` court-circuite AVANT toute lecture DB
// lourde / réseau quand inactif (garde Codex : OFF = vraiment rien).
//
// Garanties : single-flight (`running`), dédup AVANT full-verify (perf O(n) évitée
// sur tête inchangée), persistance idempotente de la dernière tête ancrée, fail-safe
// (anchorCheckpoint ne throw jamais ; un tick raté n'arrête pas le scheduler).

import {
  readWormAnchorConfig,
  isAnchoringActive,
  buildCheckpoint,
  anchorCheckpoint,
  startWormAnchorScheduler,
  type WormAnchorConfig,
  type ChainMeta,
  type WormAnchorResult,
  type SchedulerHandle,
} from "./audit_worm_anchor.ts";
import { makeR2AnchorPut } from "./audit_worm_r2.ts";
import { getAuditChainTip, verifyAuditChain, getSetting, setSetting } from "./db.ts";

const LAST_HASH_KEY = "audit.worm.last_hash";

// Single-flight : un tick lent ne doit pas se chevaucher avec le suivant (Codex MED).
let running = false;

export interface TickDeps {
  cfg?: WormAnchorConfig;
  getTip?: typeof getAuditChainTip;
  verify?: typeof verifyAuditChain;
  read?: (key: string) => string | null;
  write?: (key: string, value: string) => void;
  putObjectWorm?: (objectKey: string, body: string, objectLockDays: number, cfg: WormAnchorConfig) => Promise<void>;
  nowIso?: () => string;
}

export type TickStatus = WormAnchorResult["status"] | "skipped-busy" | "empty-chain";

export interface TickOutcome {
  status: TickStatus;
  objectKey?: string | null;
  error?: string;
}

// Un tick d'ancrage. PUR vis-à-vis de l'injection (testable sans DB ni réseau).
export async function wormAnchorTick(deps: TickDeps = {}): Promise<TickOutcome> {
  const cfg = deps.cfg ?? readWormAnchorConfig();
  // GARDE #1 (Codex MED) : court-circuit AVANT toute lecture DB/réseau quand inactif.
  if (!isAnchoringActive(cfg)) return { status: "disabled" };
  // GARDE #2 : single-flight.
  if (running) return { status: "skipped-busy" };
  running = true;
  try {
    const getTip = deps.getTip ?? getAuditChainTip;
    const read = deps.read ?? getSetting;
    const tip = getTip();
    if (!tip || !tip.eventHash) return { status: "empty-chain" };

    // DÉDUP AVANT full-verify (perf) : tête inchangée → rien à faire.
    const lastHash = read(LAST_HASH_KEY);
    if (lastHash && lastHash === tip.eventHash) return { status: "skipped-unchanged" };

    // Nouvelle tête → on vérifie la chaîne (coût accepté car rare) et on construit le meta.
    const verify = (deps.verify ?? verifyAuditChain)();
    const meta: ChainMeta = {
      hmacActive: read("audit.chain.hmac_active") === "1",
      hmacFromRowid: Number(read("audit.chain.hmac_from_rowid") ?? "0") || 0,
      genesisRowid: Number(read("audit.chain.genesis_rowid") ?? "0") || 0,
      total: verify.total,
      verifyOk: verify.ok,
    };
    const ts = (deps.nowIso ?? ((): string => new Date().toISOString()))();
    const checkpoint = buildCheckpoint(tip, meta, ts);

    const put = deps.putObjectWorm ?? makeR2AnchorPut();
    const result = await anchorCheckpoint(checkpoint, { putObjectWorm: put, lastAnchoredHash: lastHash }, cfg);

    // Persiste la tête ancrée UNIQUEMENT sur succès réel (idempotent, dédup futur).
    if (result.status === "anchored" && checkpoint) {
      (deps.write ?? setSetting)(LAST_HASH_KEY, checkpoint.tipEventHash);
    }
    return { status: result.status, objectKey: result.objectKey, error: result.error };
  } finally {
    running = false;
  }
}

// Démarre le scheduler d'ancrage SEULEMENT si actif (flag + creds). Gated OFF par
// défaut → retourne null, n'arme AUCUN interval (Codex MED : OFF = rien du tout).
export function maybeStartWormAnchor(
  log?: (msg: string) => void,
): SchedulerHandle | null {
  const cfg = readWormAnchorConfig();
  if (!isAnchoringActive(cfg)) return null;
  const handle = startWormAnchorScheduler(async () => {
    const outcome = await wormAnchorTick();
    // Codex MED : ne pas avaler le résultat — sinon une activation cassée (ex. 403
    // SignatureDoesNotMatch) reste silencieuse après « scheduler started ». On logue
    // SEULEMENT les ticks signifiants (anchored / error) ; les skipped-unchanged
    // horaires seraient du bruit. `error` est déjà scrubée (client R2 : statut + cf-ray).
    if (log && (outcome.status === "anchored" || outcome.status === "error")) {
      log(`tick ${outcome.status}${outcome.objectKey ? ` (${outcome.objectKey})` : ""}${outcome.error ? `: ${outcome.error}` : ""}`);
    }
  });
  log?.("worm anchor scheduler started (active)");
  return handle;
}

// Réinitialise le verrou single-flight (tests uniquement).
export function _resetForTest(): void {
  running = false;
}

export default { wormAnchorTick, maybeStartWormAnchor };

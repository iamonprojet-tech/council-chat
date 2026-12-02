import { useState, useRef, useEffect } from "react";
import {
  X,
  Check,
  Folder,
  FolderOpen,
  ClipboardList,
  Pencil,
  Rocket,
  FileText,
} from "lucide-react";
import { api, type GenerateResult } from "../lib/api.ts";
import type { WorkOrder } from "../lib/types.ts";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";
import {
  formatContextGauge,
  formatCost,
  gaugeTone,
  isWaitingState,
  stateLabel,
  timelineLabel,
  type CliRunView,
} from "../lib/cli_hooks_view.ts";

/** Où tourne l'agent : copie jetable du dépôt, ou dossier projet directement. */
export type Isolation = "host" | "sandbox";

export interface ExecState {
  runId: string;
  /** `review` : run sandbox terminé, diff capturé, en attente de décision. */
  status: "queued" | "running" | "done" | "error" | "review";
  logs: { stream: string; line: string }[];
  /** Spec 008 — hooks CLI du run (timeline d'outils, jauge, état) ; absent tant que le pont est OFF. */
  cli?: CliRunView;
}

interface Props {
  loading?: boolean;
  generating: boolean;
  result: GenerateResult | null;
  woStatus: string;
  decisionPending?: boolean;
  decisionError?: string;
  exec: ExecState | null;
  /**
   * Racines autorisées de l'executor. Vide = aucune exécution possible : on
   * bloque en amont plutôt que de laisser cliquer vers un 400 muet (P0 #1).
   */
  allowedRoots: string[];
  /** Réglage « Utiliser mes abonnements, sans cage Docker » actif. */
  hostWorktree?: boolean;
  /** Message d'échec du dernier lancement d'executor (P0 #6). */
  runError: string | null;
  /** Lancement en cours — le bouton doit le dire (P0 #6). */
  runPending: boolean;
  /** Brouillon de cible connu du serveur (P0 #10a). */
  savedDraft?: { projectPath: string; executor: string };
  /** Persiste le brouillon côté serveur (débounce assuré par le panneau). */
  onSaveDraft?: (draft: { projectPath: string; executor: string }) => void;
  onGenerate: (projectPath: string, executor: string, isolation: Isolation) => void;
  onDecide: (d: "approved" | "rejected") => void;
  onRun: () => void;
  onCancel: () => void;
  onClose: () => void;
  asPage?: boolean;
}

/** Clé du brouillon de cible — un panneau refermé ne doit pas le perdre (P0 #10a). */
const DRAFT_KEY = "boby.workorder.draft";
type SupportedExecutor = "claude-code" | "codex";

function normalizeExecutor(value: unknown): SupportedExecutor {
  return value === "codex" ? "codex" : "claude-code";
}

function loadDraft(): { projectPath: string; executor: string } {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return { projectPath: "", executor: "claude-code" };
    const d = JSON.parse(raw) as { projectPath?: unknown; executor?: unknown };
    return {
      projectPath: typeof d.projectPath === "string" ? d.projectPath : "",
      executor: normalizeExecutor(d.executor),
    };
  } catch {
    return { projectPath: "", executor: "claude-code" };
  }
}

export function WorkOrderPanel(props: Props): React.ReactElement {
  // Le brouillon serveur fait autorité s'il porte une valeur : il suit Bibi
  // d'un appareil à l'autre. Le localStorage sert de reprise immédiate (avant
  // même que /api/settings ait répondu) et de filet hors-ligne.
  const local = useRef(loadDraft()).current;
  const seed = props.savedDraft?.projectPath ? props.savedDraft : local;
  const [projectPath, setProjectPath] = useState(seed.projectPath);
  const [executor, setExecutor] = useState<SupportedExecutor>(normalizeExecutor(seed.executor));
  // Sandbox par défaut : c'est le mode qui fonctionne en production, et le seul
  // qui ne touche pas au dépôt sans validation.
  const isolation: Isolation = "sandbox";
  const hydrated = useRef(false);
  const serverDraftApplied = useRef(false);

  useEffect(() => {
    if (serverDraftApplied.current || !props.savedDraft) return;
    serverDraftApplied.current = true;
    if (props.savedDraft.projectPath) setProjectPath(props.savedDraft.projectPath);
    setExecutor(normalizeExecutor(props.savedDraft.executor));
  }, [props.savedDraft]);

  // Le brouillon survit à la navigation : quitter le panneau puis y revenir
  // ne doit plus vider la cible saisie, sans avertissement (P0 #10a).
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ projectPath, executor }));
    } catch {
      /* quota/mode privé : le brouillon est un confort, pas un prérequis */
    }
    // Persistance serveur débouncée : une frappe ne doit pas générer un POST
    // par caractère. Le premier passage (montage) n'écrit rien — sinon on
    // écraserait le brouillon serveur avec l'état local avant hydratation.
    if (!hydrated.current) {
      hydrated.current = true;
      return;
    }
    const t = setTimeout(() => props.onSaveDraft?.({ projectPath, executor }), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath, executor]);

  const noAllowedRoots = props.allowedRoots.length === 0;
  const missingProjectPath = projectPath.trim().length === 0;
  const [searchQuery, setSearchQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [activeDiffFile, setActiveDiffFile] = useState<string | null>(null);

  const { result, woStatus, exec } = props;
  const wo = result?.workOrder;
  useEffect(() => {
    if (!wo) return;
    setProjectPath(wo.project_path);
    setExecutor(normalizeExecutor(wo.executor));
  }, [result?.row?.id]);

  const logEndRef = useRef<HTMLDivElement>(null);
  const logBoxRef = useRef<HTMLDivElement>(null);
  // Focus trap + Escape (audit A #20).
  const drawerRef = useRef<HTMLDivElement>(null);
  useDrawerFocus(drawerRef, props.onClose, !props.asPage);

  // Stepper horizontal calculations
  const steps = ["Cible", "Approbation", "Exécution"];
  let currentStep = 0;
  if (wo) {
    if (woStatus === "approved") {
      currentStep = 2;
    } else {
      currentStep = 1;
    }
  }

  // Auto-scroll logic
  useEffect(() => {
    if (autoScroll && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [exec?.logs.length, autoScroll]);

  // Handle manual scroll in logbox to pause auto-scroll if user scrolls up
  const handleLogScroll = () => {
    if (!logBoxRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = logBoxRef.current;
    // If user scrolled up by more than 15px from bottom, turn off autoScroll
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 15;
    if (!isAtBottom && autoScroll) {
      setAutoScroll(false);
    } else if (isAtBottom && !autoScroll) {
      setAutoScroll(true);
    }
  };

  // Filtered logs
  const filteredLogs = exec?.logs.filter((l) =>
    l.line.toLowerCase().includes(searchQuery.toLowerCase())
  ) ?? [];

  return (
    <div
      className={`drawer work-order-panel${props.asPage ? " drawer--page" : ""}`}
      ref={drawerRef}
      role={props.asPage ? "region" : "dialog"}
      aria-modal={props.asPage ? undefined : "true"}
      aria-label="Ordres de travail"
      tabIndex={-1}
    >
      <div className="drawer__head">
        <h1 className="view-title">Ordres de travail</h1>
        <span className="appbar__spacer" />
        <button
          className="drawer__close"
          onClick={props.onClose}
          title="Fermer le panneau"
          aria-label="Fermer les ordres de travail"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Stepper Horizontal */}
      <div className="wo-stepper">
        {steps.map((step, idx) => (
          <div
            key={idx}
            className={`wo-stepper__step ${
              idx === currentStep
                ? "wo-stepper__step--active"
                : idx < currentStep
                ? "wo-stepper__step--completed"
                : ""
            }`}
          >
            <div className="wo-stepper__circle">
              {idx < currentStep ? <Check size={14} aria-hidden="true" /> : idx + 1}
            </div>
            <span className="wo-stepper__label">{step}</span>
            {idx < steps.length - 1 && <div className="wo-stepper__line" />}
          </div>
        ))}
      </div>

      <div className="drawer__body">
        {activeDiffFile && props.exec?.runId ? (
          <UnifiedDiff
            runId={props.exec.runId}
            onClose={() => setActiveDiffFile(null)}
          />
        ) : (
          <>
            {/* Étape 1 : Génération */}
            <div className="section-title">1 · Cible de génération</div>

            {/* Sans racine autorisée, TOUT échoue en 400 sans explication :
                génération, executor, écriture fichier. On le dit avant, et on
                verrouille les boutons (audit P0 #1). */}
            {noAllowedRoots && (
              <div className="note note--warn" role="alert" style={{ marginBottom: 12 }}>
                <strong>Aucun dossier autorisé n'est configuré.</strong>
                <br />
                L'exécuteur et les ordres de travail refuseront toute cible tant qu'une
                racine n'est pas déclarée. Ajoute-la dans <strong>Réglages → Dossiers
                autorisés</strong>, puis reviens ici.
              </div>
            )}
            <div className="field">
              <label htmlFor="workorder-project-path">Dossier projet cible (project_path)</label>
              <input id="workorder-project-path"
                placeholder="/Users/vous/Projets/mon-site"
                value={projectPath}
                onChange={(e) => setProjectPath(e.target.value)}
              />
              {/* La page n'a pas accès au sélecteur de dossiers du système : on propose au
                  moins les dossiers déjà autorisés, pour ne pas retaper un chemin. */}
              {props.allowedRoots.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }} aria-label="Dossiers autorisés">
                  {props.allowedRoots.map((root) => (
                    <button
                      key={root}
                      type="button"
                      className="btn btn--sm"
                      title={root}
                      aria-pressed={projectPath === root}
                      onClick={() => setProjectPath(root)}
                    >
                      {root.split("/").filter(Boolean).slice(-2).join("/")}
                    </button>
                  ))}
                </div>
              )}
              <div className="wo-hint" style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>
                Un sous-dossier d'un dossier autorisé convient aussi : complétez le chemin à la main.
              </div>
            </div>
            <div className="field">
              <label>Exécutant</label>
              <select
                value={executor}
                onChange={(e) => setExecutor(normalizeExecutor(e.target.value))}
              >
                <option value="claude-code">Claude Code</option>
                <option value="codex">Codex</option>
              </select>
              <div className="wo-hint" style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>
                Gemini sera proposé après validation de son image et de sa passerelle isolées.
              </div>
            </div>
            <p className="wo-hint">Le plan est généré en priorité par {executor === "codex" ? "Codex" : "Claude"}, sinon par une IA connectée compatible avec la discussion.</p>
            {/* Deuxième axe, distinct de l'exécutant : l'agent dit QUI travaille,
                l'isolation dit OÙ. Sans ce choix, l'exécution était refusée en
                production et renvoyait vers un « runner sandbox » inexistant. */}
            <div className="field">
              <label>Exécution</label>
              <select value={isolation} disabled aria-label="Exécution isolée obligatoire">
                <option value="sandbox">{props.hostWorktree ? "Copie isolée, sur vos abonnements — diff à approuver" : "Cage Docker rootless — diff à approuver"}</option>
              </select>
              <div className="wo-hint" style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>
                {props.hostWorktree
                  ? "L'IA écrit dans une copie isolée du projet, sur cette machine et sans cage Docker (réglage « Utiliser mes abonnements »). Le projet ne change qu'après ta validation du diff. Un dossier vide est accepté."
                  : "L'agent travaille dans une cage Docker rootless, sans accès direct aux secrets. Le dépôt principal ne change qu'après ta validation du diff. Si la cage n'est pas disponible, Boby refuse le lancement."}
              </div>
            </div>
            {missingProjectPath && !noAllowedRoots && (
              <div className="note note--warn" role="alert" style={{ marginBottom: 12 }}>
                Choisis un dossier projet cible avant de générer.
              </div>
            )}
            <button
              className="btn btn--primary"
              disabled={props.loading || props.generating || props.decisionPending || props.runPending || noAllowedRoots || missingProjectPath}
              title={noAllowedRoots
                ? "Configure d'abord un dossier autorisé"
                : missingProjectPath ? "Choisis un dossier projet cible" : undefined}
              onClick={() => props.onGenerate(projectPath.trim(), executor, isolation)}
              style={{ width: "100%", justifyContent: "center" }}
            >
              {props.loading ? "Chargement du plan…" : props.generating ? (
                <>
                  <span className="spinner-mini" /> Génération du plan…
                </>
              ) : (
                "Générer l'ordre de travail"
              )}
            </button>

            {result?.generator && <p role="status">Générateur du plan : {result.generator.name}</p>}
            {result && !result.ok && (
              <div className="note note--warn" style={{ marginTop: 12 }}>
                <strong>Génération invalide :</strong>
                <br />
                {(result.errors ?? []).join(" · ")}
                {result.raw && (
                  <details style={{ marginTop: 6 }}>
                    <summary>Réponse brute</summary>
                    <div className="wo-json">{result.raw}</div>
                  </details>
                )}
              </div>
            )}

            {/* Étape 2 : Plan approuvé ou en cours */}
            {wo && (
              <div className="wo-display" style={{ marginTop: 20 }}>
                <div className="section-title">
                  2 · Ordre de travail &amp; revue
                  <span className={`wo-status wo-status--${woStatus || "draft"}`}>
                    {woStatus || "draft"}
                  </span>
                </div>

                {/* Structured Premium WorkOrder Card */}
                <div className="wo-card">
                  <div className="wo-card__header">
                    <span className="wo-card__project">
                      <Folder size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} /> {wo.project_name || "Projet"}
                    </span>
                    <span className={`wo-card__risk wo-card__risk--${wo.risk_level || "low"}`}>
                      Risque : {wo.risk_level || "low"}
                    </span>
                  </div>
                  <div className="wo-card__goal">
                    <strong>Objectif :</strong> {wo.goal}
                  </div>

                  {wo.tasks && wo.tasks.length > 0 && (
                    <div className="wo-card__section">
                      <div className="wo-card__section-title">
                        <ClipboardList size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} /> Liste des tâches
                      </div>
                      <ul className="wo-card__list">
                        {wo.tasks.map((task, idx) => (
                          <li key={idx} className="wo-card__list-item">
                            <span className="wo-card__check">
                              <Check size={14} aria-hidden="true" style={{ color: "var(--success)" }} />
                            </span>
                            <span>{task}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Ces fichiers sont ceux que le PLAN annonce, pas un
                      résultat. Le libellé promettait « cliquez pour voir le
                      Diff » avant même toute exécution — d'où le diff fabriqué
                      qu'affichait ce panneau. Le vrai diff n'existe qu'après un
                      run sandbox, et s'ouvre par le bouton ci-dessous. */}
                  <div className="wo-card__section">
                    <div className="wo-card__section-title">
                      <FolderOpen size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} /> Fichiers annoncés par le plan
                    </div>
                    <div className="wo-files-grid">
                      {wo.files_to_create && wo.files_to_create.map((f, idx) => (
                        <span key={idx} className="wo-file-badge wo-file-badge--create" title="Fichier que le plan prévoit de créer">
                          <span className="wo-file-badge__icon">+</span> {f.split("/").pop()}
                        </span>
                      ))}
                      {wo.files_to_modify && wo.files_to_modify.map((f, idx) => (
                        <span key={idx} className="wo-file-badge wo-file-badge--modify" title="Fichier que le plan prévoit de modifier">
                          <span className="wo-file-badge__icon"><Pencil size={14} aria-hidden="true" /></span> {f.split("/").pop()}
                        </span>
                      ))}
                    </div>
                    {props.exec?.status === "review" && (
                      <button
                        className="btn btn--primary"
                        style={{ marginTop: 10 }}
                        onClick={() => setActiveDiffFile(props.exec?.runId ?? null)}
                      >
                        <FileText size={14} aria-hidden="true" /> Voir le diff réel et décider
                      </button>
                    )}
                  </div>

                  <details className="wo-card__details">
                    <summary>Critères d'acceptation &amp; Contraintes</summary>
                    <div className="wo-card__details-content">
                      {wo.acceptance_criteria && wo.acceptance_criteria.length > 0 && (
                        <div style={{ marginBottom: 8 }}>
                          <strong>Critères d'acceptation :</strong>
                          <ul>
                            {wo.acceptance_criteria.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {wo.constraints && wo.constraints.length > 0 && (
                        <div>
                          <strong>Contraintes :</strong>
                          <ul>
                            {wo.constraints.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </details>
                </div>

                <div className="row-actions" style={{ marginTop: 12 }}>
                  <button
                    className="btn btn--success"
                    disabled={props.decisionPending || woStatus !== "draft"}
                    onClick={() => props.onDecide("approved")}
                    style={{ flex: 1, justifyContent: "center" }}
                  >
                    <Check size={16} aria-hidden="true" /> Approuver
                  </button>
                  <button
                    className="btn btn--danger"
                    disabled={props.decisionPending || woStatus !== "draft"}
                    onClick={() => props.onDecide("rejected")}
                    style={{ flex: 1, justifyContent: "center" }}
                  >
                    <X size={16} aria-hidden="true" /> Rejeter
                  </button>
                </div>

                {props.decisionError && <div className="note note--warn" role="alert" style={{ marginTop: 12 }}>{props.decisionError}</div>}

                {/* Étape 3 : Exécuter */}
                {woStatus === "approved" && (
                  <div className="execution-section" style={{ marginTop: 20 }}>
                    <div className="section-title">3 · Exécuter sur le système</div>
                    <div className="note note--info">
                      Exécutant : <strong>{wo.executor}</strong> — ciblant{" "}
                      <code>{wo.project_path}</code>
                    </div>
                    {/* Le lancement échouait en 400 sans AUCUN retour : le
                        bouton restait identique et Bibi croyait que ça
                        tournait. On expose l'attente puis l'échec, avec le
                        message du serveur (audit P0 #6). */}
                    {props.runError && (
                      <div className="note note--warn" role="alert" style={{ marginTop: 8 }}>
                        <strong>Lancement refusé :</strong> {props.runError}
                      </div>
                    )}
                    {!exec && (
                      <button
                        className="btn btn--primary"
                        disabled={props.runPending}
                        onClick={props.onRun}
                        style={{ width: "100%", justifyContent: "center", fontSize: 13.5 }}
                      >
                        {props.runPending ? (
                          <>
                            <span className="spinner-mini" /> Lancement…
                          </>
                        ) : (
                          <>
                            <Rocket size={16} aria-hidden="true" />{" "}
                            {props.runError ? "Réessayer" : "Lancer"}{" "}
                            {wo.executor === "codex"
                              ? "Codex (GPT-5.6)"
                              : "Claude Code"}
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* Section Console / Logs avec LogBox Améliorée */}
        {exec && (
          <div className="logbox-wrapper" style={{ marginTop: 20 }}>
            <div className="section-title">
              Console d'exécution
              <span
                className={`wo-status wo-status--${
                  exec.status === "done"
                    ? "approved"
                    : exec.status === "error"
                    ? "rejected"
                    : "draft"
                }`}
              >
                {exec.status}
              </span>
            </div>

            {/* Spec 008 — ce que les hooks du CLI disent du run : état sans
                heuristique, jauge de contexte exacte, coût, timeline d'outils
                avec les refus de la policy. N'apparaît que si le pont est ON. */}
            {exec.cli && (
              <div className="cli-panel" aria-label="Hooks CLI">
                <div className="cli-panel__head">
                  <span className={`cli-state cli-state--${exec.cli.state ?? "none"}${isWaitingState(exec.cli.state) ? " cli-state--waiting" : ""}`}>
                    {stateLabel(exec.cli.state)}
                  </span>
                  <span className="cli-gauge" title="Contexte utilisé / fenêtre">
                    <span className="cli-gauge__bar">
                      <span
                        className={`cli-gauge__fill cli-gauge__fill--${gaugeTone(exec.cli.context?.usedPct ?? 0)}`}
                        style={{ width: `${Math.min(100, Math.max(0, exec.cli.context?.usedPct ?? 0))}%` }}
                      />
                    </span>
                    <span className="cli-gauge__text">{formatContextGauge(exec.cli.context)}</span>
                  </span>
                  <span className="cli-cost">{formatCost(exec.cli.context?.costUsd)}</span>
                  {exec.cli.deniedCount > 0 && (
                    <span className="cli-badge cli-badge--deny">{exec.cli.deniedCount} refus</span>
                  )}
                </div>
                <div className="cli-timeline" role="list" aria-label="Timeline outils">
                  {exec.cli.hooks.length === 0 && (
                    <div className="cli-timeline__empty">Aucune frontière de hook reçue pour l'instant.</div>
                  )}
                  {exec.cli.hooks.slice(-60).map((h) => (
                    <div key={h.seq} role="listitem" className={`cli-timeline__row${h.decision === "deny" ? " cli-timeline__row--deny" : ""}`}>
                      <span className="cli-timeline__seq">#{h.seq}</span>
                      <span className="cli-timeline__label">{timelineLabel(h)}</span>
                      {h.decision === "deny" && <span className="cli-badge cli-badge--deny">refusé</span>}
                      {h.reason && <span className="cli-timeline__reason" title={h.reason}>{h.reason}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Barre d'outils de la LogBox */}
            <div className="logbox-tools">
              <input
                type="text"
                className="logbox-search"
                placeholder="Filtrer les logs (Ctrl+F)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <button
                className={`btn btn--xs ${autoScroll ? "btn--active" : ""}`}
                onClick={() => setAutoScroll(!autoScroll)}
                title="Activer/Désactiver le défilement automatique"
              >
                Défilement {autoScroll ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
              </button>
              {(exec.status === "running" || exec.status === "queued") && (
                <button
                  className="btn btn--xs btn--danger-ghost"
                  onClick={props.onCancel}
                  title="Forcer l'arrêt du processus"
                >
                  Arrêter
                </button>
              )}
            </div>

            {/* Corps de la LogBox */}
            <div
              className="logbox"
              ref={logBoxRef}
              onScroll={handleLogScroll}
              style={{
                fontFamily: "'JetBrains Mono', Menlo, Monaco, Consolas, monospace",
              }}
            >
              {filteredLogs.length === 0 && (
                <div className="logbox-empty">
                  {exec.logs.length === 0 ? "Initialisation du processus..." : "Aucun log correspondant au filtre."}
                </div>
              )}
              {filteredLogs.map((l, i) => (
                <div key={i} className={`log-line log-line--${l.stream}`}>
                  <span className="log-line__prefix">
                    {l.stream === "stdout" ? "I" : l.stream === "stderr" ? "E" : "S"}
                  </span>
                  <span className="log-line__content">{l.line}</span>
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


// --- Diff unifié — RÉEL, lu depuis le worktree sandbox ----------------------
//
// Ce panneau affichait auparavant un diff FABRIQUÉ (`getSimulatedDiff`) : des
// lignes inventées à partir du nom de fichier et de l'objectif, présentées
// comme le résultat de l'agent. Rien ne le signalait à l'écran. Maintenant que
// l'exécution sandbox produit un vrai diff (git diff base..HEAD dans le
// worktree isolé), on affiche celui-là — et rien s'il n'y en a pas.
interface DiffProps {
  runId: string;
  onClose: () => void;
  /** Rafraîchit l'état parent après une décision (le run change de statut). */
  onDecided?: () => void;
}

interface SandboxView {
  branch: { name: string; worktreePath: string; originalBranch: string };
  diff: string;
  truncated: boolean;
  stats: { additions: number; deletions: number; filesChanged: number };
  files: string[];
  decision: "applied" | "discarded" | null;
}

function UnifiedDiff({ runId, onClose, onDecided }: DiffProps): React.ReactElement {
  const [sandbox, setSandbox] = useState<SandboxView | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let vivant = true;
    api.sandboxResult(runId)
      .then((r) => {
        if (!vivant) return;
        if (r.ok && r.sandbox) setSandbox(r.sandbox as SandboxView);
        else setErreur(r.error ?? "Aucun résultat sandbox pour ce run.");
      })
      .catch((e: unknown) => vivant && setErreur(e instanceof Error ? e.message : String(e)));
    return () => { vivant = false; };
  }, [runId]);

  const decider = async (decision: "apply" | "discard"): Promise<void> => {
    setBusy(true);
    try {
      const r = await api.decideSandbox(runId, decision);
      if (!r.ok) setErreur(r.error ?? "Décision refusée.");
      else {
        setSandbox((s) => (s ? { ...s, decision: decision === "apply" ? "applied" : "discarded" } : s));
        onDecided?.();
      }
    } finally {
      setBusy(false);
    }
  };

  const lignes = sandbox ? sandbox.diff.split("\n") : [];

  return (
    <div className="diff-panel">
      <div className="diff-panel__head">
        <span>
          <FileText size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} />{" "}
          Diff réel {sandbox ? `— ${sandbox.stats.filesChanged} fichier(s)` : ""}
        </span>
        <span className="appbar__spacer" />
        <button className="diff-panel__close" onClick={onClose} title="Retour au plan">
          Retour <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="diff-panel__body">
        {erreur && <div className="note note--warn">{erreur}</div>}
        {!sandbox && !erreur && <div className="diff-panel__info">Lecture du worktree sandbox…</div>}

        {sandbox && (
          <>
            <div className="diff-panel__info">
              Branche <code>{sandbox.branch.name}</code> → <code>{sandbox.branch.originalBranch}</code>
              {" · "}+{sandbox.stats.additions}/-{sandbox.stats.deletions}
              {sandbox.truncated ? " · diff tronqué à l'affichage" : ""}
            </div>

            {sandbox.decision ? (
              <div className="note" style={{ marginBottom: 12 }}>
                {sandbox.decision === "applied"
                  ? "Diff appliqué : la branche a été fusionnée dans le dépôt."
                  : "Diff jeté : le worktree a été supprimé, ton dépôt est intact."}
              </div>
            ) : (
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                <button
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => void decider("apply")}
                >
                  Appliquer au dépôt
                </button>
                <button className="btn btn--danger" disabled={busy} onClick={() => void decider("discard")}>
                  Jeter
                </button>
              </div>
            )}

            <div className="diff-lines">
              {lignes.map((line, idx) => {
                let type = "info";
                if (line.startsWith("+")) type = "add";
                else if (line.startsWith("-")) type = "del";
                else if (
                  line.startsWith("diff") ||
                  line.startsWith("index") ||
                  line.startsWith("---") ||
                  line.startsWith("+++") ||
                  line.startsWith("@@") ||
                  line.startsWith("new file")
                ) {
                  type = "meta";
                }
                return (
                  <div key={idx} className={`diff-line diff-line--${type}`}>
                    <span className="diff-line__num">{idx + 1}</span>
                    <span className="diff-line__content">{line}</span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

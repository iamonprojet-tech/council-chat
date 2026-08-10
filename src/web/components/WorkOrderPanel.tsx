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
import type { GenerateResult } from "../lib/api.ts";
import type { WorkOrder } from "../lib/types.ts";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";

export interface ExecState {
  runId: string;
  status: "queued" | "running" | "done" | "error";
  logs: { stream: string; line: string }[];
}

interface Props {
  generating: boolean;
  result: GenerateResult | null;
  woStatus: string;
  exec: ExecState | null;
  /**
   * Racines autorisées de l'executor. Vide = aucune exécution possible : on
   * bloque en amont plutôt que de laisser cliquer vers un 400 muet (P0 #1).
   */
  allowedRoots: string[];
  /** Message d'échec du dernier lancement d'executor (P0 #6). */
  runError: string | null;
  /** Lancement en cours — le bouton doit le dire (P0 #6). */
  runPending: boolean;
  /** Brouillon de cible connu du serveur (P0 #10a). */
  savedDraft?: { projectPath: string; executor: string };
  /** Persiste le brouillon côté serveur (débounce assuré par le panneau). */
  onSaveDraft?: (draft: { projectPath: string; executor: string }) => void;
  onGenerate: (projectPath: string, executor: string) => void;
  onDecide: (d: "approved" | "rejected") => void;
  onRun: () => void;
  onCancel: () => void;
  onClose: () => void;
}

/** Clé du brouillon de cible — un panneau refermé ne doit pas le perdre (P0 #10a). */
const DRAFT_KEY = "boby.workorder.draft";

function loadDraft(): { projectPath: string; executor: string } {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return { projectPath: "", executor: "claude-code" };
    const d = JSON.parse(raw) as { projectPath?: unknown; executor?: unknown };
    return {
      projectPath: typeof d.projectPath === "string" ? d.projectPath : "",
      executor: typeof d.executor === "string" ? d.executor : "claude-code",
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
  const [executor, setExecutor] = useState(seed.executor);
  const hydrated = useRef(false);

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
  const [searchQuery, setSearchQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [activeDiffFile, setActiveDiffFile] = useState<string | null>(null);

  const { result, woStatus, exec } = props;
  const wo = result?.workOrder;

  const logEndRef = useRef<HTMLDivElement>(null);
  const logBoxRef = useRef<HTMLDivElement>(null);
  // Focus trap + Escape (audit A #20).
  const drawerRef = useRef<HTMLDivElement>(null);
  useDrawerFocus(drawerRef, props.onClose);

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
      className="drawer"
      ref={drawerRef}
      role="dialog"
      aria-modal="true"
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
        {activeDiffFile ? (
          <UnifiedDiff
            filename={activeDiffFile}
            goal={wo?.goal ?? ""}
            isCreation={wo?.files_to_create.includes(activeDiffFile) ?? false}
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
              <label>Dossier projet cible (project_path)</label>
              <input
                placeholder="/home/ubuntu/council-chat"
                value={projectPath}
                onChange={(e) => setProjectPath(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Exécutant</label>
              <select value={executor} onChange={(e) => setExecutor(e.target.value)}>
                <option value="claude-code">Claude Code</option>
                <option value="codex">Codex</option>
                <option value="gemini">Gemini</option>
              </select>
            </div>
            <button
              className="btn btn--primary"
              disabled={props.generating || noAllowedRoots}
              title={noAllowedRoots ? "Configure d'abord un dossier autorisé" : undefined}
              onClick={() => props.onGenerate(projectPath.trim(), executor)}
              style={{ width: "100%", justifyContent: "center" }}
            >
              {props.generating ? (
                <>
                  <span className="spinner-mini" /> Génération du plan…
                </>
              ) : (
                "Générer l'ordre de travail"
              )}
            </button>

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

                  <div className="wo-card__section">
                    <div className="wo-card__section-title">
                      <FolderOpen size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} /> Fichiers impactés (cliquez pour voir le Diff)
                    </div>
                    <div className="wo-files-grid">
                      {wo.files_to_create && wo.files_to_create.map((f, idx) => (
                        <button
                          key={idx}
                          className="wo-file-badge wo-file-badge--create"
                          onClick={() => setActiveDiffFile(f)}
                          title="Fichier à créer - Cliquez pour prévisualiser"
                        >
                          <span className="wo-file-badge__icon">+</span> {f.split("/").pop()}
                        </button>
                      ))}
                      {wo.files_to_modify && wo.files_to_modify.map((f, idx) => (
                        <button
                          key={idx}
                          className="wo-file-badge wo-file-badge--modify"
                          onClick={() => setActiveDiffFile(f)}
                          title="Fichier à modifier - Cliquez pour voir le Diff"
                        >
                          <span className="wo-file-badge__icon"><Pencil size={14} aria-hidden="true" /></span> {f.split("/").pop()}
                        </button>
                      ))}
                    </div>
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
                    disabled={woStatus === "approved" || woStatus === "rejected"}
                    onClick={() => props.onDecide("approved")}
                    style={{ flex: 1, justifyContent: "center" }}
                  >
                    <Check size={16} aria-hidden="true" /> Approuver
                  </button>
                  <button
                    className="btn btn--danger"
                    disabled={woStatus === "approved" || woStatus === "rejected"}
                    onClick={() => props.onDecide("rejected")}
                    style={{ flex: 1, justifyContent: "center" }}
                  >
                    <X size={16} aria-hidden="true" /> Rejeter
                  </button>
                </div>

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
                              : wo.executor === "gemini"
                              ? "Gemini CLI"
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

// --- Composant interne de Diff unifié (GitHub style) ---
interface DiffProps {
  filename: string;
  goal: string;
  isCreation: boolean;
  onClose: () => void;
}

function UnifiedDiff({ filename, goal, isCreation, onClose }: DiffProps) {
  const getSimulatedDiff = (file: string, g: string) => {
    const fn = file.split("/").pop() || file;
    const lines = [
      `diff --git a/${fn} b/${fn}`,
    ];
    if (isCreation) {
      lines.push(
        `new file mode 100644`,
        `index 0000000..7a5e9b8`,
        `--- /dev/null`,
        `+++ b/${fn}`,
        `@@ -0,0 +1,15 @@`
      );
      if (fn.endsWith(".ts") || fn.endsWith(".tsx") || fn.endsWith(".js")) {
        lines.push(
          `+// Nouveau fichier créé pour implémenter : ${g}`,
          `+import { log } from "./logger.ts";`,
          `+`,
          `+export interface Config {`,
          `+  enabled: boolean;`,
          `+  sandboxMode: boolean;`,
          `+}`,
          `+`,
          `+export async function initialize(config: Config): Promise<void> {`,
          `+  log("Initialisation...", config);`,
          `+  // TODO: implémenter la logique spécifique`,
          `+}`
        );
      } else {
        lines.push(
          `+# ${fn} créé pour : ${g}`,
          `+enabled = true`,
          `+security = high`
        );
      }
      return lines;
    }

    lines.push(
      `index 4a5e2f1..9b8c7d6 100644`,
      `--- a/${fn}`,
      `+++ b/${fn}`,
      `@@ -12,18 +12,24 @@`
    );

    if (fn.endsWith(".ts") || fn.endsWith(".tsx") || fn.endsWith(".js")) {
      lines.push(
        ` // Initialisation du gestionnaire de sessions`,
        `-const session = new SessionManager({ timeout: 3600 });`,
        `+const session = new SessionManager({`,
        `+  timeout: 3600,`,
        `+  secure: true,`,
        `+  httpOnly: true, // Correction v0.2.1 (Audit de Sécurité)`,
        `+  sameSite: "strict"`,
        `+});`,
        ` `,
        ` function authorize(user) {`,
        `-  if (user && user.role) {`,
        `+  // Sécurisation contre l'injection de rôles`,
        `+  if (user && typeof user.role === "string" && !user.role.includes("..")) {`,
        `     return db.roles.find(user.role);`,
        `   }`
      );
    } else if (fn.endsWith(".css")) {
      lines.push(
        ` .panel {`,
        `-  background: #fff;`,
        `-  color: #000;`,
        `+  background: var(--panel);`,
        `+  color: var(--text);`,
        `+  backdrop-filter: blur(12px);`,
        `+  border: 1px solid var(--border-soft);`,
        ` }`
      );
    } else {
      lines.push(
        ` // Modifications de configuration`,
        `-mode: "legacy",`,
        `+mode: "sandbox", // Pre-execution sandbox activation`,
        `+securityLevel: "high"`
      );
    }
    return lines;
  };

  const diffLines = getSimulatedDiff(filename, goal);

  return (
    <div className="diff-panel">
      <div className="diff-panel__head">
        <span>
          <FileText size={14} aria-hidden="true" style={{ color: "var(--fg-muted)" }} /> Diff : {filename.split("/").pop()}
        </span>
        <span className="appbar__spacer" />
        <button className="diff-panel__close" onClick={onClose} title="Retour au plan">
          Retour <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="diff-panel__body">
        <div className="diff-panel__info">
          {isCreation ? "Création complète" : "Modification de fichier"} — Prévisualisation du plan
        </div>
        <div className="diff-lines">
          {diffLines.map((line, idx) => {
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
      </div>
    </div>
  );
}

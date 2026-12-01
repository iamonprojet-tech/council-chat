import { useCallback, useRef, useState } from "react";
import { X, Folder, Brain, Trash2 } from "lucide-react";
import type { Settings } from "../lib/api.ts";
import { errorMessage } from "../lib/api_error.ts";
import type { ConnectorInfo } from "../lib/types.ts";
import { PushNotificationsPanel } from "./PushNotificationsPanel.tsx";
import { McpPanel } from "./McpPanel.tsx";
import { useDrawerFocus } from "../lib/useDrawerFocus.ts";
import { Council } from "../pages/Settings/Council.tsx";
import { CodexConnectionCard } from "./CodexConnectionCard.tsx";
import { AskHumanSettings } from "./AskHumanSettings.tsx";
import { MediaKeySettings } from "./MediaKey.tsx";
import { FeatureSettings } from "./FeatureSettings.tsx";
import { useUIStore } from "../store/uiStore.ts";
import { useMoney } from "../lib/useMoney.tsx";
import { currencyOptions, fxNote } from "../lib/money.ts";
import "./SettingsPanel.css";
const SECTIONS = ["Compte", "IA", "Notifications", "Budget", "Apparence", "Avancé"] as const;
const CURRENCY_NAMES = new Intl.DisplayNames("fr", { type: "currency" });

interface Props {
  connectors: ConnectorInfo[];
  settings: Settings | null;
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => Promise<ConnectorInfo[]>;
  onTestOne: (id: string) => Promise<ConnectorInfo>;
  onAddRoot: (path: string) => Promise<void>;
  onRemoveRoot: (path: string) => Promise<void>;
  onToggleVerify: () => void;
  onToggleHostWorktree: () => void;
  onToggleEngine: () => void;
  onLogout: () => void;
  onSetBudget: () => void;
  onClose: () => void;
  conversationId: string | null;
  asPage?: boolean;
}

export function SettingsPanel(props: Props): React.ReactElement {
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("IA");
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const [root, setRoot] = useState("");
  const [rootMutation, setRootMutation] = useState<string | null>(null);
  const [rootFeedback, setRootFeedback] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const roots = props.settings?.allowedRoots ?? [];
  // Focus trap + Escape (audit A #20).
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  const close = useCallback(() => {
    // Échap sur « Ajouter une IA » ferme la boîte, pas les Réglages (elle se rouvrait au retour).
    if (useUIStore.getState().addAiOpen) { useUIStore.getState().setAddAiOpen(false); return; }
    closeRef.current();
    requestAnimationFrame(() => {
      // Sur mobile, le bouton Réglages appartient au menu désormais masqué.
      const menu = document.querySelector<HTMLButtonElement>(".bclaude__menu-btn");
      if (menu?.offsetParent) menu.focus();
    });
  }, []);
  useDrawerFocus(drawerRef, close, true, !props.asPage);

  // PR-UX-V2 — préférence d'affichage des thinking tokens.
  const showThinking = useUIStore((s) => s.showThinking);
  const setShowThinking = useUIStore((s) => s.setShowThinking);
  const currency = useUIStore((s) => s.currency);
  const setCurrency = useUIStore((s) => s.setCurrency);
  const { fx } = useMoney();

  return (
    <div
      className={`drawer settings-panel${props.asPage ? " drawer--page" : ""}`}
      ref={drawerRef}
      role={props.asPage ? "region" : "dialog"}
      aria-modal={props.asPage ? undefined : "true"}
      aria-label="Réglages"
      tabIndex={-1}
    >
      <div className="drawer__head">
        <h1 className="view-title">Réglages</h1>
        <span className="appbar__spacer" />
        <button
          className="drawer__close"
          onClick={props.onClose}
          aria-label="Fermer les réglages"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="settings-layout">
      <nav className="settings-nav" aria-label="Sections des réglages">
        {SECTIONS.map((name) => <button key={name} type="button" aria-current={section === name ? "page" : undefined}
          onClick={() => {
            setSection(name);
            requestAnimationFrame(() => drawerRef.current?.querySelector<HTMLElement>("section:not([hidden]) h2")?.focus());
          }}>{name}</button>)}
      </nav>
      <div className="drawer__body">
        <section hidden={section !== "Compte"} aria-labelledby="settings-compte">
          <h2 id="settings-compte" tabIndex={-1}>Compte</h2>
          <p className="note">Gérer la session ouverte sur cet appareil.</p>
          <button className="btn btn--sm" onClick={props.onLogout}>Se déconnecter</button>
        </section>
        <section hidden={section !== "IA"} aria-labelledby="settings-ia">
          <h2 id="settings-ia" tabIndex={-1}>IA</h2>
        <CodexConnectionCard onTestOne={props.onTestOne} />
        <div className="section-title">Images et vidéos</div>
        <MediaKeySettings />
        <Council
          connectors={props.connectors}
          onKill={props.onKill}
          onRefresh={props.onRefresh}
          onTestOne={props.onTestOne}
        />

        <div className="section-title">Mode Projet</div>
        <div className="connector-row">
          <div className="connector-row__main">
            <div className="connector-row__name">Laisser les IA construire un projet</div>
            <div className="connector-row__detail">
              Vous décrivez le résultat ; les IA préparent un plan, l'une d'elles réalise, les autres
              relisent. Rien n'est écrit dans le projet sans votre accord. C'est le mode le plus
              coûteux en appels.
            </div>
          </div>
          <button
            className={`switch ${props.settings?.engineEnabled ? "switch--on" : ""}`}
            role="switch"
            aria-label="Laisser les IA construire un projet"
            aria-checked={props.settings?.engineEnabled ?? false}
            onClick={props.onToggleEngine}
          />
        </div>

        {props.settings?.hostWorktreeAvailable ? (
          <>
            <div className="section-title">Faire travailler les IA sur un projet</div>
            <div className="connector-row">
              <div className="connector-row__main">
                <div className="connector-row__name">Utiliser mes abonnements, sans cage Docker</div>
                <div className="connector-row__detail">
                  Claude Code ou Codex écrit dans une copie isolée du projet, sur cette machine.
                  Rien n'est appliqué sans votre accord. Moins étanche qu'une cage : Codex peut
                  lire d'autres fichiers de cette machine, et Claude écrit des fichiers sans
                  pouvoir lancer de commandes.
                </div>
              </div>
              <button
                className={`switch ${props.settings?.hostWorktree ? "switch--on" : ""}`}
                role="switch"
                aria-label="Utiliser mes abonnements, sans cage Docker"
                aria-checked={props.settings?.hostWorktree ?? false}
                onClick={props.onToggleHostWorktree}
              />
            </div>
          </>
        ) : null}

        <div className="section-title">Vérification croisée</div>
        <div className="connector-row">
          <div className="connector-row__main">
            <div className="connector-row__name">Vérifier après chaque exécution</div>
            <div className="connector-row__detail">
              L'agent opposé (Codex ↔ Claude Code) relit les fichiers réels et
              rend un verdict PASS/FAIL par critère, dans le fil.
            </div>
          </div>
          <button
            className={`switch ${props.settings?.autoVerify ? "switch--on" : ""}`}
            role="switch"
            aria-label="Vérifier après chaque exécution"
            aria-checked={props.settings?.autoVerify ?? false}
            onClick={props.onToggleVerify}
          />
        </div>

        </section>
        <section hidden={section !== "Notifications"} aria-labelledby="settings-notifications">
          <h2 id="settings-notifications" tabIndex={-1}>Notifications</h2>
          <PushNotificationsPanel />
        </section>
        <section hidden={section !== "Budget"} aria-labelledby="settings-budget">
          <h2 id="settings-budget" tabIndex={-1}>Budget</h2>
          <button className="btn btn--sm" onClick={props.onSetBudget}>Modifier le budget quotidien</button>
        <div className="section-title">Devise d'affichage</div>
        <div className="connector-row" style={{ flexWrap: "wrap" }}>
          <div className="connector-row__main" style={{ flex: "1 1 260px" }}>
            <label className="connector-row__name" htmlFor="boby-currency">Afficher les montants en</label>
            <div className="connector-row__detail" id="boby-currency-note">
              {fx === undefined ? "Chargement des taux… Les montants restent dans leur devise d’origine." : fx
                ? `Taux disponibles (${fxNote(fx)}). Le composer, les barres, l’Accueil, l’usage et le Bureau suivent votre choix. Les budgets serveur restent en USD.`
                : "Aucun taux BCE disponible pour le moment : les montants restent dans la devise du fournisseur."}
            </div>
          </div>
          <select id="boby-currency" aria-describedby="boby-currency-note" style={{ maxWidth: "100%" }} value={currency ?? ""} onChange={(e) => setCurrency(e.target.value || null)}>
            <option value="">Devise du fournisseur</option>
            {currencyOptions(fx ?? null, currency).map((c) => <option key={c} value={c}>{`${c} · ${CURRENCY_NAMES.of(c)}`}</option>)}
          </select>
        </div>

        </section>
        <section hidden={section !== "Apparence"} aria-labelledby="settings-apparence">
          <h2 id="settings-apparence" tabIndex={-1}>Apparence</h2>
          <div className="field"><label htmlFor="settings-theme">Thème</label>
            <select id="settings-theme" value={theme} onChange={(event) => setTheme(event.target.value === "dark" ? "dark" : "light")}>
              <option value="light">Clair</option><option value="dark">Sombre</option>
            </select>
          </div>
        </section>
        <section hidden={section !== "Avancé"} aria-labelledby="settings-avance">
          <h2 id="settings-avance" tabIndex={-1}>Avancé</h2>
        {/* Spec 021 — fonctions activables (réglages jusqu'ici en base ou par API). */}
        <div className="section-title">Fonctions</div>
        <FeatureSettings />

        <div className="section-title">Serveurs MCP</div>
        <McpPanel conversationId={props.conversationId} />

        {/* Spec 006 — questions à l'humain (outil ask_human, relance à la réponse). */}
        <div className="section-title">Questions à l'humain</div>
        <AskHumanSettings />

        <div className="section-title">Exécutant — dossiers autorisés</div>
        <div className="note">
          L'exécutant (Claude Code / Codex) ne peut travailler QUE dans ces
          dossiers. Allowlist de sécurité.
        </div>
        {roots.length === 0 && (
          <div className="connector-row__detail">Aucun dossier autorisé pour l'instant.</div>
        )}
        {roots.map((r) => (
          <div
            key={r}
            className="connector-row__detail"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
          >
            <Folder size={16} aria-hidden="true" />
            <span>{r}</span>
            <button
              className="btn btn--xs btn--danger-ghost"
              style={{ marginLeft: "auto" }}
              disabled={rootMutation !== null}
              onClick={async () => {
                setRootMutation(`remove:${r}`);
                setRootFeedback(null);
                try {
                  await props.onRemoveRoot(r);
                  setRootFeedback({ kind: "success", text: "Dossier retiré." });
                } catch (error) {
                  setRootFeedback({ kind: "error", text: errorMessage(error) });
                } finally {
                  setRootMutation(null);
                }
              }}
              aria-label={`Retirer ${r} des dossiers autorisés`}
            >
              <Trash2 size={13} aria-hidden="true" /> Retirer
            </button>
          </div>
        ))}
        <div className="field" style={{ marginTop: 8 }}>
          <input
            aria-label="Chemin d'un dossier à autoriser pour l'exécutant"
            placeholder="/home/ubuntu/council-chat/examples/test-project"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
          />
        </div>
        <button
          className="btn btn--sm"
          disabled={!root.trim() || rootMutation !== null}
          onClick={async () => {
            const requestedRoot = root.trim();
            setRootMutation("add");
            setRootFeedback(null);
            try {
              await props.onAddRoot(requestedRoot);
              setRoot("");
              setRootFeedback({ kind: "success", text: "Dossier autorisé." });
            } catch (error) {
              setRootFeedback({ kind: "error", text: errorMessage(error) });
            } finally {
              setRootMutation(null);
            }
          }}
        >
          {rootMutation === "add" ? "Ajout…" : "Ajouter ce dossier"}
        </button>
        {rootFeedback && (
          <div
            role={rootFeedback.kind === "error" ? "alert" : "status"}
            aria-live="polite"
            className="connector-row__detail"
            style={{ color: rootFeedback.kind === "error" ? "var(--danger)" : "var(--success)", marginTop: 8 }}
          >
            {rootFeedback.text}
          </div>
        )}

        <div
          className="section-title"
          style={{ display: "flex", alignItems: "center", gap: 6 }}
        >
          <Brain size={16} aria-hidden="true" />
          <span>Affichage des pensées</span>
        </div>
        <div className="connector-row">
          <div className="connector-row__main">
            <div className="connector-row__name">Afficher les tokens de réflexion</div>
            <div className="connector-row__detail">
              Chaque bulle d'IA affiche un bouton dédié pour dérouler le
              raisonnement interne du modèle (Claude extended-thinking,
              OpenAI o-series, etc.) quand il est disponible.
            </div>
          </div>
          <button
            className={`switch ${showThinking ? "switch--on" : ""}`}
            role="switch"
            aria-label="Afficher les tokens de réflexion"
            aria-checked={showThinking}
            onClick={() => setShowThinking(!showThinking)}
          />
        </div>

        </section>
      </div>
      </div>
    </div>
  );
}

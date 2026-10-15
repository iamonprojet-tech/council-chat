import { useEffect, useRef, useState } from "react";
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
import { FeatureSettings } from "./FeatureSettings.tsx";
import { useUIStore } from "../store/uiStore.ts";
import { currencyOptions, fxNote, parseFxReply, type FxRates } from "../lib/money.ts";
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
  onLogout: () => void;
  onClose: () => void;
  conversationId: string | null;
  asPage?: boolean;
}

export function SettingsPanel(props: Props): React.ReactElement {
  const [root, setRoot] = useState("");
  const [rootMutation, setRootMutation] = useState<string | null>(null);
  const [rootFeedback, setRootFeedback] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const roots = props.settings?.allowedRoots ?? [];
  // Focus trap + Escape (audit A #20).
  const drawerRef = useRef<HTMLDivElement>(null);
  useDrawerFocus(drawerRef, props.onClose, !props.asPage);

  // PR-UX-V2 — préférence d'affichage des thinking tokens.
  const showThinking = useUIStore((s) => s.showThinking);
  const setShowThinking = useUIStore((s) => s.setShowThinking);
  const currency = useUIStore((s) => s.currency);
  const setCurrency = useUIStore((s) => s.setCurrency);
  const [fx, setFx] = useState<FxRates | null | undefined>(undefined); // undefined : lecture en cours
  useEffect(() => {
    fetch("/api/fx/rates", { credentials: "same-origin" }).then((r) => r.json()).then((raw: unknown) => setFx(parseFxReply(raw).fx), () => setFx(null));
  }, []);

  return (
    <div
      className={`drawer${props.asPage ? " drawer--page" : ""}`}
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
      <div className="drawer__body">
        <CodexConnectionCard onTestOne={props.onTestOne} />
        <Council
          connectors={props.connectors}
          onKill={props.onKill}
          onRefresh={props.onRefresh}
          onTestOne={props.onTestOne}
        />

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

        <div className="section-title">Session</div>
        <button className="btn btn--sm" onClick={props.onLogout}>
          Se déconnecter
        </button>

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
            title="vérification croisée automatique"
            onClick={props.onToggleVerify}
          />
        </div>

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
            title="afficher les pensées (global)"
            onClick={() => setShowThinking(!showThinking)}
          />
        </div>

        <div className="section-title">Devise d'affichage</div>
        <div className="connector-row" style={{ flexWrap: "wrap" }}>
          <div className="connector-row__main" style={{ flex: "1 1 260px" }}>
            <label className="connector-row__name" htmlFor="boby-currency">Afficher les montants en</label>
            <div className="connector-row__detail" id="boby-currency-note">
              {fx === undefined ? "Lecture des taux BCE…" : fx
                ? `Conversion au ${fxNote(fx)} : les montants convertis sont des estimations ; le montant facturé par le fournisseur reste visible au survol ou dans le détail.`
                : "Aucun taux BCE disponible pour le moment : les montants restent dans la devise du fournisseur."}
            </div>
          </div>
          <select id="boby-currency" aria-describedby="boby-currency-note" style={{ minHeight: 44, maxWidth: "100%" }} value={currency ?? ""} onChange={(e) => setCurrency(e.target.value || null)}>
            <option value="">Devise du fournisseur (sans conversion)</option>
            {currencyOptions(fx ?? null, currency).map((c) => <option key={c} value={c}>{`${c} · ${CURRENCY_NAMES.of(c)}`}</option>)}
          </select>
        </div>

        <PushNotificationsPanel />
      </div>
    </div>
  );
}

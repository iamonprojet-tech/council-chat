import { useState } from "react";
import type { Settings } from "../lib/api.ts";
import type { ConnectorInfo } from "../lib/types.ts";

interface Props {
  connectors: ConnectorInfo[];
  settings: Settings | null;
  onKill: (id: string, killed: boolean) => void;
  onRefresh: () => void;
  onAddRoot: (path: string) => void;
  onToggleVerify: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export function SettingsPanel(props: Props): React.ReactElement {
  const [root, setRoot] = useState("");
  const [copiedUrl, setCopiedUrl] = useState("");
  const roots = props.settings?.allowedRoots ?? [];
  const mobile = props.settings?.mobileAccess;
  const preferredMobileUrl =
    mobile?.urls.find((u) => u.kind === "public") ??
    mobile?.urls.find((u) => u.kind === "tailscale") ??
    mobile?.urls.find((u) => u.kind === "lan") ??
    mobile?.urls[0];

  const copyMobileUrl = (url: string): void => {
    void navigator.clipboard.writeText(url).then(() => {
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(""), 1400);
    });
  };

  return (
    <div className="drawer">
      <div className="drawer__head">
        Paramètres
        <span className="appbar__spacer" />
        <button className="drawer__close" onClick={props.onClose}>
          ×
        </button>
      </div>
      <div className="drawer__body">
        <div className="section-title">Connecteurs IA</div>
        <div className="note">
          Chaque connecteur a un <b>kill switch</b> : désactive-le pour l'exclure
          instantanément du conseil.
        </div>
        {props.connectors.map((c) => (
          <div className="connector-row" key={c.id}>
            <div className="connector-row__main">
              <div className="connector-row__name">
                {c.displayName} <span className="msg__badge">{c.kind}</span>
              </div>
              <div
                className={`connector-row__detail ${
                  c.health
                    ? c.health.ok
                      ? "connector-row__detail--ok"
                      : "connector-row__detail--ko"
                    : ""
                }`}
              >
                {c.health ? c.health.detail : "santé non vérifiée"}
              </div>
            </div>
            <button
              className={`switch ${c.enabled ? "switch--on" : ""}`}
              title={c.enabled ? "activé — cliquer pour couper" : "désactivé (kill switch)"}
              onClick={() => props.onKill(c.id, c.enabled)}
            />
          </div>
        ))}
        <div className="row-actions">
          <button className="btn btn--sm" onClick={props.onRefresh}>
            Rafraîchir les santés
          </button>
        </div>

        <div className="section-title">Executor — dossiers autorisés</div>
        <div className="note">
          L'executor (Claude Code / Codex) ne peut travailler QUE dans ces
          dossiers. Allowlist de sécurité.
        </div>
        {roots.length === 0 && (
          <div className="connector-row__detail">Aucun dossier autorisé pour l'instant.</div>
        )}
        {roots.map((r) => (
          <div key={r} className="connector-row__detail">
            📁 {r}
          </div>
        ))}
        <div className="field" style={{ marginTop: 8 }}>
          <input
            placeholder="/Users/sami/council-chat/examples/test-project"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
          />
        </div>
        <button
          className="btn btn--sm"
          disabled={!root.trim()}
          onClick={() => {
            props.onAddRoot(root.trim());
            setRoot("");
          }}
        >
          Ajouter ce dossier
        </button>

        <div className="section-title">Accès mobile</div>
        <div className={`note ${mobile && !mobile.remoteEnabled ? "note--warn" : ""}`}>
          {mobile?.remoteEnabled
            ? "Ouvre ce lien depuis le téléphone connecté au même réseau ou à Tailscale."
            : "Le backend écoute encore en local seulement. Pour utiliser le lien depuis mobile, mets COUNCIL_HOST=0.0.0.0 dans .env puis relance boby."}
        </div>
        {preferredMobileUrl ? (
          <div className="mobile-link">
            <div className="mobile-link__label">{preferredMobileUrl.label}</div>
            <a
              className="mobile-link__url"
              href={preferredMobileUrl.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {preferredMobileUrl.url}
            </a>
            <button
              className="btn btn--sm"
              onClick={() => copyMobileUrl(preferredMobileUrl.url)}
            >
              {copiedUrl === preferredMobileUrl.url ? "Copié" : "Copier"}
            </button>
          </div>
        ) : (
          <div className="connector-row__detail">
            Aucun lien réseau détecté. Vérifie que le Mac a une IP LAN ou Tailscale.
          </div>
        )}
        {mobile && mobile.urls.length > 1 && (
          <details className="mobile-link__details">
            <summary>Autres adresses détectées</summary>
            {mobile.urls
              .filter((u) => u.url !== preferredMobileUrl?.url)
              .map((u) => (
                <div className="mobile-link mobile-link--compact" key={u.url}>
                  <div className="mobile-link__label">{u.label}</div>
                  <a
                    className="mobile-link__url"
                    href={u.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {u.url}
                  </a>
                  <button className="btn btn--sm" onClick={() => copyMobileUrl(u.url)}>
                    {copiedUrl === u.url ? "Copié" : "Copier"}
                  </button>
                </div>
              ))}
          </details>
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
      </div>
    </div>
  );
}

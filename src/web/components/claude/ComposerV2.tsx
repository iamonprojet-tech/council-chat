import { useModelStore } from "../../store/modelStore.ts";
import { estimateTurnCost, MODEL_PRICE_DATE, MODEL_PRICE_SOURCE } from "../../lib/turn_estimate.ts";
// Interface v2, zone de saisie (maquette design-v2 : .composer, .route, .dock) :
// la zone de texte, « Joindre », « Dicter », le bouton d'aiguillage qui ouvre
// les « Réglages avancés », l'envoi rond. Toute la logique (suggestions, envoi,
// dictée, coût) reste dans Composer.tsx ; ce composant ne fait que la mise en
// page et le panneau des réglages qu'affichaient les cartes et les pastilles.

import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ArrowUp, Check, ChevronDown, Hammer, Mic, MicOff, Paperclip, Square, Users, X } from "lucide-react";
import type { ConnectorInfo, Mode } from "../../lib/types.ts";
import { MODES, MODE_INFO } from "../../lib/modes.ts";
import { isConnectorSelectable, selectableConnectorIds } from "../../lib/connector_selection.ts";
import { routeCost, routeLabel } from "../../lib/discuter_v2.ts";
import { useMoney } from "../../lib/useMoney.tsx";
import { moneyDetail } from "../../lib/money.ts";
import { type TurnEstimateInput } from "../../lib/turn_estimate.ts";
import { AIAvatar } from "../PixelAvatar.tsx";
import { AppDialog } from "../AppDialog.tsx";
import { AiPicker } from "./AiPicker.tsx";
import { ModelChoices } from "./ModelChoices.tsx";
import { recapLabel } from "../../lib/ai_picker.ts";
import { coreCouncilLabel } from "../../lib/council_preset.ts";
import { isDoubleClickStop } from "../../lib/stop_guard.ts";

/** `start` : conversation vide ; `reply` : barre de réponse sous le fil. */
export type ComposerV2Variant = "start" | "reply";

export interface ComposerV2Props {
  /** Conversation d'un assistant personnel : son nom et son IA, à la place du choix des IA. */
  assistantLabel?: string | null;
  /** L'assistant peut construire : bouton « Construire », qui bascule entre discussion et mode Projet. */
  assistantCanBuild?: boolean;
  variant: ComposerV2Variant;
  dragActive: boolean;
  onDrag: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  overlays: ReactNode;
  input: ReactNode;
  feedback: ReactNode;
  dialogs: ReactNode;
  /** Un tour tourne : Arrêter prend la place d'Envoyer. */
  busy: boolean;
  /** Arrêt demandé, pas encore confirmé par le serveur. */
  stopping: boolean;
  onStop: () => void;
  sendDisabled: boolean;
  /** v3 : une nouvelle demande part (création de la discussion) ; Envoyer montre l'attente. */
  sending?: boolean;
  /** v3 : indice discret à droite quand la zone est vide (« / pour les commandes »). */
  hint?: string | null;
  onSend: () => void;
  /** `null` : navigateur sans dictée, le bouton n'existe pas. */
  dictation: { listening: boolean; onToggle: () => void } | null;
  /** Bouton « Document » (fichier de l'ordinateur) ; `null` sans discussion ouverte. */
  attachFile?: ReactNode;
  chooseFile: () => void;
  /** `null` : pas de discussion où poser un contexte. */
  onAttach: ((path: string) => Promise<string | null>) | null;
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  allOn: boolean;
  estimate: TurnEstimateInput;
  modeFields: ReactNode;
  onSwitchMode: (m: Mode) => void;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectCoreCouncil: () => void;
  /** v3 : récapitulatif « mode · IA · coût » qui ouvre le sélecteur d'IA (⌘⇧M) ; une équipe enregistrée s'applique d'un clic. */
  onSetTeam?: (ids: string[]) => void;
}

/** Surcouches qui se ferment sur Échap : il les ferme avant d'arrêter quoi que ce soit. */
const OVERLAYS = '[role="dialog"], [role="menu"], .composer__suggestions, .v2-adv';

export function ComposerV2(p: ComposerV2Props): React.ReactElement {
  const expert = useModelStore((st) => st.expert);
  const [open, setOpen] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachPath, setAttachPath] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const start = p.variant === "start";
  // Le panneau s'ouvre sous la zone (conversation vide) ou au-dessus (barre de
  // réponse), et de l'autre côté si la place y manque ; il tient dans la place
  // réelle qui reste, sans passer sous le terminal ni sous la barre d'outils.
  const [place, setPlace] = useState({ up: !start, room: 520 });
  useLayoutEffect(() => {
    if (!open) return;
    // Recalculé aussi quand la fenêtre change (rotation d'un téléphone).
    const measure = (): void => {
      const r = root.current!.getBoundingClientRect();
      // Un terminal masqué (mode Simple de la v3) n'occupe aucune place.
      const term = document.querySelector(".cc-terminal");
      const below = (term && term.getClientRects().length > 0 ? term.getBoundingClientRect().top : window.innerHeight) - r.bottom - 16;
      const above = r.top - 68;
      const up = start ? below < 200 && above > below : !(above < 200 && below > above);
      setPlace({ up, room: Math.min(520, Math.max(0, Math.floor(up ? above : below))) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, start]);
  // Un clic hors de la zone de saisie ou Échap referme les réglages.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!root.current!.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Échap arrête la réponse, mais seulement quand aucune surcouche n'est
  // ouverte : sinon il la ferme d'abord. Écouté en capture, avant que la
  // surcouche ne se retire sur le même appui ; une saisie annulée (renommer)
  // ne coupe rien.
  const stopRef = useRef(p.onStop);
  stopRef.current = p.onStop;
  useEffect(() => {
    if (!p.busy || p.stopping) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      if (document.querySelector(OVERLAYS)) return;
      if ((e.target as Element).closest("input, select, [contenteditable]")) return;
      stopRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.busy, p.stopping]);
  // Arrêter prend la place d'Envoyer : le second clic d'un double clic y tombait et annulait la demande
  // qui venait de partir. Il ne l'arrête donc pas ; un clic volontaire, plus tard, arrête comme avant.
  const sentAt = useRef(0);
  const stopClick = (e: React.MouseEvent): void => { if (!isDoubleClickStop(sentAt.current, Date.now(), e.detail)) p.onStop(); };
  // Arrêter disparaît à la fin du tour : s'il avait le focus, il revient à la zone de saisie.
  const stopFocused = useRef(false);
  useEffect(() => {
    if (p.busy || !stopFocused.current) return;
    stopFocused.current = false;
    root.current!.querySelector("textarea")!.focus();
  }, [p.busy]);

  const money = useMoney();
  const estimate = estimateTurnCost(p.estimate);
  const shownCost = p.selected.length && estimate.usd !== null ? money.show(estimate.usd, "USD", 4) : null;
  const cost = routeCost(p.estimate, shownCost?.estimate ? () => shownCost.text : undefined);
  const selectable = selectableConnectorIds(p.connectors);
  const chosen = p.selected.filter((id) => selectable.includes(id)).length;
  const team = p.connectors.filter((c) => p.selected.includes(c.id));
  const toggle = { "aria-expanded": open, "aria-controls": panelId, onClick: () => setOpen((v) => !v) };
  const dictation = p.dictation;
  const [picking, setPicking] = useState(false);
  // Une tâche autonome est toujours conduite par Claude : on le dit avant l'envoi, avec ce qu'il faut faire s'il n'est pas coché.
  const claude = p.connectors.find((c) => c.id === "claude");
  const recapTeam = p.mode === "agentique"
    ? [team.some((c) => c.id === "claude") ? "Claude" : claude && !claude.enabled ? "Claude (désactivée)" : "Claude (à cocher)"]
    : team.map((c) => c.displayName);
  const recap = recapLabel(p.mode, recapTeam, cost);
  // ⌘⇧M : choisir les IA de la prochaine réponse, d'où que l'on soit dans l'écran.
  const v3 = p.onSetTeam !== undefined;
  useEffect(() => {
    if (!v3) return;
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        // Pas derrière un dialogue (confirmation de coût) : l'équipe confirmée ne change pas en dessous.
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        e.preventDefault();
        setPicking((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [v3]);

  return (
    <>
      <div
        ref={root}
        className={`v2-composer v2-composer--${p.variant}${p.dragActive ? " composer--drag-active" : ""}`}
        onDragEnter={p.onDrag}
        onDragOver={p.onDrag}
        onDragLeave={p.onDrag}
        onDrop={p.onDrop}
      >
        {p.overlays}
        {p.input}
        <div className="v2-composer__bar">
          {p.onAttach && (
            <button type="button" className="v2-quiet" aria-label="Joindre un dossier ou un fichier" onClick={() => { setAttachError(null); setAttachPath(""); }}>
              <Paperclip aria-hidden="true" /><span>Dossier</span>
            </button>
          )}
          {p.attachFile}
          {dictation && (
            <button
              type="button"
              className="v2-quiet"
              aria-label={dictation.listening ? "Arrêter la dictée" : "Dicter"}
              aria-pressed={dictation.listening}
              onClick={dictation.onToggle}
            >
              {dictation.listening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
              <span>{dictation.listening ? "Écoute…" : "Dicter"}</span>
            </button>
          )}
          {p.hint && <span className="v3-hint" aria-hidden="true">{p.hint}</span>}
          {p.assistantLabel ? (
            <>
              {p.assistantCanBuild && (
                <button
                  type="button"
                  className="v2-quiet"
                  aria-pressed={p.mode === "projet"}
                  aria-label={p.mode === "projet" ? "Revenir à la discussion" : "Lui faire construire des fichiers"}
                  onClick={() => p.onSwitchMode(p.mode === "projet" ? "direct" : "projet")}
                >
                  <Hammer aria-hidden="true" />
                  <span>{p.mode === "projet" ? "Construction : activée" : "Construire"}</span>
                </button>
              )}
              <span className="v3-hint">{p.assistantLabel}</span>
            </>
          ) : p.onSetTeam ? (
            <AiPicker
              open={picking}
              onOpenChange={setPicking}
              connectors={p.connectors}
              selected={p.selected}
              onToggle={p.onToggle}
              onSetTeam={p.onSetTeam}
              showModels={p.mode !== "agentique"}
              onSettings={() => { setPicking(false); setOpen(true); }}
            >
              <button type="button" className="v2-route" aria-label={expert ? recap : "Boby s'en occupe, options"} aria-haspopup="dialog" aria-expanded={picking} aria-keyshortcuts="Meta+Shift+M">
                {expert ? (
                  <>
                    {/* Le mode et l'équipe peuvent se couper ; le coût, jamais. */}
                    <span aria-hidden="true" className="v3-recap__who">{recapLabel(p.mode, recapTeam, null)}</span>
                    {cost && <span aria-hidden="true" className="v3-recap__cost">{` · ${cost}`}</span>}
                  </>
                ) : <span aria-hidden="true" className="v3-recap__who">Boby s'en occupe · Options</span>}
                <ChevronDown aria-hidden="true" />
              </button>
            </AiPicker>
          ) : start ? (
            <button type="button" className="v2-route" {...toggle}>
              <span>{routeLabel(p.mode, p.selected.length)}{cost && `, ${cost}`}</span>
              <ChevronDown aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className="v2-aipick" aria-label={`Réglages avancés, ${p.selected.length} IA`} {...toggle}>
              <span className="v2-avs" aria-hidden="true">
                {team.slice(0, 3).map((c) => <span key={c.id} className="v2-avatar v2-avatar--16"><AIAvatar id={c.id} /></span>)}
              </span>
              <span aria-hidden="true">{p.selected.length} IA</span>
              <ChevronDown aria-hidden="true" />
            </button>
          )}
          {p.busy ? (
            <button
              type="button"
              className="v2-send v2-send--stop"
              aria-label={p.stopping ? "Arrêt en cours…" : "Arrêter"}
              disabled={p.stopping}
              onClick={stopClick}
              onFocus={() => { stopFocused.current = true; }}
              // Désactivé pendant l'arrêt, il peut perdre le focus : on s'en souvient quand même.
              onBlur={(e) => { if (!e.currentTarget.disabled) stopFocused.current = false; }}
            >
              {p.stopping ? <span className="v2-live v2-live--on-accent" aria-hidden="true" /> : <Square aria-hidden="true" />}
            </button>
          ) : (
            <button type="button" className="v2-send" aria-label={p.sending ? "Envoi en cours…" : "Envoyer"} aria-busy={p.sending || undefined} disabled={p.sendDisabled} onClick={() => { sentAt.current = Date.now(); p.onSend(); }}>
              {p.sending ? <span className="v2-live v2-live--on-accent" aria-hidden="true" /> : <ArrowUp aria-hidden="true" />}
            </button>
          )}
        </div>
        {open && (
          <section id={panelId} className={`v2-adv ${place.up ? "v2-adv--up" : "v2-adv--down"}`} aria-label="Réglages avancés" style={{ maxHeight: place.room }}>
            <div className="v2-adv__head">
              <h2 className="v2-h2">Réglages avancés</h2>
              {cost && <span className="v2-muted">Prochain envoi : {cost}</span>}
              <button type="button" className="v2-ibtn" aria-label="Fermer les réglages avancés" onClick={() => setOpen(false)}>
                <X aria-hidden="true" />
              </button>
            </div>
            <p className="v2-adv__label">Mode de session</p>
            <div className="v2-adv__modes" role="group" aria-label="Mode de session">
              {MODES.map((m) => (
                <button key={m} type="button" className="v2-adv__mode" aria-pressed={p.mode === m} onClick={() => p.onSwitchMode(m)}>
                  <b>{MODE_INFO[m].label}</b>
                  <span>{MODE_INFO[m].desc}</span>
                </button>
              ))}
            </div>
            <p className="v2-adv__label">
              IA participantes <span className="v2-muted">{chosen} sélectionnée{chosen > 1 ? "s" : ""} sur {selectable.length} disponible{selectable.length > 1 ? "s" : ""}</span>
            </p>
            <div className="v2-adv__quick">
              {coreCouncilLabel(p.connectors) && (
                <button type="button" className="v2-btn" onClick={p.onSelectCoreCouncil} title="Sélectionner cette équipe puis ouvrir le mode Discussion">
                  <Users aria-hidden="true" /> {coreCouncilLabel(p.connectors)}
                </button>
              )}
              <button type="button" className="v2-btn" aria-pressed={p.allOn} onClick={p.onSelectAll}>@Tous</button>
            </div>
            <div className="v2-adv__ais" role="group" aria-label="IA participantes">
              {p.connectors.map((c) => {
                const on = p.selected.includes(c.id);
                const detail = (c.health && c.health.detail) || "santé non vérifiée";
                return (
                  <button
                    key={c.id}
                    type="button"
                    className="v2-adv__ai"
                    aria-pressed={on}
                    disabled={!isConnectorSelectable(c)}
                    title={detail}
                    onClick={() => p.onToggle(c.id)}
                  >
                    <span className="v2-avatar v2-avatar--20"><AIAvatar id={c.id} /></span>
                    <b>@{c.displayName}</b>
                    <span>{detail}</span>
                    {on && <Check aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            {/* La tâche autonome utilise son propre moteur : le choix de modèle n'y serait pas appliqué. */}
            {p.mode !== "agentique" && <ModelChoices connectors={p.connectors} selected={p.selected} full />}
            <div className="v2-adv__fields">{p.modeFields}</div>
          </section>
        )}
      </div>
      <div className="v2-composer__feedback">
        {v3 && expert && !p.assistantLabel && cost && <p className="v3-mobile-cost">{cost}</p>}
        {(!v3 || expert) && shownCost && moneyDetail(shownCost) && <p className="v2-muted" data-money="composer">{moneyDetail(shownCost)}</p>}
        {/* Le mode Expert détaille les hypothèses du repère affiché avant l’envoi. */}
        {cost && expert && <details className="v2-muted" style={{ padding: "0 12px 8px", fontSize: ".75rem" }}>
          <summary>Base du coût : {cost}</summary>
          <p>{estimate.subscription ? "Abonnement/quota ou API : " : ""}Montant facturé inconnu. Le repère API n’est pas un supplément facturé.</p>
          <p>Hypothèse : 4 caractères par jeton, 700 jetons de réponse par appel ; hors outils, cache et raisonnement supplémentaire.</p>
          {estimate.usd === null ? <p>Aucun total fiable pour les modèles ou les appels de ce mode.</p> : <a href={MODEL_PRICE_SOURCE} target="_blank" rel="noreferrer">Tarifs Anthropic vérifiés le {MODEL_PRICE_DATE}</a>}
        </details>}
        {p.selected.length === 0 && <p className="composer__hint">Choisissez au moins une IA dans les réglages avancés, ou lancez une commande.</p>}
        {p.feedback}
      </div>
      <AppDialog
        open={attachPath !== null}
        title="Joindre un dossier ou un fichier"
        description="Choisissez un document sur cet ordinateur, ou saisissez le chemin absolu d’un dossier autorisé sur le serveur."
        confirmLabel="Joindre"
        busy={attaching}
        confirmDisabled={!attachPath?.trim()}
        onCancel={() => { if (!attaching) setAttachPath(null); }}
        onConfirm={async () => {
          if (!p.onAttach || !attachPath || attaching) return;
          setAttaching(true);
          try {
            const error = await p.onAttach(attachPath.trim());
            if (error) setAttachError(error);
            else setAttachPath(null);
          } finally { setAttaching(false); }
        }}
      >
        <button type="button" className="v2-quiet" disabled={attaching} onClick={() => { p.chooseFile(); setAttachPath(null); }}>Choisir un fichier sur cet ordinateur</button>
        {attachError && <p role="alert">{attachError}</p>}
        <input
          type="text"
          disabled={attaching}
          className="v2-input"
          aria-label="Chemin du dossier sur le serveur"
          placeholder="/home/vous/chantier-garnier"
          data-dialog-autofocus
          value={attachPath ?? ""}
          onChange={(e) => { setAttachPath(e.target.value); setAttachError(null); }}
        />
      </AppDialog>
      {p.dialogs}
    </>
  );
}

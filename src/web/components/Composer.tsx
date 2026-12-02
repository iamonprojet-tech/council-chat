import { connectorStatus } from "../lib/connector_status.ts";
import { modelsForEstimate, useModelStore } from "../store/modelStore.ts";
import { useState, useRef, useEffect } from "react";
import { FileUp } from "lucide-react";
import type { ConnectorInfo, Mode } from "../lib/types.ts";
import { useUIStore } from "../store/uiStore.ts";
import {
  describeEngineTarget,
  describeEstimate,
  estimateTurnCost,
  needsCostConfirmation,
} from "../lib/turn_estimate.ts";
import { isDictationSupported, startDictation, dictationLang, type DictationSession } from "../lib/dictation.ts";
import {
  Settings2, Search, Eraser, FlaskConical, Coins, Bell,
  Users, Bot, Crown, Brain, FolderOpen, Square, Mic, MicOff, BookOpen, type LucideIcon,
} from "lucide-react";
import { isConnectorSelectable, selectableConnectorIds } from "../lib/connector_selection.ts";
import {
  detectSkillMenu,
  eligibleSkills,
  filterSkillSuggestions,
  insertSkillToken,
  type SkillMenuSkill,
} from "../lib/skills_menu.ts";
import { AppDialog } from "./AppDialog.tsx";
import { acknowledgesPendingSend, pendingSends, SEND_RECEIPTS_CHANGED, type PendingSend } from "../lib/send_receipts.ts";
import { draftStoreKey, loadDraft, saveDraft } from "../lib/draft_store.ts";
import { contextName } from "../lib/context_chip.ts";
import { ComposerV2, type ComposerV2Variant } from "./claude/ComposerV2.tsx";
import { uploadConversationFile } from "../lib/send_with_files.ts";
import { reconcilePendingFiles, uploadRefusal, usePendingFiles } from "../lib/pending_files.ts";
import { coreCouncilLabel } from "../lib/council_preset.ts";
import { isOverMessageLimit, messageLimitNote } from "../lib/message_limit.ts";

export interface ComposerSendBinding {
  conversationId: string;
  expectedProjectId: string | null;
}

interface Props {
  /** Conversation d'un assistant personnel : « Léa · Claude » à la place du choix des IA (le serveur impose la sienne). */
  assistantLabel?: string | null;
  /** L'assistant a la permission de construire : la zone de saisie propose « Construire » (mode Projet). */
  assistantCanBuild?: boolean;
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  /** Sélection STRICTE (jamais désélection) pour la mention « @Tous » du menu @. */
  onSelectAllStrict: () => void;
  /** Preset de salon partagé Claude · Codex · Kimi. */
  onSelectCoreCouncil: () => void;
  /** v3 : appliquer une équipe enregistrée (sélecteur d'IA). */
  onSetTeam?: (ids: string[]) => void;
  onJudge: (id: string) => void;
  /** Une promesse (v3, nouvelle demande) : le texte ne s'efface qu'une fois la discussion créée, et rien ne part en double. */
  onSend: (text: string, binding?: ComposerSendBinding) => void | Promise<boolean>;
  onMaxRounds: (n: number) => void;
  onStop: () => void;
  onSetContext?: (path: string) => Promise<string | null>;
  /** Dossier joint à cette discussion (les IA y travaillent) et sa levée. */
  contextPath?: string | null;
  onClearContext?: () => Promise<void>;
  onCommand?: (cmd: string, args?: string) => void;
  /**
   * Compteur : toute incrémentation redonne le focus à la zone de saisie.
   * Utilisé après la création d'une conversation, sinon la frappe suivante
   * part dans le champ de l'écran précédent (audit UI 2026-08-10, P0 #3).
   */
  focusSignal?: number;
  /** Texte posé une fois dans la zone de saisie (demande saisie sur l'accueil v2), puis rendu par `onDraftUsed`. */
  draft?: string | null;
  onDraftUsed?: () => void;
  /**
   * Longueur de l'historique déjà accumulé. Il repart à CHAQUE appel de
   * modèle : c'est lui qui fait exploser le coût d'un tour, pas le prompt.
   */
  historyChars?: number;
  /** Nom de la cible sélectionnée ; null = création automatique d'un nouveau projet. */
  projectTargetName?: string | null;
  projectTargetId?: string | null;
  conversationId?: string | null;
  /**
   * v3 : brouillon gardé au rechargement, par discussion (`null` : nouvelle
   * demande pas encore envoyée). Absent : rien n'est gardé.
   */
  draftKey?: string | null;
  /** Envoi suspendu (v3 : une nouvelle demande part encore) ; la saisie reste libre. */
  holdSend?: boolean;
  /** Interface v2 : zone de saisie de la maquette, réglages dans « Réglages avancés ». */
  v2?: ComposerV2Variant;
  /** Interface v2 : le mode de session se choisit dans les réglages avancés. */
  onSwitchMode?: (m: Mode) => void;
}

const COMMANDS: Array<{ id: string; name: string; desc: string; icon: LucideIcon }> = [
  { id: "wo", name: "/wo", desc: "Générer un ordre de travail (ex. : /wo corriger le bug)", icon: Settings2 },
  { id: "search", name: "/search", desc: "Chercher sur le web (ex. : /search prix du bitcoin)", icon: Search },
  { id: "clear", name: "/clear", desc: "Démarrer une nouvelle discussion", icon: Eraser },
  { id: "verify", name: "/verify", desc: "Activer ou désactiver la vérification automatique", icon: FlaskConical },
  { id: "cost", name: "/cost", desc: "Estimer le coût de la discussion", icon: Coins },
  { id: "test-push", name: "/test-push", desc: "Tester les notifications", icon: Bell },
];

export function Composer(props: Props): React.ReactElement {
  const { connectors, selected, mode, judgeId, busy, maxRounds } = props;
  const chosenModels = useModelStore(s => s.models);
  const models = modelsForEstimate(chosenModels, connectors, selected);
  const [stopping, setStopping] = useState(false);
  useEffect(() => { if (!busy) setStopping(false); }, [busy]);
  useEffect(() => { setStopping(false); }, [props.conversationId]);
  const shareThinking = useUIStore((s) => s.shareThinking);
  const setShareThinking = useUIStore((s) => s.setShareThinking);
  const [text, setText] = useState("");
  const [menuType, setMenuType] = useState<"mention" | "command" | "skill" | null>(null);
  const [menuSearch, setMenuSearch] = useState("");
  // Spec 009 — menu `$` : skills active/stale invocables, rechargées à chaque ouverture.
  const [skills, setSkills] = useState<SkillMenuSkill[]>([]);
  const loadSkills = (): void => {
    void fetch("/api/skills", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : { skills: [] }))
      .then((body: { skills?: SkillMenuSkill[] }) => setSkills(eligibleSkills(body.skills ?? [])))
      .catch(() => setSkills([]));
  };
  const [menuIndex, setMenuIndex] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [pendingCostSend, setPendingCostSend] = useState<{
    text: string;
    description: string;
    binding?: ComposerSendBinding;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeSuggestionRef = useRef<HTMLDivElement>(null);

  // Spec 004 — dictée : le transcript final rejoint le brouillon, jamais le fil.
  const dictationSupported = isDictationSupported();
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [dictationError, setDictationError] = useState<string | null>(null);
  const dictationRef = useRef<DictationSession | null>(null);
  const stopDictation = (): void => {
    dictationRef.current?.stop();
    dictationRef.current = null;
  };
  const toggleDictation = (): void => {
    if (listening) {
      stopDictation();
      return;
    }
    setDictationError(null);
    const session = startDictation(
      {
        onInterim: setInterim,
        onFinal: (t) => setText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${t}` : t)),
        onEnd: (err) => {
          dictationRef.current = null;
          setListening(false);
          setInterim("");
          if (err) setDictationError(err);
        },
      },
      dictationLang(typeof navigator === "undefined" ? undefined : navigator.language),
    );
    if (!session) return;
    dictationRef.current = session;
    setListening(true);
  };
  useEffect(() => {
    // Arrêt quand l'onglet passe en arrière-plan ou que le composer disparaît.
    const onHide = (): void => {
      if (document.hidden) stopDictation();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      stopDictation();
    };
  }, []);

  // Garde l'entrée surlignée dans le cadre du menu, qui défile désormais.
  useEffect(() => {
    activeSuggestionRef.current?.scrollIntoView({ block: "nearest" });
  }, [menuIndex]);

  const { focusSignal } = props;
  useEffect(() => {
    if (!focusSignal) return;
    // rAF : le composer vient peut-être d'être (re)monté par un changement de
    // vue, le nœud n'est pas encore focusable au moment de l'effet.
    const raf = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [focusSignal]);

  // Brouillon relu à l'ouverture de la discussion, écrit à chaque frappe, effacé à l'envoi.
  // Le texte est écrit sous la clé de la discussion à laquelle il appartient (`textKey`) :
  // changer de discussion relit d'abord son brouillon, sans y recopier l'ancien.
  const keep = props.draftKey !== undefined;
  const storeKey = draftStoreKey(props.draftKey ?? null);
  const textKey = useRef<string | null>(null);
  const recovered = useRef<PendingSend | null>(null);
  const matchPending = (value: string): PendingSend | null => {
    if (!props.conversationId || !value) return null;
    const matches = pendingSends(props.conversationId).filter(item => item.text === value);
    return matches.length === 1 ? matches[0]! : null;
  };
  const textNow = useRef(text);
  textNow.current = text;
  useEffect(() => {
    if (!keep) return;
    textKey.current = storeKey;
    const stored = loadDraft(storeKey);
    recovered.current = matchPending(stored);
    setText(stored);
  }, [keep, storeKey]);
  useEffect(() => {
    if (textKey.current) saveDraft(textKey.current, text);
  }, [text]);

  const { draft, onDraftUsed } = props;
  useEffect(() => {
    if (draft == null || !onDraftUsed) return;
    const item = matchPending(draft);
    if (item && textNow.current && textNow.current !== draft) {
      // Un autre onglet peut avoir modifié le stockage partagé pendant une saisie locale.
      saveDraft(storeKey, textNow.current);
      onDraftUsed();
      return;
    }
    recovered.current = item;
    setText(draft);
    onDraftUsed();
  }, [draft, onDraftUsed]);

  const mentions = [
    { id: "tous", name: "@Tous", desc: "Sélectionner tous les participants", icon: Users, connectorId: null },
    ...connectors.map((c) => ({
      id: c.id,
      name: `@${c.displayName}`,
      desc: connectorStatus(c).label,
      icon: Bot,
      connectorId: c.id,
    })),
  ];

  const filteredSuggestions = menuType === "command"
    ? COMMANDS.filter(cmd => cmd.name.toLowerCase().includes(menuSearch.toLowerCase()))
    : menuType === "mention"
    ? mentions.filter(m => m.name.toLowerCase().includes(`@${menuSearch.toLowerCase()}`))
    : menuType === "skill"
    ? filterSkillSuggestions(skills, menuSearch).map((s) => ({
        id: s.name, name: `$${s.name}`, desc: s.description, icon: BookOpen,
      }))
    : [];

  type Suggestion =
    | { id: string; name: string; desc: string; icon: LucideIcon; connectorId?: never }
    | { id: string; name: string; desc: string; icon: LucideIcon; connectorId: string | null };

  const selectSuggestion = (item: Suggestion) => {
    const cursor = textareaRef.current?.selectionStart ?? 0;
    const textBeforeCursor = text.slice(0, cursor);
    const textAfterCursor = text.slice(cursor);

    if (menuType === "command") {
      if (item.id === "clear" || item.id === "verify" || item.id === "cost" || item.id === "test-push") {
        if (props.onCommand) {
          props.onCommand(item.id);
        }
        setText("");
      } else {
        setText(`${item.name} ` + textAfterCursor);
      }
    } else if (menuType === "skill") {
      setText(insertSkillToken(text, cursor, item.id).text);
    } else if (menuType === "mention") {
      const lastWordIndex = textBeforeCursor.lastIndexOf("@");
      const beforeMention = text.slice(0, lastWordIndex);
      const newText = beforeMention + item.name + " " + textAfterCursor;
      setText(newText);

      if (item.connectorId) {
        if (!selected.includes(item.connectorId)) {
          props.onToggle(item.connectorId);
        }
      } else if (item.id === "tous") {
        // Mention explicite « @Tous » = intention « sélectionner tous », jamais
        // un toggle (sinon, tout étant déjà coché, l'envoi devenait impossible).
        props.onSelectAllStrict();
      }
    }
    setMenuType(null);
    setTimeout(() => textareaRef.current?.focus(), 10);
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    recovered.current = null;
    const val = e.target.value;
    setText(val);

    const cursor = e.target.selectionStart ?? 0;
    const textBeforeCursor = val.slice(0, cursor);

    if (textBeforeCursor.startsWith("/") && !textBeforeCursor.includes("\n") && !textBeforeCursor.slice(1).includes(" ")) {
      setMenuType("command");
      setMenuSearch(textBeforeCursor.slice(1));
      setMenuIndex(0);
    } else {
      const lastWordMatch = textBeforeCursor.match(/@(\w*)$/);
      const skillSearch = detectSkillMenu(textBeforeCursor);
      if (lastWordMatch) {
        setMenuType("mention");
        setMenuSearch(lastWordMatch[1]);
        setMenuIndex(0);
      } else if (skillSearch !== null) {
        // Spec 009 — `$` : menu fermé (aucune suggestion) sans skill éligible.
        if (menuType !== "skill") loadSkills();
        setMenuType("skill");
        setMenuSearch(skillSearch);
        setMenuIndex(0);
      } else {
        setMenuType(null);
      }
    }
  };

  // Envoi qui crée la discussion (promesse) : bloqué jusqu'à la réponse ; en échec, la demande reste
  // dans la zone ; réussi, elle n'est effacée que si vous ne l'avez pas modifiée entre-temps.
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(0); // dépôts de fichiers en cours : pas d'envoi avant leur fin
  const deliver = (t: string, binding?: ComposerSendBinding): void => {
    // Le texte tel qu'il était dans la zone (avant `trim`) : effacé seulement s'il n'a pas changé depuis.
    const raw = textNow.current;
    const sent = props.onSend(t, binding);
    if (!(sent instanceof Promise)) {
      setText("");
      return;
    }
    setCreating(true);
    void sent.then((ok) => { if (ok) setText((cur) => (cur === raw ? "" : cur)); }, () => undefined).finally(() => setCreating(false));
  };
  const send = (): void => {
    if (creating || uploading > 0 || props.holdSend || isOverMessageLimit(text)) return;
    // Spec 004 (finding Codex P2) : pas d'envoi pendant la dictée, sinon la fin
    // de phrase arriverait dans le brouillon suivant. Entrée arrête l'écoute ;
    // Bibi relit le texte complet puis envoie.
    if (listening) {
      stopDictation();
      return;
    }
    const t = text.trim();
    if (!t || busy) return;

    if (t.startsWith("/")) {
      const parts = t.split(" ");
      const cmd = parts[0].slice(1);
      const args = parts.slice(1).join(" ");
      if (props.onCommand) {
        props.onCommand(cmd, args);
      }
      setText("");
      setMenuType(null);
      return;
    }

    if (selected.length === 0) return;

    // Rien n'annonçait ce qu'un envoi allait coûter : en débat ou discussion,
    // un seul Entrée déclenche des dizaines d'appels (audit ticket unique
    // 2026-08-10, P2 #38). On ne demande confirmation qu'au-dessus du seuil,
    // pour ne pas transformer chaque message en dialogue.
    const estimation = estimateTurnCost({
      models, mode,
      participantIds: selected,
      maxRounds,
      promptChars: t.length,
      historyChars: props.historyChars ?? 0,
    });
    if (needsCostConfirmation(estimation) || mode === "projet") {
      const target = mode === "projet" ? `\n\n${describeEngineTarget(props.projectTargetName)}` : "";
      const binding = mode === "projet" && props.conversationId
        ? {
            conversationId: props.conversationId,
            expectedProjectId: props.projectTargetId ?? null,
          }
        : undefined;
      setPendingCostSend({
        text: t,
        description: `${describeEstimate(estimation, mode)}${target}`,
        binding,
      });
      return;
    }

    deliver(t);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuType && filteredSuggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMenuIndex((prev) => (prev + 1) % filteredSuggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMenuIndex((prev) => (prev - 1 + filteredSuggestions.length) % filteredSuggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectSuggestion(filteredSuggestions[menuIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuType(null);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    const textData = e.dataTransfer.getData("text/plain")?.trim();
    if (textData && (textData.startsWith("/") || textData.includes("\\") || textData.includes("/"))) {
      if (props.onSetContext) {
        void props.onSetContext(textData);
      }
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      // Le fichier est déposé dans la discussion (plus de « copier-coller son chemin absolu »).
      void pickFiles(e.dataTransfer.files);
    }
  };

  const selectableIds = selectableConnectorIds(connectors);
  const allOn = selectableIds.length > 0 && selectableIds.every((id) => selected.includes(id));
  const selectedConnectors = connectors.filter((c) => selected.includes(c.id));

  const overlays = (
    <>
      {dragActive && (
        <div className="composer__drag-overlay">
          <div className="composer__drag-message" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <FolderOpen size={16} aria-hidden="true" /> Déposez un dossier ou un fichier ici pour le définir comme contexte
          </div>
        </div>
      )}

      {/* Dropdown autocomplétion flottant */}
      {menuType && filteredSuggestions.length > 0 && (
        <div className="composer__suggestions">
          {filteredSuggestions.map((item, idx) => (
            <div
              key={item.id}
              // La liste défile désormais (max-height) : sans ça, flécher vers
              // une entrée hors cadre déplaçait un surlignage invisible.
              ref={idx === menuIndex ? activeSuggestionRef : null}
              className={`composer__suggestion-item ${idx === menuIndex ? "composer__suggestion-item--active" : ""}`}
              onClick={() => selectSuggestion(item)}
              onMouseEnter={() => setMenuIndex(idx)}
            >
              <span className="composer__suggestion-icon"><item.icon size={15} aria-hidden="true" /></span>
              <div className="composer__suggestion-details">
                <span className="composer__suggestion-name">{item.name}</span>
                {item.desc && <span className="composer__suggestion-desc">{item.desc}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );

  const modeFields = (
    <>
      {mode === "debate" && selectedConnectors.length > 0 && (
        <div className="field" style={{ marginBottom: 8 }}>
          <label>Juge — produit la synthèse du round 3</label>
          <select value={judgeId} onChange={(e) => props.onJudge(e.target.value)}>
            {selectedConnectors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName}
              </option>
            ))}
          </select>
        </div>
      )}

      {mode === "discussion" && (
        <div className="field" style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
          {/* Le libellé affichait déjà la valeur mais n'était lié à AUCUN champ :
              cliquer dessus ne faisait rien et un lecteur d'écran annonçait un
              curseur anonyme. Le `htmlFor` répare le lien (P2 #34). */}
          <label htmlFor="composer-max-rounds">Prises de parole max : {maxRounds}</label>
          <input
            id="composer-max-rounds"
            type="range"
            min={1}
            max={10}
            value={maxRounds}
            onChange={(e) => props.onMaxRounds(Number(e.target.value))}
            disabled={busy}
          />
        </div>
      )}

      {mode === "boss" && (
        <div
          className="field"
          style={{
            marginBottom: 8,
            padding: "10px 12px",
            borderRadius: 8,
            background: "var(--surface, rgba(255,200,80,.07))",
            border: "1px solid var(--border, rgba(255,200,80,.25))",
            fontSize: 12.5,
            lineHeight: 1.45,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Crown size={14} aria-hidden="true" /> Mode Boss
          </div>
          <div style={{ opacity: 0.85 }}>
            <b>Chef</b> : le chef configuré côté serveur (Claude par défaut) s'il est sélectionné et
            disponible, sinon Claude, Codex puis Gemini, sinon le premier participant disponible.
            Les autres deviennent <b>auditeurs</b> (5 par défaut, 8 au plus). Le chef propose, les
            auditeurs critiquent, puis synthèse finale. <b>Bibi seul autorise</b> les workflows.
          </div>
        </div>
      )}

      {(mode === "group" || mode === "debate" || mode === "discussion") && (
        <div className="field" style={{ marginBottom: 8 }}>
          <button
            type="button"
            className={`cc-share-thinking ${shareThinking ? "cc-share-thinking--on" : ""}`}
            onClick={() => setShareThinking(!shareThinking)}
            title={
              mode === "group"
                ? "En groupe, le raisonnement (thinking) de chaque IA est partagé aux suivantes via une balise <agent_thinking>."
                : "En débat/discussion, chaque IA voit le raisonnement (thinking) des IA précédentes via une balise <agent_thinking>."
            }
            disabled={busy}
          >
            <Brain size={14} aria-hidden="true" />
            <span>Partager les pensées entre IAs</span>
            <span style={{ opacity: 0.7, fontSize: 10.5 }}>
              {shareThinking ? "ON" : "OFF"}
            </span>
          </button>
        </div>
      )}
    </>
  );

  const input = (
    <textarea
      ref={textareaRef}
      className="composer__input"
      aria-label="Message au conseil"
      // v3 (brouillon tenu, `draftKey`) : la demande en langue métier ; l'indice « / » est à droite, à part.
      placeholder={props.draftKey !== undefined && props.v2 === "start"
        ? "Décrivez le résultat voulu"
        : props.v2 === "start"
        ? "Décrivez le résultat voulu (/ commandes, @ une IA, $ une skill)"
        : props.v2 === "reply"
          ? "Répondre ou préciser la demande"
          : "Écris au conseil… (Tapez / pour les commandes, @ pour mentionner, $ pour une skill)"}
      value={text}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
    />
  );
  const tooLong = isOverMessageLimit(text);
  const sendDisabled = tooLong || listening || busy || creating || uploading > 0 || props.holdSend === true || !text.trim() || (selected.length === 0 && !text.trim().startsWith("/"));
  const stopButton = busy && (
    <button
      className="btn btn--danger"
      onClick={() => { setStopping(true); props.onStop(); }}
      disabled={stopping}
      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
    >
      <Square size={13} aria-hidden="true" /> {stopping ? "Arrêt en cours…" : "Stop"}
    </button>
  );
  // Fichiers de l'ordinateur : déposés tout de suite dans la discussion, joints au prochain envoi.
  const convId = props.conversationId ?? null;
  const filesOfConv = usePendingFiles((s) => (convId ? s.byConversation[convId] : undefined)) ?? [];
  const localFiles = usePendingFiles((s) => s.local[convId ?? ""]) ?? [];
  const hasImage = [...filesOfConv, ...localFiles].some((f) => /\.(png|jpe?g|gif|webp|heic|bmp)$/i.test(f.name));
  const blindToImages = hasImage ? selectedConnectors.filter((c) => c.reads_attachments !== false && c.reads_images === false).map((c) => c.displayName) : [];
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const pickFiles = async (list: FileList | null): Promise<void> => {
    if (!list) return;
    recovered.current = null;
    setFileNote(null);
    const files = Array.from(list);
    if (!convId) {
      usePendingFiles.getState().setLocal("", [...localFiles, ...files]);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setUploading((n) => n + files.length);
    for (const file of files) {
      const r = await uploadConversationFile(fetch, convId, file);
      if (r.ok) usePendingFiles.getState().add(convId, { id: r.id, name: file.name });
      else setFileNote(`« ${file.name} » : ${uploadRefusal(r.code)}.`);
      setUploading((n) => n - 1);
    }
    if (fileInput.current) fileInput.current.value = "";
  };
  // Un tour refusé ou sans IA compatible laisse les fichiers « en attente » côté serveur : la liste suit.
  useEffect(() => { if (convId) void reconcilePendingFiles(convId); }, [convId]); // fichiers déposés avant un rechargement
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && convId) void reconcilePendingFiles(convId);
    wasBusy.current = busy;
  }, [busy, convId]);
  const attachFile = (
    <>
      <input ref={fileInput} type="file" multiple hidden aria-label="Choisir des fichiers à joindre" onChange={(e) => void pickFiles(e.target.files)} />
      <button type="button" className="v2-quiet" disabled={creating || props.holdSend} aria-label="Joindre un document depuis cet ordinateur" title="Joindre un document depuis cet ordinateur" onClick={() => fileInput.current?.click()}>
        <FileUp aria-hidden="true" />
      </button>
    </>
  );
  const [unconfirmed, setUnconfirmed] = useState<ReturnType<typeof pendingSends>>([]);
  useEffect(() => {
    const refresh = (event?: Event) => {
      const item = recovered.current;
      if (event && convId && item && acknowledgesPendingSend(event, convId, item.requestId)) {
        recovered.current = null;
        setText(current => current === item.text ? "" : current);
      }
      setUnconfirmed(convId ? pendingSends(convId) : []);
    };
    refresh();
    window.addEventListener(SEND_RECEIPTS_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SEND_RECEIPTS_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [convId]);
  const feedback = (
    <>
      {unconfirmed.map(item => <details key={item.requestId} className="composer__hint"><summary>Demande en attente de confirmation du serveur</summary>
        <p>La copie reste ici jusqu’à l’enregistrement du message. Si la connexion a été interrompue, vous pouvez reprendre la demande.</p>
        <pre style={{whiteSpace:"pre-wrap"}}>{item.text}</pre>
        <button type="button" disabled={busy || (text.trim() !== "" && text.trim() !== item.text)} onClick={() => { recovered.current = item; setText(item.text); }}>Reprendre cette demande</button>
      </details>)}
      {tooLong && <div className="composer__hint" role="alert">{messageLimitNote(text)}</div>}
      {props.contextPath && props.onClearContext && (
        <div className="composer__hint" role="status" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <span className="v2-chip" title={props.contextPath} style={{ maxWidth: "100%" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Dossier joint : {contextName(props.contextPath)}. Les IA y travaillent.</span>
            <button type="button" aria-label={`Retirer le dossier ${contextName(props.contextPath)}`} onClick={() => { void props.onClearContext?.(); textareaRef.current?.focus(); }}>×</button>
          </span>
        </div>
      )}
      {localFiles.length > 0 && (
        <div className="composer__hint" aria-label="Fichiers locaux à joindre" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {localFiles.map((f, i) => <span key={i} className="v2-chip">
            {f.name}
            <button type="button" disabled={creating || props.holdSend} aria-label={`Retirer ${f.name}`} onClick={() => { recovered.current = null; usePendingFiles.getState().setLocal(convId ?? "", localFiles.filter((_, n) => n !== i)); }}>×</button>
          </span>)}
        </div>
      )}
      {filesOfConv.length > 0 && (
        <div className="composer__hint" aria-label="Fichiers joints au prochain message" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {filesOfConv.map((f) => (
            <span key={f.id} className="v2-chip">
              {f.name}
              <button type="button" disabled={creating || props.holdSend} aria-label={`Retirer ${f.name}`} onClick={() => {
                recovered.current = null;
                usePendingFiles.getState().remove(convId!, f.id);
                void fetch(`/api/conversations/${encodeURIComponent(convId!)}/files/${encodeURIComponent(f.id)}`, { method: "DELETE", credentials: "same-origin" });
              }}>×</button>
            </span>
          ))}
        </div>
      )}
      {filesOfConv.length + localFiles.length > 0 && selectedConnectors.some((c) => c.reads_attachments === false) && (
        <div className="composer__hint" role="status">
          {selectedConnectors.filter((c) => c.reads_attachments === false).map((c) => c.displayName).join(", ")} {selectedConnectors.filter((c) => c.reads_attachments === false).length > 1 ? "ne lisent pas les fichiers joints et seront retirées" : "ne lit pas les fichiers joints et sera retirée"} de ce message. Pour qu'une IA lise le fichier, choisissez Claude, Codex, Grok ou une IA par clé API.
        </div>
      )}
      {blindToImages.length > 0 && (
        <div className="composer__hint" role="status">
          {blindToImages.join(", ")} {blindToImages.length > 1 ? "ne voient pas les images : seul le nom du fichier leur est transmis" : "ne voit pas les images : seul le nom du fichier lui est transmis"}. Pour qu'une IA voie l'image, choisissez Claude ou Codex.
        </div>
      )}
      {fileNote && <div className="composer__hint" role="alert">{fileNote}</div>}
      {listening && interim && (
        <div className="composer__hint" aria-live="polite" style={{ fontStyle: "italic" }}>
          {interim}
        </div>
      )}
      {dictationError && (
        <div className="composer__hint" role="alert">
          {dictationError}
        </div>
      )}
    </>
  );
  const costDialog = (
    <AppDialog
      open={pendingCostSend !== null}
      title="Confirmer le coût estimé"
      description={pendingCostSend?.description}
      confirmLabel="Envoyer"
      onCancel={() => setPendingCostSend(null)}
      onConfirm={() => {
        const pending = pendingCostSend;
        if (!pending) return;
        deliver(pending.text, pending.binding);
        setPendingCostSend(null);
      }}
    />
  );

  if (props.v2) {
    return (
      <ComposerV2
        assistantLabel={props.assistantLabel}
        assistantCanBuild={props.assistantCanBuild}
        variant={props.v2}
        dragActive={dragActive}
        onDrag={handleDrag}
        onDrop={handleDrop}
        overlays={overlays}
        input={input}
        feedback={feedback}
        dialogs={costDialog}
        busy={busy}
        stopping={stopping}
        onStop={() => { setStopping(true); props.onStop(); }}
        sendDisabled={sendDisabled}
        sending={creating || props.holdSend === true}
        hint={props.draftKey !== undefined && props.v2 === "start" && !text ? "/ pour les commandes" : null}
        onSend={send}
        dictation={dictationSupported ? { listening, onToggle: toggleDictation } : null}
        onAttach={props.onSetContext && props.conversationId ? props.onSetContext : null}
        attachFile={attachFile}
        chooseFile={() => fileInput.current?.click()}
        connectors={connectors}
        selected={selected}
        mode={mode}
        allOn={allOn}
        // Une commande /… ne lance pas de tour : pas de coût de tour à annoncer.
        estimate={{ models, mode, participantIds: text.trim().startsWith("/") ? [] : selected, maxRounds, promptChars: text.trim().length, historyChars: props.historyChars ?? 0 }}
        modeFields={modeFields}
        onSwitchMode={props.onSwitchMode as (m: Mode) => void}
        onToggle={props.onToggle}
        onSelectAll={props.onSelectAll}
        onSelectCoreCouncil={props.onSelectCoreCouncil}
        onSetTeam={props.onSetTeam}
      />
    );
  }

  return (
    <>
    <div
      className={`composer ${dragActive ? "composer--drag-active" : ""}`}
      onDragEnter={handleDrag}
      onDragOver={handleDrag}
      onDragLeave={handleDrag}
      onDrop={handleDrop}
    >
      {overlays}

      <div className="participants">
        {coreCouncilLabel(connectors) && (
          <button
            type="button"
            className="chip chip--team"
            onClick={props.onSelectCoreCouncil}
            title="Sélectionner cette équipe puis ouvrir le mode Discussion"
          >
            <Users size={13} aria-hidden="true" /> {coreCouncilLabel(connectors)}
          </button>
        )}
        <button
          className={`chip chip--all ${allOn ? "chip--on" : ""}`}
          onClick={props.onSelectAll}
        >
          @Tous
        </button>
        {connectors.map((c) => {
          const on = selected.includes(c.id);
          const ko = c.health ? !c.health.ok : false;
          const selectable = isConnectorSelectable(c);
          return (
            <button
              key={c.id}
              className={`chip ${on ? "chip--on" : ""} ${!selectable ? "chip--ko" : ""}`}
              title={c.health?.detail ?? "santé non vérifiée"}
              onClick={() => props.onToggle(c.id)}
              disabled={!selectable}
              aria-pressed={on}
            >
              <span className="chip__dot" aria-hidden="true">{on ? "✓" : ko ? "!" : "·"}</span>@{c.displayName}
            </button>
          );
        })}
      </div>

      {modeFields}

      <div className="composer__row">
        {input}
        {/* Spec 004 — dictée : absent si le navigateur n'a pas l'API Web Speech. */}
        {dictationSupported && (
          <button
            type="button"
            className={listening ? "btn btn--danger" : "btn"}
            aria-label={listening ? "Arrêter la dictée" : "Dicter"}
            aria-pressed={listening}
            title={listening ? "Arrêter la dictée" : "Dicter (le texte rejoint le brouillon)"}
            onClick={toggleDictation}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            {listening ? <MicOff size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />}
            {listening ? "Écoute…" : null}
          </button>
        )}
        <button
          className="btn btn--primary"
          disabled={sendDisabled}
          title={listening ? "Arrête la dictée pour envoyer" : undefined}
          onClick={send}
        >
          {busy ? "…" : "Envoyer"}
        </button>
        {/* Interrompt une discussion en cours : icône + libellé (P3 #47). */}
        {stopButton}
      </div>
      <div className="composer__hint">
        {selected.length} participant(s) · mode {mode}
        {selected.length === 0 && " · sélectionne au moins une IA ou lance une commande"}
      </div>
      {feedback}
    </div>
    {costDialog}
    </>
  );
}

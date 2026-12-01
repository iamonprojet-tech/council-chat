import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Message } from "../lib/types.ts";

import { fileTypeLabel } from "../lib/file_type_label.ts";

interface AttachedFile { id: string; name: string; type: string; message_id: string }
const Files = createContext<{ conversationId: string; files: AttachedFile[] }>({ conversationId: "", files: [] });

/** Une lecture par fil et par changement de message, commune aux deux rendus du chat. */
export function MessageFilesProvider({ messages, children }: { messages: Message[]; children: ReactNode }): React.ReactElement {
  const last = messages[messages.length - 1];
  const conversationId = last?.conversation_id ?? "";
  const refresh = `${messages.length}:${messages.filter((m) => m.status === "done").length}:${last?.status}`;
  const [loaded, setLoaded] = useState({ conversationId: "", files: [] as AttachedFile[] });
  useEffect(() => {
    let current = true;
    if (conversationId) void fetch(`/api/conversations/${encodeURIComponent(conversationId)}/files`, { credentials: "same-origin" })
      .then(async (r) => r.ok ? r.json() : null)
      .then((body: unknown) => {
        if (!current || body === null) return;
        const candidates = body && typeof body === "object" && "files" in body && Array.isArray(body.files) ? body.files : [];
        const files = candidates.filter((f): f is AttachedFile => f !== null && typeof f === "object"
          && [f.id, f.name, f.type, f.message_id].every((v) => typeof v === "string"));
        setLoaded({ conversationId, files });
      }).catch(() => { /* les liens déjà connus du même fil restent visibles */ });
    return () => { current = false; };
  }, [conversationId, refresh]);
  // Même avant l'effet suivant, les métadonnées de l'ancien fil restent invisibles.
  return <Files.Provider value={loaded.conversationId === conversationId ? loaded : { conversationId, files: [] }}>{children}</Files.Provider>;
}

export function MessageFiles({ message }: { message: Message }): React.ReactElement | null {
  const { conversationId, files } = useContext(Files);
  if (conversationId !== message.conversation_id) return null;
  const attached = files.filter((f) => f.message_id === message.id);
  if (attached.length === 0) return null;
  const url = (f: AttachedFile): string => `/api/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(f.id)}`;
  return <>
    {attached.filter((f) => f.type === "text/html").map((f) => <SitePreview key={f.id} name={f.name} src={`${url(f)}/preview`} download={url(f)} storeKey={`boby.apercu.${conversationId}.${f.name}`} />)}
    {attached.filter((f) => f.type.startsWith("image/")).map((f) => (
      <figure key={f.id} className="delivered-media">
        <img src={`${url(f)}/inline`} alt={`Image livrée : ${f.name}`} loading="lazy" />
        <figcaption><span>{f.name}</span><a className="site-preview__btn" href={url(f)} download>Télécharger</a></figcaption>
      </figure>
    ))}
    {attached.filter((f) => f.type.startsWith("video/")).map((f) => (
      <figure key={f.id} className="delivered-media">
        <video src={`${url(f)}/inline`} controls preload="metadata" aria-label={`Vidéo livrée : ${f.name}`} />
        <figcaption><span>{f.name}</span><a className="site-preview__btn" href={url(f)} download>Télécharger</a></figcaption>
      </figure>
    ))}
    <ul aria-label="Documents de ce message" style={{ listStyle: "none", padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
      {attached.map((f) => <li key={f.id}><a className="v2-chip" href={url(f)} download>
        {f.name} · {fileTypeLabel(f.type)}
      </a></li>)}
    </ul>
  </>;
}

/**
 * Page web livrée par une IA, affichée dans le fil. Le cadre n'a ni l'origine de boby ni réseau
 * (pas de `allow-same-origin` ici, et le serveur pose la même règle sur la page) : elle tourne, sans rien pouvoir lire de boby.
 */
/** Données qu'un logiciel livré a rangées dans son `localStorage` de remplacement : gardées ici, 1 Mo au plus. */
function savedData(key: string): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string") ? v as Record<string, string> : {};
  } catch { return {}; }
}

function SitePreview({ name, src, download, storeKey }: { name: string; src: string; download: string; storeKey: string }): React.ReactElement {
  const [big, setBig] = useState(false);
  const [phone, setPhone] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // Lu une fois par montage : la page le reçoit dans `window.name` avant son premier script.
  const [seed] = useState(() => JSON.stringify({ boby: 1, ls: savedData(storeKey) }));
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      // Seul notre cadre est écouté ; son contenu n'est jamais interprété, seulement rangé tel quel.
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { bobyPreview?: unknown; ls?: unknown } | null;
      if (!d || d.bobyPreview !== 1 || !d.ls || typeof d.ls !== "object" || Array.isArray(d.ls)) return;
      if (!Object.values(d.ls).every((x) => typeof x === "string")) return;
      const json = JSON.stringify(d.ls);
      if (json.length > 1_000_000) return;
      try { localStorage.setItem(storeKey, json); } catch { /* stockage plein : l'aperçu continue en mémoire */ }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [storeKey]);
  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") setBig(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [big]);
  const card = (
    <section className={`site-preview${big ? " site-preview--big" : ""}`} aria-label={`Aperçu du site ${name}`}>
      <header className="site-preview__bar">
        <span className="site-preview__dot" aria-hidden="true" /><span className="site-preview__dot" aria-hidden="true" /><span className="site-preview__dot" aria-hidden="true" />
        <strong className="site-preview__title">Votre site, en vrai</strong>
        <span className="site-preview__name">{name}</span>
        <button type="button" className="site-preview__btn" aria-pressed={phone} onClick={() => setPhone(!phone)}>{phone ? "Vue ordinateur" : "Vue téléphone"}</button>
        <button type="button" className="site-preview__btn" onClick={() => setBig(!big)}>{big ? "Réduire" : "Agrandir"}</button>
        <a className="site-preview__btn site-preview__btn--main" href={download} download>Télécharger</a>
      </header>
      <p className="site-preview__note">Vous pouvez vous en servir ici : ce que vous y saisissez est gardé sur cet ordinateur, dans boby.</p>
      <div className="site-preview__stage">
        <iframe ref={frame} name={seed} title={`Aperçu du site ${name}`} src={src} sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer" className={phone ? "site-preview__frame site-preview__frame--phone" : "site-preview__frame"} />
      </div>
    </section>
  );
  // En grand, la carte sort du fil (un ancêtre animé la retiendrait dans sa colonne) et couvre la fenêtre ;
  // elle reste sous `.bclaude`, qui porte les couleurs du thème.
  return big ? <>{createPortal(<div className="site-preview__veil" onClick={(e) => { if (e.target === e.currentTarget) setBig(false); }}>{card}</div>, document.querySelector(".bclaude") ?? document.body)}</> : card;
}

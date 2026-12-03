import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Play } from "lucide-react";
import { confirm } from "../lib/confirm.ts";
import type { Message } from "../lib/types.ts";

import { fileTypeLabel } from "../lib/file_type_label.ts";

interface AttachedFile { id: string; name: string; type: string; message_id: string }
const Files = createContext<{ conversationId: string; files: AttachedFile[]; projectAt?: string }>({ conversationId: "", files: [] });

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
  // Le projet (plusieurs fichiers) s'affiche une seule fois, sous le dernier message qui l'a modifié.
  const projectAt = messages.findLast((m) => (m.meta as { project?: { page?: boolean } } | null | undefined)?.project?.page === true && m.status === "done")?.id;
  return <Files.Provider value={{ ...(loaded.conversationId === conversationId ? loaded : { conversationId, files: [] }), projectAt }}>{children}</Files.Provider>;
}

export function MessageFiles({ message }: { message: Message }): React.ReactElement | null {
  const { conversationId, files, projectAt } = useContext(Files);
  if (conversationId !== message.conversation_id) return null;
  const attached = files.filter((f) => f.message_id === message.id);
  const project = (message.meta as { project?: { files?: number; page?: boolean } } | null | undefined)?.project;
  const showProject = projectAt === message.id && project?.page === true;
  if (attached.length === 0 && !showProject) return null;
  const projectApi = `/api/conversations/${encodeURIComponent(conversationId)}/project`;
  const dataApi = `/api/conversations/${encodeURIComponent(conversationId)}/donnees`;
  const url = (f: AttachedFile): string => `/api/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(f.id)}`;
  return <>
    {showProject && <SitePreview name={`${project?.files ?? ""} fichiers`} title="Votre projet, en vrai" src={`${projectApi}/preview?v=${encodeURIComponent(message.id)}`} download={`${projectApi}/download`} storeKey={`boby.apercu.${conversationId}.projet`} api={projectApi} data={dataApi} />}
    {attached.filter((f) => f.type === "text/html").map((f) => <SitePreview key={f.id} name={f.name} src={`${url(f)}/preview`} download={url(f)} storeKey={`boby.apercu.${conversationId}.${f.name}`} api={url(f)} data={dataApi} />)}
    {attached.filter((f) => f.type.startsWith("image/")).map((f) => (
      <figure key={f.id} className="delivered-media">
        <img src={`${url(f)}/inline`} alt={`Image livrée : ${f.name}`} loading="lazy" />
        <figcaption><span>{f.name}</span><a className="site-preview__btn" href={url(f)} download>Télécharger</a></figcaption>
      </figure>
    ))}
    {attached.filter((f) => f.type.startsWith("video/")).map((f) => (
      <figure key={f.id} className="delivered-media">
        <DeliveredVideo src={`${url(f)}/inline`} label={`Vidéo livrée : ${f.name}`} />
        <figcaption><span>{f.name}</span><a className="site-preview__btn" href={url(f)} download>Télécharger</a></figcaption>
      </figure>
    ))}
    {attached.length > 0 && <ul aria-label="Documents de ce message" style={{ listStyle: "none", padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
      {attached.map((f) => <li key={f.id}><a className="v2-chip" href={url(f)} download>
        {f.name} · {fileTypeLabel(f.type)}
      </a></li>)}
    </ul>}
  </>;
}

/** Vidéo livrée : première image visible d'emblée (#t=0.1), gros bouton Lire tant qu'elle n'a pas démarré. */
function DeliveredVideo({ src, label }: { src: string; label: string }): React.ReactElement {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  return (
    <div className="delivered-media__video">
      <video ref={video} src={`${src}#t=0.1`} controls preload="metadata" aria-label={label} onPlay={() => setStarted(true)} />
      {!started && <button type="button" className="delivered-media__play" aria-label="Lire la vidéo" onClick={() => { void video.current?.play(); }}><Play aria-hidden="true" /></button>}
    </div>
  );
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

export function SitePreview({ name, src, download, storeKey, api, data, title = "Votre site, en vrai" }: { name: string; src: string; download: string; storeKey: string; api: string; data: string; title?: string }): React.ReactElement {
  const [big, setBig] = useState(false);
  const [phone, setPhone] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // Lu une fois par montage : la page le reçoit dans `window.name` avant son premier script.
  const [seed] = useState(() => JSON.stringify({ boby: 1, ls: savedData(storeKey) }));
  // Mise en ligne : adresse publique déjà obtenue pour cette page, envoi en cours, ou refus à dire.
  // « Mes données » : les listes que le logiciel a enregistrées dans boby, à emporter en tableur ou en sauvegarde.
  const [mine, setMine] = useState<{ name: string; count: number }[] | null>(null);
  const showData = (): void => {
    if (mine) return setMine(null);
    void fetch(data, { credentials: "same-origin" }).then((r) => r.json()).then((b: { collections?: { name: string; count: number }[] }) => setMine(b.collections ?? [])).catch(() => setMine([]));
  };
  const [online, setOnline] = useState<{ url: string | null; busy: boolean; note: string | null }>({ url: null, busy: false, note: null });
  useEffect(() => {
    let current = true;
    void fetch(`${api}/publication`, { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null))
      .then((b: { url?: unknown } | null) => { if (current && typeof b?.url === "string") setOnline((o) => ({ ...o, url: b.url as string })); }).catch(() => undefined);
    return () => { current = false; };
  }, [api]);
  const publish = (): void => void confirm({
    title: online.url ? "Mettre à jour le site en ligne ?" : "Mettre ce site en ligne ?",
    description: online.url
      ? `La version affichée ici remplacera celle qui est en ligne à l'adresse ${online.url}.`
      : "Il sera visible par tout le monde, à une adresse publique gratuite sur votre compte GitHub. Vous pourrez le mettre à jour ensuite.",
    confirmLabel: online.url ? "Mettre à jour" : "Mettre en ligne",
    onConfirm: async () => {
      setOnline((o) => ({ ...o, busy: true, note: null }));
      const r = await fetch(`${api}/publish`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: true }) }).catch(() => null);
      const b = (await r?.json().catch(() => null)) as { url?: string; created?: boolean; error?: string } | null;
      if (r?.ok && typeof b?.url === "string") setOnline({ url: b.url, busy: false, note: b.created ? "Envoyé. La première fois, l'adresse met une à deux minutes à répondre." : "Mis à jour. Le changement apparaît en ligne en une minute environ." });
      else setOnline((o) => ({ ...o, busy: false, note: b?.error ?? "La mise en ligne a échoué. Réessayez dans un instant." }));
    },
  });
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      // Seul notre cadre est écouté ; son contenu n'est jamais interprété, seulement rangé tel quel.
      if (!frame.current || e.source !== frame.current.contentWindow || e.origin !== "null") return;
      const d = e.data as { bobyPreview?: unknown; ls?: unknown; bobyData?: unknown; rid?: unknown; op?: unknown; collection?: unknown; id?: unknown; data?: unknown } | null;
      if (d?.bobyData === 1 && typeof d.rid === "number") {
        // Données du logiciel : seule la demande est transmise à boby, avec la session de l'utilisateur ; la page n'a ni jeton ni adresse.
        // Le port appartient au document demandeur, même si le cadre navigue pendant l'appel.
        const [port] = e.ports;
        if (e.ports.length !== 1 || !port) return;
        const reply = (message: object): void => {
          try { port.postMessage({ bobyDataRep: 1, rid: d.rid, ...message }); }
          finally { port.close(); }
        };
        if (typeof d.op !== "string" || !["lister", "ajouter", "modifier", "supprimer"].includes(d.op)) return reply({ ok: false, error: "Action inconnue" });
        void fetch(data, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: d.op, collection: d.collection, id: d.id, data: d.data }) })
          .then((r) => r.json()).then((b: { ok?: boolean; value?: unknown; error?: string }) => {
            reply(b.ok ? { ok: true, value: b.value } : { ok: false, error: b.error ?? "Données indisponibles" });
            // Le panneau « Mes données », s'il est ouvert, suit ce que le logiciel vient d'enregistrer.
            if (b.ok && d.op !== "lister") void fetch(data, { credentials: "same-origin" }).then((x) => x.json()).then((l: { collections?: { name: string; count: number }[] }) => setMine((m) => (m ? l.collections ?? m : m))).catch(() => undefined);
          })
          .catch(() => reply({ ok: false, error: "Données indisponibles" }));
        return;
      }
      if (!d || d.bobyPreview !== 1 || !d.ls || typeof d.ls !== "object" || Array.isArray(d.ls)) return;
      if (!Object.values(d.ls).every((x) => typeof x === "string")) return;
      const json = JSON.stringify(d.ls);
      if (json.length > 1_000_000) return;
      try { localStorage.setItem(storeKey, json); } catch { /* stockage plein : l'aperçu continue en mémoire */ }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [storeKey, data]);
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
        <strong className="site-preview__title">{title}</strong>
        <span className="site-preview__name">{name}</span>
        <button type="button" className="site-preview__btn" aria-pressed={phone} onClick={() => setPhone(!phone)}>{phone ? "Vue ordinateur" : "Vue téléphone"}</button>
        <button type="button" className="site-preview__btn" onClick={() => setBig(!big)}>{big ? "Réduire" : "Agrandir"}</button>
        <button type="button" className="site-preview__btn" aria-expanded={mine !== null} onClick={showData}>Mes données</button>
        <a className="site-preview__btn" href={download} download>Télécharger</a>
        <button type="button" className="site-preview__btn site-preview__btn--main" disabled={online.busy} onClick={publish}>{online.busy ? "Envoi…" : online.url ? "Mettre à jour en ligne" : "Mettre en ligne"}</button>
      </header>
      {(online.url || online.note) && (
        <p className="site-preview__online" role="status">
          {online.url && <>En ligne : <a href={online.url} target="_blank" rel="noreferrer">{online.url}</a> <button type="button" className="site-preview__copy" onClick={() => void navigator.clipboard?.writeText(online.url as string)}>Copier l'adresse</button></>}
          {online.note && <span>{online.note}</span>}
        </p>
      )}
      {mine && (
        <p className="site-preview__online" role="status">
          {mine.length === 0 ? "Ce logiciel n'a encore rien enregistré." : mine.map((c) => <span key={c.name}>
            {c.name} ({c.count}) : <a href={`${data}/${encodeURIComponent(c.name)}/export`} download>tableur</a> · <a href={`${data}/${encodeURIComponent(c.name)}/export?format=json`} download>sauvegarde</a>{" "}
          </span>)}
        </p>
      )}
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

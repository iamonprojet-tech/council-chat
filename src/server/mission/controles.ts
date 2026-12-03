// Contrôles automatiques d'un projet livré : sans IA et sans jamais exécuter le code de la page.
// Constats certains seulement (fichier absent, lien cassé…), jamais de goût : au moindre doute, aucun constat.
import { posix } from "node:path";
import vm from "node:vm";
import type { MissionFinding } from "./types.ts";

export interface ControleOptions {
  /** Libellés de boutons promis par les critères du plan (« Envoyer », « Appeler ») : absents de la page = constat. */
  boutons?: string[];
}

const MAX_FINDINGS = 20;
const IMG = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|bmp)$/i;
const EXTERNAL = /^(?:https?:)?\/\//i;
/** Types de script classiques : modules, JSON et modèles ne sont pas compilés. */
const JS_TYPES = /^(?:|(?:text|application)\/(?:x-)?(?:javascript|ecmascript)|text\/jscript)$/i;
const TAG = /<([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const FIELD_TAGS = ["input", "select", "textarea"];
const NOT_FIELD = ["hidden", "submit", "image", "button", "reset"];

const text = (b: Buffer): string => b.toString("utf8");
const unaccent = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const strip = (s: string): string => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const cut = (s: string): string => (s.length > 80 ? `${s.slice(0, 77)}…` : s);

function attrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

interface Page { path: string; html: string; markup: string; styles: string[]; scripts: Array<{ a: Record<string, string>; body: string; line: number }> }

/** Page lue sans commentaires ; `markup` n'a plus le contenu des scripts, styles et modèles (que des balises à lire). */
function parsePage(path: string, raw: string): Page {
  const html = raw.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ""));
  const scripts: Page["scripts"] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    scripts.push({ a: attrs(m[1]), body: m[2], line: html.slice(0, m.index + m[0].indexOf(">")).split("\n").length - 1 });
  }
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]);
  const markup = html.replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, "<script$1></script>")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "").replace(/<template\b[\s\S]*?<\/template\s*>/gi, "");
  return { path, html, markup, styles, scripts };
}

/** Projet gardé (chemins relatifs avec « / ») → constats certains, au plus 20. */
export function controler(files: ReadonlyMap<string, Buffer>, opts: ControleOptions = {}): MissionFinding[] {
  const found: MissionFinding[] = [];
  const add = (kind: MissionFinding["kind"], file: string | undefined, message: string): void => { found.push(file ? { kind, file, message } : { kind, message }); };

  /** Chemin du projet visé par une référence locale ; null si on ne peut rien affirmer (réseau, ancre, modèle, hors projet). */
  const target = (from: string, ref: string): string | null => {
    const r = ref.trim();
    if (!r || /^(?:[a-z][a-z0-9+.-]*:|[/#?])/i.test(r) || /[{}$<>`]/.test(r)) return null;
    const path = r.split(/[?#]/)[0];
    if (!path || path.endsWith("/")) return null;
    try {
      const p = posix.normalize(posix.join(posix.dirname(from), decodeURIComponent(path)));
      return p === ".." || p.startsWith("../") ? null : p;
    } catch { return null; }
  };
  /** Ressource d'une page ou d'une feuille de style : venue d'Internet ou absente du projet. */
  const use = (from: string, ref: string | undefined, what: string, kind?: MissionFinding["kind"]): void => {
    if (!ref) return;
    if (EXTERNAL.test(ref.trim())) { add("autre", from, `${from} charge ${cut(ref.trim())} depuis Internet : la page ne marchera pas sans connexion.`); return; }
    const t = target(from, ref);
    if (t && !files.has(t)) add(kind ?? (IMG.test(t) ? "image_absente" : "fichier_absent"), from, `${from} utilise ${what} ${t}, qui n'existe pas.`);
  };
  const cssRefs = (css: string, from: string): void => {
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)|@import\s+(['"])(.*?)\3/gi)) use(from, m[2] ?? m[4], "le fichier");
  };

  // Fichiers : page d'accueil et fichiers vides.
  if (files.size > 0 && !files.has("index.html")) add("fichier_absent", "index.html", "Le projet n'a pas de page d'accueil : index.html est absent.");
  const pages: Page[] = [];
  const scriptTexts: string[] = []; // tous les scripts du projet : en ligne et fichiers .js
  for (const [path, buf] of files) {
    if (!/\.(?:html?|css|js)$/i.test(path)) continue;
    const code = text(buf);
    if (!code.trim()) { add("fichier_vide", path, `Le fichier ${path} est vide.`); continue; }
    if (/\.html?$/i.test(path)) pages.push(parsePage(path, code));
    else if (/\.css$/i.test(path)) cssRefs(code, path);
    else scriptTexts.push(code);
  }

  const compiled = new Set<string>();
  const compile = (code: string, file: string, lineOffset: number): void => {
    try { new vm.Script(code, { filename: file, lineOffset }); } catch (e) {
      if (!(e instanceof SyntaxError)) return;
      const line = new RegExp(`${escRe(file)}:(\\d+)`).exec(e.stack ?? "")?.[1];
      add("script_invalide", file, `Un script de ${file} a une erreur${line ? ` à la ligne ${line}` : ""} (${e.message}) : il ne marchera pas.`);
    }
  };

  for (const p of pages) scriptTexts.push(...p.scripts.map((s) => s.body));
  for (const page of pages) {
    const { path, markup } = page;
    let hay: string | null = null; // page + scripts locaux, pour retrouver un nom d'ancre cité par un routeur
    const quoted = (name: string): boolean => {
      hay ??= page.html + page.scripts.map((s) => { const t = s.a.src && target(path, s.a.src); const b = t ? files.get(t) : undefined; return b ? text(b) : ""; }).join("\n");
      return new RegExp(`["'\`]${escRe(name)}["'\`]`, "i").test(hay);
    };
    const noBase = !/<base\b/i.test(markup); // une balise <base> change tous les chemins : on ne juge plus
    let formAttr = false; let roleButton = false;

    for (const m of markup.matchAll(TAG)) {
      const tag = m[1].toLowerCase(); const a = attrs(m[2]);
      if (a.style) cssRefs(a.style, path);
      if ((tag === "button" || tag === "input") && "form" in a) formAttr = true;
      if (a.role === "button") roleButton = true;
      if (tag === "a" && a.href !== undefined && noBase) {
        const label = strip(markup.slice(m.index + m[0].length, m.index + m[0].length + 400).split(/<\/a\s*>/i)[0]) || a["aria-label"] || a.href;
        const nom = `« ${cut(label)} » de ${path}`;
        if (a.href.startsWith("#")) {
          const name = decodeURIComponent(a.href.slice(1).replace(/%(?![0-9a-f]{2})/gi, "%25"));
          if (name && name !== "top" && !/^[!/]/.test(name) && !quoted(name)) add("lien_casse", path, `Le lien ${nom} mène à #${name}, mais rien dans la page ne porte ce nom.`);
        } else if (!EXTERNAL.test(a.href)) {
          const t = /\.[a-z0-9]+$/i.test(a.href.split(/[?#]/)[0]) ? target(path, a.href) : null; // sans extension : adresse « propre » possible
          if (t && !files.has(t)) add("lien_casse", path, `Le lien ${nom} mène à ${t}, qui n'existe pas.`);
        }
      } else if (tag === "img" || tag === "source") {
        if (tag === "img" && noBase) use(path, a.src, "l'image", "image_absente");
        if (a.srcset && !a.srcset.includes("data:") && (noBase || EXTERNAL.test(a.srcset))) for (const c of a.srcset.split(",")) use(path, c.trim().split(/\s+/)[0], "l'image", "image_absente");
      } else if (tag === "link" && a.href && noBase) {
        const rel = (a.rel ?? "").toLowerCase();
        if (/\bstylesheet\b/.test(rel)) use(path, a.href, "la feuille de style", "fichier_absent");
        else if (/\bicon\b/.test(rel)) use(path, a.href, "l'icône", "image_absente");
      } else if (tag === "script" && a.src && noBase) use(path, a.src, "le script", "fichier_absent");
      else if (tag === "iframe" && a.src && EXTERNAL.test(a.src)) use(path, a.src, "le cadre");
    }
    for (const css of page.styles) cssRefs(css, path);

    // Scripts : compilés seulement, jamais lancés.
    for (const s of page.scripts) {
      if (!JS_TYPES.test((s.a.type ?? "").trim())) continue;
      if (s.a.src !== undefined) {
        const t = s.a.src && target(path, s.a.src); const b = t ? files.get(t) : undefined;
        if (t && b && !compiled.has(t)) { compiled.add(t); compile(text(b), t, 0); }
      } else if (s.body.trim()) compile(s.body, path, s.line);
    }

    // Formulaires : au moins deux champs et aucun moyen d'envoi, ni bouton géré par un script.
    const submitByScript = scriptTexts.some((t) => /requestSubmit|\.submit\s*\(/.test(t));
    for (const f of markup.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form\s*>/gi)) {
      const tags = [...f[1].matchAll(TAG)].map((t) => ({ tag: t[1].toLowerCase(), type: (attrs(t[2]).type ?? "").toLowerCase() }));
      const fields = tags.filter((t) => FIELD_TAGS.includes(t.tag) && !NOT_FIELD.includes(t.type)).length;
      const sends = tags.some((t) => (t.tag === "button" && t.type !== "button" && t.type !== "reset") || (t.tag === "input" && (t.type === "submit" || t.type === "image")));
      const scripted = tags.some((t) => (t.tag === "button" || t.tag === "input") && t.type === "button");
      if (fields >= 2 && !sends && !scripted && !formAttr && !roleButton && !submitByScript) add("formulaire_sans_envoi", path, `Un formulaire de ${path} n'a aucun bouton pour l'envoyer.`);
    }

    // Page sans rien à voir : seulement sans script, un script pouvant remplir la page.
    const body = (/<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(markup)?.[1] ?? markup.replace(/<head\b[\s\S]*?<\/head\s*>/i, "")).replace(/<script\b[^>]*><\/script>/gi, "");
    const sansScript = !page.scripts.some((s) => s.a.src || s.body.trim());
    const rien = !/<(?:img|svg|canvas|video|audio|iframe|input|button|select|textarea|object|embed|picture|table)\b/i.test(body) && !strip(body).replace(/&nbsp;|&#160;/gi, "").trim();
    if (sansScript && rien) add("page_vide", path, `La page ${path} est vide : rien ne s'affiche.`);
  }

  // Boutons promis par le plan : cherchés dans le texte des boutons et liens (y compris ceux qu'un script fabrique).
  if (pages.length) {
    const hay = unaccent(pages.map((p) => [...p.html.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map((m) => strip(m[2].replace(/<img\b[^>]*\balt\s*=\s*["']([^"']*)["'][^>]*>/gi, " $1 "))).concat([...p.html.matchAll(/\b(?:value|aria-label)\s*=\s*(["'])(.*?)\1/gi)].map((m) => m[2])).join("\n")).join("\n"));
    const scripts = unaccent(scriptTexts.join("\n")); const fabrique = /button|createElement|innerHTML/i.test(scriptTexts.join("\n"));
    for (const label of opts.boutons ?? []) {
      const n = unaccent(label);
      if (n && !hay.includes(n) && !(fabrique && scripts.includes(n))) add("autre", undefined, `Le bouton « ${label.trim()} » promis n'apparaît nulle part dans les pages du projet.`);
    }
  }

  const seen = new Set<string>();
  return found.filter((f) => { const k = `${f.kind}|${f.file}|${f.message}`; return !seen.has(k) && !!seen.add(k); }).slice(0, MAX_FINDINGS);
}

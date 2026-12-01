// Un projet web de plusieurs fichiers (pages, feuilles de style, scripts, images) rendu en un seul document,
// pour l'aperçu protégé de boby : là, la page n'a ni origine ni réseau, donc aucun fichier voisin ne peut être
// chargé. Feuilles de style, scripts et images locaux sont mis dans la page ; s'il y a plusieurs pages, une
// coquille les garde toutes et affiche celle qu'on demande, les liens entre pages passant par un message.

import { posix } from "node:path";

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp",
  ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg",
};
/** Au-delà, l'aperçu serait trop lourd à transmettre d'un bloc. */
export const MAX_BUNDLE_BYTES = 12 * 1024 * 1024;

export type ProjectFiles = ReadonlyMap<string, Buffer>;

const local = (ref: string): boolean => !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);
const resolve = (from: string, ref: string): string => posix.normalize(posix.join(posix.dirname(from), decodeURIComponent(ref.split(/[?#]/)[0]))).replace(/^\/+/, "");
const dataUri = (path: string, data: Buffer): string | null => {
  const type = TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];
  return type ? `data:${type};base64,${data.toString("base64")}` : null;
};

function inlineCss(css: string, from: string, files: ProjectFiles): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, _q, ref: string) => {
    if (!local(ref)) return all;
    const path = resolve(from, ref); const data = files.get(path);
    const uri = data && dataUri(path, data);
    return uri ? `url("${uri}")` : all;
  });
}

/** Une page avec ses feuilles de style, scripts et images locaux mis dedans. */
export function inlinePage(page: string, files: ProjectFiles): string {
  let html = (files.get(page) ?? Buffer.alloc(0)).toString("utf8");
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const href = /\bhref\s*=\s*(['"])(.*?)\1/i.exec(tag)?.[2];
    if (!href || !local(href)) return tag;
    const path = resolve(page, href);
    if (!/\brel\s*=\s*(['"]?)stylesheet\1/i.test(tag)) {
      // Icône du site et autres liens vers un fichier local : mis dans la page aussi, sinon l'aperçu les bloque.
      const data = files.get(path); const uri = data && dataUri(path, data);
      return uri ? tag.replace(href, uri) : tag;
    }
    const css = files.get(path);
    return css ? `<style>${inlineCss(css.toString("utf8"), path, files).replace(/<\/style/gi, "<\\/style")}</style>` : tag;
  });
  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (tag, attrs: string) => {
    const src = /\bsrc\s*=\s*(['"])(.*?)\1/i.exec(attrs)?.[2];
    if (!src || !local(src)) return tag;
    const js = files.get(resolve(page, src));
    if (!js) return tag;
    const kept = attrs.replace(/\bsrc\s*=\s*(['"]).*?\1/i, "").replace(/\b(?:defer|async)\b/gi, "").trim();
    return `<script${kept ? " " + kept : ""}>${js.toString("utf8").replace(/<\/script/gi, "<\\/script")}</script>`;
  });
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (tag, css: string) => tag.replace(css, inlineCss(css, page, files)));
  html = html.replace(/\b(src|poster)\s*=\s*(['"])(.*?)\2/gi, (all, attr: string, q: string, ref: string) => {
    if (!local(ref)) return all;
    const path = resolve(page, ref); const data = files.get(path);
    const uri = data && dataUri(path, data);
    return uri ? `${attr}=${q}${uri}${q}` : all;
  });
  return html;
}

/** Posé dans chaque page d'un projet à plusieurs pages : un lien vers une autre page demande à la coquille de l'afficher. */
const LINKS = `<script>document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href");if(!h||/^(?:[a-z][a-z0-9+.-]*:|\\/\\/|#)/i.test(h))return;e.preventDefault();parent.postMessage({bobyGo:h},"*")},true)</script>`;

const put = (html: string, extra: string): string => {
  const at = /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  const i = at ? at.index + at[0].length : 0;
  return html.slice(0, i) + extra + html.slice(i);
};

/**
 * Le projet en un document. `head` est posé en tête de chaque page (le `localStorage` de remplacement de l'aperçu).
 * Une seule page : la page elle-même. Plusieurs : une coquille qui les affiche tour à tour dans un cadre.
 */
export function bundleProject(files: ProjectFiles, head = ""): string | null {
  const pages = [...files.keys()].filter((p) => /\.html?$/i.test(p)).sort();
  const entry = pages.find((p) => p.toLowerCase() === "index.html") ?? pages.find((p) => /(^|\/)index\.html?$/i.test(p)) ?? pages[0];
  if (!entry) return null;
  if (pages.length === 1) {
    const one = put(inlinePage(entry, files), head);
    return Buffer.byteLength(one) <= MAX_BUNDLE_BYTES ? one : null;
  }
  const built = Object.fromEntries(pages.map((p) => [p, put(inlinePage(p, files), head + LINKS)]));
  const json = JSON.stringify(built).replace(/</g, "\\u003c");
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(built[entry])?.[1] ?? "Projet";
  const shell = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title.replace(/[<>&]/g, "")}</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe id="p" title="Page du site"></iframe><script>(function(){var pages=${json},f=document.getElementById("p"),cur=${JSON.stringify(entry)},seed=window.name;function dir(p){var i=p.lastIndexOf("/");return i<0?"":p.slice(0,i+1)}function norm(p){var o=[];p.split("/").forEach(function(s){if(s==="..")o.pop();else if(s&&s!==".")o.push(s)});return o.join("/")}function show(p,hash){if(!pages[p])return;cur=p;f.name=seed;f.srcdoc=pages[p];if(hash)f.onload=function(){try{f.contentWindow.location.hash=hash}catch(e){}}}window.addEventListener("message",function(e){var d=e.data;if(!d)return;if(e.source===parent){if(d.bobyDataRep===1)f.contentWindow.postMessage(d,"*");return}if(e.source!==f.contentWindow)return;if(d.bobyData===1){parent.postMessage(d,"*");return}if(d.bobyGo){var h=String(d.bobyGo),k=h.indexOf("#"),path=(k<0?h:h.slice(0,k)).split("?")[0];show(norm(dir(cur)+decodeURIComponent(path)),k<0?"":h.slice(k))}else if(d.bobyPreview===1){try{seed=JSON.stringify({boby:1,ls:d.ls})}catch(x){}parent.postMessage(d,"*")}});show(cur)})()</script></body></html>`;
  return Buffer.byteLength(shell) <= MAX_BUNDLE_BYTES ? shell : null;
}

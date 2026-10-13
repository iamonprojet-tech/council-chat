// Spec 025 §7.3, décision Q9 : filtre complémentaire des textes proposés. Contenus cachés, ressources chargées, URL
// dangereuses et secrets reconnus refusés ; liens (domaine réel), mentions et références en alerte. Il ne prétend pas
// empêcher toute exfiltration (un secret sans motif connu passe) : la garantie reste l'aperçu brut intégral.
import { redact } from "../redact.ts";
import type { TextFinding } from "./kinds/types.ts";

const HIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠⁦-⁩﻿]|&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;
const HTML = /<(?:!|\?|\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>]|$))/;
const CONFUSABLE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}！-～\u{1D400}-\u{1D7FF}]/u;
const DOMAIN = /(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;

export function checkText(text: string): TextFinding[] {
  const out = new Map<string, TextFinding>();
  const add = (level: TextFinding["level"], code: string, detail?: string): void => {
    out.set(`${level} ${code} ${detail ?? ""}`, detail === undefined ? { level, code } : { level, code, detail });
  };
  if ([...text].length > 8_000 || Buffer.byteLength(text, "utf8") > 32 * 1024) add("refus", "taille");
  if (redact(text).hits > 0) add("refus", "secret");
  if (HIDDEN.test(text)) add("refus", "cache");
  if (HTML.test(text)) add("refus", "html");
  if (text.includes("![")) add("refus", "image"); // images en ligne ou par référence : le proxy de GitHub les charge
  if (/^\s*\//m.test(text)) add("refus", "commande_bot"); // §7.3, M15 : aucune ligne lue comme commande de bot en v1
  if (/(?:^|[^\w./@-])www\./.test(text) || /[\w.+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/.test(text)) add("refus", "url"); // liens http, mailto

  const link = (target: string, label: string | null): void => {
    if (target.startsWith("#")) return; // ancre dans la page
    if (target.includes("\\")) return add("refus", "url"); // échappement décodé par le rendu : `\@` devient une autre adresse
    let url: URL | null = null;
    try { url = /^https:\/\//i.test(target) ? new URL(target) : null; } catch { /* refus ci-dessous */ }
    if (url === null || url.username !== "" || url.password !== "") return add("refus", "url");
    const host = url.hostname;
    add("alerte", "lien", host);
    if (host.split(".").some((part) => part.startsWith("xn--"))) add("alerte", "confusable");
    for (const shown of (label ?? "").match(DOMAIN) ?? []) {
      const s = shown.toLowerCase();
      if (host !== s && !host.endsWith(`.${s}`)) add("alerte", "lien_trompeur", `${host} (texte : ${s})`);
    }
  };
  const defs = new Map<string, string>();
  for (const m of text.matchAll(/^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]*)/gm)) { defs.set(m[1].toLowerCase(), m[2]); link(m[2], null); }
  for (const m of text.matchAll(/\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?([^\s)>]*)/g)) link(m[2], m[1]); // libellé à crochets imbriqués
  for (const m of text.matchAll(/\[([^\]]+)\]\[([^\]]*)\]/g)) {
    const target = defs.get((m[2] || m[1]).toLowerCase());
    if (target !== undefined) link(target, m[1]);
  }
  for (const m of text.matchAll(/\[([^\]]+)\](?![[(:])/g)) {
    const target = defs.get(m[1].toLowerCase());
    if (target !== undefined) link(target, m[1]);
  }
  for (const m of text.matchAll(/<([a-z][a-z0-9+.-]*:[^\s<>]*)>|\b[a-z][a-z0-9+.-]*:\/\/[^\s<>()\]]*/gi)) link(m[1] ?? m[0], null);
  for (const m of text.matchAll(/(?:^|[^\w`@/.-])@([A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9_.-]+)?)/g)) add("alerte", "mention", `@${m[1]}`);
  for (const m of text.matchAll(/(?:^|[^\w/.-])([A-Za-z0-9-]+\/[A-Za-z0-9._-]+#\d+)/g)) add("alerte", "reference_externe", m[1]);
  if (CONFUSABLE.test(text)) add("alerte", "confusable");
  if ([...text].length > 2_000) add("alerte", "long");
  return [...out.values()];
}

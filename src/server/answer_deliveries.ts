// Une IA sans atelier (Gemini, Grok, IA par clé) ne peut pas écrire de fichier : elle répond avec la page entière
// dans un bloc de code. On en fait une vraie livraison (index.html, image.svg) affichée dans le fil, et le mur de
// code disparaît de la réponse : l'utilisateur voit le résultat, pas 300 lignes à copier.

const FENCE = /```([a-z0-9+-]*)[^\n]*\n([\s\S]*?)\n```/gi;
const MAX = 2 * 1024 * 1024;

export interface ExtractedDelivery { name: string; data: string }

/** Pages et images complètes trouvées dans la réponse, et la réponse sans ces blocs. Rien à extraire : `null`. */
export function extractDeliveries(content: string): { files: ExtractedDelivery[]; content: string } | null {
  const files: ExtractedDelivery[] = [];
  const rest = content.replace(FENCE, (block, lang: string, body: string) => {
    if (body.length > MAX || files.length >= 3) return block;
    const head = body.trimStart().slice(0, 200).toLowerCase();
    const page = /^(?:<!doctype html|<html[\s>])/.test(head) && /<\/html>\s*$/i.test(body);
    const drawing = (lang.toLowerCase() === "svg" || /^(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(head)) && /<\/svg>\s*$/i.test(body);
    if (!page && !drawing) return block;
    const base = page ? "index" : "image";
    const n = files.filter((f) => f.name.startsWith(base)).length;
    const name = `${base}${n ? `-${n + 1}` : ""}.${page ? "html" : "svg"}`;
    files.push({ name, data: body });
    return page ? `_La page est affichée ci-dessous (${name})._` : `_L'image est affichée ci-dessous (${name})._`;
  });
  return files.length ? { files, content: rest } : null;
}

/** La consigne « boby-media » n'est donnée à l'IA que si la demande parle de photo, d'image ou de vidéo. */
export const wantsMedia = (text: string | null): boolean => !!text && /photo|image|vid[ée]o|film|clip|r[ée]aliste/i.test(text);

const MEDIA_FENCE = /```boby-media[^\n]*\n([\s\S]*?)\n```/i;

/** Demande de vraie photo ou vidéo écrite par l'IA (bloc « boby-media » en JSON), et la réponse sans ce bloc. Invalide : `null`, le bloc reste. */
export function extractMediaRequest(content: string): { kind: "image" | "video"; prompt: string; content: string } | null {
  const hit = MEDIA_FENCE.exec(content);
  if (!hit) return null;
  let spec: { type?: unknown; prompt?: unknown };
  try { spec = JSON.parse(hit[1]); } catch { return null; }
  const prompt = typeof spec.prompt === "string" ? spec.prompt.trim() : "";
  if ((spec.type !== "image" && spec.type !== "video") || prompt.length < 3 || prompt.length > 1000) return null;
  return { kind: spec.type, prompt, content: content.replace(MEDIA_FENCE, "").trim() };
}

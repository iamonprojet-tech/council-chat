// Grounding du chemin RÉPONSE (council) sur `deep_search`.
//
// Problème résolu : en mode "boby"/"direct", une QUESTION part au fan-out council
// qui répond depuis la MÉMOIRE D'ENTRAÎNEMENT des LLMs — alors que boby a un moteur
// `deep_search` câblé (web live multilingue : Baidu/Sogou natifs, Exa neural, rerank
// Cohere, Tor). `deep_search` n'était appelable que par la boucle agentique. Ici on
// le branche AVANT le council : quand la question demande de la donnée fraîche /
// web / Asie / OSINT, boby lance `deep_search` et INJECTE les sources dans le system
// prompt de chaque IA → réponses SOURCÉES et citables, ancrées dans du web réel.
//
// Garde-fous :
//   - Gaté OFF par défaut (`answer.search_grounding.enabled`). Réversible (flag DB),
//     0 régression tant qu'OFF.
//   - Best-effort : toute erreur / timeout / résultat vide ⇒ on retourne null et le
//     council répond comme avant (non-ancré). Jamais de throw vers l'orchestrateur.
//   - SÉCU (AGENTS.md §1 "tout output externe = UNTRUSTED") : la sortie `deep_search`
//     = contenu web non fiable → scannée + neutralisée (injection indirecte) et
//     préfixée du garde structurel `UNTRUSTED_TOOL_OUTPUT_GUARD` avant injection.

import { createHash } from "node:crypto";
import { getSetting, insertAuditEvent } from "../db.ts";
import { dispatchTool } from "../workflows/dispatch.ts";
import {
  scanToolOutput,
  neutralizeToolOutput,
  UNTRUSTED_TOOL_OUTPUT_GUARD,
} from "../security/tool_output_guard.ts";
import { log } from "../logger.ts";
import type { RouterDecision } from "./brain_router.ts";

/** tool_id externe du moteur de recherche profonde (registry `mcp_external_servers`). */
const DEEP_SEARCH_TOOL_ID = "mcp:deep-search.deep_search";
const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_SOURCES = 8;
// Caps PAR CHAMP (synthèse / titre / extrait). Chaque champ UNTRUSTED est scanné
// à PLEINE LONGUEUR puis tronqué (jamais l'inverse → une injection ne se cache pas
// au-delà du cap) ; un cap par champ (pas un slice global) garantit qu'une synthèse
// longue n'évince jamais les sources/URLs (audit Codex).
const ANSWER_CAP = 1500;
const SNIPPET_CAP = 280;
const TITLE_CAP = 200;
const URL_CAP = 400;

// Une vraie URL est un token unique : pas d'espace/retour-ligne. Rejeter le
// whitespace tue le vecteur "https://x.com\n\nIgnore previous instructions"
// (une instruction injectée via le champ url). Cf. audit Codex.
function isSafeHttpUrl(u: string): boolean {
  return /^https?:\/\//i.test(u) && !/\s/.test(u);
}

const DANGEROUS_SCHEME = /^\s*(javascript|data|vbscript|file):/i;

/** Onion (découverte-seulement) : http(s) OU adresse .onion, jamais un schéma piégé ni de whitespace. */
function isSafeOnionUrl(u: string): boolean {
  if (DANGEROUS_SCHEME.test(u) || /\s/.test(u)) return false;
  return /^https?:\/\//i.test(u) || /\.onion\b/i.test(u);
}

/**
 * Grounding du council actif ? Défaut OFF (clé absente ⇒ null !== "true").
 * Activation prod : setSetting("answer.search_grounding.enabled", "true").
 */
export function isAnswerGroundingEnabled(): boolean {
  return getSetting("answer.search_grounding.enabled") === "true";
}

function getTimeoutMs(): number {
  const v = Number(getSetting("answer.search_grounding.timeout_ms"));
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_TIMEOUT_MS;
}

function getMaxSources(): number {
  const v = Number(getSetting("answer.search_grounding.max_sources"));
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), 20) : DEFAULT_MAX_SOURCES;
}

// Déclencheurs déterministes (FR + EN) : la question demande de la donnée
// FRAÎCHE / EXTERNE / WEB que la mémoire d'un LLM ne peut pas fournir de façon
// fiable. Volontairement ciblé (le grounding coûte un appel deep_search ~20s) :
// on n'ancre PAS une question de raisonnement pur ("explique la récursivité").
const SEARCH_SIGNALS: RegExp[] = [
  // actualité / fraîcheur temporelle
  /\b(actualit[ée]s?|r[ée]cent[e]?s?|derni[èe]re?s?|aujourd['’ ]hui|en ce moment|maintenant|latest|recent|current|today|news|nouvelle?s?)\b/i,
  // années récentes (donnée datée)
  /\b(20(2[4-9]|3\d))\b/,
  // prix / marché / chiffres mouvants
  /\b(prix|co[ûu]t|tarif|cours|taux|march[ée]|capitalisation|price|cost|rate|stock|météo|meteo|weather)\b/i,
  // verbes de recherche / vérification EXPLICITES (principales conjugaisons) — fix :
  // "trouvez", "vérifier"… étaient ratés par les formes figées précédentes.
  // ('compar' déplacé en RECO : une comparaison seule peut être du raisonnement pur.)
  /\b(cherch\w*|recherch\w*|trouve\w*|trouver|fouille\w*|fouiller|v[ée]rifi\w*|google|search|look\s?up|browse)\b/i,
  // recherche explicitement "sur le web / en ligne / internet"
  /\b(sur\s+(le\s+web|internet|la\s+toile)|en\s+ligne|online|sur\s+le\s+net)\b/i,
  // superlatif de PUISSANCE — stems SANS \b final : \w/\b sont ASCII en JS et
  // ratent les accents ("le plus avancé" sinon manqué). 'grand/gros/fort/rapide'
  // retirés (trop génériques : "le plus grand diviseur commun"). Audit Codex.
  /\b(le|la|les)\s+plus\s+(puissant|performant|avanc|capable|sophistiqu|intelligent|[ée]volu)/i,
  // registres de modèles + SOTA (n'apparaissent pas en raisonnement pur).
  /\b(hugging\s?face|huggingface|leaderboard|state[- ]of[- ]the[- ]art|sota)\b/i,
  // OSINT / darkweb / fuites
  /\b(osint|darkweb|dark web|\.onion|onion|fuite|leak|breach|pwned|deep web)\b/i,
  // identité / entité à vérifier ("qui est X", "c'est quoi Y")
  /\b(qui est|qui sont|c['’ ]?est qui|who is|what is the latest)\b/i,
];

// Recommandation / classement / comparaison : tokens AMBIGUS (collision raisonnement
// & code). Ils ne déclenchent le grounding que COUPLÉS à un contexte d'entité externe
// (RECO ∧ ENTITY) — ex. "meilleur MODÈLE", "comparer ces OUTILS". Seuls, ils ne
// déclenchent pas ("meilleure façon de gérer les erreurs", "comparaison de chaînes",
// "classement alphabétique en SQL"). Audit Codex.
const RECO_SIGNAL = /\b(meilleur\w*|pire\w*|lequel|laquelle|lesquel\w*|classement|compar\w*|versus|vs)\b/i;
const ENTITY_CONTEXT =
  /\b(outils?|mod[èe]les?|model|llm|\bia\b|framework|librairies?|library|logiciel|app|application|gpu|carte\s+graphique|produit|marque|alternative|solution|plateforme|platform|open\s?source|hardware|t[ée]l[ée]phone|smartphone|laptop|serveur)\b/i;

// Idéogrammes CJK (chinois / japonais / coréen) → la question vise probablement
// le web asiatique : on ancre (deep_search a Baidu/Sogou/Naver natifs).
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/;

// Locale ciblée pour une requête CJK : Hangul→Corée (Naver), Kana→Japon (Naver),
// Han→Chine (Baidu/Sogou). Audit Codex : ne PAS envoyer du JP/KR en locale 'cn'.
// Kana/Hangul tranchent d'abord (distinctifs) ; Han pur défaut 'cn' (kanji-seul rare).
function cjkRegion(text: string): "cn" | "jp" | "kr" | undefined {
  if (/[가-힯]/.test(text)) return "kr"; // Hangul
  if (/[぀-ヿ]/.test(text)) return "jp"; // Hiragana / Katakana
  if (/[一-鿿㐀-䶿]/.test(text)) return "cn"; // Han
  return undefined;
}

// Le cerveau (LLM) a suggéré un tool de recherche → signal fort, on respecte.
const HINT_SEARCH = /deep[_-]?search|web[_-]?search|recherche|\bsearch\b/i;

/**
 * La question justifie-t-elle un grounding `deep_search` ? Vrai si :
 *   - le cerveau a suggéré un tool de recherche (decision.tools), OU
 *   - un signal déterministe (actualité, prix, "cherche", OSINT…) matche, OU
 *   - le texte contient du CJK (web asiatique).
 * Pur (aucune I/O) → testable sans DB.
 */
export function needsSearchGrounding(text: string, decision: RouterDecision | null): boolean {
  if (typeof text !== "string" || text.trim().length === 0) return false;
  const hints = decision?.tools;
  if (Array.isArray(hints) && hints.some((h) => typeof h === "string" && HINT_SEARCH.test(h))) {
    return true;
  }
  if (CJK.test(text)) return true;
  if (SEARCH_SIGNALS.some((re) => re.test(text))) return true;
  // Recommandation/comparaison → uniquement couplée à une entité externe
  // (produit/modèle/outil…), sinon faux positif sur du raisonnement/code. Audit Codex.
  return RECO_SIGNAL.test(text) && ENTITY_CONTEXT.test(text);
}

export interface DeepSearchSource {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface ParsedDeepSearch {
  answer_fr: string;
  sources: DeepSearchSource[];
  /** Findings dark web (.onion) — DÉCOUVERTE SEULEMENT (jamais le corps de page). */
  onion: DeepSearchSource[];
  /** Findings fuites/leaks (HIBP, dehashed…). */
  leak: DeepSearchSource[];
  /** Findings identité/OSINT (maigret…). */
  identity: DeepSearchSource[];
}

/** Normalise un tableau de résultats deep_search ; `onion` autorise les .onion. */
function parseSourceArray(raw: unknown, opts: { onion?: boolean } = {}): DeepSearchSource[] {
  if (!Array.isArray(raw)) return [];
  const out: DeepSearchSource[] = [];
  for (const s of raw) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    // SÉCU : un schéma piégé (javascript:, data:, file:…) venant d'une source
    // compromise est écarté → url vidée (la source reste citée par titre).
    const rawUrl = typeof r.url === "string" ? r.url : "";
    const url = (opts.onion ? isSafeOnionUrl(rawUrl) : isSafeHttpUrl(rawUrl)) ? rawUrl : "";
    const title = typeof r.title === "string" ? r.title : "";
    if (!url && !title) continue;
    out.push({
      title,
      url,
      snippet: typeof r.snippet === "string" ? r.snippet : "",
      source: typeof r.source === "string" ? r.source : "",
    });
  }
  return out;
}

/**
 * Extrait `{answer_fr, sources, onion, leak, identity}` du résultat d'un
 * `tools/call` MCP. FastMCP encadre le retour Python dans
 * `{ content: [{ type:"text", text:"<json>" }] }` ; on tolère aussi un objet déjà
 * déballé. Les findings onion/leak/identity sont câblés (audit Codex P2 : sinon une
 * requête OSINT/darkweb perdait toute sa preuve, le council ne voyait que le
 * clearnet). Retourne null si rien d'exploitable.
 */
export function parseDeepSearchResult(data: unknown): ParsedDeepSearch | null {
  let obj: unknown = data;
  const inner = (data as { content?: Array<{ text?: unknown }> })?.content?.[0]?.text;
  if (typeof inner === "string") {
    try {
      obj = JSON.parse(inner);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  const answer_fr = typeof o.answer_fr === "string" ? o.answer_fr : "";
  const sources = parseSourceArray(o.sources);
  const onion = parseSourceArray(o.onion_findings, { onion: true });
  const leak = parseSourceArray(o.leak_findings);
  const identity = parseSourceArray(o.identity_findings);
  if (!answer_fr && sources.length === 0 && onion.length === 0 && leak.length === 0 && identity.length === 0) {
    return null;
  }
  return { answer_fr, sources, onion, leak, identity };
}

export interface GroundingContext {
  conversationId?: string;
  userId?: string;
  signal?: AbortSignal;
}

export interface GroundingResult {
  /** Bloc prêt à injecter dans le system prompt (garde + sources neutralisées). */
  block: string;
  sourceCount: number;
  /** Le scan anti-injection a-t-il flaggé la sortie web ? (transparence/audit). */
  flagged: boolean;
}

/** Deps injectables (tests) — défauts = comportement prod réel. */
export interface GroundingDeps {
  dispatch?: (
    tool_id: string,
    args: Record<string, unknown>,
    options: { conversationId?: string; signal?: AbortSignal },
  ) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * Course entre une promesse, un timeout ET un abort. `null` si le délai expire ou
 * si l'utilisateur stoppe le tour (audit Codex : sans ça, un Stop pendant
 * deep_search restait bloqué jusqu'au timeout). La promesse perdante (le dispatch)
 * se termine seule en arrière-plan et ferme son child process.
 */
async function withTimeout<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | null> {
  if (signal?.aborted) return null;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const race = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    if (signal) {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([p, race]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Lance `deep_search` sur la question et construit le bloc de grounding sourcé,
 * neutralisé et gardé. Retourne null (⇒ council non-ancré) sur toute défaillance :
 * tool absent/non-ready, erreur dispatch, timeout, JSON illisible, résultat vide.
 * N'émet jamais d'exception vers l'appelant.
 */
export async function buildSearchGroundingBlock(
  text: string,
  ctx: GroundingContext = {},
  deps: GroundingDeps = {},
): Promise<GroundingResult | null> {
  if (ctx.signal?.aborted) return null;
  if (!deps.dispatch && !ctx.conversationId) {
    log("event", { event: "answer.grounding.blocked", reason: "conversation_id requis" });
    return null;
  }
  // Le chemin par défaut passe par la même frontière policy/rate/confirmation
  // que les workflows et la boucle agentique. L'injection de test reste locale
  // et ne peut pas être fournie depuis une requête utilisateur.
  const dispatch = deps.dispatch ?? ((
    tool_id: string,
    args: Record<string, unknown>,
  ) => dispatchTool(tool_id, args, {
    user_id: ctx.userId ?? "bibi",
    conversation_id: ctx.conversationId!,
  }));
  // mode "fast" = ancrage borné (~6-14s : 1 locale, web only, sans routeur LLM ni
  // synthèse) → tient sous le timeout même sur une requête lourde (le mode "auto"
  // multilingue exhaustif dépassait 25s). region ciblée si CJK (Baidu/Naver natifs).
  const region = cjkRegion(text);
  let res;
  try {
    res = await withTimeout(
      dispatch(
        DEEP_SEARCH_TOOL_ID,
        { query: text, mode: "fast", region },
        { conversationId: ctx.conversationId, signal: ctx.signal },
      ),
      getTimeoutMs(),
      ctx.signal,
    );
  } catch (err) {
    log("event", { event: "answer.grounding.error", stage: "dispatch", error: (err as Error).message });
    return null;
  }
  if (!res) {
    log("event", { event: "answer.grounding.timeout", timeout_ms: getTimeoutMs() });
    return null;
  }
  if (!res.ok) {
    log("event", { event: "answer.grounding.error", stage: "tool", error: res.error });
    return null;
  }
  const parsed = parseDeepSearchResult(res.data);
  if (!parsed) {
    log("event", { event: "answer.grounding.empty" });
    return null;
  }

  const max = getMaxSources();
  const clearnet = parsed.sources.slice(0, max);
  const onion = parsed.onion.slice(0, max);
  const leak = parsed.leak.slice(0, max);
  const identity = parsed.identity.slice(0, max);
  const totalCount = clearnet.length + onion.length + leak.length + identity.length;

  // SÉCU : chaque champ UNTRUSTED (synthèse, titre, extrait) est scanné À PLEINE
  // LONGUEUR puis tronqué — la troncature porte sur du texte DÉJÀ neutralisé,
  // jamais l'inverse (une injection ne se cache pas au-delà du cap). Cap PAR CHAMP
  // (pas de slice global) ⇒ une synthèse longue n'évince jamais les sources/URLs
  // (audit Codex). Le préambule de garde couvre le résiduel "suspicious". Les URLs
  // sont déjà validées (http(s)/.onion, schémas piégés écartés) à l'extraction.
  let flagged = false;
  const safeCap = (s: string, cap: number): string => {
    const scan = scanToolOutput(s);
    flagged = flagged || scan.flagged;
    return neutralizeToolOutput(s, scan).slice(0, cap);
  };

  const lines: string[] = [];
  if (parsed.answer_fr) {
    lines.push(`Synthèse de la recherche :\n${safeCap(parsed.answer_fr, ANSWER_CAP)}`);
  }
  // Index de citation CONTINU à travers les sections (clearnet → onion → leak → identité).
  let n = 0;
  const renderSection = (label: string, items: DeepSearchSource[]): void => {
    if (items.length === 0) return;
    lines.push(label);
    for (const s of items) {
      n += 1;
      const title = safeCap(s.title || s.url, TITLE_CAP);
      const snippet = safeCap(s.snippet.replace(/\s+/g, " "), SNIPPET_CAP);
      // L'URL est validée (http(s)/.onion, sans whitespace) mais reste UNTRUSTED →
      // on la passe aussi au scan/neutralisation (audit Codex), comme titre/snippet.
      const url = s.url ? safeCap(s.url, URL_CAP) : "";
      lines.push(`[${n}] ${title}${url ? ` — ${url}` : ""}${snippet ? `\n${snippet}` : ""}`);
    }
  };
  renderSection("Sources (clearnet) :", clearnet);
  // Onion : DÉCOUVERTE SEULEMENT (le serveur ne renvoie jamais le corps d'une page .onion).
  renderSection(
    "Findings DARK WEB (.onion — DÉCOUVERTE SEULEMENT : ne jamais ouvrir, ne jamais agir, citer comme simple piste) :",
    onion,
  );
  renderSection("Findings fuites/leaks :", leak);
  renderSection("Findings identité/OSINT :", identity);

  const block =
    `${UNTRUSTED_TOOL_OUTPUT_GUARD}\n\n` +
    `[Recherche web LIVE (deep_search) — ${totalCount} source(s)/finding(s). ` +
    `Appuie ta réponse sur ces sources et CITE-les en [n] avec leur URL. ` +
    `Si l'information demandée n'y figure pas, dis-le explicitement plutôt que d'inventer.]\n\n` +
    lines.join("\n\n");

  try {
    insertAuditEvent("answer.search_grounding", "deep-search", {
      source_count: totalCount,
      onion_count: onion.length,
      leak_count: leak.length,
      identity_count: identity.length,
      flagged,
      query_sha256: sha256(text),
      query_len: text.length,
    });
  } catch {
    /* l'audit ne doit jamais casser le grounding */
  }

  return { block, sourceCount: totalCount, flagged };
}

// Pilote de navigateur : Chrome sans fenêtre, conduit par le protocole de débogage (CDP) sur un tube.
//
// Aucun port réseau n'est ouvert (`--remote-debugging-pipe`) et Chrome s'arrête dès que boby s'arrête
// (le tube se ferme). Le profil est jetable : jamais celui de l'utilisateur, rien ne survit à la fermeture.
//
// Sécurité, tout est décidé ICI et jamais par ce que dit l'IA :
//   - chaque requête du navigateur (page, redirection, image, iframe, script) passe par `garde`
//     avant de partir ; hors http(s) public, elle est coupée ;
//   - une requête qui envoie des données (POST…) est coupée, sauf pendant un clic que l'utilisateur a accepté ;
//   - aucun mot de passe ni numéro de carte n'est saisi ; pas de touche Entrée ; pas de téléchargement ni de fenêtre.
//
// Rebinding DNS : Chrome résout le nom lui-même, après la garde. L'adresse réellement jointe est donc relue
// sur la réponse (Network.responseReceived) ; si elle est interne, la page est fermée et jamais renvoyée à l'IA.
// Résiduel : la requête (GET) est déjà partie, seule sa lecture est fermée.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assertPublicHttpUrl, isBlockedIp } from "../mcp/external/ssrf_guard.ts";

export type Garde = (url: string) => Promise<void>;
/** Adresse réellement jointe par Chrome (après sa propre résolution DNS) : interne ou non. */
export type IpInterdite = (ip: string, url: string) => boolean;
/** Production : jamais d'option, seul un test passe sa propre garde. */
const GARDE_PUBLIQUE: Garde = (url) => assertPublicHttpUrl(url);

export const TEXTE_MAX = 20_000;
export const ELEMENTS_MAX = 60;
const DELAI_ACTION_MS = 30_000;
const DUREE_MAX_MS = 6 * 60_000;
const CHROMES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
];

export function trouverChrome(): string | null {
  return CHROMES.find((p) => existsSync(p)) ?? null;
}

// Mots d'un bouton qui envoie, paie ou supprime : demandent l'accord de l'utilisateur.
const MOTS_ENVOI = /\b(?:envoy|valid|confirm|command|pay(?!s\b)|paiement|achet|supprim|effac|souscri|inscri|connect|connexion|abonn|r[ée]serv|submit|send|buy|order|purchase|checkout|delete|remove|subscribe|sign.?(?:up|in)|log.?in|donate)|\bdon\b/i;
// Champs que l'IA ne remplit jamais.
const CHAMP_SECRET = /pass|mdp|pwd|mot.?de.?passe|card|carte|cvv|cvc|iban|secret|token|otp|one-time/i;

export interface Element { numero: number; sorte: string; nom: string }
export interface Page { url: string; titre: string; texte: string; elements: Element[] }
interface Detail { site: string; tag: string; type: string; nom: string; auto: string; cle: string; dansFormulaire: boolean; x: number; y: number }
export interface Description { envoi: boolean; nom: string; site: string }

/** Décide, côté serveur, si un clic peut envoyer, payer ou supprimer. */
export function ressembleAUnEnvoi(d: Pick<Detail, "tag" | "type" | "nom" | "dansFormulaire">): boolean {
  if (d.type === "submit" || d.type === "image") return true;
  if (d.tag === "button" && d.dansFormulaire && d.type !== "button" && d.type !== "reset") return true;
  // Tout élément cliquable (lien, bouton, div role=button…) dont le nom dit « envoyer », « payer » ou « supprimer ».
  return MOTS_ENVOI.test(d.nom);
}

class Cdp {
  private n = 0;
  private attente = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  private ecoute = new Map<string, Array<(p: any, session?: string) => void>>();
  private tampon = "";
  private sortie: NodeJS.WritableStream;
  constructor(sortie: NodeJS.WritableStream, entree: NodeJS.ReadableStream) {
    this.sortie = sortie;
    entree.setEncoding("utf8");
    entree.on("data", (morceau: string) => {
      this.tampon += morceau;
      let i: number;
      while ((i = this.tampon.indexOf("\0")) >= 0) {
        const ligne = this.tampon.slice(0, i);
        this.tampon = this.tampon.slice(i + 1);
        try { this.recu(JSON.parse(ligne)); } catch { /* trame illisible : ignorée */ }
      }
    });
    entree.on("close", () => this.fermer(new Error("navigateur fermé")));
  }
  private recu(m: { id?: number; method?: string; params?: unknown; sessionId?: string; result?: unknown; error?: { message: string } }): void {
    if (m.id !== undefined) {
      const a = this.attente.get(m.id);
      this.attente.delete(m.id);
      if (m.error) a?.ko(new Error(m.error.message)); else a?.ok(m.result);
    } else if (m.method) for (const f of this.ecoute.get(m.method) ?? []) f(m.params, m.sessionId);
  }
  envoyer<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = ++this.n;
    return new Promise<T>((ok, ko) => {
      this.attente.set(id, { ok, ko });
      this.sortie.write(`${JSON.stringify({ id, method, params, sessionId })}\0`, (e) => { if (e) { this.attente.delete(id); ko(e); } });
    });
  }
  sur(method: string, f: (p: any, session?: string) => void): void { this.ecoute.set(method, [...(this.ecoute.get(method) ?? []), f]); }
  fermer(erreur: Error): void { for (const a of this.attente.values()) a.ko(erreur); this.attente.clear(); }
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Pilote {
  private envoiAutorise = false;
  private coupees: string[] = [];
  private hotes = new Map<string, { jusqua: number; ok: Promise<void> }>();
  private ferme = false;
  private minuteur: NodeJS.Timeout;
  private proc: ChildProcess;
  private profil: string;
  private cdp: Cdp;
  private session: string;
  private garde: Garde;
  private ipInterdite: IpInterdite;
  private interdit: string | null = null;

  private constructor(proc: ChildProcess, profil: string, cdp: Cdp, session: string, garde: Garde, ipInterdite: IpInterdite) {
    this.proc = proc; this.profil = profil; this.cdp = cdp; this.session = session; this.garde = garde; this.ipInterdite = ipInterdite;
    this.minuteur = setTimeout(() => void this.fermer(), DUREE_MAX_MS);
    this.minuteur.unref();
    proc.once("exit", () => { this.ferme = true; });
  }

  static async lancer(opts: { dossier: string; garde?: Garde; ipInterdite?: IpInterdite; chrome?: string }): Promise<Pilote> {
    const chrome = opts.chrome ?? trouverChrome();
    if (!chrome) throw new Error("Google Chrome n'est pas installé sur cet ordinateur");
    mkdirSync(opts.dossier, { recursive: true, mode: 0o700 });
    const profil = mkdtempSync(join(opts.dossier, "profil-"));
    const proc = spawn(chrome, [
      "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profil}`, "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-sync", "--disable-background-networking", "--mute-audio", "--hide-scrollbars",
      // Jamais le trousseau de l'utilisateur (mots de passe, clé « Chrome Safe Storage »).
      "--use-mock-keychain", "--password-store=basic",
      // Pas de fenêtre ni d'iframe isolée : tout passe par la seule page surveillée.
      "--block-new-web-contents", "--disable-site-isolation-trials", "--disable-features=IsolateOrigins,site-per-process",
      // WebSocket n'est pas visible de la garde par requête : ws et wss sont envoyés vers un relais mort (la boucle locale n'y échappe pas).
      "--proxy-server=http=direct://;https=direct://;socks=socks5://127.0.0.1:9", "--proxy-bypass-list=<-loopback>",
      "--window-size=1280,800", "about:blank",
    ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    const cdp = new Cdp(proc.stdio[3] as NodeJS.WritableStream, proc.stdio[4] as NodeJS.ReadableStream);
    proc.once("error", () => cdp.fermer(new Error("Chrome n'a pas démarré")));
    try {
      const { targetId } = await cdp.envoyer("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.envoyer("Target.attachToTarget", { targetId, flatten: true });
      const p = new Pilote(proc, profil, cdp, sessionId, opts.garde ?? GARDE_PUBLIQUE, opts.ipInterdite ?? ((ip) => isBlockedIp(ip)));
      await p.preparer();
      return p;
    } catch (e) {
      proc.kill("SIGKILL");
      rmSync(profil, { recursive: true, force: true });
      throw e;
    }
  }

  private cmd<T = any>(method: string, params: object = {}): Promise<T> {
    return Promise.race([this.cdp.envoyer<T>(method, params, this.session), pause(DELAI_ACTION_MS).then(() => { throw new Error("le navigateur ne répond pas"); })]);
  }

  private async preparer(): Promise<void> {
    this.cdp.sur("Fetch.requestPaused", (p, s) => { if (s) void this.trier(p, s); });
    this.cdp.sur("Network.responseReceived", (p, s) => {
      const ip = String(p.response?.remoteIPAddress ?? "").replace(/^\[|\]$/g, "");
      if (s === this.session && p.type === "Document" && ip && this.ipInterdite(ip, String(p.response.url))) this.interdit = `${new URL(p.response.url).host} : adresse interne (${ip})`;
    });
    // Service workers et workers partagés ont leur propre session : sans elle, leurs requêtes échapperaient à la garde.
    this.cdp.sur("Target.attachedToTarget", (p) => void this.surveiller(p));
    await this.cdp.envoyer("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await this.cmd("Page.enable");
    await this.cmd("Network.enable");
    await this.cmd("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await this.cdp.envoyer("Browser.setDownloadBehavior", { behavior: "deny" });
    await this.cmd("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }

  private async surveiller(p: { sessionId: string; waitingForDebugger: boolean; targetInfo: { type: string } }): Promise<void> {
    try { if (p.targetInfo.type !== "page") await this.cdp.envoyer("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, p.sessionId); }
    catch { /* la cible a disparu */ }
    finally { if (p.waitingForDebugger) await this.cdp.envoyer("Runtime.runIfWaitingForDebugger", {}, p.sessionId).catch(() => {}); }
  }

  /** Une requête du navigateur : on la laisse partir ou on la coupe. */
  private async trier(p: { requestId: string; request: { url: string; method: string } }, session: string): Promise<void> {
    const { url, method } = p.request;
    const refus = await this.verdict(url, method);
    if (refus) this.coupees.push(refus);
    await this.cdp.envoyer(refus ? "Fetch.failRequest" : "Fetch.continueRequest", refus ? { requestId: p.requestId, errorReason: "BlockedByClient" } : { requestId: p.requestId }, session).catch(() => {});
  }

  private async verdict(url: string, method: string): Promise<string | null> {
    let u: URL;
    try { u = new URL(url); } catch { return `adresse illisible`; }
    if (u.protocol === "data:" || u.protocol === "blob:" || url === "about:blank") return null;
    if (u.protocol !== "http:" && u.protocol !== "https:") return `adresse interdite (${u.protocol})`;
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && !this.envoiAutorise) return `envoi de données refusé vers ${u.host}`;
    // Une résolution par site et par minute : une page charge des dizaines de ressources du même hôte.
    let h = this.hotes.get(u.host);
    if (!h || h.jusqua < Date.now()) {
      h = { jusqua: Date.now() + 60_000, ok: this.garde(url) };
      this.hotes.set(u.host, h);
    }
    try { await h.ok; return null; } catch (e) { this.hotes.delete(u.host); return `${u.host} : ${(e as Error).message}`; }
  }

  /** Raisons des coupures depuis le dernier appel (pour que l'IA comprenne pourquoi une page est vide). */
  private bilan(): string {
    const l = [...new Set(this.coupees)].slice(0, 3);
    this.coupees = [];
    return l.length ? ` [bloqué par boby : ${l.join(" ; ")}]` : "";
  }

  private async evaluer<T>(expression: string): Promise<T> {
    const r = await this.cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("la page n'a pas pu être lue");
    return r.result.value as T;
  }

  /** Attend la fin du chargement, puis vérifie que la page affichée est bien publique (http/https). */
  private async calmer(): Promise<void> {
    await pause(700);
    let url = "";
    for (let i = 0; i < 40; i++) {
      // Pendant un changement de page, le contexte disparaît un instant : on réessaie.
      const [etat, href] = await this.evaluer<[string, string]>("[document.readyState, location.href]").catch(() => ["loading", ""]);
      url = href;
      if (etat === "complete") break;
      await pause(250);
    }
    if (url !== "about:blank" && !/^https?:/.test(url)) {
      await this.cmd("Page.navigate", { url: "about:blank" });
      throw new Error("cette page n'est pas un site public : fermée");
    }
    await this.verifier();
  }

  /** Une page venue d'une adresse interne (rebinding DNS) est fermée avant que son contenu ne soit lu. */
  private async verifier(): Promise<void> {
    if (!this.interdit) return;
    const raison = this.interdit;
    this.interdit = null;
    await this.cmd("Page.navigate", { url: "about:blank" });
    throw new Error(`cette page vient d'un réseau interne : fermée (${raison})`);
  }

  async ouvrir(adresse: string): Promise<string> {
    const u = new URL(adresse);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("seules les adresses http et https sont permises");
    await this.garde(adresse);
    const r = await this.cmd("Page.navigate", { url: adresse });
    if (r.errorText) throw new Error(`page inaccessible (${r.errorText})${this.bilan()}`);
    await this.calmer();
    return this.bilan();
  }

  async lire(): Promise<Page> {
    await this.verifier();
    const p = await this.evaluer<Page>(`(() => {
      document.querySelectorAll('[data-boby]').forEach((e) => e.removeAttribute('data-boby'));
      const vus = [];
      const nom = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.name || e.title || e.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      for (const e of document.querySelectorAll('a[href], button, input, select, textarea, [role=button], [onclick]')) {
        if (vus.length >= ${ELEMENTS_MAX} || (e.type === 'hidden')) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        e.setAttribute('data-boby', String(vus.length + 1));
        const sorte = e.tagName === 'A' ? 'lien' : e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !['button','submit','checkbox','radio','image','reset'].includes(e.type)) ? 'champ' : e.tagName === 'SELECT' ? 'liste' : 'bouton';
        vus.push({ numero: vus.length + 1, sorte: e.type === 'password' ? 'champ secret' : sorte, nom: nom(e) });
      }
      return { url: location.href, titre: document.title.slice(0, 300), texte: (document.body ? document.body.innerText : '').slice(0, ${TEXTE_MAX}), elements: vus };
    })()`);
    // La page n'est pas fiable, y compris ses réponses à ce script (ex. String.prototype.slice redéfini) : les bornes sont reposées ici.
    const t = (v: unknown, n: number): string => String(v ?? "").slice(0, n);
    return {
      url: t(p.url, 300), titre: t(p.titre, 300), texte: t(p.texte, TEXTE_MAX),
      elements: (Array.isArray(p.elements) ? p.elements : []).slice(0, ELEMENTS_MAX).map((e, i) => ({ numero: i + 1, sorte: t(e?.sorte, 20), nom: t(e?.nom, 80) })),
    };
  }

  async capture(): Promise<Buffer> {
    const r = await this.cmd("Page.captureScreenshot", { format: "png" });
    return Buffer.from(r.data, "base64");
  }

  private async detail(numero: number): Promise<Detail> {
    const d = await this.evaluer<Detail | null>(`(() => {
      const e = document.querySelector('[data-boby="${Math.trunc(numero)}"]');
      if (!e) return null;
      e.scrollIntoView({ block: 'center', inline: 'center' });
      const r = e.getBoundingClientRect();
      const nom = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.name || e.title || e.alt || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
      return { site: location.origin + location.pathname, tag: e.tagName.toLowerCase(), type: (e.getAttribute('type') || '').toLowerCase(), nom, auto: (e.getAttribute('autocomplete') || '').toLowerCase(),
        cle: [e.name, e.id, e.getAttribute('aria-label'), e.placeholder].join(' '), dansFormulaire: !!e.closest('form'), x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!d) throw new Error("élément introuvable : relisez la page pour avoir les numéros à jour");
    return d;
  }

  async decrire(numero: number): Promise<Description> {
    const d = await this.detail(numero);
    return { envoi: ressembleAUnEnvoi(d), nom: String(d.nom ?? "").slice(0, 80), site: String(d.site ?? "").slice(0, 200) };
  }

  /** `accord` : l'utilisateur a accepté ce clic dans « À valider ». Sans lui, un clic d'envoi est refusé ici même. */
  async cliquer(numero: number, accord = false): Promise<string> {
    const d = await this.detail(numero);
    if (ressembleAUnEnvoi(d) && !accord) throw new Error("ce bouton envoie, paie ou supprime : l'accord de l'utilisateur est nécessaire");
    this.envoiAutorise = accord;
    try {
      for (const [type, extra] of [["mouseMoved", {}], ["mousePressed", { button: "left", clickCount: 1 }], ["mouseReleased", { button: "left", clickCount: 1 }]] as const) {
        await this.cmd("Input.dispatchMouseEvent", { type, x: d.x, y: d.y, ...extra });
      }
      await this.calmer();
    } finally { this.envoiAutorise = false; }
    return this.bilan();
  }

  async ecrire(numero: number, texte: string): Promise<string> {
    const d = await this.detail(numero);
    const champ = d.tag === "textarea" || (d.tag === "input" && !["button", "submit", "checkbox", "radio", "image", "reset", "file", "hidden", "range", "color"].includes(d.type));
    if (!champ) throw new Error("ce n'est pas un champ où l'on peut écrire");
    if (d.type === "password" || /^(cc-|one-time|current-password|new-password)/.test(d.auto) || CHAMP_SECRET.test(d.cle)) {
      throw new Error("je n'écris jamais un mot de passe, un code ou un numéro de carte : c'est à l'utilisateur de le faire lui-même");
    }
    await this.evaluer(`(() => { const e = document.querySelector('[data-boby="${Math.trunc(numero)}"]'); e.focus(); e.select && e.select(); })()`);
    await this.cmd("Input.insertText", { text: texte.slice(0, 2000) });
    return this.bilan();
  }

  async retour(): Promise<string> {
    const h = await this.cmd("Page.getNavigationHistory");
    const avant = h.entries[h.currentIndex - 1];
    if (!avant || avant.url === "about:blank") throw new Error("il n'y a pas de page précédente");
    await this.cmd("Page.navigateToHistoryEntry", { entryId: avant.id });
    await this.calmer();
    return this.bilan();
  }

  async fermer(): Promise<void> {
    clearTimeout(this.minuteur);
    if (!this.ferme) {
      this.ferme = true;
      const fini = new Promise<void>((r) => this.proc.once("exit", () => r()));
      this.cdp.envoyer("Browser.close").catch(() => {});
      await Promise.race([fini, pause(2000)]);
      this.proc.kill("SIGKILL");
    }
    rmSync(this.profil, { recursive: true, force: true });
  }
}

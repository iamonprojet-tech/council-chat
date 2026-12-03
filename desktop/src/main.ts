// boby pour Mac : processus principal Electron.
// Ouvre le boby choisi (en ligne ou sur ce Mac) dans une fenêtre native durcie,
// et ajoute ce que le navigateur ne sait pas faire : badge du Dock, icône dans
// la barre des menus, notifications natives, raccourci global « Nouvelle demande ».
// Aucune API n'est exposée à la page boby : elle tourne comme dans un navigateur.

import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, safeStorage, screen, session, shell, systemPreferences, Tray, type MenuItemConstructorOptions, type WebContents } from "electron";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { auPlus, autoLogin, DELAI_SESSION, FALLBACK_NOTICE, isTransient, logoutOrigin, reasonOf, rotateIfDue, ROTATE_NOTICE, singleFlight, submitToken, type Who } from "./local-login.ts";
import { isPage, isWaitingPage, PAGE_ORIGIN, pageUrl, resolvePage } from "./pages.ts";
import { badgeText, freshItems, parseDay, type Inbox } from "./inbox.ts";
import { navigationAllowed, permissionAllowed, windowOpenDecision } from "./policy.ts";
import { acceleratorFromKey, askReply, parseSettings, QUICK_ENTRY_SHORTCUT, quickEntryBounds, quickEntryText, registerQuickEntry, requestReceived, shortcutLabel, type AppSettings } from "./quick-entry.ts";
import { ensureLocalServer, installLocalCageTool, localCageState, logFile, ownsServer, prepareLocalCage, stopLocalServer } from "./server-host.ts";
import { parseTargetConfig, serializeTargetConfig, TARGETS, type Target } from "./target.ts";
import { MIN_HEIGHT, MIN_WIDTH, sanitizeWindowState, windowOptions } from "./window-state.ts";

const ROOT = join(__dirname, "..");
const PAGES = join(ROOT, "pages");
const PRELOAD = join(__dirname, "preload.cjs");
// Fond des fenêtres avant le premier rendu : celui des pages, clair ou sombre comme le système.
const background = (): string => (nativeTheme.shouldUseDarkColors ? "#191714" : "#FAF8F4");
const POLL_MS = 30_000;

let target: Target | null = null;
let mainWindow: BrowserWindow | null = null;
let chooserWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let inbox: Inbox | null = null;
let seen: Set<string> | null = null;
let shortcutOk = false;
let settings: AppSettings = parseSettings(null);
/** Pages boby chargées ou fermées depuis le lancement (voir checkRequest). */
let bobyLoads = 0;

protocol.registerSchemesAsPrivileged([{ scheme: "boby", privileges: { standard: true, secure: true } }]);

function servePages(): void {
  protocol.handle("boby", async (req) => {
    const page = resolvePage(PAGES, req.url);
    if (!page) return new Response("", { status: 404 });
    try {
      return new Response(await readFile(page.file), { headers: { "content-type": page.type } });
    } catch {
      return new Response("", { status: 404 });
    }
  });
}

const userFile = (name: string): string => join(app.getPath("userData"), name);

function readJson(name: string): unknown {
  try {
    return JSON.parse(readFileSync(userFile(name), "utf8"));
  } catch {
    return null;
  }
}

function writeUserFile(name: string, text: string): void {
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(userFile(name), text, { mode: 0o600 });
}

// --- Fenêtre principale ---------------------------------------------------

function hardenContents(wc: WebContents): void {
  wc.setWindowOpenHandler((details) => {
    const opener = wc.focusedFrame?.origin ?? null;
    const d = windowOpenDecision(target?.origin ?? "", opener, details.url);
    if (d.openExternally) void shell.openExternal(d.openExternally);
    return { action: d.action };
  });
  const guard = (event: Electron.Event, url: string): void => {
    if (target && navigationAllowed(target.origin, url)) return;
    event.preventDefault();
    const d = windowOpenDecision(target?.origin ?? "", wc.mainFrame.origin, url);
    if (d.openExternally) void shell.openExternal(d.openExternally);
  };
  wc.on("will-navigate", guard);
  wc.on("will-redirect", guard);
  wc.on("will-attach-webview", (event) => event.preventDefault());
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = "mediaTypes" in details && details.mediaTypes ? details.mediaTypes : [];
    const ok = target !== null && permissionAllowed(target.origin, details.requestingUrl, permission, types);
    if (ok && permission === "media") void systemPreferences.askForMediaAccess("microphone").then(callback);
    else callback(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, origin, details) =>
    target !== null && permissionAllowed(target.origin, origin, permission, details.mediaType ? [details.mediaType] : []));
}

// Barre de titre intégrée : les feux macOS flottent sur la page ; on réserve leur place
// et on rend déplaçables la barre d'outils et le haut de la barre latérale (jamais leurs
// boutons). shortcut: suit les classes de l'interface (v2-side__top, v3-side__top, bclaude__top,
// login-cl) ; si elles changent, la fenêtre se déplace encore par ses bords mais plus par le haut.
const TITLEBAR_CSS = `
.v2-side__top, .v3-side__top, .bclaude__brand { padding-left: 76px !important; -webkit-app-region: drag; }
.bclaude__top, .login-cl { -webkit-app-region: drag; }
:is(.bclaude__top, .login-cl, .v2-side__top, .v3-side__top) :is(button, a, input, select, textarea, label, [role="button"], [tabindex]) { -webkit-app-region: no-drag; }
`;

function createMainWindow(): BrowserWindow {
  const state = sanitizeWindowState(readJson("window-state.json"));
  const win = new BrowserWindow({
    ...windowOptions(state, screen.getAllDisplays().map((d) => d.workArea)),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: "boby",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: background(),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  if (state?.isMaximized) win.maximize();
  hardenContents(win.webContents);
  win.webContents.on("did-finish-load", () => {
    if (target && navigationAllowed(target.origin, win.webContents.getURL())) void win.webContents.insertCSS(TITLEBAR_CSS);
  });
  win.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
    // -3 = navigation annulée (rechargement rapide) : pas une panne.
    if (isMainFrame && code !== -3 && target && navigationAllowed(target.origin, url)) showStatus(win, "injoignable");
  });
  win.once("ready-to-show", () => win.show());
  // Actions de la page d'état (liens boby://app/do/…) : la page n'a aucune autre API.
  win.webContents.on("will-navigate", (event, url) => {
    if (!win.webContents.getURL().startsWith(PAGE_ORIGIN) || !url.startsWith(`${PAGE_ORIGIN}/do/`)) return;
    event.preventDefault();
    const action = url.slice(`${PAGE_ORIGIN}/do/`.length);
    if (action === "retry") openTarget();
    else if (action === "log") shell.showItemInFolder(logFile());
    else if (action === "choose") showSettings();
  });
  win.on("focus", () => {
    void refreshInbox();
    void keepSession();
  });
  const save = (): void => {
    const b = win.getNormalBounds();
    writeUserFile("window-state.json", JSON.stringify({ ...b, isMaximized: win.isMaximized() }));
  };
  win.on("close", save);
  // Toute page boby rechargée ou fermée emporte la file d'envoi de sa WebSocket.
  win.webContents.on("did-navigate", () => bobyLoads++);
  win.on("closed", () => {
    bobyLoads++;
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function showStatus(win: BrowserWindow, etat: "demarrage" | "injoignable"): void {
  if (target) void win.loadURL(pageUrl("offline.html", { etat, cible: target.id }));
}

/** Abandon du serveur local : prévenir la fenêtre principale du moment (elle a pu être fermée puis rouverte). */
function serverGaveUp(): void {
  if (mainWindow && !mainWindow.isDestroyed() && target?.id === "local") showStatus(mainWindow, "injoignable");
}

function openTarget(): void {
  if (!target) return showChooser();
  keepBlocked = false;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  const win = mainWindow;
  const open = (): void => {
    if (!win.isDestroyed() && target) void win.loadURL(`${target.origin}/`);
  };
  if (target.id !== "local") {
    const origin = target.origin;
    // Mon boby en ligne : session rouverte avec le jeton gardé chiffré ; sinon il est demandé une fois, dans une fenêtre de l'app.
    const asked = target;
    void ouvrirSession(target.origin, () => readSavedToken(origin), true).then(async (reason) => {
      if (target !== asked) return; // la cible a changé pendant l'attente : ce résultat ne la concerne plus
      if (reason !== null && needsToken(reason)) showTokenWindow(reason === "jeton absent" ? "" : "Le jeton enregistré n'est plus accepté : saisis le jeton actuel.");
      // Session déjà ouverte (mise à jour, connexion dans la page) mais aucun jeton gardé : une saisie, pour que la suite soit automatique.
      else if (reason === null && !(await readSavedToken(origin)) && target === asked) showTokenWindow("Saisis le jeton une fois : l'app pourra ensuite rouvrir la session seule.");
      open();
    });
    return;
  }
  // boby sur ce Mac : démarré par l'app s'il ne répond pas déjà.
  showStatus(win, "demarrage");
  void ensureLocalServer(serverGaveUp).then(async (ok) => {
    if (win.isDestroyed() || target?.id !== "local") return;
    if (!ok) return showStatus(win, "injoignable");
    // Serveur lancé par l'app : session ouverte ici, avant le chargement. Un serveur lancé à la main garde l'écran de connexion.
    if (ownsServer()) await ouvrirSession(target.origin, readLocalToken, false);
    open();
  });
}

// --- Jeton d'accès et session ---------------------------------------------------------------
// Le jeton ne vit que dans ce processus : Trousseau (serveur local) ou fichier chiffré par
// safeStorage (en ligne). Jamais dans une page de boby, une URL ou un journal.
const KEEP_MS = 60_000;
/** Au-delà, la fenêtre quitte « Démarrage » quand même (écran de connexion si besoin) ; la reconnexion de chaque minute prend le relais. */
const SESSION_MS = 20_000;
/** Jetons (par origine) renouvelés ou saisis mais pas encore écrits sur disque : ne jamais les perdre. */
const memTokens = new Map<string, string>();
let keeping = false;
let lastKeep = 0;
/** Une connexion automatique a échoué : on cesse de réessayer (anti-verrouillage) jusqu'à la prochaine ouverture. */
let keepBlocked = false;
let tokenWindow: BrowserWindow | null = null;
let tokenMessage = "";
/** Origine pour laquelle le jeton est demandé : il ne part jamais ailleurs, même si la cible change entre-temps. */
let tokenOrigin: string | null = null;

// Un fichier par origine : le jeton d'un serveur ne part jamais vers un autre.
const tokenPath = (origin: string): string => join(app.getPath("userData"), `jeton-${new URL(origin).hostname}.bin`);
/** Pas de jeton utilisable (absent, illisible ou refusé) : il faut le redemander ; une panne réseau, non. */
const needsToken = (reason: string): boolean => reason === "jeton absent" || reason === reasonOf(401);

async function readSavedToken(origin: string): Promise<string | null> {
  const mem = memTokens.get(origin);
  if (mem) return mem;
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(readFileSync(tokenPath(origin))) || null : null;
  } catch {
    return null;
  }
}

function saveToken(origin: string, token: string): boolean {
  memTokens.set(origin, token);
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    writeFileSync(tokenPath(origin), safeStorage.encryptString(token), { mode: 0o600 });
    memTokens.delete(origin);
    return true;
  } catch {
    return false;
  }
}

/** Jeton du serveur local dans le Trousseau (service council-chat) ; `null` s'il n'y est pas. */
function readLocalToken(): Promise<string | null> {
  return new Promise((resolve) => {
    // Hors app empaquetée seulement : le coffre-fichier de labo (BOBY_KEYCHAIN_FILE) que le serveur d'essai utilise aussi.
    const file = !app.isPackaged ? process.env.BOBY_KEYCHAIN_FILE : undefined;
    if (file) {
      try {
        const v = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)["council-chat:auth-token"];
        resolve(typeof v === "string" && v ? v : null);
      } catch {
        resolve(null);
      }
      return;
    }
    execFile("/usr/bin/security", ["find-generic-password", "-a", "auth-token", "-s", "council-chat", "-w"], { encoding: "utf8", timeout: 10_000 }, (err, out) => resolve(err ? null : out.trim() || null));
  });
}

/** Appels d'authentification de l'app vers `origin`, avec la session Electron (cookie propre à cette origine). */
function authApi(origin: string) {
  const call = (path: string, init?: RequestInit): Promise<Response | null> =>
    session.defaultSession.fetch(`${origin}${path}`, { credentials: "include", signal: AbortSignal.timeout(5000), ...init }).catch(() => null);
  const post = (path: string, body: unknown): Promise<Response | null> => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    whoami: async (): Promise<Who | null> => {
      const j = (await (await call("/api/auth/whoami"))?.json().catch(() => null)) as { authenticated?: unknown; tokenAgeDays?: unknown } | null;
      return j ? { authenticated: j.authenticated === true, ageDays: typeof j.tokenAgeDays === "number" ? j.tokenAgeDays : null } : null;
    },
    login: async (token: string): Promise<number> => (await post("/api/auth/login", { token }))?.status ?? 0,
    rotate: async (): Promise<string | null> => {
      const r = await post("/api/auth/rotate", {});
      if (r?.status !== 200) return null;
      const j = (await r.json().catch(() => null)) as { newToken?: unknown } | null;
      return typeof j?.newToken === "string" && j.newToken ? j.newToken : null;
    },
  };
}

function notice(title: string, body: string): void {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

/** Une seule ouverture de session à la fois par origine : une reconnexion qui suit un délai dépassé rejoint celle en cours au lieu d'en lancer une autre. */
const openOnce = singleFlight<string, string | null>();
const ouvrirSession = (origin: string, readToken: () => Promise<string | null>, online: boolean): Promise<string | null> =>
  auPlus(openOnce(origin, () => openSession(origin, readToken, online)), SESSION_MS, DELAI_SESSION);

/** Renouvelle le jeton avant ses 30 jours (session valide requise) ; le nouveau est gardé tout de suite. */
const rotateOnce = singleFlight<string>();
const rotateToken = (origin: string, online: boolean): Promise<void> => rotateOnce(origin, () => doRotate(origin, online));
async function doRotate(origin: string, online: boolean): Promise<void> {
  const a = authApi(origin);
  // Local : le serveur range lui-même le nouveau jeton dans le Trousseau, l'app le relit à chaque connexion.
  const r = await rotateIfDue({ whoami: a.whoami, rotate: a.rotate, save: async (t) => (online ? saveToken(origin, t) : true) });
  if (r.kind === "echec") {
    console.error(`[boby] renouvellement du jeton impossible : ${r.reason}`);
    notice(ROTATE_NOTICE.title, `${ROTATE_NOTICE.body} (${r.reason})`);
  }
}

/** Origines dont l'utilisateur s'est déconnecté lui-même : pas de reconnexion automatique avant qu'il ne se reconnecte. */
const loggedOut = new Set<string>();

/** Ouvre la session de `origin` ; `null` si elle est ouverte, sinon le motif de l'échec. */
async function openSession(origin: string, readToken: () => Promise<string | null>, online: boolean): Promise<string | null> {
  const a = authApi(origin);
  if (loggedOut.has(origin)) {
    if (!(await a.whoami())?.authenticated) return "déconnecté volontairement";
    loggedOut.delete(origin);
  }
  const r = await autoLogin({ readToken, whoami: a.whoami, login: a.login, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) }, online ? 1 : 6);
  if (!r.ok) {
    console.error(`[boby] connexion automatique impossible : ${r.reason}`);
    if (online && r.refused) {
      memTokens.delete(origin);
      rmSync(tokenPath(origin), { force: true });
    }
    if (!online) notice(FALLBACK_NOTICE.title, `${FALLBACK_NOTICE.body} (${r.reason})`);
    return r.reason;
  }
  await rotateToken(origin, online);
  return null;
}

/** Session expirée (12 h) : rouverte sans rien demander ; sinon rotation du jeton si elle est due. */
async function keepSession(): Promise<void> {
  if (keeping || keepBlocked || !target || Date.now() - lastKeep < 10_000) return;
  const online = target.id !== "local";
  if (!online && !ownsServer()) return;
  keeping = true;
  lastKeep = Date.now();
  try {
    const origin = target.origin;
    const who = await authApi(origin).whoami();
    if (!who) return; // injoignable : rien à faire
    if (online) {
      const pending = memTokens.get(origin);
      if (pending) saveToken(origin, pending); // écriture ratée plus tôt : on réessaie sans refaire tourner le jeton
    }
    if (who.authenticated) {
      loggedOut.delete(origin);
      return await rotateToken(origin, online);
    }
    if (loggedOut.has(origin)) return;
    if (online && !(await readSavedToken(origin))) return;
    const reason = await ouvrirSession(origin, online ? () => readSavedToken(origin) : readLocalToken, online);
    if (target?.origin !== origin) return; // cible changée pendant l'attente
    if (reason !== null) {
      // Panne passagère : on réessaie au prochain contrôle ; refus du jeton ou verrouillage : on s'arrête jusqu'à la prochaine ouverture.
      keepBlocked = !isTransient(reason);
      if (online && needsToken(reason)) showTokenWindow("Le jeton enregistré n'est plus accepté : saisis le jeton actuel.");
    } else if (mainWindow && !mainWindow.isDestroyed() && target && navigationAllowed(origin, mainWindow.webContents.getURL())) mainWindow.webContents.reload();
  } finally {
    keeping = false;
  }
}

function showTokenWindow(message: string): void {
  tokenMessage = message;
  tokenOrigin = target?.origin ?? null;
  if (tokenWindow && !tokenWindow.isDestroyed()) return tokenWindow.focus();
  tokenWindow = localWindow("token.html", { width: 520, height: 400, resizable: false, fullscreenable: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 }, title: "Jeton d'accès boby" });
  tokenWindow.on("closed", () => (tokenWindow = null));
}

function showMain(): BrowserWindow | null {
  if (!target) {
    showChooser();
    return null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) openTarget();
  const win = mainWindow;
  if (!win) return null;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

/** Prochaine fin de chargement de la page ; faux si la fenêtre disparaît ou après `ms`. */
function nextStop(wc: WebContents, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      wc.off("did-stop-loading", stop);
      wc.off("destroyed", gone);
      resolve(ok);
    };
    const stop = (): void => done(true);
    const gone = (): void => done(false);
    const timer = setTimeout(() => done(false), ms);
    wc.once("did-stop-loading", stop);
    wc.once("destroyed", gone);
  });
}

/**
 * Page chargée et sur l'origine boby. Pendant le démarrage du serveur local (page d'état
 * « demarrage »), l'action attend boby au lieu d'être abandonnée ; `null` sur la page de panne.
 */
async function bobyPage(win: BrowserWindow): Promise<WebContents | null> {
  const wc = win.webContents;
  const deadline = Date.now() + 120_000;
  while (!wc.isDestroyed() && target) {
    if (!wc.isLoading()) {
      if (navigationAllowed(target.origin, wc.getURL())) return wc;
      if (!isWaitingPage(wc.getURL())) return null;
    }
    if (!(await nextStop(wc, deadline - Date.now()))) return null;
  }
  return null;
}

/**
 * Lien direct de l'interface web (`?nav=inbox`, `?nav=new`), par history.pushState + popstate :
 * la page boby n'est pas rechargée. `null` si la fenêtre n'affiche pas boby (démarrage, panne).
 */
async function goTo(win: BrowserWindow, nav: "inbox" | "new"): Promise<WebContents | null> {
  const wc = await bobyPage(win);
  await wc?.executeJavaScript(`history.pushState(history.state, "", "/?nav=${nav}"); dispatchEvent(new PopStateEvent("popstate"));`);
  return wc;
}

async function openInbox(): Promise<void> {
  const win = showMain();
  if (win) await goTo(win, "inbox");
}

type SendResult = "envoyee" | "a-confirmer" | "en-attente" | "perdue" | "refusee" | "echec";
/**
 * Demandes parties mais pas encore vues par boby, par texte : « Vérifier » les recherche dans leur
 * conversation. Un nouvel essai n'efface jamais le suivi d'une autre (elle peut encore partir).
 */
type Pending = { origin: string; conversationId: string; text: string; loads: number };
const pendingRequests = new Map<string, Pending>();

/** La page boby qui a pris la demande dit que le serveur l'a refusée (tour clos sans elle). */
async function refusedByPage(p: Pending): Promise<boolean> {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed() || bobyLoads !== p.loads) return false;
  const raw: unknown = await wc.executeJavaScript(`new Promise((resolve) => {
    const ev = new CustomEvent("boby:demande-suivi", { cancelable: true, detail: { conversationId: ${JSON.stringify(p.conversationId)}, reply: resolve } });
    if (dispatchEvent(ev)) resolve(false);
  })`).catch(() => false);
  return raw === true;
}

/**
 * La demande est-elle enregistrée par boby (GET /api/conversations/:id), relu jusqu'à `ms` :
 * « oui », « refusee » (la page a vu le serveur clore le tour sans elle), « non » (constaté
 * dans la dernière réponse) ou « inconnu » (boby n'a pas répondu).
 */
async function received(p: Pending, ms: number): Promise<"oui" | "refusee" | "non" | "inconnu"> {
  const end = Date.now() + ms;
  let last: "non" | "inconnu" = "inconnu";
  do {
    try {
      const r = await session.defaultSession.fetch(`${p.origin}/api/conversations/${encodeURIComponent(p.conversationId)}`, { credentials: "include", signal: AbortSignal.timeout(5000) });
      last = "inconnu";
      if (r.ok) {
        if (requestReceived(await r.json(), p.text)) return "oui";
        last = "non";
      }
    } catch {
      last = "inconnu"; // boby injoignable un instant : on relit
    }
    if (await refusedByPage(p)) return "refusee";
    // Une relecture par seconde : boby limite chaque session à 240 requêtes par minute.
    await new Promise((r) => setTimeout(r, 1000));
  } while (Date.now() < end);
  return last;
}

/**
 * Envoie la demande par le point d'entrée de la page boby (événement `boby:demande`), fenêtre
 * laissée derrière. « envoyee » seulement quand boby a enregistré le message ; « en-attente »
 * s'il ne l'a pas encore (WebSocket coupée…) ; « a-confirmer » s'il la garde dans le composer
 * (coût à confirmer, aucune IA…) ; « refusee » si rien n'a été créé ou si le serveur a refusé
 * l'envoi ; ces cas font passer la fenêtre boby devant. « echec » : rien n'est parti. Le texte
 * n'est perdu dans aucun cas.
 */
async function sendRequest(text: string): Promise<SendResult> {
  if (!target) return "echec";
  if (!mainWindow || mainWindow.isDestroyed()) openTarget();
  const win = mainWindow;
  if (!win) return "echec";
  if (!win.isVisible()) win.showInactive();
  const page = await bobyPage(win);
  if (!page) return "echec";
  // Interface pas encore montée : on redemande ; prise en charge mais sans réponse : la fenêtre boby dira pourquoi.
  const raw: unknown = await page.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    const ask = () => {
      // Sans réponse à temps, la page renonce à la demande (expired) : « refusee » est alors sûr.
      let expired = false;
      const ev = new CustomEvent("boby:demande", { cancelable: true, detail: { text: ${JSON.stringify(text)}, reply: resolve, expired: () => expired } });
      if (!dispatchEvent(ev)) return setTimeout(() => { expired = true; resolve("sans-reponse"); }, 20000);
      if (Date.now() - t0 > 10000) return resolve("pas-pris");
      setTimeout(ask, 100);
    };
    ask();
  })`).catch(() => "pas-pris");
  if (raw === "pas-pris") return "echec";
  const reply = askReply(raw);
  if (!reply?.sent) {
    showMain();
    return reply ? "a-confirmer" : "refusee";
  }
  pendingRequests.set(text, { origin: target.origin, conversationId: reply.conversationId, text, loads: bobyLoads });
  return checkRequest(text, 8000);
}

/**
 * Relit la demande en attente ; « envoyee » dès que boby l'a. Page boby rechargée ou fermée
 * entre-temps (sa file WebSocket perdue) et boby qui répond sans elle : « perdue », le texte
 * peut repartir sans doublon. Sans réponse de boby, rien n'est tranché : « en-attente ».
 */
async function checkRequest(text: string, ms: number): Promise<SendResult> {
  const p = pendingRequests.get(text);
  if (!p) return "echec";
  const lost = bobyLoads !== p.loads;
  // shortcut: 5 s laissés au serveur pour enregistrer une commande reçue juste avant la perte (il
  // résout les participants avant d'écrire) ; au-delà, un doublon reste possible.
  const r = await received(p, lost ? 5000 : ms);
  if (r === "inconnu" || (r === "non" && !lost)) return "en-attente";
  if (pendingRequests.get(text) === p) pendingRequests.delete(text);
  if (r === "refusee") showMain();
  return r === "oui" ? "envoyee" : r === "refusee" ? "refusee" : "perdue";
}

// --- Pages locales (choix de la cible, saisie rapide) ---------------------

function localWindow(file: string, opts: Electron.BrowserWindowConstructorOptions, showWhenReady = true): BrowserWindow {
  const win = new BrowserWindow({
    ...opts,
    backgroundColor: opts.backgroundColor ?? background(),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: PRELOAD },
  });
  hardenContents(win.webContents);
  if (showWhenReady) win.once("ready-to-show", () => win.show());
  void win.loadURL(pageUrl(file));
  return win;
}

function showChooser(): void {
  if (chooserWindow && !chooserWindow.isDestroyed()) return chooserWindow.focus();
  chooserWindow = localWindow("choose.html", { width: 560, height: 420, resizable: false, fullscreenable: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 }, title: "Bienvenue dans boby" });
  chooserWindow.on("closed", () => (chooserWindow = null));
}

function toggleQuickEntry(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) return quickWindow.hide();
  showQuickEntry();
}

/** Créée cachée au lancement : elle apparaît alors sans attendre de chargement. */
function createQuickWindow(): BrowserWindow {
  const win = localWindow("quick.html", {
    frame: false, resizable: false, movable: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
    roundedCorners: true, hasShadow: true, backgroundColor: nativeTheme.shouldUseDarkColors ? "#221F1C" : "#FFFFFF",
  }, false);
  win.on("blur", () => win.hide());
  return win;
}

/** IA prêtes du boby courant (GET /api/connectors), pour Nouvelle demande ; `null` si boby ne répond pas. */
async function readyTeam(): Promise<{ ready: string[] } | null> {
  if (!target) return null;
  try {
    const r = await session.defaultSession.fetch(`${target.origin}/api/connectors`, { credentials: "include", signal: AbortSignal.timeout(5000) });
    if (!r.ok) return null;
    const { connectors } = (await r.json()) as { connectors?: { displayName?: unknown; enabled?: unknown; request_ready?: unknown }[] };
    return { ready: (connectors ?? []).filter((c) => c.enabled === true && c.request_ready === true && typeof c.displayName === "string").map((c) => c.displayName as string) };
  } catch {
    return null;
  }
}

function showQuickEntry(): void {
  if (!quickWindow || quickWindow.isDestroyed()) quickWindow = createQuickWindow();
  quickWindow.setBounds(quickEntryBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea));
  quickWindow.show();
  quickWindow.focus();
}

/** Seules nos pages locales (boby://app/…) parlent au processus principal. */
function fromLocalPage(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, page: string): boolean {
  return isPage(event.senderFrame?.url ?? "", page);
}

// Une seule installation ou préparation à la fois : un second clic (Réglages rouverts) attend la
// première. Quitter l'app l'interrompt (sous-processus tués) et attend sa fin.
let cageWork: Promise<boolean> | null = null;
let cageAbort: AbortController | null = null;
function once(work: (signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
  if (!cageWork) {
    const abort = new AbortController();
    cageAbort = abort;
    cageWork = work(abort.signal).finally(() => {
      cageWork = null;
      cageAbort = null;
    });
  }
  return cageWork;
}

/** Change de boby (choix au premier lancement ou Réglages) ; faux si l'identifiant est inconnu. */
function applyTarget(id: unknown): boolean {
  const next = parseTargetConfig({ target: id });
  if (!next) return false;
  const changed = next.id !== target?.id;
  if (changed) tokenWindow?.close();
  target = next;
  writeUserFile("target.json", serializeTargetConfig(next));
  if (changed) {
    inbox = null;
    seen = null;
    updateCounters();
  }
  if (changed && next.id !== "local") void stopLocalServer();
  if (changed || !mainWindow) openTarget();
  return true;
}

async function settingsPayload(): Promise<Record<string, unknown>> {
  return {
    target: target?.id ?? null,
    shortcut: settings.shortcut,
    shortcutLabel: shortcutLabel(settings.shortcut),
    shortcutIsDefault: settings.shortcut === QUICK_ENTRY_SHORTCUT,
    shortcutError: shortcutOk ? null : takenMessage(settings.shortcut),
    notifications: settings.notifications,
    openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin,
    cage: target?.id === "local" ? await localCageState() : null,
  };
}

const saveSettings = (): void => writeUserFile("settings.json", `${JSON.stringify(settings)}\n`);
const takenMessage = (acc: string): string => `${shortcutLabel(acc)} est déjà pris par une autre app ou par macOS. Choisissez un autre raccourci.`;

/** Nouveau raccourci (touches tapées, ou `null` pour le défaut) ; message d'erreur, ou `null` s'il est actif. */
function changeShortcut(keys: unknown): string | null {
  const k = keys as Parameters<typeof acceleratorFromKey>[0] | null;
  const acc = keys === null ? QUICK_ENTRY_SHORTCUT
    : k && typeof k === "object" && typeof k.code === "string" ? acceleratorFromKey({ code: k.code, layoutKey: typeof k.layoutKey === "string" ? k.layoutKey : undefined, ctrlKey: k.ctrlKey === true, altKey: k.altKey === true, shiftKey: k.shiftKey === true, metaKey: k.metaKey === true })
    : null;
  if (!acc) return "Ce raccourci n'est pas utilisable : ⌃, ⌥ ou ⌘, avec une lettre, un chiffre, une touche F ou Espace.";
  if (acc === settings.shortcut && shortcutOk) return null;
  if (shortcutOk) globalShortcut.unregister(settings.shortcut);
  if (!registerQuickEntry(globalShortcut, acc, toggleQuickEntry)) {
    shortcutOk = registerQuickEntry(globalShortcut, settings.shortcut, toggleQuickEntry);
    return takenMessage(acc);
  }
  settings = { ...settings, shortcut: acc };
  shortcutOk = true;
  saveSettings();
  refreshMenus();
  return null;
}

function showSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) return settingsWindow.focus();
  settingsWindow = localWindow("settings.html", {
    width: 600, height: 580, resizable: false, minimizable: false, fullscreenable: false,
    titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 }, title: "Réglages",
  });
  settingsWindow.on("closed", () => (settingsWindow = null));
}

function wireIpc(): void {
  ipcMain.handle("boby:targets", (e) => (fromLocalPage(e, "choose.html") ? { current: target?.id ?? null, targets: Object.values(TARGETS) } : null));
  ipcMain.on("boby:choose", (e, id: unknown) => {
    if (!fromLocalPage(e, "choose.html")) return;
    if (!applyTarget(id)) return;
    chooserWindow?.close();
    showMain();
  });
  ipcMain.handle("boby:token-info", (e) => (fromLocalPage(e, "token.html") ? tokenMessage : null));
  ipcMain.handle("boby:token-submit", async (e, raw: unknown) => {
    if (!fromLocalPage(e, "token.html")) return "Action refusée.";
    const token = typeof raw === "string" ? raw.trim() : "";
    if (token.length < 8 || token.length > 512) return "Ce jeton n'a pas la bonne forme.";
    const r = await submitToken(
      {
        // La cible, la fenêtre de saisie et l'origine demandée doivent rester les mêmes pendant tout l'envoi.
        origin: () => (target && tokenOrigin === target.origin && tokenWindow && !tokenWindow.isDestroyed() ? tokenOrigin : null),
        login: (origin, t) => authApi(origin).login(t),
        save: saveToken,
      },
      token,
    );
    if (r.kind === "abandon") return "Action abandonnée : la cible a changé.";
    if (r.kind === "refus") return r.status === 401 ? "Ce jeton n'est pas accepté (ou il a expiré)." : r.status === 429 ? "Trop de tentatives : réessaie dans quelques minutes." : `boby ne répond pas (${reasonOf(r.status)}).`;
    if (target) loggedOut.delete(target.origin);
    if (!r.stored) notice("Jeton non enregistré", "Connecté, mais le jeton n'a pas pu être gardé chiffré : il sera redemandé au prochain lancement.");
    tokenWindow?.close();
    openTarget();
    return null;
  });
  ipcMain.handle("boby:settings", (e) => (fromLocalPage(e, "settings.html") ? settingsPayload() : null));
  ipcMain.handle("boby:set-target", (e, id: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    applyTarget(id);
    return settingsPayload();
  });
  ipcMain.handle("boby:set-shortcut", async (e, keys: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const error = changeShortcut(keys);
    return { settings: await settingsPayload(), error };
  });
  ipcMain.handle("boby:set-notifications", (e, on: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    settings = { ...settings, notifications: on === true };
    saveSettings();
    updateCounters();
    return settingsPayload();
  });
  ipcMain.handle("boby:set-open-at-login", (e, on: unknown) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    // En développement, l'app serait l'exécutable Electron nu : jamais inscrit à l'ouverture de session.
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on === true });
    return settingsPayload();
  });
  ipcMain.handle("boby:install-tools", async (e) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const ok = await once(installLocalCageTool);
    return { ...(await settingsPayload()), ...(ok ? {} : { cage: "echec-installation" }) };
  });
  ipcMain.handle("boby:prepare-cage", async (e) => {
    if (!fromLocalPage(e, "settings.html")) return null;
    const ok = await once(prepareLocalCage);
    // Le serveur prend la cage à son démarrage : on le relance s'il tourne déjà.
    if (ok && target?.id === "local") {
      await stopLocalServer();
      openTarget();
    }
    return { ...(await settingsPayload()), ...(ok ? {} : { cage: "echec" }) };
  });
  ipcMain.handle("boby:quick-submit", async (e, raw: unknown) => {
    if (!fromLocalPage(e, "quick.html")) return "echec";
    const text = quickEntryText(raw);
    if (!text) return "echec";
    // Échec : la saisie garde son texte, rien n'est perdu.
    return sendRequest(text);
  });
  ipcMain.handle("boby:quick-check", (e, raw: unknown) => {
    if (!fromLocalPage(e, "quick.html")) return "echec";
    const text = quickEntryText(raw);
    return text ? checkRequest(text, 3000) : "echec";
  });
  ipcMain.handle("boby:quick-info", (e) => (fromLocalPage(e, "quick.html") ? readyTeam() : null));
  ipcMain.on("boby:quick-open", (e) => {
    if (!fromLocalPage(e, "quick.html")) return;
    quickWindow?.hide();
    showMain();
  });
  ipcMain.on("boby:quick-close", (e) => {
    if (fromLocalPage(e, "quick.html")) quickWindow?.hide();
  });
}

// --- À valider : badge, barre des menus, notifications --------------------

async function refreshInbox(): Promise<void> {
  if (!target) return;
  const origin = target.origin;
  let next: Inbox | null = null;
  let loggedOut = false;
  try {
    const r = await session.defaultSession.fetch(`${origin}/api/day`, { credentials: "include", signal: AbortSignal.timeout(10_000) });
    loggedOut = r.status === 401;
    next = loggedOut ? { total: 0, items: [] } : r.ok ? parseDay(await r.json()) : null;
  } catch {
    next = null;
  }
  if (!next || target?.origin !== origin) return;
  for (const item of freshItems(seen, next.items).slice(0, 3)) notify(item.title);
  // Déconnecté : aucune référence, sinon les demandes déjà là passeraient pour nouvelles à la connexion.
  seen = loggedOut ? null : new Set(next.items.map((i) => i.id));
  inbox = next;
  updateCounters();
}

function notify(title: string): void {
  if (!settings.notifications || !Notification.isSupported()) return;
  const n = new Notification({ title: "Une IA demande votre accord", body: title, silent: false });
  n.on("click", () => void openInbox());
  n.show();
}

function updateCounters(): void {
  const total = inbox?.total ?? 0;
  app.dock?.setBadge(settings.notifications ? badgeText(total) : "");
  if (tray) {
    tray.setTitle(total > 0 ? ` ${badgeText(total)}` : "");
    tray.setToolTip(total > 0 ? `boby : ${total} à valider` : "boby");
    tray.setContextMenu(trayMenu(total));
  }
}

function trayMenu(total: number): Menu {
  return Menu.buildFromTemplate([
    { label: total > 0 ? `À valider (${total})` : "À valider", click: () => void openInbox() },
    { label: "Nouvelle demande…", accelerator: shortcutOk ? settings.shortcut : undefined, click: toggleQuickEntry },
    { type: "separator" },
    { label: "Ouvrir boby", click: () => showMain() },
    { label: "Réglages…", click: showSettings },
    { type: "separator" },
    { label: "Quitter boby", role: "quit" },
  ]);
}

// --- Menus ----------------------------------------------------------------

function refreshMenus(): void {
  Menu.setApplicationMenu(appMenu());
  updateCounters();
}

function appMenu(): Menu {
  const dev = !app.isPackaged;
  const template: MenuItemConstructorOptions[] = [
    {
      label: "boby",
      submenu: [
        { label: "À propos de boby", role: "about" },
        { type: "separator" },
        { label: "Nouvelle demande…", accelerator: shortcutOk ? settings.shortcut : undefined, click: toggleQuickEntry },
        { label: "À valider", click: () => void openInbox() },
        { label: "Réglages…", accelerator: "Command+,", click: showSettings },
        { label: "Saisir le jeton d'accès…", click: () => showTokenWindow("") },
        { type: "separator" },
        { label: "Services", role: "services" },
        { type: "separator" },
        { label: "Masquer boby", role: "hide" },
        { label: "Masquer les autres", role: "hideOthers" },
        { label: "Tout afficher", role: "unhide" },
        { type: "separator" },
        { label: "Quitter boby", role: "quit" },
      ],
    },
    {
      label: "Édition",
      submenu: [
        { label: "Annuler", role: "undo" },
        { label: "Rétablir", role: "redo" },
        { type: "separator" },
        { label: "Couper", role: "cut" },
        { label: "Copier", role: "copy" },
        { label: "Coller", role: "paste" },
        { label: "Coller et conserver le style", role: "pasteAndMatchStyle" },
        { label: "Supprimer", role: "delete" },
        { label: "Tout sélectionner", role: "selectAll" },
      ],
    },
    {
      label: "Affichage",
      submenu: [
        { label: "Recharger", role: "reload" },
        ...(dev ? [{ label: "Outils de développement", role: "toggleDevTools" } as const] : []),
        { type: "separator" },
        { label: "Taille réelle", role: "resetZoom" },
        { label: "Zoom avant", role: "zoomIn" },
        { label: "Zoom arrière", role: "zoomOut" },
        { type: "separator" },
        { label: "Plein écran", role: "togglefullscreen" },
      ],
    },
    {
      label: "Fenêtre",
      role: "windowMenu",
      submenu: [
        { label: "Réduire", role: "minimize" },
        { label: "Zoom", role: "zoom" },
        { label: "Fermer", role: "close" },
        { type: "separator" },
        { label: "boby", click: () => showMain() },
        { label: "Tout ramener au premier plan", role: "front" },
      ],
    },
    {
      label: "Aide",
      role: "help",
      submenu: [
        { label: "Ouvrir boby dans le navigateur", click: () => target && void shell.openExternal(`${target.origin}/`) },
        { label: "Afficher le journal du serveur boby", click: () => shell.showItemInFolder(logFile()) },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// --- Démarrage --------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName("boby");
  app.on("second-instance", () => showMain());
  app.on("activate", () => showMain());
  // Fenêtres fermées : l'app reste dans la barre des menus (compteur, notifications), comme Mail.
  app.on("window-all-closed", () => {});
  app.on("will-quit", () => globalShortcut.unregisterAll());
  // Le serveur démarré par l'app s'arrête proprement avec elle (jamais un serveur lancé à la main).
  let quit: "non" | "arret" | "fait" = "non";
  app.on("before-quit", (e) => {
    if (quit === "fait" || (quit === "non" && !ownsServer() && !cageWork)) return;
    // Toute demande de fermeture attend la fin de l'arrêt, sinon le SIGKILL de secours partirait avec l'app.
    e.preventDefault();
    if (quit === "arret") return;
    quit = "arret";
    cageAbort?.abort();
    void Promise.allSettled([cageWork, stopLocalServer()]).finally(() => {
      quit = "fait";
      app.quit();
    });
  });
  void app.whenReady().then(() => {
    target = parseTargetConfig(readJson("target.json"));
    servePages();
    hardenSession();
    session.defaultSession.webRequest.onCompleted({ urls: ["*://*/api/auth/logout"] }, (d) => {
      const o = logoutOrigin(d.method, d.url, d.statusCode);
      if (o) loggedOut.add(o);
    });
    wireIpc();
    settings = parseSettings(readJson("settings.json"));
    shortcutOk = registerQuickEntry(globalShortcut, settings.shortcut, toggleQuickEntry);
    if (!shortcutOk && Notification.isSupported()) {
      const n = new Notification({ title: "Raccourci indisponible", body: takenMessage(settings.shortcut) });
      n.on("click", showSettings);
      n.show();
    }
    Menu.setApplicationMenu(appMenu());
    const icon = nativeImage.createFromPath(join(ROOT, "assets", "trayTemplate.png"));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    quickWindow = createQuickWindow();
    updateCounters();
    // Lancé à l'ouverture de session : boby attend dans la barre des menus, sans fenêtre.
    const atLogin = app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin === true;
    if (!target) showChooser();
    else if (!atLogin) openTarget();
    else if (target.id === "local") void ensureLocalServer(serverGaveUp);
    void refreshInbox();
    setInterval(() => void refreshInbox(), POLL_MS);
    setInterval(() => void keepSession(), KEEP_MS);
  });
}

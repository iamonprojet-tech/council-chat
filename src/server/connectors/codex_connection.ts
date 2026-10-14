import { jsonObject, openCodexAccountRpc, type AccountRpc } from "./codex_account_rpc.ts";
import { observeCodexRateLimits } from "../usage/quotas.ts";

export interface CodexAccount {
  type: "chatgpt" | "apiKey" | "amazonBedrock";
  email?: string;
  plan?: string;
}
export interface CodexConnectionState {
  account: CodexAccount | null;
  phase: "idle" | "pending" | "connected" | "cancelled" | "expired" | "failed" | "busy";
  verificationUrl?: string;
  userCode?: string;
  expiresAt?: string;
}

function accountFrom(value: unknown): CodexAccount | null {
  const result = jsonObject(value);
  if (result.account === null) return null;
  const account = jsonObject(result.account);
  if (account.type === "apiKey" || account.type === "amazonBedrock") return { type: account.type };
  if (account.type !== "chatgpt") throw new Error("Type de compte Codex non pris en charge.");
  return {
    type: "chatgpt",
    email: typeof account.email === "string" ? account.email.slice(0, 254) : undefined,
    plan: typeof account.planType === "string" ? account.planType.slice(0, 80) : undefined,
  };
}

/** Une cérémonie personnelle, liée à la session Boby qui l'a ouverte. */
export class CodexConnection {
  private rpc: AccountRpc | undefined;
  private pending: { owner: string; loginId: string; url: string; code: string; expiresAt: number } | undefined;
  private phase: CodexConnectionState["phase"] = "idle";
  private timer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private stopped = false;
  private changed: () => void;
  private open: typeof openCodexAccountRpc;
  private lifetimeMs: number;
  private isOwnerActive: (owner: string) => boolean;
  private observedAccount: string | undefined;
  private earlyCompletion: Record<string, unknown> | undefined;

  constructor(changed: () => void, options?: { open?: typeof openCodexAccountRpc; lifetimeMs?: number; isOwnerActive?: (owner: string) => boolean }) {
    const settings = options ?? {};
    this.changed = changed;
    this.open = settings.open ?? openCodexAccountRpc;
    this.lifetimeMs = settings.lifetimeMs ?? 8 * 60_000;
    this.isOwnerActive = settings.isOwnerActive ?? (() => true);
  }

  private client(): AccountRpc {
    if (!this.rpc) {
      const generation = this.generation;
      this.rpc = this.open((method, value) => {
        if (generation !== this.generation) return;
        // Jauge d'abonnement : le transport courant pousse aussi ses quotas (usage/quotas.ts).
        if (method === "account/rateLimits/updated") { observeCodexRateLimits(value); return; }
        if (method === "boby/transportClosed" && this.pending) { this.finish("failed"); return; }
        if (method !== "account/login/completed") return;
        const data = jsonObject(value);
        if (!this.pending) { this.earlyCompletion = data; return; }
        this.complete(data);
      });
    }
    return this.rpc;
  }

  private complete(data: Record<string, unknown>): void {
    if (!this.pending || data.loginId !== this.pending.loginId) return;
    const active = this.isOwnerActive(this.pending.owner);
    this.finish(!active ? "cancelled" : data.success === true ? "connected" : "failed");
    this.changed();
  }

  private async readStatus(): Promise<CodexConnectionState> {
    const account = accountFrom(await this.client().request("account/read", { refreshToken: false }));
    const identity = JSON.stringify(account);
    if (this.observedAccount !== undefined && this.observedAccount !== identity) this.changed();
    this.observedAccount = identity;
    if (!account && this.phase === "connected") this.phase = "idle";
    return { account, phase: account ? "connected" : this.phase };
  }

  private watch(): void {
    if (!this.pending) return;
    this.timer = setTimeout(() => {
      if (!this.pending) return;
      if (!this.isOwnerActive(this.pending.owner)) this.finish("cancelled");
      else if (Date.now() >= this.pending.expiresAt) this.finish("expired");
      else this.watch();
    }, Math.min(2000, Math.max(1, this.pending.expiresAt - Date.now())));
    this.timer.unref();
  }

  private finish(phase: CodexConnectionState["phase"]): void {
    clearTimeout(this.timer);
    this.pending = undefined;
    this.earlyCompletion = undefined;
    this.phase = phase;
    this.generation++;
    this.rpc?.close();
    this.rpc = undefined;
  }

  private async serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      if (this.stopped) throw new Error("Connexion arrêtée.");
      try { return await run(); }
      catch (error) { this.finish("failed"); throw error; }
      finally {
        if (!this.pending) { this.rpc?.close(); this.rpc = undefined; }
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }

  status(owner: string): Promise<CodexConnectionState> {
    return this.serial(async () => {
      if (this.pending) {
        if (this.pending.owner !== owner) return { account: null, phase: "busy" };
        return { account: null, phase: "pending", verificationUrl: this.pending.url, userCode: this.pending.code, expiresAt: new Date(this.pending.expiresAt).toISOString() };
      }
      return this.readStatus();
    });
  }

  start(owner: string, reconnect?: boolean): Promise<CodexConnectionState> {
    return this.serial(async () => {
      if (this.pending) {
        if (this.pending.owner !== owner) return { account: null, phase: "busy" };
        return { account: null, phase: "pending", verificationUrl: this.pending.url, userCode: this.pending.code, expiresAt: new Date(this.pending.expiresAt).toISOString() };
      }
      const { account } = await this.readStatus();
      // Un clic répété ne remplace jamais un compte serveur déjà connecté.
      if (account && !reconnect) return { account, phase: "connected" };
      this.changed();
      const result = jsonObject(await this.client().request("account/login/start", { type: "chatgptDeviceCode" }));
      if (result.type !== "chatgptDeviceCode" || typeof result.loginId !== "string" || result.loginId.length > 200 ||
          typeof result.verificationUrl !== "string" || typeof result.userCode !== "string" || !/^[A-Z0-9-]{4,32}$/i.test(result.userCode)) {
        throw new Error("Parcours de connexion Codex incompatible.");
      }
      const url = new URL(result.verificationUrl);
      if (url.origin !== "https://auth.openai.com" || url.pathname !== "/codex/device" || url.search || url.hash || url.username || url.password) {
        throw new Error("Adresse de connexion Codex non reconnue.");
      }
      this.pending = { owner, loginId: result.loginId, url: url.href, code: result.userCode, expiresAt: Date.now() + this.lifetimeMs };
      this.phase = "pending";
      if (this.earlyCompletion?.loginId === result.loginId) { this.complete(this.earlyCompletion); return this.readStatus(); }
      this.earlyCompletion = undefined;
      this.watch();
      return { account: null, phase: "pending", verificationUrl: url.href, userCode: result.userCode, expiresAt: new Date(this.pending.expiresAt).toISOString() };
    });
  }

  cancel(owner: string): Promise<CodexConnectionState> {
    return this.serial(async () => {
      if (this.pending && this.pending.owner !== owner) return { account: null, phase: "busy" };
      if (!this.pending) {
        const current = await this.readStatus();
        if (current.account) return current;
      }
      if (this.pending) {
        try {
          const result = jsonObject(await this.client().request("account/login/cancel", { loginId: this.pending.loginId }));
          if (this.phase === "connected") return this.readStatus();
          if (result.status === "notFound") { this.finish("idle"); return this.readStatus(); }
          if (result.status !== "canceled") throw new Error("Annulation Codex non confirmée.");
        } catch (error) {
          if (this.phase === "connected") return this.readStatus();
          throw error;
        }
      }
      this.finish("cancelled");
      return this.readStatus();
    });
  }

  close(): void { this.stopped = true; this.finish("cancelled"); }
}

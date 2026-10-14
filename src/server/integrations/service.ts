// PR-OMEGA PR-3 v0.88.0 — Service intégrations.
//
// API publique :
//   - listAll() : retourne le catalogue + status de connexion (creds présents)
//   - storeFields(id, fields) : stocke (chiffré AES-256-GCM via PR-1)
//   - testConnection(id) : ping l'endpoint test_endpoint pour valider creds
//   - invokeTool(spec_id, tool_name, args, user_id) : dispatch vers client

import { insertAuditEvent } from "../db.ts";
import {
  getCredentialValue,
  storeCredential,
  deleteCredential,
  listCredentialsForUser,
} from "../mcp/gateway/credentials.ts";
import {
  getIntegration,
  listIntegrations,
  type IntegrationSpec,
} from "./catalog.ts";
import * as slack from "./clients/slack.ts";
import * as telegram from "./clients/telegram.ts";
import * as pennylane from "./clients/pennylane.ts";
import { externalWriteRefusal } from "../broker/last_point.ts";

export interface IntegrationStatus {
  spec: IntegrationSpec;
  configured: boolean;
  fields_present: string[];
  fields_missing: string[];
}

export function listStatusForUser(user_id: string): IntegrationStatus[] {
  const creds = listCredentialsForUser(user_id);
  return listIntegrations().map((spec) => {
    const fields_present = spec.fields
      .filter((f) =>
        creds.some(
          (c) => c.service_name === spec.id && c.field_name === f.name,
        ) && Boolean(getCredentialValue(user_id, spec.id, f.name)?.trim()),
      )
      .map((f) => f.name);
    const fields_missing = spec.fields
      .filter((f) => f.required && !fields_present.includes(f.name))
      .map((f) => f.name);
    return {
      spec,
      configured: fields_missing.length === 0,
      fields_present,
      fields_missing,
    };
  });
}

export function storeFields(
  user_id: string,
  spec_id: string,
  fields: Record<string, string>,
): { ok: boolean; error?: string; stored: string[] } {
  const spec = getIntegration(spec_id);
  if (!spec) return { ok: false, error: "unknown integration", stored: [] };
  const stored: string[] = [];
  for (const f of spec.fields) {
    const value = typeof fields[f.name] === "string" ? fields[f.name].trim() : "";
    if (value.length > 0) {
      storeCredential({
        user_id,
        service_name: spec_id,
        field_name: f.name,
        value,
      });
      stored.push(f.name);
    }
  }
  if (stored.length === 0) {
    return { ok: false, error: "aucun identifiant non vide fourni", stored };
  }
  insertAuditEvent("integrations.creds.stored", "integrations", {
    user_id,
    integration_id: spec_id,
    fields_stored: stored,
  });
  return { ok: true, stored };
}

export function deleteFields(
  user_id: string,
  spec_id: string,
): { ok: boolean; deleted: number } {
  const spec = getIntegration(spec_id);
  if (!spec) return { ok: false, deleted: 0 };
  let deleted = 0;
  for (const f of spec.fields) {
    if (deleteCredential(user_id, spec_id, f.name)) deleted++;
  }
  insertAuditEvent("integrations.creds.deleted", "integrations", {
    user_id,
    integration_id: spec_id,
    deleted,
  });
  return { ok: true, deleted };
}

export async function testConnection(
  user_id: string,
  spec_id: string,
): Promise<{ ok: boolean; error?: string; details?: unknown }> {
  const spec = getIntegration(spec_id);
  if (!spec) return { ok: false, error: "unknown integration" };
  if (spec.status !== "live") {
    return { ok: false, error: `integration status=${spec.status}` };
  }
  try {
    // Pas de champ `details` (fix audit info-disclosure) : il renvoyait la réponse
    // API brute (team_id/bot_id/factures…) au client. On ne garde que ok + error.
    let r: { ok: boolean; error?: string };
    if (spec_id === "slack") {
      const tok = getCredentialValue(user_id, "slack", "bot_token");
      if (!tok) return { ok: false, error: "bot_token absent" };
      const resp = await slack.authTest(tok);
      r = { ok: resp.ok, error: resp.error };
    } else if (spec_id === "telegram") {
      const tok = getCredentialValue(user_id, "telegram", "bot_token");
      if (!tok) return { ok: false, error: "bot_token absent" };
      const resp = await telegram.getMe(tok);
      r = { ok: resp.ok, error: resp.description };
    } else if (spec_id === "pennylane") {
      const tok = getCredentialValue(user_id, "pennylane", "api_token");
      if (!tok) return { ok: false, error: "api_token absent" };
      const resp = await pennylane.listInvoices(tok, { limit: 1 });
      r = { ok: resp.ok, error: resp.error };
    } else {
      return { ok: false, error: "test not implemented for this spec" };
    }
    insertAuditEvent("integrations.test", "integrations", {
      user_id,
      integration_id: spec_id,
      ok: r.ok,
    });
    return r;
  } catch (err) {
    // Erreur détaillée loggée côté serveur, message générique au client (fix audit) :
    // évite de fuiter des traces réseau/SyntaxError révélant l'infra.
    insertAuditEvent("integrations.test.error", "integrations", {
      user_id,
      integration_id: spec_id,
      error: (err as Error)?.message ?? String(err),
    });
    return { ok: false, error: "integration test failed" };
  }
}

export interface InvokeInput {
  user_id: string;
  spec_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  onEffectStarted?: () => void;
}

export async function invokeTool(
  input: InvokeInput,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const spec = getIntegration(input.spec_id);
  if (!spec) return { ok: false, error: "unknown integration" };
  if (spec.status !== "live") {
    return { ok: false, error: `integration status=${spec.status}` };
  }
  // Spec 025 §5.4 : dernier point avant le client du fournisseur (identifiant du registre : `<intégration>.<outil>`).
  const toolId = input.tool_name.includes(".") ? input.tool_name : `${input.spec_id}.${input.tool_name}`;
  const lastPoint = externalWriteRefusal(input.spec_id, toolId, "integrations.invoke");
  if (lastPoint) return { ok: false, error: lastPoint };

  try {
    if (input.spec_id === "slack") {
      const tok = getCredentialValue(input.user_id, "slack", "bot_token");
      if (!tok) return { ok: false, error: "bot_token absent" };
      if (input.tool_name === "slack.post_message" || input.tool_name === "post_message") {
        const a = input.args as { channel?: string; text?: string; thread_ts?: string };
        const r = await slack.postMessage(tok, {
          channel: a.channel ?? "",
          text: a.text ?? "",
          thread_ts: a.thread_ts,
        }, input.onEffectStarted);
        return { ok: r.ok, data: r, error: r.error };
      }
      if (input.tool_name === "slack.list_channels" || input.tool_name === "list_channels") {
        const r = await slack.listChannels(
          tok,
          input.args as { types?: string; limit?: number },
          input.onEffectStarted,
        );
        return { ok: r.ok, data: r, error: r.error };
      }
    } else if (input.spec_id === "telegram") {
      const tok = getCredentialValue(input.user_id, "telegram", "bot_token");
      const fallback_chat = getCredentialValue(input.user_id, "telegram", "default_chat_id");
      if (!tok) return { ok: false, error: "bot_token absent" };
      if (input.tool_name === "telegram.send_message" || input.tool_name === "send_message") {
        const a = input.args as { chat_id?: string | number; text?: string; parse_mode?: "Markdown" | "HTML" };
        const chat_id = a.chat_id ?? fallback_chat ?? "";
        if (!chat_id) return { ok: false, error: "chat_id requis (ou default_chat_id stocké)" };
        const r = await telegram.sendMessage(tok, {
          chat_id,
          text: a.text ?? "",
          parse_mode: a.parse_mode,
        }, input.onEffectStarted);
        return { ok: r.ok, data: r, error: r.description };
      }
    } else if (input.spec_id === "pennylane") {
      const tok = getCredentialValue(input.user_id, "pennylane", "api_token");
      if (!tok) return { ok: false, error: "api_token absent" };
      if (input.tool_name === "pennylane.list_invoices" || input.tool_name === "list_invoices") {
        const r = await pennylane.listInvoices(
          tok,
          input.args as { limit?: number; page?: number },
          input.onEffectStarted,
        );
        return { ok: r.ok, data: r.data, error: r.error };
      }
      if (
        input.tool_name === "pennylane.create_draft_invoice" ||
        input.tool_name === "create_draft_invoice"
      ) {
        const r = await pennylane.createDraftInvoice(
          tok,
          input.args as {
            customer_id: number;
            line_items: { label: string; quantity: number; unit_amount: number; vat_rate?: string }[];
            invoice_date?: string;
            deadline?: string;
          },
          input.onEffectStarted,
        );
        return { ok: r.ok, data: r.data, error: r.error };
      }
    }
    return { ok: false, error: `tool ${input.tool_name} not handled for ${input.spec_id}` };
  } catch (err) {
    // Détail loggé serveur, message générique au client (fix audit info-disclosure).
    insertAuditEvent("integrations.invoke.error", "integrations", {
      user_id: input.user_id,
      integration_id: input.spec_id,
      tool_name: input.tool_name,
      error: (err as Error)?.message ?? String(err),
    });
    return { ok: false, error: "integration call failed" };
  }
}

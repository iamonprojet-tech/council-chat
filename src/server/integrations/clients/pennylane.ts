// PR-OMEGA PR-3 — Client minimal Pennylane (compta FR).
//
// API publique : https://app.pennylane.com/api/external/v2/
// Auth : header "Authorization: Bearer <token>" (Public API token).

const BASE = "https://app.pennylane.com/api/external/v2";

interface PennylaneResponse {
  ok: boolean;
  error?: string;
  data?: unknown;
}

async function pnyCall(
  token: string,
  path: string,
  init: { method: "GET" | "POST"; body?: Record<string, unknown> } = { method: "GET" },
  onEffectStarted?: () => void,
): Promise<PennylaneResponse> {
  const body = init.body ? JSON.stringify(init.body) : undefined;
  const signal = AbortSignal.timeout(20_000);
  onEffectStarted?.();
  const res = await fetch(`${BASE}/${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body,
    signal,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false, error: `HTTP ${res.status}: ${txt.slice(0, 300)}` };
  }
  const data = (await res.json()) as unknown;
  return { ok: true, data };
}

export async function listInvoices(
  token: string,
  args: { limit?: number; page?: number } = {},
  onEffectStarted?: () => void,
): Promise<PennylaneResponse> {
  const params = new URLSearchParams();
  params.set("per_page", String(Math.min(100, Math.max(1, args.limit ?? 25))));
  if (args.page) params.set("page", String(args.page));
  return pnyCall(token, `customer_invoices?${params.toString()}`, undefined, onEffectStarted);
}

export async function createDraftInvoice(
  token: string,
  args: {
    customer_id: number;
    line_items: { label: string; quantity: number; unit_amount: number; vat_rate?: string }[];
    invoice_date?: string;
    deadline?: string;
  },
  onEffectStarted?: () => void,
): Promise<PennylaneResponse> {
  if (!args.customer_id || !Array.isArray(args.line_items) || args.line_items.length === 0) {
    return { ok: false, error: "customer_id + line_items requis" };
  }
  return pnyCall(token, "customer_invoices", {
    method: "POST",
    body: {
      invoice: {
        customer_id: args.customer_id,
        draft: true,
        invoice_lines_attributes: args.line_items.map((l) => ({
          label: l.label,
          quantity: l.quantity,
          unit_amount: l.unit_amount,
          ...(l.vat_rate ? { vat_rate: l.vat_rate } : {}),
        })),
        ...(args.invoice_date ? { invoice_date: args.invoice_date } : {}),
        ...(args.deadline ? { deadline: args.deadline } : {}),
      },
    },
  }, onEffectStarted);
}

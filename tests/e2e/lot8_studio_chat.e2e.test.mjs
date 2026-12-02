// LOT 8 — éditeur, missions du moteur, fil de discussion, composer et coquille
// claude.ai. Scénarios centrés sur les états que la campagne n'atteignait pas :
// plan de mission illisible, coloration syntaxique sans grammaire, garde-fou
// de coût avant envoi, archivage d'une conversation, piège de focus d'un
// dialogue qui vient d'être démonté.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8871, fixtureConnector: true });
}, { timeout: 240_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function connector(id, overrides = {}) {
  return {
    id,
    displayName: id,
    kind: "cli",
    enabled: true,
    tier: 1,
    health: { ok: true, cooldownUntil: 0, lastCheck: "2026-08-15T12:00:00.000Z" },
    ...overrides,
  };
}

const CONV = {
  id: "conv-a",
  title: "ConvAlpha",
  mode: "direct",
  context_path: null,
  project_id: null,
  created_at: "2026-08-15T12:00:00.000Z",
  updated_at: "2026-08-15T12:00:00.000Z",
};

async function mockConversations(p, messages = []) {
  await p.route("**/api/conversations**", (route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET") return route.continue();
    if (/\/api\/conversations\/?(\?|$)/.test(url)) return json(route, { conversations: [CONV] });
    if (url.includes("/api/conversations/conv-a")) return json(route, { conversation: CONV, messages });
    return route.continue();
  });
}

async function mockConnectors(p, connectors) {
  await p.route("**/api/connectors", (route) => json(route, { tier2Enabled: false, connectors }));
}

describe("lot8 — missions du moteur", () => {
  it("propose le plan à juger quand il est lisible, et bloque l'approbation sinon", async () => {
    const decisions = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        await p.route("**/api/engine/runs**", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          return json(route, {
            ok: true,
            runs: [
              {
                id: "run-lisible", goal: "Livrer la page d'accueil", status: "awaiting_plan_approval",
                phase: "plan", test_mode: false, plan_preview: "1. lire le dépôt\n2. écrire le test",
                access_mode: "READ_ONLY",
                error: null, patch_proposal_id: null, identity_badge: null,
                created_at: "2026-08-15T12:00:00.000Z",
              },
              {
                id: "run-illisible", goal: "Migrer la base", status: "awaiting_plan_approval",
                phase: "plan", test_mode: false, plan_preview: "",
                access_mode: "WRITE",
                error: null, patch_proposal_id: null, identity_badge: null,
                created_at: "2026-08-15T12:00:00.000Z",
              },
            ],
          });
        });
        await p.route("**/api/engine/runs/*/decide", (route) => {
          decisions.push(route.request().url());
          return json(route, { ok: true });
        });
      },
    });
    try {
      await goTo(page, "Missions");
      const panel = page.locator(".cc-panel");
      await panel.waitFor({ timeout: 30_000 });

      // Run avec plan : le plan est offert à la lecture, tel quel.
      const preview = page.locator("details.engine-plan-preview");
      await preview.first().waitFor({ timeout: 20_000 });
      assert.equal(await preview.count(), 1);
      assert.match(await preview.locator("pre").textContent(), /1\. lire le dépôt/);
      assert.equal(await preview.locator("summary").textContent(), "Plan à juger");
      await page.getByText("Frontière : lecture seule", { exact: true }).waitFor({ timeout: 10_000 });
      await page.getByText("Frontière : écriture autorisée", { exact: true }).waitFor({ timeout: 10_000 });

      // Run sans plan : l'UI le dit et interdit l'approbation plutôt que de
      // faire approuver à l'aveugle.
      await page.getByText("Plan illisible — approbation bloquée. Rafraîchis ou refuse ce run.", { exact: true })
        .waitFor({ timeout: 10_000 });
      const approveButtons = page.locator("button.wf-banner__btn-approve");
      assert.equal(await approveButtons.count(), 2);
      assert.equal(await approveButtons.nth(0).isDisabled(), false);
      assert.equal(await approveButtons.nth(1).isDisabled(), true);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — fil de discussion : blocs de code", () => {
  it("colore ce qu'il sait colorer, rend le reste en texte brut et étiquette la langue", async () => {
    const messages = [
      {
        id: "m1",
        conversation_id: "conv-a",
        role: "assistant",
        author_id: "claude",
        author_name: "Claude",
        tier: 1,
        round: 0,
        content: "```javascript\nconst answer = 42;\n```\n\n```brainfuck\n+++[->+++<]\n```\n\n```\nsans langue\n```",
        // Les trois clôtures passent par le composant de bloc de code ; celle
        // sans langage garde un rendu texte sûr et une étiquette générique.
        status: "done",
        meta: {},
        thinking: null,
        created_at: "2026-08-15T12:00:00.000Z",
      },
    ];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p, messages);
      },
    });
    try {
      await page.locator("button.bclaude__conv").filter({ hasText: "ConvAlpha" }).first().click();
      const blocks = page.locator(".codeblock");
      await blocks.first().waitFor({ timeout: 60_000 });
      assert.equal(await blocks.count(), 3);
      assert.deepEqual(
        await page.locator(".codeblock__lang").allTextContents(),
        ["javascript", "brainfuck", "code"],
      );
      assert.equal(
        await page.locator(".codeblock").nth(2).locator("code").textContent(),
        "sans langue",
      );

      // La grammaire javascript est chargée à la demande : une fois là, le
      // bloc porte de vrais jetons colorés.
      await page.locator(".codeblock").nth(0).locator("code .hljs-keyword").first()
        .waitFor({ timeout: 20_000 });
      assert.equal(
        await page.locator(".codeblock").nth(0).locator("code").textContent(),
        "const answer = 42;",
      );

      // Sans grammaire : aucun jeton inventé, le texte reste intact.
      const unknown = page.locator(".codeblock").nth(1).locator("code");
      assert.equal(await unknown.locator("span").count(), 0);
      assert.equal(await unknown.textContent(), "+++[->+++<]");
      assert.equal(await unknown.getAttribute("class"), "hljs language-brainfuck");
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — composer : garde-fou de coût", () => {
  it("demande confirmation au-dessus du seuil, respecte l'annulation et le piège de focus", async () => {
    // Dix prises de parole dépassent le seuil de coût avec un message autorisé (< 16 000 caractères).
    const longPrompt = "x".repeat(12_000);
    const sends = [];
    let liveSocket;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        p.on("websocket", socket => {
          liveSocket = socket;
          socket.on("framesent", frame => {
            const command = JSON.parse(String(frame.payload));
            if (command.type === "send") sends.push(command);
          });
        });

        const model = "claude-sonnet-5-5";
        await mockConnectors(p, [connector("claude", { models: { default: model, recommended: model, options: [{ id: model, label: "Sonnet" }] } }), connector("codex")]);
      },
    });
    try {
      await page.getByRole("button", { name: "Nouvelle demande", exact: true })
        .filter({ has: page.locator("kbd") }).click();
      await page.locator(".bclaude__dock .v2-route").waitFor();
      await page.keyboard.press("ControlOrMeta+Shift+M");
      const picker = page.getByRole("dialog", { name: "Choisir les IA" });
      const codex = picker.getByRole("option", { name: /codex/i });
      if (await codex.getAttribute("aria-selected") === "true") await codex.click();
      const claude = picker.getByRole("option", { name: /claude/i });
      if (await claude.getAttribute("aria-selected") !== "true") await claude.click();
      assert.equal(await claude.getAttribute("aria-selected"), "true");
      await picker.getByRole("button", { name: "Mode et réglages" }).click();
      const settings = page.getByRole("region", { name: "Réglages avancés" });
      await settings.getByRole("group", { name: "Mode de session" }).getByRole("button", { name: /^Discussion/ }).click();
      await settings.getByLabel(/^Prises de parole max : \d+$/).fill("10");
      await settings.getByText("Prises de parole max : 10", { exact: true }).waitFor();
      await settings.getByRole("button", { name: "Fermer les réglages avancés" }).click();

      const textarea = page.locator(".bclaude__dock textarea").first();
      await textarea.fill(longPrompt);
      await textarea.press("Enter");

      const dialog = page.getByRole("dialog", { name: "Confirmer le coût estimé" });
      await dialog.waitFor({ timeout: 20_000 });
      const described = await dialog.getAttribute("aria-describedby");
      const description = await page.locator(`#${described}`).textContent();
      assert.match(description, /appels? de modèle/);
      assert.match(description, /Envoyer quand même \?/);

      // Annuler : le texte reste dans le composer, rien n'est envoyé.
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(await textarea.inputValue(), longPrompt);
      assert.equal(sends.length, 0);

      // Où le focus retombe-t-il ? Constat mesuré, pas comportement souhaité :
      // le focus quitte le dialogue et n'est retenu par aucun dialogue.
      const afterClose = await page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? null,
        inDialog: document.activeElement?.closest(".boby-dialog") !== null &&
          document.activeElement?.closest(".boby-dialog") !== undefined,
      }));
      assert.equal(afterClose.inDialog, false);
      assert.notEqual(afterClose.tag, null);

      // Re-déclenchement puis confirmation : le composer est vidé.
      await textarea.press("Enter");
      await dialog.waitFor({ timeout: 20_000 });

      assert.ok(liveSocket, "connexion de la discussion active");
      const stored = liveSocket.waitForEvent("framereceived", {
        predicate: frame => {
          const event = JSON.parse(String(frame.payload));
          return event.type === "message.created" && event.message.role === "user" && event.message.content === longPrompt;
        },
        timeout: 15_000,
      });
      await Promise.all([stored, dialog.getByRole("button", { name: "Envoyer", exact: true }).click()]);
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      // Une seule commande doit quitter le navigateur avec le texte confirmé.
      await page.waitForFunction(() => document.querySelector(".bclaude__dock textarea")?.value === "", undefined, { timeout: 15_000 });
      assert.equal(await textarea.inputValue(), "");
      assert.equal(sends.length, 1);
      assert.equal(sends[0].text, longPrompt);
      assert.deepEqual(sends[0].participantIds, ["claude"]);
      const persisted = await page.request.get(harness.baseUrl + "/api/conversations/" + sends[0].conversationId);
      assert.equal(persisted.status(), 200);
      const { messages } = await persisted.json();
      assert.equal(messages.filter(message => message.role === "user" && message.content === longPrompt).length, 1);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — dialogue applicatif sans cible focalisable", () => {
  it("avale Tab au lieu de laisser le focus filer dans la page pendant l'opération", async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        // La révocation reste en vol : le dialogue passe en `busy`, ses deux
        // boutons deviennent `disabled` et il n'a aucun enfant focalisable.
        await p.route("**/api/tools/registry**", (route) => json(route, {
          tools: [{
            id: "slack.post", server_id: "slack", name: "slack.post",
            description: "Publie un message Slack.", status: "ready",
            credential_only: true, verified: true,
          }],
        }));
        await p.route("**/api/tools/credentials", async (route) => {
          if (route.request().method() !== "DELETE") return route.continue();
          await held;
          return json(route, { ok: true, deleted: 1 });
        });
      },
    });
    try {
      await goTo(page, "Connecteurs");
      await page.getByRole("heading", { name: "Services branchés" }).waitFor({ timeout: 30_000 });

      await page.getByRole("button", { name: /^Révoquer / }).first().click();
      const dialog = page.getByRole("dialog", { name: "Révoquer ces identifiants ?" });
      await dialog.waitFor({ timeout: 10_000 });
      const confirm = dialog.getByRole("button", { name: "Révoquer", exact: true });
      const cancel = dialog.getByRole("button", { name: "Annuler", exact: true });
      assert.equal(await confirm.isDisabled(), false);

      await confirm.click();
      // Opération en cours : plus rien n'est focalisable dans le dialogue.
      await page.waitForFunction(
        () => [...document.querySelectorAll(".boby-dialog button")].every((b) => b.disabled),
        null,
        { timeout: 10_000 },
      );
      assert.equal(await cancel.isDisabled(), true);

      const trapped = await page.evaluate(() => {
        const before = document.activeElement;
        const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
        document.dispatchEvent(event);
        return { prevented: event.defaultPrevented, focusMoved: document.activeElement !== before };
      });
      assert.equal(trapped.prevented, true, "Tab devait être annulé : aucune cible focalisable");
      assert.equal(trapped.focusMoved, false);
      // Le dialogue est toujours là, l'opération n'a pas été abandonnée.
      assert.equal(await dialog.count(), 1);
    } finally {
      release();
      await ctx.close();
    }
  });
});

describe("lot8 — coquille claude.ai", () => {
  it("ferme le panneau système par l'arrière-plan comme par la croix", async () => {
    // La croix et l'arrière-plan du panneau système ne sont rendus visibles
    // qu'en dessous de 900 px (claude.css:412-413 les masque au-delà).
    const { ctx, page } = await harness.newPage({
      width: 820,
      height: 900,
      beforeGoto: async (p) => { await mockConversations(p); },
    });
    try {
      const open = page.getByRole("button", { name: "Afficher le panneau système" });
      await open.click();
      const aside = page.locator("aside.bclaude__sys");
      await aside.waitFor({ timeout: 20_000 });

      // Croix dédiée.
      await page.locator("button.bclaude__sys-close").click();
      await aside.waitFor({ state: "hidden", timeout: 10_000 });

      // Arrière-plan : même effet, sans piéger l'utilisateur dans le panneau.
      await open.click();
      await aside.waitFor({ timeout: 10_000 });
      await page.locator("button.bclaude__sys-backdrop").click({ position: { x: 4, y: 4 } });
      await aside.waitFor({ state: "hidden", timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });

  it("demande confirmation avant d'archiver une conversation et sait renoncer", async () => {
    const archived = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        await p.route("**/api/conversations/conv-a/archive", (route) => {
          archived.push(route.request().method());
          return json(route, { ok: true });
        });
      },
    });
    try {
      const menu = page.getByRole("button", { name: "Actions sur « ConvAlpha »" }).first();
      await menu.waitFor({ timeout: 30_000 });
      await menu.click();
      await page.getByRole("menuitem", { name: /Archiver/ }).click();

      // Le clic sur « Archiver » n'archive rien : il ouvre une confirmation.
      const confirmGroup = page.getByRole("group", { name: "Confirmer l'archivage de ConvAlpha" });
      await confirmGroup.waitFor({ timeout: 10_000 });
      assert.equal(await confirmGroup.getByText("Retirer de la liste ?", { exact: true }).count(), 1);
      assert.equal(archived.length, 0);

      // Renoncer referme la confirmation sans quitter le menu.
      await confirmGroup.getByRole("button", { name: "Annuler", exact: true }).click();
      await confirmGroup.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(archived.length, 0);
      assert.equal(await page.getByRole("menuitem", { name: /Archiver/ }).count(), 1);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — éditeur boby", () => {
  const FILES = {
    "src/app.ts": "export const app = 'boby';\n",
    "src/other.ts": "export const other = 2;\n",
  };

  async function mockEditor(p, { writes = [] } = {}) {
    await p.route(/\/api\/editor\/tree(?:\?|$)/, (route) => json(route, {
      tree: [{
        name: "src", path: "src", type: "dir",
        children: Object.keys(FILES).map((path) => ({ name: path.slice(4), path, type: "file" })),
      }],
    }));
    await p.route(/\/api\/editor\/file(?:\?|$)/, (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        writes.push(request.postDataJSON());
        return json(route, { ok: true });
      }
      const path = new URL(request.url()).searchParams.get("path") ?? "";
      return json(route, { content: FILES[path] ?? "" });
    });
    await p.route(/\/api\/editor\/ai-edit(?:\?|$)/, (route) =>
      json(route, { edited: "export const app = 'boby-monstre';\n" }));
    return writes;
  }

  it("ouvre une seule fois le même fichier, sait ignorer une proposition IA et crée un fichier", async () => {
    const writes = [];
    const reads = [];
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (p) => {
        await mockConversations(p);
        p.on("request", (r) => {
          const url = new URL(r.url());
          if (url.pathname === "/api/editor/file" && r.method() === "GET") reads.push(url.searchParams.get("path"));
        });
        await mockEditor(p, { writes });
      },
    });
    try {
      await page.getByRole("complementary", { name: "Navigation principale" }).getByRole("button", { name: "Studio", exact: true }).click();
      // Variante pleine page : le titre est un <h1>, pas un <h2> embarqué.
      await page.getByRole("heading", { level: 1, name: "Éditeur boby" }).waitFor({ timeout: 30_000 });

      await page.getByText("app.ts", { exact: true }).click();
      await page.getByText("Ouvert : src/app.ts", { exact: false }).waitFor({ timeout: 15_000 });
      assert.deepEqual(reads, ["src/app.ts"]);

      // Re-cliquer le fichier DÉJÀ ouvert ne relit rien.
      await page.getByText("app.ts", { exact: true }).click();
      await page.waitForTimeout(600);
      assert.deepEqual(reads, ["src/app.ts"]);

      // Proposition IA : « Ignorer » la retire sans toucher au code affiché.
      await page.getByLabel("IA boby — édite ce fichier").fill("renomme la constante");
      await page.getByRole("button", { name: /Demander à l'IA/ }).click();
      await page.getByText("boby-monstre", { exact: false }).waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: /Ignorer/ }).click();
      await page.waitForTimeout(400);
      assert.equal(await page.getByText("boby-monstre", { exact: false }).count(), 0);

      // Création de fichier : modale dédiée, chemin obligatoire, annulation
      // possible, puis écriture réelle.
      await page.getByRole("button", { name: /Nouveau/ }).click();
      const modal = page.getByRole("dialog", { name: "Nouveau fichier" });
      await modal.waitFor({ timeout: 10_000 });
      const label = modal.getByText("Chemin du fichier", { exact: true });
      const pathInput = modal.locator("input").first();
      assert.equal(await label.getAttribute("for"), await pathInput.getAttribute("id"));
      // Chemin vide → création interdite.
      await pathInput.fill("   ");
      assert.equal(await modal.getByRole("button", { name: "Créer", exact: true }).isDisabled(), true);

      await modal.getByRole("button", { name: "Annuler", exact: true }).click();
      await modal.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(writes.length, 0);

      await page.getByRole("button", { name: /Nouveau/ }).click();
      await modal.waitFor({ timeout: 10_000 });
      await modal.locator("input").first().fill("src/lib/util.ts");
      assert.equal(await modal.getByRole("button", { name: "Créer", exact: true }).isDisabled(), false);
      await modal.getByRole("button", { name: "Créer", exact: true }).click();
      await page.waitForTimeout(1000);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].path, "src/lib/util.ts");
    } finally {
      await ctx.close();
    }
  });
});

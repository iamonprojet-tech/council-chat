#!/usr/bin/env node
// Rendu SSR réel des modules UI, exécuté DANS UN PROCESS DÉDIÉ.
//
// Vite charge une version transformée des sources sous la MÊME URL de fichier
// que Node : sa carte V8 ne prouve fidèlement que le CHARGEMENT du module. Le
// process est donc lancé avec l'instrumentation Vite active, et verse au
// rapport UI une couverture attribuée à la source d'origine — c'est elle qui
// fait foi pour tout ce qui est exécuté.
//
// Sortie : un JSON { exportCounts, renders } écrit dans le fichier passé en
// premier argument — jamais sur stdout, que Vite utilise pour ses propres
// messages — et consommé par tests/server/coverage_99_ui_module_load.test.ts.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { persistIstanbulCoverage } from "../e2e/coverage.mjs";

const MODULE_PATHS = [
  "/App.tsx",
  "/components/AppDialog.tsx",
  "/components/AgenticRunsPanel.tsx",
  "/components/ToolResults.tsx",
  "/components/ChatThread.tsx",
  "/components/ClassroomPanel.tsx",
  "/components/CommandCenter.tsx",
  "/components/Composer.tsx",
  "/components/ConnectorsAdmin.tsx",
  "/components/ConnectorsMarketplace.tsx",
  "/components/DevStudioPanel.tsx",
  "/components/EditorPanel.tsx",
  "/components/McpPanel.tsx",
  "/components/ProjectDashboard.tsx",
  "/components/Statusbar.tsx",
  "/components/UsageChart.tsx",
  "/components/PushNotificationsPanel.tsx",
  "/components/SettingsPanel.tsx",
  "/components/WorkflowApprovalBanner.tsx",
  "/components/QuestionBanner.tsx",
  "/components/AskHumanSettings.tsx",
  "/components/claude/ClaudeShell.tsx",
  "/components/cockpit/ProjectMemoryPanel.tsx",
  "/lib/mcp_admin_honesty.ts",
  "/lib/api.ts",
  "/lib/useDrawerFocus.ts",
  "/pages/Settings/Council.tsx",
];

const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
try {
  const loadedModules = new Map();
  const exportCounts = {};
  for (const modulePath of MODULE_PATHS) {
    const loaded = await server.ssrLoadModule(modulePath);
    loadedModules.set(modulePath, loaded);
    exportCounts[modulePath] = Object.keys(loaded).length;
  }

  const render = (modulePath, exportName, props) => {
    const Component = loadedModules.get(modulePath)?.[exportName];
    if (typeof Component !== "function") {
      throw new Error(`${modulePath}:${exportName} n'est pas un composant`);
    }
    return renderToStaticMarkup(createElement(Component, props));
  };

  // Two real server renders with the same project key cannot share a draft.
  const editorSessions = await server.ssrLoadModule("/lib/editor_session.ts");
  let updateServerSession;
  const SessionProbe = () => {
    const { value, update } = editorSessions.useEditorSession("same-ssr-project");
    updateServerSession = update;
    return createElement("span", null, value.dirty ? value.code : "SSR initial propre");
  };
  assert.match(renderToStaticMarkup(createElement(SessionProbe)), /SSR initial propre/);
  updateServerSession("code", "draft-from-another-request");
  updateServerSession("dirty", true);
  assert.equal(editorSessions.hasUnsavedEditorSessions(), false);
  const secondServerRender = renderToStaticMarkup(createElement(SessionProbe));
  assert.match(secondServerRender, /SSR initial propre/);
  assert.doesNotMatch(secondServerRender, /draft-from-another-request/);

  const EditorWithoutProps = () => loadedModules.get("/components/EditorPanel.tsx").EditorPanel();
  const editorWithoutProps = renderToStaticMarkup(createElement(EditorWithoutProps));
  assert.match(editorWithoutProps, /Aucun fichier ouvert/);
  const renders = {
    editorWithoutProps,
    toolResults: render("/components/ToolResults.tsx", "ToolResults", { runId: "ssr-result", revision: "0" }),
    agenticRunsPanel: render("/components/AgenticRunsPanel.tsx", "AgenticRunsPanel", {
      onClose: () => {},
    }),
    devStudioPanel: render("/components/DevStudioPanel.tsx", "DevStudioPanel", {
      conversationId: null,
      currentProject: null,
      connectors: [],
      wsConnected: false,
      refreshTick: 0,
      onStarted: () => {},
      onOpenConnectors: () => {},
    }),
    devStudioPanelWithProject: render("/components/DevStudioPanel.tsx", "DevStudioPanel", {
      conversationId: "conv-ssr",
      currentProject: { id: "proj-ssr", name: "Projet SSR", root_path: "/tmp/proj-ssr", color: "#5b8def" },
      // Un agent utilisable et un agent désactivé : `isConnectorSelectable` est
      // la vraie primitive appelée par le filtre du studio, sur ses deux issues.
      // `cooldownUntil` absent ⇒ comparaison à `Date.now()` déterministe.
      connectors: [
        {
          id: "agent-ok",
          displayName: "Agent OK",
          tier: 1,
          kind: "cli",
          experimental: false,
          requiresManualLogin: false,
          supportsGroupDebate: true,
          supportsStreaming: true,
          enabled: true,
          health: {
            ok: true,
            available: true,
            authenticated: true,
            inference_tested: true,
            failed: false,
            detail: "prêt",
          },
        },
        {
          id: "agent-off",
          displayName: "Agent désactivé",
          tier: 2,
          kind: "cli",
          experimental: false,
          requiresManualLogin: false,
          supportsGroupDebate: false,
          supportsStreaming: false,
          enabled: false,
          health: null,
        },
      ],
      wsConnected: true,
      refreshTick: 0,
      onStarted: () => {},
      onOpenConnectors: () => {},
    }),
    connectorsAdmin: render("/components/ConnectorsAdmin.tsx", "ConnectorsAdmin", {}),
    projectDashboard: render("/components/ProjectDashboard.tsx", "ProjectDashboard", {}),
    statusbarLoading: render("/components/Statusbar.tsx", "Statusbar", {
      connectors: [],
      selected: [],
      sessionCost: 0,
      dailyCost: null,
      dailyBudget: 5,
      historicalCosts: null,
      wsConnected: true,
      onSetBudget: () => {},
    }),
    usageChartLoading: render("/components/UsageChart.tsx", "UsageChart", {
      costs: null,
      budget: { capUsd: 5, agentCostsUsd: [0, 0, 0, 0, 0, 0, 0] },
    }),
    mcpPanel: render("/components/McpPanel.tsx", "McpPanel", { conversationId: null }),
    // Spec 006 — la question vient d'un modèle : rendue en texte brut, jamais
    // interprétée. Le balisage ci-dessous doit ressortir ÉCHAPPÉ.
    questionCard: render("/components/QuestionBanner.tsx", "QuestionCard", {
      question: {
        id: "qSSR00001",
        conversation_id: "conv-ssr",
        question: "Quel ton <b>pour</b> la landing ?",
        options: ["sobre", "punchy"],
        status: "pending",
        answer: null,
        answered_by: null,
        created_at: "2026-10-13T09:00:00.000Z",
        answered_at: null,
      },
      draft: "",
      busy: false,
      error: "réponse refusée (SSR)",
      onDraft: () => {},
      onAnswer: () => {},
      now: Date.parse("2026-10-13T09:45:00.000Z"),
    }),
    questionBannerEmpty: render("/components/QuestionBanner.tsx", "QuestionBanner", {
      conversationId: "conv-ssr",
      refreshKey: "0:done",
    }),
    askHumanSettings: render("/components/AskHumanSettings.tsx", "AskHumanSettings", {}),
    dialogClosed: render("/components/AppDialog.tsx", "AppDialog", {
      open: false,
      title: "Fermé",
      confirmLabel: "Confirmer",
      onConfirm: () => {},
      onCancel: () => {},
    }),
    dialogOpen: render("/components/AppDialog.tsx", "AppDialog", {
      open: true,
      title: "Dialogue SSR",
      description: "Description déterministe",
      confirmLabel: "Confirmer",
      children: "Corps",
      onConfirm: () => {},
      onCancel: () => {},
    }),
  };

  // Refus d'endpoint MCP : la VRAIE fonction du module instrumenté est appelée
  // ici, sans mock. Le chemin `endpoint vide` est inatteignable depuis l'UI
  // (ConnectorsAdmin désactive le bouton avec le prédicat identique), donc
  // c'est le seul appelant qui l'exerce dans un runtime instrumenté.
  const honesty = loadedModules.get("/lib/mcp_admin_honesty.ts");
  const endpointChecks = {
    empty: honesty.mcpEndpointRejectedReason(""),
    blank: honesty.mcpEndpointRejectedReason("   "),
    loopback: honesty.mcpEndpointRejectedReason("http://127.0.0.1:9000/mcp"),
    valid: honesty.mcpEndpointRejectedReason("https://mcp.example.com/v1"),
  };

  // Conséquences observables : si l'une tombe, le process sort non nul et
  // tests/server/coverage_99_ui_module_load.test.ts échoue sur result.status.
  assert.equal(endpointChecks.empty, "endpoint requis");
  assert.equal(endpointChecks.blank, "endpoint requis");
  assert.equal(
    endpointChecks.loopback,
    "adresse locale, privée ou loopback refusée (le serveur la refuse)",
  );
  assert.equal(endpointChecks.valid, null);

  // Les helpers d'administration sont également exercés dans le runtime UI
  // instrumenté. La réponse est locale et déterministe : aucun appel réseau
  // ne quitte le process de test.
  const apiModule = loadedModules.get("/lib/api.ts");
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await apiModule.api.refreshMcpTools("mcp-ssr");
    await apiModule.api.testToolService("service-ssr");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(requestedUrls, [
    "/api/mcp/external/servers/mcp-ssr/refresh-tools",
    "/api/tools/test/service-ssr",
  ]);

  // Les deux branches de `props.currentProject === null ? … : …` doivent avoir
  // tourné : sans projet le studio affiche « Aucun projet », avec projet il
  // affiche son nom.
  assert.match(renders.devStudioPanel, /Aucun projet/);
  assert.match(renders.devStudioPanelWithProject, /Projet SSR/);
  assert.doesNotMatch(renders.devStudioPanelWithProject, /Aucun projet/);

  // Le filtre `connectors.filter(isConnectorSelectable)` a réellement tourné :
  // 1 agent utilisable sur 2 déclarés, contre « Aucun agent détecté » sans
  // connecteur.
  assert.match(renders.devStudioPanelWithProject, /1\/2 utilisables/);
  assert.match(renders.devStudioPanel, /Aucun agent détecté/);
  assert.match(renders.agenticRunsPanel, /Runs agentiques/);
  assert.match(renders.projectDashboard, /Chargement du tableau de bord/);
  assert.match(renders.statusbarLoading, /Chargement/);
  assert.match(renders.usageChartLoading, /Chargement/);

  // Couverture du rendu : le plugin `boby:original-source-coverage` instrumente
  // la source d'origine, donc `globalThis.__coverage__` est attribué aux mêmes
  // positions que la couverture navigateur. Elle rejoint le rapport UI par la
  // même fusion que le harnais e2e — jamais la fusion c8.
  const coverage = globalThis.__coverage__;
  const destination = process.env.BOBY_E2E_COVERAGE_FILE;
  let coveredFiles = 0;
  if (destination && coverage) {
    coveredFiles = Object.keys(coverage).length;
    persistIstanbulCoverage(destination, coverage);
  }

  const destinationReport = process.argv[2];
  if (!destinationReport) throw new Error("usage: ui_ssr_render <rapport.json>");
  writeFileSync(destinationReport, JSON.stringify({
    exportCounts,
    modulePaths: MODULE_PATHS,
    renders,
    endpointChecks,
    coveredFiles,
  }), { mode: 0o600 });
} finally {
  await server.close();
}

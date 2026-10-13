import assert from "node:assert/strict";
import test from "node:test";
import { buildDevStudioSnapshot, DEV_STUDIO_TABS } from "./dev_studio.ts";

test("le Studio expose ses quatre surfaces de travail réelles", () => {
  assert.deepEqual(DEV_STUDIO_TABS.map((tab) => tab.id), ["code", "missions", "memory", "tools"]);
});

test("le snapshot distingue un workspace prêt d'un écran de démonstration", () => {
  assert.deepEqual(buildDevStudioSnapshot({
    projectName: "Boby",
    wsConnected: true,
    readyAgents: 7,
    totalAgents: 7,
  }), {
    projectLabel: "Boby",
    projectState: "linked",
    runtimeLabel: "Connecté",
    runtimeState: "live",
    agentsLabel: "7/7 utilisables",
    agentsState: "ready",
  });
});

test("le snapshot reste honnête quand le runtime ou les agents manquent", () => {
  assert.deepEqual(buildDevStudioSnapshot({
    projectName: " ",
    wsConnected: false,
    readyAgents: 4,
    totalAgents: 7,
  }), {
    projectLabel: "Aucun projet",
    projectState: "missing",
    runtimeLabel: "Hors ligne",
    runtimeState: "offline",
    agentsLabel: "4/7 utilisables",
    agentsState: "degraded",
  });
});

test("le snapshot refuse d'inventer des agents quand l'inventaire est vide ou incohérent", () => {
  assert.deepEqual(buildDevStudioSnapshot({
    projectName: "Boby",
    wsConnected: true,
    readyAgents: 3,
    totalAgents: 0,
  }), {
    projectLabel: "Boby",
    projectState: "linked",
    runtimeLabel: "Connecté",
    runtimeState: "live",
    agentsLabel: "Aucun agent détecté",
    agentsState: "missing",
  });

  // readyAgents est borné par totalAgents : un inventaire incohérent ne peut
  // pas produire un ratio supérieur à 1 ni un état "ready" usurpé.
  const clamped = buildDevStudioSnapshot({
    projectName: "Boby",
    wsConnected: true,
    readyAgents: 9.7,
    totalAgents: 2.9,
  });
  assert.equal(clamped.agentsLabel, "2/2 utilisables");
  assert.equal(clamped.agentsState, "ready");

  const negative = buildDevStudioSnapshot({
    projectName: undefined,
    wsConnected: false,
    readyAgents: -5,
    totalAgents: -1,
  });
  assert.equal(negative.agentsLabel, "Aucun agent détecté");
  assert.equal(negative.projectLabel, "Aucun projet");
});

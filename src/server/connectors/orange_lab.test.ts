import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { AskRequest, ChatTurn } from "./types.ts";
import { buildOrangeLabSection, shouldActivateOrangeLab } from "./orange_lab.ts";

function request(prompt: string, history: ChatTurn[] = [], system = ""): AskRequest {
  return { prompt, history, system };
}

test("active ORANGE LAB sur la commande explicite", () => {
  assert.equal(shouldActivateOrangeLab(request("Active ORANGE LAB.")), true);
});

test("charge le skill depuis le dépôt indépendamment du cwd", () => {
  const moduleUrl = pathToFileURL(
    resolve("src/server/connectors/orange_lab.ts"),
  ).href;
  const script = `
    import { buildOrangeLabSection } from ${JSON.stringify(moduleUrl)};
    const section = buildOrangeLabSection({
      prompt: "Active ORANGE LAB.",
      history: [],
      system: "",
    });
    process.stdout.write(section);
  `;
  const section = execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: "/tmp",
    encoding: "utf8",
  });
  assert.match(section, /^\[Skill actif — ORANGE LAB\]/);
});

test("active ORANGE LAB sur les intentions frontière à signal fort", () => {
  const prompts = [
    "Invente un algorithme capable de dépasser l'état de l'art sur ce benchmark.",
    "Invente une méthode d'apprentissage à partir de ces mécanismes.",
    "Dépasse l’état de l’art sur ce benchmark.",
    "Analyse cette anomalie expérimentale.",
    "Analyse cette anomalie expérimentale : la loss baisse mais le greedy régresse.",
    "Construis un laboratoire autonome de recherche avec plusieurs IA chercheuses.",
    "Combine ces mécanismes pour produire une méthode réellement nouvelle.",
  ];
  for (const prompt of prompts) {
    assert.equal(shouldActivateOrangeLab(request(prompt)), true, prompt);
  }
});

test("n'active pas ORANGE LAB sur les tâches ordinaires", () => {
  const prompts = [
    "Quelle est la capitale du Portugal ?",
    "Compare les prix de ces deux produits.",
    "Réécris ce paragraphe en français.",
    "Explique simplement ce qu'est l'état de l'art.",
    "Crée une architecture Fastify avec trois endpoints.",
    "Conçois une méthode de pagination pour cette API.",
    "Crée une nouvelle architecture Fastify.",
    "Crée un algorithme de tri stable.",
  ];
  for (const prompt of prompts) {
    assert.equal(shouldActivateOrangeLab(request(prompt)), false, prompt);
  }
});

test("seuls les tours utilisateur récents maintiennent l'activation", () => {
  const assistantMention: ChatTurn = {
    role: "assistant",
    name: "Claude",
    content: "Je propose d'activer ORANGE LAB.",
  };
  const userMention: ChatTurn = {
    role: "user",
    name: "Vous",
    content: "Active ORANGE LAB pour cette recherche.",
  };

  assert.equal(shouldActivateOrangeLab(request("Continue.", [assistantMention])), false);
  assert.equal(shouldActivateOrangeLab(request("Continue.", [userMention])), true);
});

test("la directive ORANGE LAB explicite la plus récente gagne", () => {
  const active: ChatTurn = {
    role: "user",
    name: "Vous",
    content: "Active ORANGE LAB.",
  };
  const inactive: ChatTurn = {
    role: "user",
    name: "Vous",
    content: "Désactive ORANGE LAB.",
  };

  assert.equal(
    shouldActivateOrangeLab(request("N’active pas ORANGE LAB.", [active])),
    false,
  );
  assert.equal(shouldActivateOrangeLab(request("Continue.", [active, inactive])), false);
  assert.equal(
    shouldActivateOrangeLab(request("Active ORANGE LAB.", [active, inactive])),
    true,
  );
});

test("le bloc actif impose le format A à I", () => {
  const section = buildOrangeLabSection(request("Active ORANGE LAB."));
  assert.match(section, /^\[Skill actif — ORANGE LAB\]/);
  for (const heading of [
    "A. Anomalie centrale",
    "B. Théorie actuelle",
    "C. Candidate ORANGE",
    "D. Prédictions",
    "E. Pilote",
    "F. Gates",
    "G. Risque principal",
    "H. Mutation suivante",
    "I. Statut de nouveauté",
  ]) {
    assert.match(section, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("le bloc NANO-BOBY est chargé seulement dans un cycle ORANGE concerné", () => {
  const ordinaryOrange = buildOrangeLabSection(
    request("Active ORANGE LAB pour inventer un algorithme de compression."),
  );
  assert.doesNotMatch(ordinaryOrange, /Lock[–-]Fork Distillation/);

  const nanoOrange = buildOrangeLabSection(
    request("Active ORANGE LAB pour la prochaine expérience NANO-BOBY."),
  );
  assert.match(nanoOrange, /Lock[–-]Fork Distillation/);
  assert.match(nanoOrange, /backbone inférieur à 1B/);

  const nanoOptOut = buildOrangeLabSection(
    request("Active ORANGE LAB, mais pas pour NANO-BOBY."),
  );
  assert.doesNotMatch(nanoOptOut, /Lock[–-]Fork Distillation/);

  assert.equal(
    buildOrangeLabSection(request("Résume les résultats NANO-BOBY sans recherche.")),
    "",
  );
});

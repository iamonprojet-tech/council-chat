import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hideProposalBlock, skippedProposalNote } from "./proposal_block.ts";

const block = '```workflow\n{"goal":"g","steps":[]}\n```';

test("le bloc de proposition est masqué, le texte autour reste", () => {
  assert.equal(hideProposalBlock(`Je propose ceci.\n\n${block}\n`, false), "Je propose ceci.");
  assert.equal(hideProposalBlock(`Avant\n${block}\nAprès`, true), "Avant\n\nAprès");
});

test("un bloc json ordinaire n'est masqué que s'il est la proposition retenue", () => {
  const json = 'Exemple :\n```json\n{"a":1}\n```';
  assert.equal(hideProposalBlock(json, false), json);
  assert.equal(hideProposalBlock(json, true), "Exemple :");
  // Seul le dernier bloc est la proposition : un exemple plus haut reste lisible.
  assert.equal(hideProposalBlock(`${json}\nPuis :\n${block}`, true), `${json}\nPuis :`);
});

test("pendant l'arrivée de la réponse, le bloc inachevé ne s'affiche pas", () => {
  assert.equal(hideProposalBlock('Je lance.\n```workflow\n{"goal":', false), "Je lance.");
});

test("une proposition écartée est dite en clair", () => {
  assert.match(skippedProposalNote("twin") ?? "", /une seule demande d'accord/);
  assert.match(skippedProposalNote("invalid") ?? "", /ne peut pas lancer/);
  assert.equal(skippedProposalNote(undefined), null);
  // Bloc masqué sans rien du serveur (débat, pièce jointe, bloc illisible) : jamais un silence.
  assert.match(skippedProposalNote(undefined, true) ?? "", /aucune demande d'accord/);
});

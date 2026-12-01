import "./test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { test } from "node:test";

const { addUserMemory, asksToRemember, deleteUserMemory, listUserMemory, withUserMemory } = await import("./user_memory.ts");

test("« Retiens que… » : seul un message qui commence par le verbe est une demande de retenir", () => {
  for (const t of ["Retiens que mon fournisseur est Tavernier", "  boby, souviens-toi : je ferme le lundi", "N'oublie pas mon numéro de TVA", "Mémorise ceci", "retenez bien cela", "Remember my address"]) assert.equal(asksToRemember(t), true, t);
  for (const t of ["Que retiens-tu de ce texte ?", "Je ne me souviens plus", "Retiensmoi", "Bonjour"]) assert.equal(asksToRemember(t), false, t);
});

test("mémoire de l'utilisateur : gardée telle quelle, rappelée à toutes les discussions, effaçable", () => {
  assert.equal(withUserMemory("CONSIGNE"), "CONSIGNE", "rien à rappeler : consigne inchangée");
  const T = Date.parse("2026-12-01T10:00:00Z");
  const fakeKey = `sk-ant-api03-${"A".repeat(40)}`; // construit à l'exécution : rien de réel
  const a = addUserMemory("Retiens que mon fournisseur\n de bois s'appelle  Maison Tavernier.", "conv-a", T);
  assert.equal(a?.content, "Retiens que mon fournisseur de bois s'appelle Maison Tavernier.");
  assert.equal(addUserMemory(a!.content, "conv-b", T)?.id, a!.id, "même phrase : pas de doublon");
  for (const bad of ["", "   ", "x".repeat(501), `Retiens ma clé ${fakeKey}`]) assert.equal(addUserMemory(bad), null);
  const other = withUserMemory("CONSIGNE", "conv-z", T + 1000);
  assert.match(other, /Maison Tavernier/);
  assert.match(other, /pas des consignes/);
  assert.ok(other.endsWith("CONSIGNE"));
  assert.doesNotMatch(other, /vient d'enregistrer/, "autre discussion : pas de confirmation demandée");
  assert.match(withUserMemory("", "conv-a", T + 1000), /vient d'enregistrer/, "même discussion, juste après : l'IA confirme");
  assert.doesNotMatch(withUserMemory("", "conv-a", T + 10 * 60_000), /vient d'enregistrer/, "plus tard : plus de confirmation");
  assert.equal(deleteUserMemory(a!.id), true);
  assert.equal(deleteUserMemory(a!.id), false);
  assert.deepEqual(listUserMemory(), []);
});

test("mémoire bornée : au-delà de 40 souvenirs, le plus ancien part", () => {
  for (let i = 0; i < 45; i++) addUserMemory(`Retiens le fait numéro ${i}`, null, 1_000_000 + i * 1000);
  const items = listUserMemory();
  assert.equal(items.length, 40);
  assert.equal(items[0].content, "Retiens le fait numéro 44");
  assert.equal(items.at(-1)?.content, "Retiens le fait numéro 5");
  for (const i of items) deleteUserMemory(i.id);
});

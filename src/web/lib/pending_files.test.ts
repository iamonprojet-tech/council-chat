import assert from "node:assert/strict";
import { test } from "node:test";
import { takePendingFileIds, uploadRefusal, usePendingFiles } from "./pending_files.ts";

test("les fichiers déposés partent avec le prochain envoi, une seule fois", () => {
  usePendingFiles.getState().add("c1", { id: "f1", name: "devis.pdf" });
  usePendingFiles.getState().add("c1", { id: "f2", name: "photo.png" });
  usePendingFiles.getState().remove("c1", "f1");
  assert.deepEqual(takePendingFileIds("c1"), ["f2"]);
  assert.deepEqual(takePendingFileIds("c1"), []);
});
test("un refus du serveur est dit en français", () => {
  assert.match(uploadRefusal("FILE_TOO_LARGE"), /20 Mo/);
  assert.match(uploadRefusal("INCONNU"), /n'a pas pu/);
});

test("après un tour refusé, les fichiers que le serveur garde en attente restent joints", async () => {
  const { reconcilePendingFiles } = await import("./pending_files.ts");
  usePendingFiles.getState().add("c2", { id: "perdu", name: "ancien.pdf" });
  const fake = (async () => new Response(JSON.stringify({ files: [{ id: "f9", name: "devis.pdf", message_id: null }, { id: "f8", name: "pris.pdf", message_id: "m1" }] }))) as unknown as typeof fetch;
  await reconcilePendingFiles("c2", fake);
  assert.deepEqual(usePendingFiles.getState().byConversation["c2"], [{ id: "f9", name: "devis.pdf" }]);
});

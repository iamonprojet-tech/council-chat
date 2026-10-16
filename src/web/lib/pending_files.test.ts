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

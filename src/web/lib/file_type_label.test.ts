import assert from "node:assert/strict";
import { test } from "node:test";
import { fileTypeLabel } from "./file_type_label.ts";

test("les pièces jointes affichent un type humain, jamais le MIME brut", () => {
  for (const [mime, label] of [
    ["application/pdf", "PDF"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Word"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Excel"],
    ["text/csv", "CSV"], ["image/png", "Image"], ["image/jpeg", "Image"],
    ["text/plain", "Texte"], ["text/markdown", "Texte"], ["application/octet-stream", "Fichier"],
  ]) assert.equal(fileTypeLabel(mime), label);
});

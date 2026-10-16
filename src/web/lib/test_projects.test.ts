import assert from "node:assert/strict";
import { test } from "node:test";
import { isTestProjectName } from "./test_projects.ts";

test("les projets de test et d'audit sont reconnus, pas les vrais projets", () => {
  for (const n of ["AUDIT-bdcdb389-6209-4143-bed5-e3d4d8558003", "Qualification production 7657a7ce 20260908T134401Z", "boby (self-audit)", "Engine — Test de bout en bout", "inject-proj"]) assert.ok(isTestProjectName(n), n);
  for (const n of ["Chantier Garnier", "Site vitrine boulangerie", null, undefined]) assert.ok(!isTestProjectName(n), String(n));
});

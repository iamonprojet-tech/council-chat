import { strict as assert } from "node:assert";
import { test } from "node:test";

import { readBoolSetting } from "./settings.ts";

test("readBoolSetting: true / true / 1", () => {
  assert.equal(readBoolSetting(true), true);
  assert.equal(readBoolSetting("true"), true);
  assert.equal(readBoolSetting("1"), true);
});

test("readBoolSetting: false / false / 0", () => {
  assert.equal(readBoolSetting(false), false);
  assert.equal(readBoolSetting("false"), false);
  assert.equal(readBoolSetting("0"), false);
});

test("readBoolSetting: fail-closed sur valeurs inconnues ou absentes", () => {
  for (const value of [
    null,
    undefined,
    "",
    "TRUE",
    "True",
    "yes",
    "on",
    "true ",
    " 1",
    1,
    0,
    {},
    [],
    "2",
    "enabled",
  ]) {
    assert.equal(readBoolSetting(value), false, `attendu false pour ${JSON.stringify(value)}`);
  }
});

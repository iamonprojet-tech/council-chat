import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cloudToolsEnabled,
  disabledCloudServerIds,
  OPT_IN_CLOUD_SERVER_IDS,
  RETIRED_CLOUD_SERVER_IDS,
} from "./cloud_policy.ts";

test("les outils cloud sont désactivés par défaut", () => {
  assert.equal(cloudToolsEnabled({}), false);
  const disabled = new Set(disabledCloudServerIds({}));
  for (const id of [...RETIRED_CLOUD_SERVER_IDS, ...OPT_IN_CLOUD_SERVER_IDS]) {
    assert.equal(disabled.has(id), true, `${id} doit être désactivé par défaut`);
  }
});

test("l'opt-in cloud accepte uniquement des valeurs explicites", () => {
  for (const value of ["1", "true", "TRUE", "yes", "on"]) {
    assert.equal(cloudToolsEnabled({ BOBY_ENABLE_CLOUD_TOOLS: value }), true);
  }
  for (const value of ["", "0", "false", "no", "off", "anything"]) {
    assert.equal(cloudToolsEnabled({ BOBY_ENABLE_CLOUD_TOOLS: value }), false);
  }
});

test("les services E2B retirés restent désactivés même en opt-in cloud", () => {
  const disabled = new Set(disabledCloudServerIds({ BOBY_ENABLE_CLOUD_TOOLS: "1" }));
  for (const id of RETIRED_CLOUD_SERVER_IDS) {
    assert.equal(disabled.has(id), true);
  }
  for (const id of OPT_IN_CLOUD_SERVER_IDS) {
    assert.equal(disabled.has(id), false);
  }
});

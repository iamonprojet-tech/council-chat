import assert from "node:assert/strict";
import { test } from "node:test";

import { mockConnectorEnabled } from "./mock_policy.ts";

test("le mock est refusé par défaut et dans le runtime de production", () => {
  assert.equal(mockConnectorEnabled({}), false);
  assert.equal(
    mockConnectorEnabled({ NODE_ENV: "production", BOBY_ENABLE_MOCK: "1" }),
    false,
  );
  assert.equal(
    mockConnectorEnabled({ NODE_ENV: "development", BOBY_ENABLE_MOCK: "1" }),
    false,
  );
});

test("le mock exige le runtime test et un opt-in explicite", () => {
  assert.equal(
    mockConnectorEnabled({ NODE_ENV: "test", BOBY_ENABLE_MOCK: "1" }),
    true,
  );
  assert.equal(
    mockConnectorEnabled({ NODE_ENV: "test", BOBY_ENABLE_MOCK: "true" }),
    true,
  );
  assert.equal(
    mockConnectorEnabled({ NODE_ENV: "test", BOBY_ENABLE_MOCK: "0" }),
    false,
  );
  assert.equal(mockConnectorEnabled({ NODE_ENV: "test" }), false);
});

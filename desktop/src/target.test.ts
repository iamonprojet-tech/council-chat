import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isTargetUrl, parseTargetConfig, serializeTargetConfig, TARGETS } from "./target.ts";

test("réglage : seule une cible connue est retenue", () => {
  assert.equal(parseTargetConfig({ target: "online" }), TARGETS.online);
  assert.equal(parseTargetConfig({ target: "local" }), TARGETS.local);
  for (const raw of [null, "local", {}, { target: "https://evil.example" }, { target: ["local"] }]) assert.equal(parseTargetConfig(raw), null);
  assert.equal(parseTargetConfig(JSON.parse(serializeTargetConfig(TARGETS.local))), TARGETS.local);
});

test("origine exacte : schéma, hôte et port", () => {
  assert.ok(isTargetUrl(TARGETS.online, "https://myboby.org/api/day"));
  assert.ok(!isTargetUrl(TARGETS.online, "http://myboby.org/"));
  assert.ok(!isTargetUrl(TARGETS.online, "https://myboby.org.evil.example/"));
  assert.ok(!isTargetUrl(TARGETS.local, "http://127.0.0.1:8788/"));
  assert.ok(!isTargetUrl(TARGETS.local, "pas une url"));
});

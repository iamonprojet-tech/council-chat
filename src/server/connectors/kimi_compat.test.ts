import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "boby-kimi-compat-"));
const cli = join(root, "kimi");
process.env.KIMI_CLI = cli;
process.env.KIMI_CODE_HOME = root;
const { KimiCliConnector } = await import("./kimi-cli.ts");
const registry = await import("./registry.ts");
after(() => rmSync(root, { recursive: true, force: true }));

function fixture(dialect: "code" | "legacy", fail = false): void {
  writeFileSync(cli, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('0.29.1'); process.exit(0); }
if (args.includes('--help')) { process.stdout.write(${JSON.stringify(dialect === "code" ? "--prompt --agent-file" : "--print")}); process.exit(0); }
if (${JSON.stringify(dialect)} === 'code') {
  if (args.includes('--print') || process.env.KIMI_CODE_EXPERIMENTAL_FLAG !== '1') process.exit(2);
  if (!args.some(a => a.startsWith('--prompt='))) process.exit(3);
  if (fs.existsSync(process.env.KIMI_CODE_HOME + '/mcp.json')) process.exit(4);
} else if (!args.includes('--print')) process.exit(5);
process.stdin.resume();
process.stdin.on('end', () => {
  if (${fail}) process.exit(1);
  process.stdout.write(JSON.stringify({role:'assistant',content:'BOBY_HEALTH_OK'})+'\\n');
  process.stdout.write(JSON.stringify({role:'meta',type:'session.resume_hint',content:'To resume: kimi -r test'})+'\\n');
});
`, { mode: 0o700 });
}

test("les deux dialectes Kimi répondent ; une erreur réelle ferme la disponibilité", async () => {
  const c = new KimiCliConnector();
  for (const dialect of ["legacy", "code"] as const) {
    fixture(dialect);
    const h = await c.sendMessage({ prompt: "--prompt test", history: [] });
    let answer = "";
    for await (const chunk of c.fetchReply(h)) answer += chunk.delta;
    assert.equal(answer, "BOBY_HEALTH_OK");
  }
  fixture("code", true);
  assert.equal((await registry.probeConnectorInference(c)).ok, false);
  assert.equal((await registry.connectorInfo(c)).request_ready, false);
});

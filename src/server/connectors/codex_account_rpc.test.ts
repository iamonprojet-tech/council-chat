import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openCodexAccountRpc } from "./codex_account_rpc.ts";

test("vrai transport stdio : handshake, fragmentation, notifications, réponses et erreurs bornées", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "boby-account-rpc-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "codex-fixture");
  writeFileSync(cli, `#!${process.execPath}
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', line => {
  const x = JSON.parse(line);
  if (x.method === 'initialized') return;
  if (x.method === 'hang') return;
  if (x.method === 'die') return process.exit(1);
  if (x.method === 'huge') return process.stdout.write('x'.repeat(300000));
  if (x.method === 'malformed') return process.stdout.write('bad-json\\n');
  if (x.method === 'scalar') return process.stdout.write('null\\n');
  if (x.method === 'error') return process.stdout.write(JSON.stringify({id:x.id,error:{message:'secret-canary'}})+'\\n');
  process.stderr.write('secret-canary-stderr');
  process.stdout.write('\\n'+JSON.stringify({id:9999,result:{}})+'\\n');
  process.stdout.write(JSON.stringify({method:'notification',params:{ok:true}})+'\\n');
  const result = JSON.stringify({id:x.id,result:{ok:true}})+'\\n';
  process.stdout.write(result.slice(0,4));
  setTimeout(()=>process.stdout.write(result.slice(4)),1);
});
`, { mode: 0o700 });
  const notifications: string[] = [];
  const rpc = openCodexAccountRpc((method) => notifications.push(method), { cli });
  assert.deepEqual(await rpc.request("account/read", {}), { ok: true });
  await assert.rejects(rpc.request("error", {}), (err: Error) => !err.message.includes("secret-canary"));
  assert.ok(notifications.includes("notification"));
  rpc.close(); rpc.close();
  await assert.rejects(rpc.request("account/read", {}));
  for (const method of ["die", "huge", "malformed", "scalar", "hang"]) {
    const failing = openCodexAccountRpc(() => {}, { cli, timeoutMs: 2000 });
    await assert.rejects(failing.request(method, {}));
    failing.close();
  }
  const absent = openCodexAccountRpc(() => {}, { cli: join(root, "absent") });
  await assert.rejects(absent.request("account/read", {}));
  absent.close();
  const oldCli = process.env.CODEX_CLI;
  const oldPath = process.env.PATH;
  try {
    process.env.CODEX_CLI = cli;
    const configured = openCodexAccountRpc(() => {});
    assert.deepEqual(await configured.request("account/read", {}), { ok: true });
    configured.close();
    delete process.env.CODEX_CLI;
    symlinkSync(cli, join(root, "codex"));
    process.env.PATH = root;
    const discovered = openCodexAccountRpc(() => {});
    assert.deepEqual(await discovered.request("account/read", {}), { ok: true });
    discovered.close();
  } finally {
    if (oldCli === undefined) delete process.env.CODEX_CLI; else process.env.CODEX_CLI = oldCli;
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
  }
});

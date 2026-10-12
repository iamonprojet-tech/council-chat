import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const runner = fileURLToPath(new URL('../local-lab/release-gates.mjs', import.meta.url));
const names = ['precommit', 'semgrep', 'security', 'release-tests', 'cross-review'];

function runFixture({failed, missing, signal} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'boby-release-gates-'));
  try {
    const bin = join(root, 'bin');
    const out = join(root, 'proofs');
    for (const dir of [bin, out, join(root, 'scripts')]) mkdirSync(dir);
    for (const [path, name] of [
      [join(bin, 'pre-commit'), 'precommit'], [join(bin, 'semgrep'), 'semgrep'],
      [join(bin, 'make'), 'make'], [join(root, 'scripts/cross-review.sh'), 'cross-review'],
    ]) {
      if (name === missing) continue;
      writeFileSync(path, `#!/bin/sh\nname='${name}'\n` +
        'if [ "$name" = make ]; then if [ "$1" = security-min ]; then name=security; else name=release-tests; fi; fi\n' +
        'printf "%s\\n" "$name"\n' +
        'if [ "$name" = "$FIXTURE_SIGNAL" ]; then kill -TERM $$; fi\n' +
        'if [ "$name" = "$FIXTURE_FAIL" ]; then exit 7; fi\nexit 0\n', {mode: 0o700});
    }
    const result = spawnSync(process.execPath, [runner], {
      cwd: root, encoding: 'utf8', timeout: 10000,
      env: {PATH: bin, BOBY_PROOF_ROOT: out, FIXTURE_FAIL: failed ?? '', FIXTURE_SIGNAL: signal ?? ''},
    });
    assert.equal(result.error, undefined, result.stderr);
    const gates = JSON.parse(readFileSync(join(out, 'release-gates.json'), 'utf8'));
    assert.deepEqual(gates.map(g => g.name), names, 'all results must survive a failing gate');
    for (const gate of gates) assert.doesNotThrow(() => readFileSync(join(out, gate.log)));
    return {exit: result.status, gates};
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

test('release campaign exits zero only when every gate succeeds', () => {
  const result = runFixture();
  assert.equal(result.exit, 0);
  assert.ok(result.gates.every(g => g.exit === 0 && g.error === null && g.signal === null));
});

for (const failed of names) test(`release campaign propagates ${failed} failure`, () => {
  const result = runFixture({failed});
  assert.equal(result.gates.find(g => g.name === failed).exit, 7);
  assert.equal(result.exit, 1);
});

test('a missing gate executable blocks the campaign', () => {
  const result = runFixture({missing: 'precommit'});
  assert.match(result.gates[0].error, /ENOENT/);
  assert.equal(result.exit, 1);
});

test('a terminated gate blocks the campaign', () => {
  const result = runFixture({signal: 'release-tests'});
  assert.equal(result.gates.find(g => g.name === 'release-tests').signal, 'SIGTERM');
  assert.equal(result.exit, 1);
});

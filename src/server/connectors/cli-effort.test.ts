import { strict as assert } from "node:assert";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildClaudeCliArgs } from "./claude-cli.ts";
import { buildCodexCliArgs } from "./codex-cli.ts";
import { buildGeminiCliArgs } from "./gemini-cli.ts";
import {
  buildGrokCliArgs,
  createGrokPromptFile,
  removeGrokPromptFile,
} from "./grok_api.ts";
import {
  assertNoKimiPlugins,
  buildKimiCliArgs,
  buildKimiCliEnv,
  getKimiChatAgentPath,
  getKimiChatSystemPath,
  getKimiEmptyMcpPath,
  getKimiEmptySkillsPath,
} from "./kimi-cli.ts";

function optionValue(args: readonly string[], option: string): string | undefined {
  const index = args.indexOf(option);
  return index >= 0 ? args[index + 1] : undefined;
}

test("les connecteurs CLI appliquent l'effort configuré sans option implicite", () => {
  assert.equal(optionValue(buildClaudeCliArgs(), "--effort"), "high");
  assert.ok(buildCodexCliArgs("/tmp").includes("model_reasoning_effort=high"));
  const geminiArgs = buildGeminiCliArgs("test");
  // Gemini est volontairement borné au profil Low vérifié en réel : le profil
  // High échoue actuellement avant toute génération et Low réduit le coût.
  assert.equal(optionValue(geminiArgs, "--model"), "gemini-4-hydrogen-low");
  assert.ok(!geminiArgs.includes("--effort"));
  assert.equal(optionValue(buildGrokCliArgs("/tmp/prompt.txt"), "--reasoning-effort"), "high");

  const kimiArgs = buildKimiCliArgs();
  assert.ok(kimiArgs.includes("--no-thinking"));
  assert.ok(!kimiArgs.includes("--thinking"));
});

test("aucun connecteur ne laisse un prompt non fiable devenir une option CLI", () => {
  const hostilePrompt = "--sandbox danger-full-access";

  const codexArgs = buildCodexCliArgs("/tmp");
  assert.ok(!codexArgs.includes(hostilePrompt));
  assert.equal(codexArgs.at(-1), "-");

  const geminiArgs = buildGeminiCliArgs(hostilePrompt);
  assert.ok(!geminiArgs.includes(hostilePrompt));
  assert.equal(geminiArgs.at(-1), `--print=${hostilePrompt}`);

  const kimiArgs = buildKimiCliArgs();
  assert.ok(!kimiArgs.includes(hostilePrompt));
  assert.equal(optionValue(kimiArgs, "--input-format"), "text");

  const grokArgs = buildGrokCliArgs("/tmp/prompt.txt");
  assert.ok(!grokArgs.includes(hostilePrompt));
  assert.equal(optionValue(grokArgs, "--prompt-file"), "/tmp/prompt.txt");
});

test("Kimi est borné à un tour sans outil ni sous-agent", async () => {
  const kimiArgs = buildKimiCliArgs();
  assert.equal(optionValue(kimiArgs, "--agent-file"), getKimiChatAgentPath());
  assert.equal(optionValue(kimiArgs, "--mcp-config-file"), getKimiEmptyMcpPath());
  assert.equal(optionValue(kimiArgs, "--skills-dir"), getKimiEmptySkillsPath());
  assert.equal(optionValue(kimiArgs, "--max-steps-per-turn"), "1");
  assert.equal(optionValue(kimiArgs, "--max-retries-per-step"), "2");

  const agent = await readFile(getKimiChatAgentPath(), "utf8");
  assert.match(agent, /^\s+tools:\s*\[\]\s*$/m);
  assert.match(agent, /^\s+subagents:\s*\{\}\s*$/m);
  assert.match(agent, /system_prompt_path:\s*kimi-boby-chat-system\.md/);
  assert.match(
    await readFile(getKimiChatSystemPath(), "utf8"),
    /aucun outil, fichier, terminal, sous-agent ou service MCP/,
  );
  assert.deepEqual(
    JSON.parse(await readFile(getKimiEmptyMcpPath(), "utf8")),
    { mcpServers: {} },
  );

  const env = buildKimiCliEnv();
  assert.equal(env.KIMI_CODE_EXPERIMENTAL_FLAG, undefined);
  assert.equal(env.KIMI_DISABLE_TELEMETRY, "1");
  assert.equal(env.KIMI_CODE_NO_AUTO_UPDATE, "1");
  assert.equal(env.KIMI_DISABLE_CRON, "1");
});

test("Kimi refuse de démarrer si un plugin pourrait réintroduire des outils", async () => {
  const root = await mkdtemp(join(tmpdir(), "boby-kimi-plugins-"));
  try {
    await assertNoKimiPlugins(join(root, "absent"));
    await assertNoKimiPlugins(root);
    await writeFile(join(root, "plugin.json"), "{}");
    await assert.rejects(
      () => assertNoKimiPlugins(root),
      /profil strictement sans outil/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Grok reçoit le prompt dans un fichier temporaire privé puis supprimé", async () => {
  const prompt = "secret de test\n--reasoning-effort low";
  const promptPath = await createGrokPromptFile(prompt);
  try {
    assert.equal(await readFile(promptPath, "utf8"), prompt);
    assert.equal((await stat(promptPath)).mode & 0o777, 0o600);
    assert.equal(optionValue(buildGrokCliArgs(promptPath), "--prompt-file"), promptPath);
  } finally {
    await removeGrokPromptFile(promptPath);
  }
  await assert.rejects(access(promptPath));
});

test("Kimi Code 0.29 accepte le prompt comme valeur et un profil Markdown sans outils", async () => {
  const args = buildKimiCliArgs("/tmp", "kimi-code/k3", "--prompt attaque", "code");
  assert.ok(!args.includes("--print"));
  assert.ok(args.includes("--prompt=--prompt attaque"));
  assert.ok(!args.includes("--input-format"));
  const agent = await readFile(optionValue(args, "--agent-file")!, "utf8");
  assert.match(agent, /^tools: \[\]$/m);
  assert.match(agent, /^subagents: \[\]$/m);
});

test("Kimi Code isole les MCP et plugins, conserve OAuth et refuse les hooks", async () => {
  const { prepareKimiCodeHome } = await import("./kimi-cli.ts");
  const { mkdir, readlink } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "boby-kimi-code-config-"));
  const work = await mkdtemp(join(tmpdir(), "boby-kimi-code-work-"));
  try {
    await writeFile(join(root, "config.toml"), "default_model = 'kimi-code/k3'\n");
    await writeFile(join(root, "mcp.json"), '{"mcpServers":{"test":{}}}');
    await mkdir(join(root, "plugins"));
    const home = await prepareKimiCodeHome(work, root);
    assert.equal(await readlink(join(home, "credentials")), join(root, "credentials"));
    await assert.rejects(() => access(join(home, "mcp.json")));
    await assert.rejects(() => access(join(home, "plugins")));
    assert.equal((await stat(join(home, "config.toml"))).mode & 0o777, 0o600);
    await rm(home, { recursive: true });
    await writeFile(join(root, "config.toml"), "[[hooks]]\nevent = 'SessionStart'\n");
    await assert.rejects(() => prepareKimiCodeHome(work, root), /hooks utilisateur/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(work, { recursive: true, force: true }); }
});

test("Kimi conserve la réponse assistant malgré le conseil de reprise ajouté ensuite", async () => {
  const { extractKimiAnswer } = await import("./kimi-cli.ts");
  assert.equal(extractKimiAnswer([
    JSON.stringify({ role: "assistant", content: "BOBY_HEALTH_OK" }),
    JSON.stringify({ role: "meta", type: "session.resume_hint", content: "To resume this session: kimi -r session-test" }),
  ].join("\n")), "BOBY_HEALTH_OK");
});

test("Kimi Code refuse un argument trop long en octets ; l'ancien CLI conserve stdin", () => {
  const prompt = "é".repeat(32 * 1024 + 1);
  assert.throws(() => buildKimiCliArgs("/tmp", "kimi-code/k3", prompt, "code"), /stdin.*--print/);
  assert.ok(!buildKimiCliArgs("/tmp", "kimi-code/k3", prompt, "legacy").includes(prompt));
  assert.doesNotThrow(() => buildKimiCliArgs("/tmp", "kimi-code/k3", "é".repeat(32 * 1024), "code"));
});

test("Codex : la recherche web native se place avant « exec », jamais en atelier, et reste éteinte par défaut", () => {
  assert.equal(buildCodexCliArgs("/tmp").includes("--search"), false);
  const withSearch = buildCodexCliArgs("/tmp", undefined, false, true);
  assert.deepEqual(withSearch.slice(0, 2), ["--search", "exec"]);
  assert.equal(buildCodexCliArgs("/tmp", undefined, true, true).includes("--search"), false, "atelier : contenu non fiable, pas de recherche");
  // Images de l'atelier : remises avec la demande, avant une autre option (`-i` est variadique), jamais hors atelier.
  const withImage = buildCodexCliArgs("/tmp", undefined, true, false, ["/tmp/pieces/a.png"]);
  assert.deepEqual(withImage.slice(withImage.indexOf("-i"), withImage.indexOf("-i") + 3), ["-i", "/tmp/pieces/a.png", "--skip-git-repo-check"]);
  assert.equal(buildCodexCliArgs("/tmp", undefined, false, false, ["/tmp/pieces/a.png"]).includes("-i"), false);
});

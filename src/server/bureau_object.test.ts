// Bureau v3 (D5) — objet court : liste blanche stricte, refus au moindre doute.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { bureauObject } from "./bureau_object.ts";

test("objet court : fichier sans chemin, domaine d'URL, premier mot d'une commande de la liste", () => {
  const ok: Array<[string, unknown, string]> = [
    ["Read", { file_path: "/home/bibi/projets/boby/src/App.tsx" }, "App.tsx"],
    ["Edit", { file_path: "C:\\Users\\x\\notes.md" }, "notes.md"],
    ["Write", { file_path: "README.md" }, "README.md"],
    ["MultiEdit", { file_path: "/srv/app/index.ts" }, "index.ts"],
    ["NotebookEdit", { notebook_path: "/data/analyse.ipynb" }, "analyse.ipynb"],
    ["filesystem.read_text_file", { path: "/workspace/docs/plan.md" }, "plan.md"],
    ["filesystem.write_file", { path: "/workspace/out.json" }, "out.json"],
    ["WebFetch", { url: "https://docs.example.org/guide?q=secret#x" }, "docs.example.org"],
    ["Bash", { command: "npm test -- --grep foo" }, "npm"],
    ["Bash", { command: "  git status" }, "git"],
  ];
  for (const [tool, input, expected] of ok) assert.equal(bureauObject(tool, input), expected, `${tool} ${JSON.stringify(input)}`);
});

test("objet court : refus (chemins privés, courriels, jetons, fichiers sensibles, IP, hôtes internes, commandes hors liste…)", () => {
  const refused: Array<[string, unknown]> = [
    ["Read", { file_path: "/home/bibi/.env" }],
    ["Read", { file_path: "/app/.env.production" }],
    ["Read", { file_path: "/home/bibi/.ssh/id_ed25519" }],
    ["Read", { file_path: "/srv/client_secrets.json" }],
    ["Read", { file_path: "/srv/aws_credentials" }],
    ["Read", { file_path: "/srv/server.pem" }],
    ["Read", { file_path: "/home/bibi/.npmrc" }],
    ["Read", { file_path: "/srv/token.txt" }],
    ["Read", { file_path: "/home/bibi/" }], // dossier : pas de nom de fichier
    ["Read", { file_path: "/tmp/jean.dupont@example.com.txt" }],
    ["Read", { file_path: "/tmp/facture 0612345678.pdf" }],
    ["Read", { file_path: "/tmp/0612345678.pdf" }],
    ["Read", { file_path: `/tmp/${"sk"}-${"ant"}-api03-${"A".repeat(24)}` }], // clé factice assemblée
    ["Read", { file_path: `/tmp/${"ghp"}_${"a1".repeat(18)}.txt` }], // jeton factice assemblé (gitleaks)
    ["Read", { file_path: "/tmp/deadbeefdeadbeefcafe.log" }],
    ["Read", { file_path: "/tmp/un-nom-de-fichier-vraiment-beaucoup-trop-long.md" }],
    ["Read", { file_path: "/tmp/résumé.md" }],
    ["Read", { file_path: 42 }],
    ["Read", "pas un objet"],
    ["Read", null],
    ["WebFetch", { url: "http://localhost:3000/api" }],
    ["WebFetch", { url: "http://127.0.0.1/admin" }],
    ["WebFetch", { url: "http://169.254.169.254/latest/meta-data" }],
    ["WebFetch", { url: "http://[::1]/" }],
    ["WebFetch", { url: "https://intranet/" }],
    ["WebFetch", { url: "https://nas.local/" }],
    ["WebFetch", { url: "http://nas.local./" }],
    ["WebFetch", { url: "http://localhost./" }],
    ["WebFetch", { url: "https://metadata.google.internal/" }],
    ["WebFetch", { url: "file:///etc/passwd" }],
    ["WebFetch", { url: "pas une url" }],
    ["Bash", { command: "curl https://example.org" }],
    ["Bash", { command: "rm -rf /tmp/x" }],
    ["Bash", { command: "API_KEY=abc npm test" }],
    ["Bash", { command: "cd /home/bibi && npm test" }],
    ["Grep", { pattern: "motdepasse", path: "/srv" }],
    ["tavily.search", { query: "jean dupont" }],
    ["mcp__gmail__send", { to: "a@b.c" }],
    ["constructor", { file_path: "a.md" }],
  ];
  for (const [tool, input] of refused) assert.equal(bureauObject(tool, input), undefined, `${tool} ${JSON.stringify(input)}`);
});

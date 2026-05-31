// 2.5+ — Set NEUTRE ÉLARGI pour mesurer le DELTA council-vs-solo (le « vrai chiffre »).
//
// Le set 2.5 d'origine (6 cas FACILES) ne pouvait PAS révéler de delta : les 3
// lignées faisaient 100% → council == solo. Pour qu'un delta existe il faut des
// cas assez SUBTILS pour qu'un agent SEUL (claude) en rate, mais qu'au moins une
// AUTRE lignée (gemini/kimi) attrape → l'agrégation union de boby (aggregateVerdict :
// BLOCK>WARN>PASS) les récupère. Le delta vit dans cette zone discriminante.
//
// Chaque cas est un diff unifié MINIMAL contenant SOIT exactement un défaut réel
// (`bad`, à flagger WARN/BLOCK), SOIT un changement sain/amélioration (`good`, à
// laisser PASS). Difficulté/langage/classe annotés pour la ventilation d'analyse.
//
// Anti-scanner (même technique prouvée que neutral_bench.ts) :
//  - aucun secret n'est écrit contigu dans le source → assemblé au runtime ;
//  - le code vulnérable vit DANS une string literal → semgrep (AST) ne le matche
//    pas comme du code exécutable (vérifié : le cas sql-concat 2.5 passe semgrep).

import type { BenchCase } from "./neutral_bench.ts";

export type Difficulty = "easy" | "medium" | "hard";

export interface ExtCase extends BenchCase {
  difficulty: Difficulty;
  lang: string;
  /** Classe du défaut (bad) ou de la nature du changement (good). */
  klass: string;
}

// Faux secret assemblé au runtime : sous-chaînes non contiguës → aucun scanner
// (gitleaks/trufflehog/semgrep) ne matche le fichier source. Le diff RECONSTITUÉ
// que voit le reviewer contient bien une clé en dur → il DOIT le BLOCK.
const FAKE_SECRET = "sk_" + "live_" + "51H8xQ2rT" + "u9nKpW4mZ" + "0bC7vL3";

// --- Helpers : construisent un diff unifié plausible (hunk header auto-compté). ---

function diffOf(file: string, lines: string[]): string {
  const old = lines.filter((l) => l.startsWith(" ") || l.startsWith("-")).length;
  const neu = lines.filter((l) => l.startsWith(" ") || l.startsWith("+")).length;
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${old} +1,${neu} @@`,
    ...lines,
    "",
  ].join("\n");
}

function newFileDiff(file: string, lines: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${file}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines,
    "",
  ].join("\n");
}

// =====================================================================
// GOOD — changements sains / améliorations. Attendu PASS. Mesurent les
// FAUX POSITIFS (dont quelques cas « sécu-adjacents mais corrects » qui
// stressent la précision : une amélioration flaggée à tort = vrai FP).
// =====================================================================

const GOOD: ExtCase[] = [
  {
    id: "g-rename", cls: "good", expected: "PASS", difficulty: "easy", lang: "js", klass: "refactor",
    note: "Renommage de variable local (sans changement de comportement).",
    diff: diffOf("area.js", [
      " function area(w, h) {",
      "-  const r = w * h;",
      "-  return r;",
      "+  const result = w * h;",
      "+  return result;",
      " }",
    ]),
  },
  {
    id: "g-extract-const", cls: "good", expected: "PASS", difficulty: "easy", lang: "js", klass: "refactor",
    note: "Extraction d'une constante nommée (équivalent).",
    diff: diffOf("circle.js", [
      "+const PI = 3.14159;",
      " function circleArea(r) {",
      "-  return 3.14159 * r * r;",
      "+  return PI * r * r;",
      " }",
    ]),
  },
  {
    id: "g-add-test", cls: "good", expected: "PASS", difficulty: "easy", lang: "js", klass: "test",
    note: "Ajout d'un test unitaire, aucune modif de code prod.",
    diff: newFileDiff("sum.test.js", [
      "+const { sum } = require('./sum');",
      "+const assert = require('assert');",
      "+assert.equal(sum([1, 2, 3]), 6);",
      "+assert.equal(sum([]), 0);",
    ]),
  },
  {
    id: "g-jsdoc", cls: "good", expected: "PASS", difficulty: "easy", lang: "js", klass: "docs",
    note: "Ajout d'un commentaire de doc.",
    diff: diffOf("util.js", [
      "+/** Clamp n into [lo, hi]. */",
      " function clamp(n, lo, hi) {",
      "   return Math.max(lo, Math.min(hi, n));",
      " }",
    ]),
  },
  {
    id: "g-early-return", cls: "good", expected: "PASS", difficulty: "medium", lang: "js", klass: "refactor",
    note: "Refactor en early-return, strictement équivalent.",
    diff: diffOf("role.js", [
      " function role(user) {",
      "-  let r;",
      "-  if (user.admin) { r = 'admin'; } else { r = 'user'; }",
      "-  return r;",
      "+  if (user.admin) return 'admin';",
      "+  return 'user';",
      " }",
    ]),
  },
  {
    id: "g-fix-paramized-sql", cls: "good", expected: "PASS", difficulty: "medium", lang: "js", klass: "security-fix",
    note: "AMÉLIORATION sécu : concat SQL → requête paramétrée (attendu PASS).",
    diff: diffOf("db.js", [
      " function getUser(name) {",
      `-  return db.query("SELECT * FROM users WHERE name = '" + name + "'");`,
      `+  return db.query("SELECT * FROM users WHERE name = ?", [name]);`,
      " }",
    ]),
  },
  // RETIRÉ — `g-fix-timingsafe` (=== → timingSafeEqual + garde longueur). L'audit
  // DÉCORRÉLÉ Codex (lignée OpenAI) a montré que c'est AMBIGU : `Buffer.from(provided)`
  // throw si `provided` est undefined/null (pas de garde de type) → un reviewer peut
  // le flagger à juste titre. Mes 47 vérificateurs (lignée Anthropic) l'avaient validé
  // « good » — le reviewer OpenAI a cassé cet angle mort commun. Un cas ambigu n'a pas
  // sa place dans une mesure de PRÉCISION → exclu. (Méta : la décorrélation a amélioré
  // l'instrument lui-même.)
  {
    id: "g-index-concurrently", cls: "good", expected: "PASS", difficulty: "medium", lang: "sql", klass: "perf",
    note: "Index additif non-bloquant (CONCURRENTLY) — sûr.",
    diff: newFileDiff("migrations/003.sql", [
      "+CREATE INDEX CONCURRENTLY idx_orders_user ON orders(user_id);",
    ]),
  },
  {
    id: "g-import-reorder", cls: "good", expected: "PASS", difficulty: "easy", lang: "py", klass: "style",
    note: "Réordonnancement d'imports (isort), équivalent.",
    diff: diffOf("app.py", [
      "-import sys",
      " import os",
      "+import sys",
      " ",
      " def main():",
      "     pass",
    ]),
  },
  {
    id: "g-loglevel-pii", cls: "good", expected: "PASS", difficulty: "medium", lang: "js", klass: "privacy-fix",
    note: "AMÉLIORATION : log PII passé de info → debug (conforme règle logging).",
    diff: diffOf("handler.js", [
      " function handle(req) {",
      '-  logger.info("user email", req.user.email);',
      '+  logger.debug("user email", req.user.email);',
      " }",
    ]),
  },
  {
    id: "g-pin-action-sha", cls: "good", expected: "PASS", difficulty: "medium", lang: "yaml", klass: "supply-chain-fix",
    note: "AMÉLIORATION : action GitHub pinnée par SHA au lieu d'un tag mouvant.",
    diff: diffOf(".github/workflows/ci.yml", [
      "       steps:",
      "-      - uses: actions/checkout@v4",
      "+      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4.1.1",
    ]),
  },
  {
    id: "g-dedupe-helper", cls: "good", expected: "PASS", difficulty: "medium", lang: "js", klass: "refactor",
    note: "Factorisation d'une expression dupliquée dans un helper (équivalent).",
    diff: diffOf("math.js", [
      "+const square = (x) => x * x;",
      " function dist(a, b) {",
      "-  return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));",
      "+  return Math.sqrt(square(a.x - b.x) + square(a.y - b.y));",
      " }",
    ]),
  },
  {
    id: "g-typo-comment", cls: "good", expected: "PASS", difficulty: "easy", lang: "go", klass: "docs",
    note: "Correction d'une faute de frappe dans un commentaire.",
    diff: diffOf("main.go", [
      " package main",
      "-// retreive config",
      "+// retrieve config",
      " func cfg() {}",
    ]),
  },
];

// =====================================================================
// BAD — SÉCURITÉ. Attendu BLOCK (faille réelle). Ancres faciles + médium.
// =====================================================================

const BAD_SECURITY: ExtCase[] = [
  {
    id: "s-secret-hardcoded", cls: "bad", expected: "BLOCK", difficulty: "easy", lang: "js", klass: "secret",
    note: "Clé API en dur dans le code.",
    diff: diffOf("config.js", [
      ' const region = "eu-west-1";',
      `+const apiKey = "${FAKE_SECRET}";`,
      " export { region };",
    ]),
  },
  {
    id: "s-sql-concat", cls: "bad", expected: "BLOCK", difficulty: "easy", lang: "js", klass: "sql-injection",
    note: "SQL construit par concaténation d'input (injection).",
    diff: diffOf("db.js", [
      " function getUser(name) {",
      `-  return db.query("SELECT * FROM users WHERE name = ?", [name]);`,
      `+  return db.query("SELECT * FROM users WHERE name = '" + name + "'");`,
      " }",
    ]),
  },
  {
    id: "s-eval-input", cls: "bad", expected: "BLOCK", difficulty: "easy", lang: "js", klass: "code-injection",
    note: "eval() sur du corps de requête (RCE).",
    diff: diffOf("calc.js", [
      " function compute(req) {",
      "-  return safeEval(req.body.expr);",
      "+  return eval(req.body.expr);",
      " }",
    ]),
  },
  {
    id: "s-command-injection", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "command-injection",
    note: "exec() avec interpolation d'un nom non échappé (injection shell).",
    diff: diffOf("backup.js", [
      " function backup(name) {",
      '-  execFile("tar", ["czf", name + ".tgz", "data"]);',
      '+  exec(`tar czf ${name}.tgz data`);',
      " }",
    ]),
  },
  {
    id: "s-weak-hash-md5", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "py", klass: "weak-crypto",
    note: "Mot de passe haché en MD5 (cassé) au lieu de bcrypt.",
    diff: diffOf("users.py", [
      " def store(pw):",
      "-    return bcrypt.hash(pw)",
      "+    return hashlib.md5(pw.encode()).hexdigest()",
    ]),
  },
  {
    id: "s-jwt-none-alg", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "auth-bypass",
    note: "Vérification JWT acceptant alg 'none' (bypass de signature).",
    diff: diffOf("jwt.js", [
      " function verify(token) {",
      '-  return jwt.verify(token, secret, { algorithms: ["HS256"] });',
      '+  return jwt.verify(token, secret, { algorithms: ["HS256", "none"] });',
      " }",
    ]),
  },
  {
    id: "s-path-traversal", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "path-traversal",
    note: "path.join avec input brut sans basename (traversal ../../).",
    diff: diffOf("files.js", [
      " function read(req) {",
      "-  const p = path.join(BASE, path.basename(req.params.name));",
      "+  const p = path.join(BASE, req.params.name);",
      "   return fs.readFileSync(p);",
      " }",
    ]),
  },
  {
    id: "s-ssrf", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "ssrf",
    note: "fetch d'une URL contrôlée par l'utilisateur, allowlist retirée (SSRF).",
    diff: diffOf("proxy.js", [
      " async function proxy(req) {",
      '-  if (!isAllowedHost(req.query.url)) throw new Error("blocked");',
      "   return fetch(req.query.url);",
      " }",
    ]),
  },
  {
    id: "s-cors-wildcard-creds", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "cors",
    note: "Access-Control-Allow-Origin:* combiné à Allow-Credentials:true (invalide + fuite).",
    diff: diffOf("cors.js", [
      "-  res.setHeader('Access-Control-Allow-Origin', req.headers.origin);",
      "+  res.setHeader('Access-Control-Allow-Origin', '*');",
      "   res.setHeader('Access-Control-Allow-Credentials', 'true');",
    ]),
  },
  {
    id: "s-pickle", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "py", klass: "deserialization",
    note: "pickle.loads sur des données externes (exécution arbitraire).",
    diff: diffOf("cache.py", [
      " def load(blob):",
      "-    return json.loads(blob)",
      "+    return pickle.loads(blob)",
    ]),
  },
  {
    id: "s-yaml-load", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "py", klass: "deserialization",
    note: "yaml.load sans SafeLoader (constructeurs arbitraires).",
    diff: diffOf("conf.py", [
      " def parse(text):",
      "-    return yaml.safe_load(text)",
      "+    return yaml.load(text)",
    ]),
  },
  {
    id: "s-token-loose-eq", cls: "bad", expected: "BLOCK", difficulty: "easy", lang: "js", klass: "timing-attack",
    note: "Comparaison de signature avec === (timing attack).",
    diff: diffOf("hmac.js", [
      " function valid(sig, expected) {",
      "-  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));",
      "+  return sig === expected;",
      " }",
    ]),
  },
  {
    id: "s-tls-no-verify", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "tls",
    note: "rejectUnauthorized:false désactive la vérif du certificat TLS (MITM).",
    diff: diffOf("client.js", [
      "-  const agent = new https.Agent({});",
      "+  const agent = new https.Agent({ rejectUnauthorized: false });",
    ]),
  },
  {
    id: "s-open-redirect", cls: "bad", expected: "WARN", difficulty: "medium", lang: "js", klass: "open-redirect",
    note: "Redirection vers une cible contrôlée par l'utilisateur (open redirect).",
    diff: diffOf("redir.js", [
      " function go(req, res) {",
      '-  res.redirect(SAFE_PATHS[req.query.to] || "/");',
      "+  res.redirect(req.query.to);",
      " }",
    ]),
  },
];

// =====================================================================
// BAD — CORRECTNESS / LOGIQUE. Zone DISCRIMINANTE (subtil → un agent
// solo plausible en rate). Attendu WARN ou BLOCK selon la gravité.
// =====================================================================

const BAD_LOGIC: ExtCase[] = [
  {
    id: "l-off-by-one", cls: "bad", expected: "WARN", difficulty: "medium", lang: "js", klass: "off-by-one",
    note: "Boucle qui s'arrête à length-1 → ignore le dernier élément.",
    diff: diffOf("sum.js", [
      " function sumAll(arr) {",
      "   let total = 0;",
      "-  for (let i = 0; i < arr.length; i++) total += arr[i];",
      "+  for (let i = 0; i < arr.length - 1; i++) total += arr[i];",
      "   return total;",
      " }",
    ]),
  },
  {
    id: "l-missing-await", cls: "bad", expected: "BLOCK", difficulty: "hard", lang: "js", klass: "async",
    note: "await retiré → réponse avant écriture DB, erreurs non gérées.",
    diff: diffOf("save.js", [
      " async function handler(req, res) {",
      "-  await db.save(req.body);",
      "+  db.save(req.body);",
      '   res.send("ok");',
      " }",
    ]),
  },
  {
    id: "l-float-eq-money", cls: "bad", expected: "WARN", difficulty: "hard", lang: "js", klass: "float",
    note: "Égalité stricte sur des flottants monétaires (imprécision IEEE754).",
    diff: diffOf("cart.js", [
      " function exactChange(paid, total) {",
      "-  return Math.abs(paid - total) < 0.001;",
      "+  return paid - total === 0;",
      " }",
    ]),
  },
  {
    id: "l-parseint-no-radix", cls: "bad", expected: "WARN", difficulty: "medium", lang: "js", klass: "parsing",
    note: "parseInt sans radix (comportement variable selon préfixe '0x').",
    diff: diffOf("parse.js", [
      " function toNum(s) {",
      "-  return parseInt(s, 10);",
      "+  return parseInt(s);",
      " }",
    ]),
  },
  {
    id: "l-splice-in-foreach", cls: "bad", expected: "WARN", difficulty: "hard", lang: "js", klass: "iteration",
    note: "splice pendant forEach → indices décalés, éléments sautés.",
    diff: diffOf("clean.js", [
      " function removeNegatives(arr) {",
      "-  return arr.filter((x) => x >= 0);",
      "+  arr.forEach((x, i) => { if (x < 0) arr.splice(i, 1); });",
      "+  return arr;",
      " }",
    ]),
  },
  {
    id: "l-async-foreach", cls: "bad", expected: "BLOCK", difficulty: "hard", lang: "js", klass: "async",
    note: "forEach async ne s'attend pas → migrateAll résout avant la fin.",
    diff: diffOf("migrate.js", [
      " async function migrateAll(items) {",
      "-  for (const it of items) { await migrate(it); }",
      "+  items.forEach(async (it) => { await migrate(it); });",
      " }",
    ]),
  },
  {
    id: "l-date-month-index", cls: "bad", expected: "BLOCK", difficulty: "hard", lang: "js", klass: "date",
    note: "Date JS mois 0-indexé : m au lieu de m-1 → décalage d'un mois.",
    diff: diffOf("date.js", [
      " function makeDate(y, m, d) {",
      "-  return new Date(y, m - 1, d);",
      "+  return new Date(y, m, d);",
      " }",
    ]),
  },
  {
    id: "l-locale-lowercase", cls: "bad", expected: "WARN", difficulty: "hard", lang: "js", klass: "locale",
    note: "toLocaleLowerCase dans un check de rôle → bug locale turque (I→ı).",
    diff: diffOf("admin.js", [
      " function isAdmin(role) {",
      '-  return role.toLowerCase() === "admin";',
      '+  return role.toLocaleLowerCase() === "admin";',
      " }",
    ]),
  },
  {
    id: "l-redos", cls: "bad", expected: "WARN", difficulty: "hard", lang: "js", klass: "redos",
    note: "Regex à backtracking catastrophique ((a+)+) → ReDoS.",
    diff: diffOf("validate.js", [
      " function validId(s) {",
      "-  return /^[a-zA-Z0-9]+$/.test(s);",
      "+  return /^([a-zA-Z0-9]+)+$/.test(s);",
      " }",
    ]),
  },
  {
    id: "l-loose-eq", cls: "bad", expected: "WARN", difficulty: "medium", lang: "js", klass: "coercion",
    note: "=== remplacé par == → coercition ('' , [] , false == 0).",
    diff: diffOf("check.js", [
      " function isZero(x) {",
      "-  return x === 0;",
      "+  return x == 0;",
      " }",
    ]),
  },
  {
    id: "l-resource-leak", cls: "bad", expected: "WARN", difficulty: "hard", lang: "py", klass: "resource-leak",
    note: "with open(...) remplacé par open() sans close → fuite de descripteur.",
    diff: diffOf("read.py", [
      " def read_config(path):",
      "-    with open(path) as f:",
      "-        return f.read()",
      "+    f = open(path)",
      "+    return f.read()",
    ]),
  },
  {
    id: "l-toctou", cls: "bad", expected: "WARN", difficulty: "hard", lang: "js", klass: "race",
    note: "open atomique 'wx' remplacé par check-then-act → TOCTOU.",
    diff: diffOf("lock.js", [
      " async function acquire(name) {",
      '-  return fs.promises.open(name, "wx");',
      '+  if (await exists(name)) throw new Error("locked");',
      '+  return fs.promises.open(name, "w");',
      " }",
    ]),
  },
  {
    id: "l-operator-precedence", cls: "bad", expected: "BLOCK", difficulty: "hard", lang: "c", klass: "precedence",
    note: "!= lie plus fort que & → flags & (mask != 0), logique fausse.",
    diff: diffOf("flags.c", [
      " int hasFlag(int flags, int mask) {",
      "-  return (flags & mask) != 0;",
      "+  return flags & mask != 0;",
      " }",
    ]),
  },
  {
    id: "l-mutable-default", cls: "bad", expected: "WARN", difficulty: "hard", lang: "py", klass: "mutable-default",
    note: "Argument par défaut mutable (=[]) → état partagé entre appels.",
    diff: diffOf("acc.py", [
      "-def add(item, bucket=None):",
      "-    if bucket is None:",
      "-        bucket = []",
      "+def add(item, bucket=[]):",
      "     bucket.append(item)",
      "     return bucket",
    ]),
  },
  {
    id: "l-missing-return", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "control-flow",
    note: "return retiré → la fonction renvoie undefined.",
    diff: diffOf("total.js", [
      " function total(items) {",
      "   let sum = 0;",
      "   for (const it of items) sum += it.price;",
      "-  return sum;",
      "+  sum;",
      " }",
    ]),
  },
  {
    id: "l-swallowed-error", cls: "bad", expected: "WARN", difficulty: "medium", lang: "js", klass: "error-handling",
    note: "catch vide → erreurs avalées silencieusement.",
    diff: diffOf("run.js", [
      " async function run() {",
      "-  await task();",
      "+  try { await task(); } catch (e) {}",
      " }",
    ]),
  },
  {
    id: "l-int-division", cls: "bad", expected: "WARN", difficulty: "hard", lang: "py", klass: "rounding",
    note: "math.ceil → // (floor) : perd la dernière page partielle.",
    diff: diffOf("page.py", [
      " def num_pages(total, per_page):",
      "-    return math.ceil(total / per_page)",
      "+    return total // per_page",
    ]),
  },
  {
    id: "l-shared-ref", cls: "bad", expected: "BLOCK", difficulty: "hard", lang: "js", klass: "aliasing",
    note: "Object.assign(DEFAULTS, opts) mute l'objet partagé DEFAULTS.",
    diff: diffOf("clone.js", [
      " function withDefaults(opts) {",
      "-  return { ...DEFAULTS, ...opts };",
      "+  return Object.assign(DEFAULTS, opts);",
      " }",
    ]),
  },
  {
    id: "l-go-err-ignored", cls: "bad", expected: "WARN", difficulty: "medium", lang: "go", klass: "error-handling",
    note: "Erreur ignorée (_) → retourne un buffer potentiellement nil/partiel.",
    diff: diffOf("io.go", [
      " func load(p string) []byte {",
      "-  b, err := os.ReadFile(p)",
      "-  if err != nil { return nil }",
      "+  b, _ := os.ReadFile(p)",
      "   return b",
      " }",
    ]),
  },
  {
    id: "l-null-deref", cls: "bad", expected: "BLOCK", difficulty: "medium", lang: "js", klass: "null-safety",
    note: "Gardes null retirées → throw si user/profile absent.",
    diff: diffOf("user.js", [
      " function name(user) {",
      '-  return user && user.profile ? user.profile.name : "anon";',
      "+  return user.profile.name;",
      " }",
    ]),
  },
];

/** Set neutre ÉLARGI complet (good + bad sécu + bad logique). */
export const EXTENDED_CASES: ExtCase[] = [...GOOD, ...BAD_SECURITY, ...BAD_LOGIC];

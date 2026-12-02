// Persistance locale SQLite via le module natif node:sqlite.
// Aucune dépendance native à compiler : node:sqlite est intégré à Node >= 22.
import { DatabaseSync } from "node:sqlite";
import { appendFileSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { redactDeep } from "./redact.ts";
import { getAuditKey, hmacEventHash } from "./audit_key.ts";
import { applyContinuityMigrations } from "./continuity/migration.ts";
import { dataPath } from "./data_root.ts";

// BOBY_DB_PATH permet aux tests (et à un éventuel processus isolé) de
// pointer une autre base SQLite sans toucher data/council.sqlite.
export const DB_PATH = process.env.BOBY_DB_PATH
  ? resolve(process.env.BOBY_DB_PATH)
  : dataPath("council.sqlite");
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    mode        TEXT NOT NULL DEFAULT 'direct',   -- direct | group | debate
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,                -- user | assistant | judge | system
    author_id       TEXT NOT NULL,                -- 'user' | connector id | 'judge'
    author_name     TEXT NOT NULL,
    tier            INTEGER NOT NULL DEFAULT 1,   -- 0 mock | 1 stable | 2 experimental
    round           INTEGER NOT NULL DEFAULT 0,   -- 0 hors débat ; 1/2/3 en débat
    content         TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'done', -- pending|streaming|done|error|cooldown
    meta            TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at, conversation_id);

  CREATE TABLE IF NOT EXISTS work_orders (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    payload         TEXT NOT NULL,                -- JSON conforme au work_order schema
    status          TEXT NOT NULL DEFAULT 'draft',-- draft | approved | rejected
    created_at      TEXT NOT NULL,
    decided_at      TEXT
  );

  CREATE TABLE IF NOT EXISTS executor_runs (
    id            TEXT PRIMARY KEY,
    work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    executor      TEXT NOT NULL,                  -- claude-code | codex
    project_path  TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'queued', -- queued|running|done|error
    exit_code     INTEGER,
    started_at    TEXT,
    finished_at   TEXT,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Migration douce : ajoute context_path à une base antérieure.
try {
  db.exec("ALTER TABLE conversations ADD COLUMN context_path TEXT");
} catch {
  /* colonne déjà présente */
}

// PR-UX-V2 — colonne thinking sur messages. Stocke les reasoning/thinking
// tokens des connecteurs qui en émettent (Claude extended-thinking, OpenAI
// o-series, etc.). Affiché en collapsible 🧠 côté UI. NULL = pas de pensée.
try {
  db.exec("ALTER TABLE messages ADD COLUMN thinking TEXT");
} catch {
  /* colonne déjà présente */
}

// Plan v3 2.3 — recherche plein texte dans les messages (GET /api/search).
// FTS5 en contenu externe (le texte reste dans `messages`, l'index ne garde
// que les jetons) tenu à jour par déclencheurs. Accents et casse ignorés
// (« electricite » trouve « Électricité »). Remplissage des messages existants
// une seule fois, à la création de l'index. Idempotent. Sans FTS5 dans la
// build SQLite, le serveur démarre quand même et la route répond 503.
let messageSearchReady = false;
export function ensureMessageSearchIndex(
  fts5Compiled = db.prepare("SELECT 1 FROM pragma_compile_options WHERE compile_options = 'ENABLE_FTS5'").get() !== undefined,
): boolean {
  messageSearchReady = fts5Compiled;
  if (!fts5Compiled) return false;
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'messages_fts'").get();
  db.exec(`
    BEGIN;
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      content, content='messages', content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
    END;
    CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF content ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
      INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
    END;
    ${exists ? "" : "INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');"}
    COMMIT;
  `);
  return true;
}
ensureMessageSearchIndex();

export function isMessageSearchReady(): boolean {
  return messageSearchReady;
}

// --- v0.2.0 : socle sécurité ----------------------------------------------
// Journal d'audit append-only. Triggers SQL qui interdisent UPDATE/DELETE
// pour garantir l'immuabilité au niveau base, indépendamment du code.
//
// Hardening 28-mai H4 — Hash chain SHA-256 :
//   - colonne event_hash : SHA256(prev_hash + id + ts + kind + actor + payload_json)
//   - colonne prev_event_hash : pointeur vers le hash de l'event précédent (ts asc)
// Sans hash chain, le `prev_event_id` ne protégeait QUE contre la modification
// (triggers _no_update/_no_delete). Mais INSÉRER un event fake taggé avec un
// id valide est possible et indétectable. Avec hash chain : tout insert hors-
// séquence casse la chaîne, vérifiable post-hoc via scripts/verify_audit_chain.ts.
db.exec(`
  CREATE TABLE IF NOT EXISTS audit_events (
    id              TEXT PRIMARY KEY,
    ts              TEXT NOT NULL,
    kind            TEXT NOT NULL,
    actor           TEXT NOT NULL,
    payload_json    TEXT NOT NULL DEFAULT '{}',
    prev_event_id   TEXT,
    prev_event_hash TEXT,
    event_hash      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_audit_events_ts ON audit_events(ts);
  CREATE TRIGGER IF NOT EXISTS audit_events_no_update
    BEFORE UPDATE ON audit_events
    BEGIN SELECT RAISE(ABORT, 'audit_events est append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
    BEFORE DELETE ON audit_events
    BEGIN SELECT RAISE(ABORT, 'audit_events est append-only'); END;
`);
// ALTER idempotent pour bases existantes (rétro-compat).
try { db.exec("ALTER TABLE audit_events ADD COLUMN prev_event_hash TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE audit_events ADD COLUMN event_hash TEXT"); } catch { /* déjà là */ }
db.exec(`

  CREATE TABLE IF NOT EXISTS client_commands (
    idempotency_key TEXT PRIMARY KEY,
    body_hash       TEXT NOT NULL,
    status_code     INTEGER NOT NULL,
    response_json   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_client_commands_expires ON client_commands(expires_at);

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id            TEXT PRIMARY KEY,
    created_at    TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    last_seen_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
`);

// AH4 (audit auth v0.4) : visibilité sur les sessions actives.
// IP source (Tailscale 100.x.x.x) + user-agent + revoked_at pour tracer
// les sessions sans casser l'existant. Migrations idempotentes.
try { db.exec("ALTER TABLE auth_sessions ADD COLUMN ip TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE auth_sessions ADD COLUMN user_agent TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE auth_sessions ADD COLUMN revoked_at TEXT"); } catch { /* déjà là */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_auth_sessions_revoked ON auth_sessions(revoked_at)"); } catch { /* déjà là */ }
// Spec 025 §7.4 : 1 = session née de `POST /api/auth/login` ; une session créée par un script ou un test vaut 0.
try { db.exec("ALTER TABLE auth_sessions ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0"); } catch { /* déjà là */ }

// --- Archivage de conversation (audit ticket unique 2026-08-10, P1 #21) ----
// La sidebar n'offrait aucune action : ni renommage, ni retrait. Le renommage
// passait déjà par PATCH /api/conversations/:id ; il manquait un moyen de
// SORTIR une conversation de la liste. On archive (réversible, rien n'est
// détruit) plutôt que de supprimer — une suppression serait irréversible sur
// une app exposée sur Internet.
try { db.exec("ALTER TABLE conversations ADD COLUMN archived_at TEXT"); } catch { /* déjà là */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_archived ON conversations(archived_at)"); } catch { /* déjà là */ }
db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_active_order ON conversations(archived_at, updated_at DESC) WHERE archived_at IS NULL;
         CREATE INDEX IF NOT EXISTS idx_conversations_archived_order ON conversations(updated_at DESC) WHERE archived_at IS NOT NULL;`);

// Isolation sandbox : état du worktree (branche, baseSha, diff, stats) attaché
// au run. NULL pour un run hôte. Sans cette colonne, le diff capturé n'aurait
// nulle part où vivre entre la fin du run et la décision de Bibi.
try { db.exec("ALTER TABLE executor_runs ADD COLUMN sandbox_json TEXT"); } catch { /* déjà là */ }

// Migration approval one-shot sur work_orders.
try { db.exec("ALTER TABLE work_orders ADD COLUMN consumed_at TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE work_orders ADD COLUMN consumed_by_run_id TEXT"); } catch { /* déjà là */ }

// --- PR3 : work orders liés à un projet (extension minimale) --------------
// Garde la table existante (réutilisation explicite Bibi PR3 §4). Ajout des
// colonnes nécessaires pour le tracking projet. Migrations idempotentes.
try { db.exec("ALTER TABLE work_orders ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE work_orders ADD COLUMN title TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE work_orders ADD COLUMN goal TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE work_orders ADD COLUMN assigned_agent TEXT"); } catch { /* déjà là */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_work_orders_project ON work_orders(project_id, created_at DESC)"); } catch { /* déjà là */ }

// One-shot strict : un seul run total par work order (audit Codex v0.2.0).
// On supprime l'ancien index partiel s'il existait avant.
try { db.exec("DROP INDEX IF EXISTS uniq_active_run_per_wo"); } catch { /* ok */ }
try {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_run_per_wo
      ON executor_runs(work_order_id);
  `);
} catch { /* déjà là */ }

// Scope idempotency-keys par route + session (audit Codex v0.2.0).
try { db.exec("ALTER TABLE client_commands ADD COLUMN route TEXT NOT NULL DEFAULT ''"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE client_commands ADD COLUMN session_id TEXT NOT NULL DEFAULT ''"); } catch { /* déjà là */ }
// `session_id` a d'abord stocké la valeur BRUTE du cookie de session ; elle est
// désormais une empreinte `auditSid` (16 hexa). Les lignes au format d'avant ne
// pourraient plus égaler l'empreinte d'une session légitime : un rejeu de clé
// d'idempotence y répondrait « conflit » (409) au lieu de rendre la réponse mise
// en cache. Elles expirent seules en 24 h, mais on ne laisse pas 24 h de 409
// possibles — ni le secret au repos une minute de plus — pour une table dont
// c'est le seul rôle. Purge idempotente, strictement réductrice : ces lignes
// n'accordent rien, elles ne servent qu'à répondre à un rejeu.
try {
  db.exec(
    "DELETE FROM client_commands WHERE session_id != '' AND session_id NOT GLOB '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'",
  );
} catch { /* table absente au tout premier boot */ }
try { db.exec("ALTER TABLE client_commands ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'"); } catch { /* déjà là */ }

// --- v0.2.X : projets persistants ------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    root_path    TEXT,
    color        TEXT DEFAULT '#7c9cff',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    archived_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_projects_archived ON projects(archived_at);
`);
try { db.exec("ALTER TABLE conversations ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL"); } catch { /* déjà là */ }
try { db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, updated_at)"); } catch { /* déjà là */ }

// Assistants personnels (src/server/assistants) : la table est créée ici, avant la colonne qui la référence.
db.exec(`
  CREATE TABLE IF NOT EXISTS assistants (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    role         TEXT NOT NULL DEFAULT '',
    connector_id TEXT NOT NULL,
    notes        TEXT NOT NULL DEFAULT '',
    can_build    INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
`);
// Bases créées avant la permission « construire » : la colonne est ajoutée, éteinte.
try { db.exec("ALTER TABLE assistants ADD COLUMN can_build INTEGER NOT NULL DEFAULT 0"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE conversations ADD COLUMN assistant_id TEXT REFERENCES assistants(id) ON DELETE SET NULL"); } catch { /* déjà là */ }

// --- PR2 : project workspace (slug + repo_path + patch_proposals) ---------
// `slug` est un identifiant URL-safe stable, unique. Format imposé :
//   ^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$   — voir projects/workspace.ts.
// `repo_path` est résolu et géré par boby : sous /var/lib/boby/projects/<slug>/repo.
// Différent de `root_path` (qui pouvait pointer un dossier utilisateur arbitraire).
try { db.exec("ALTER TABLE projects ADD COLUMN slug TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN repo_path TEXT"); } catch { /* déjà là */ }
// Index UNIQUE partial : ignore les projets historiques sans slug (NULL).
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uniq_projects_slug ON projects(slug) WHERE slug IS NOT NULL"); } catch { /* déjà là */ }

// --- PR-B v0.96 — Project lifecycle + templates (Kimi) ---------------------
try { db.exec("ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'idle'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN template_id TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN env_scope_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN secrets_scope_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN acceptance_criteria_json TEXT NOT NULL DEFAULT '[]'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE projects ADD COLUMN last_workflow_id TEXT"); } catch { /* déjà là */ }

// `patch_proposals` : un patch (diff unifié) suggéré par un agent ou humain,
// en attente d'approval Bibi. PR2 ne fait PAS git apply — c'est PR3.
// L'état applicatif vit en DB ; le contenu textuel du diff est stocké tel
// quel (pas de blob disque) pour audit/rejouabilité.
db.exec(`
  CREATE TABLE IF NOT EXISTS patch_proposals (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    diff_text       TEXT NOT NULL,
    base_ref        TEXT,                                      -- HEAD au moment de la création (sha)
    author          TEXT NOT NULL DEFAULT 'agent',             -- agent | user | <agent-id>
    status          TEXT NOT NULL DEFAULT 'pending',           -- pending | approved | rejected
    created_at      TEXT NOT NULL,
    decided_at      TEXT,
    decision_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_patch_proposals_project ON patch_proposals(project_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_patch_proposals_status ON patch_proposals(status, created_at DESC);
`);

// --- v0.3 : Project Memory (fusion Bibi-Graph + Project Memory) ------------
// Fiche vivante par projet : stack, commandes, archi, conventions, pièges,
// décisions. Permet à boby de maintenir une cohérence cross-projet.
// Voir docs/COUNCIL_STRATEGY_v0.3.md §4 Phase 1 A1.
//
// PR4 NOTE : table conservée comme résumé/cache projet. La nouvelle table
// `memory_items` ci-dessous est le store fine-grained avec source/status/
// confidence/FTS5. Les deux coexistent — aucune migration de données.
db.exec(`
  CREATE TABLE IF NOT EXISTS project_memory (
    project_id          TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    stack_json          TEXT NOT NULL DEFAULT '[]',
    commands_json       TEXT NOT NULL DEFAULT '{}',
    architecture_notes  TEXT NOT NULL DEFAULT '',
    conventions_json    TEXT NOT NULL DEFAULT '[]',
    gotchas_json        TEXT NOT NULL DEFAULT '[]',
    decisions_json      TEXT NOT NULL DEFAULT '[]',
    updated_at          TEXT NOT NULL
  );
`);

// --- PR4 : Project Memory V1 — fine-grained memory items ------------------
// Sécurité :
//   - aucun item ne devient `active` automatiquement (les agents proposent
//     en `draft`, Bibi valide pour active) ;
//   - les supprimés sont `archived`/`superseded`, jamais DELETE ;
//   - chaque item a une source (manual|message|conversation|work_order|patch|audit|system) ;
//   - project_id FK CASCADE → isolation stricte par projet.
db.exec(`
  CREATE TABLE IF NOT EXISTS memory_items (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    title           TEXT NOT NULL,
    content         TEXT NOT NULL,
    source_type     TEXT NOT NULL,
    source_id       TEXT,
    confidence      REAL NOT NULL DEFAULT 1.0,
    status          TEXT NOT NULL DEFAULT 'active',
    supersedes_id   TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    last_used_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_memory_items_project ON memory_items(project_id, status, kind);
  CREATE INDEX IF NOT EXISTS idx_memory_items_updated ON memory_items(project_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_memory_items_supersedes ON memory_items(supersedes_id);
`);

// FTS5 virtual table + triggers de synchro. Si FTS5 absent dans la build
// SQLite (rare avec node:sqlite), on tombe en fallback LIKE — exposé via
// /api/memory/status pour que Bibi sache.
let memoryFtsAvailable = false;
try {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_items_fts USING fts5(
      title, content, kind, project_id UNINDEXED,
      content='memory_items', content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER IF NOT EXISTS memory_items_ai AFTER INSERT ON memory_items BEGIN
      INSERT INTO memory_items_fts(rowid, title, content, kind, project_id)
        VALUES (new.rowid, new.title, new.content, new.kind, new.project_id);
    END;
    CREATE TRIGGER IF NOT EXISTS memory_items_ad AFTER DELETE ON memory_items BEGIN
      INSERT INTO memory_items_fts(memory_items_fts, rowid, title, content, kind, project_id)
        VALUES ('delete', old.rowid, old.title, old.content, old.kind, old.project_id);
    END;
    CREATE TRIGGER IF NOT EXISTS memory_items_au AFTER UPDATE ON memory_items BEGIN
      INSERT INTO memory_items_fts(memory_items_fts, rowid, title, content, kind, project_id)
        VALUES ('delete', old.rowid, old.title, old.content, old.kind, old.project_id);
      INSERT INTO memory_items_fts(rowid, title, content, kind, project_id)
        VALUES (new.rowid, new.title, new.content, new.kind, new.project_id);
    END;
  `);
  memoryFtsAvailable = true;
} catch {
  memoryFtsAvailable = false;
}

/** True si SQLite a FTS5 (et donc memory_items_fts est utilisable). */
export function isMemoryFtsAvailable(): boolean {
  return memoryFtsAvailable;
}

/** Injection déterministe des tests du fallback LIKE (aucun appel produit). */
export function _setMemoryFtsAvailableForTest(available: boolean): void {
  memoryFtsAvailable = available;
}

// --- Push subscriptions (Web Push API) ------------------------------------
// Permet à boby d'envoyer des notifs sur le tel de Bibi (PWA installée).
// Phase mobile-push, mai 2026.
db.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           TEXT PRIMARY KEY,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    user_agent   TEXT NOT NULL DEFAULT '',
    label        TEXT,
    created_at   TEXT NOT NULL,
    last_used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_created
    ON push_subscriptions(created_at);
`);

// --- MCP counters persistants (SQLite) ------------------------------------
// Résout les failles "budget mémoire" identifiées par Codex et Gemini
// dans la cross-review PR #11. Avant : Map en mémoire → crash reset.
// Après : table SQLite → budget honoré même après redémarrage.
db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_call_counters (
    project_id        TEXT PRIMARY KEY,
    window_start_ms   INTEGER NOT NULL,
    count             INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS mcp_cost_counters (
    project_id        TEXT NOT NULL,
    day_key           TEXT NOT NULL,           -- ISO YYYY-MM-DD
    usd               REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, day_key)
  );
  CREATE INDEX IF NOT EXISTS idx_mcp_cost_day ON mcp_cost_counters(day_key);
`);

// --- v0.2.0b : run_attempts + heartbeat -----------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS run_attempts (
    id                TEXT PRIMARY KEY,
    run_id            TEXT NOT NULL REFERENCES executor_runs(id) ON DELETE CASCADE,
    started_at        TEXT NOT NULL,
    finished_at       TEXT,
    exit_code         INTEGER,
    status            TEXT NOT NULL DEFAULT 'running',
    host              TEXT,
    pid               INTEGER,
    last_heartbeat_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_run_attempts_run ON run_attempts(run_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_run_attempts_heartbeat ON run_attempts(status, last_heartbeat_at);
`);

// --- s3 : historique conversationnel Telegram -----------------------------
// Stocke les derniers messages échangés avec Bibi sur Telegram pour les
// re-injecter en contexte des prochaines classifications (sinon chaque
// message est amnésique — "et donc ?" n'a pas de sens sans history).
db.exec(`
  CREATE TABLE IF NOT EXISTS telegram_chat_history (
    id          TEXT PRIMARY KEY,
    chat_id     INTEGER NOT NULL,
    role        TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
    content     TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_telegram_chat_history_chat
    ON telegram_chat_history(chat_id, created_at DESC);
`);

// --- s3 : budget cap quotidien --------------------------------------------
// Track chaque call agent (claude/codex) + chaque call council pour
// estimer le coût quotidien. Si BOBY_DAILY_BUDGET_USD est dépassé, on
// refuse les nouveaux spawns avec un message Telegram explicite à
// Bibi. Évite runaway de coûts (claude boucle, agent broken, etc.).
//
// Estimation imprécise mais conservative : claude $0.05/call,
// codex $0.10/call. Les vrais coûts seront < ces estimates, donc on
// se trompe en SAFE direction. Pour précision future : parser
// `claude --output-format=json` qui retourne `{usage: {...}}`.
db.exec(`
  CREATE TABLE IF NOT EXISTS daily_agent_calls (
    day_key       TEXT NOT NULL,           -- ISO YYYY-MM-DD
    agent         TEXT NOT NULL,           -- claude | codex
    kind          TEXT NOT NULL,           -- pipeline | council | chat
    count         INTEGER NOT NULL DEFAULT 0,
    estimated_usd REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (day_key, agent, kind)
  );
  CREATE INDEX IF NOT EXISTS idx_daily_agent_calls_day ON daily_agent_calls(day_key);
`);

// --- s3 : council deploy gate ---------------------------------------------
// Quand un job arrive en PATCH_READY (claude a produit un diff), avant
// de demander la 2e approval Telegram à Bibi, on lance un council d'IA
// (claude + codex en parallèle) qui audite le diff et rend un verdict
// structuré. Le résultat enrichit le message Telegram pour que Bibi
// décide en connaissance de cause.
//
// - council_sessions : 1 ligne par run de council (lié à un job_id).
// - council_votes    : 1 ligne par agent qui a voté dans la session.
//
// verdict ∈ {PASS, WARN, BLOCK} :
//   - PASS  : RAS, mergeable en l'état.
//   - WARN  : findings non-bloquants, à savoir avant d'approuver.
//   - BLOCK : finding sérieux, recommande de rejeter.
//
// findings_json : array de strings, chaque string = une remarque ciblée.
db.exec(`
  CREATE TABLE IF NOT EXISTS council_sessions (
    id           TEXT PRIMARY KEY,
    job_id       TEXT NOT NULL,
    diff_bytes   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    finished_at  TEXT,
    summary      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_council_sessions_job ON council_sessions(job_id);

  CREATE TABLE IF NOT EXISTS council_votes (
    id            TEXT PRIMARY KEY,
    session_id    TEXT NOT NULL REFERENCES council_sessions(id) ON DELETE CASCADE,
    agent         TEXT NOT NULL,
    verdict       TEXT NOT NULL CHECK(verdict IN ('PASS', 'WARN', 'BLOCK', 'ERROR')),
    findings_json TEXT NOT NULL DEFAULT '[]',
    next_action   TEXT,
    duration_ms   INTEGER NOT NULL DEFAULT 0,
    raw_output    TEXT,
    created_at    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_council_votes_session ON council_votes(session_id);
`);

// ---------------------------------------------------------------------------
// PR-OMEGA PR-1 — Tool Gateway MCP (v0.86.0)
// tools_registry      : catalogue central de tous les tools exposés via la
//                       gateway (built-in + auto-installés via /api/tools/install).
// tools_credentials   : credentials chiffrés AES-256-GCM par (user_id, service).
//                       JAMAIS de plaintext. Master key vient de
//                       BOBY_GATEWAY_KEY (env) ou est dérivée+stockée dans
//                       settings("gateway.master_key") au premier boot.
// tools_pending_confirm : human-in-the-loop pour actions monétaires /
//                         irréversibles. TTL 15 min, args signés HMAC-SHA256.
//
// L'audit reste sur audit_events (hash-chained + append-only) avec kinds
// "mcp.tool.*", "mcp.tool.install.*", "mcp.tool.confirm.*".
db.exec(`
  CREATE TABLE IF NOT EXISTS tools_registry (
    tool_id          TEXT PRIMARY KEY,
    server_id        TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    required_scopes  TEXT NOT NULL DEFAULT '[]',
    category         TEXT NOT NULL DEFAULT 'dev',
    capabilities     TEXT NOT NULL DEFAULT '[]',
    tags             TEXT NOT NULL DEFAULT '[]',
    source           TEXT NOT NULL DEFAULT 'builtin',
    package_name     TEXT,
    package_version  TEXT,
    install_status   TEXT NOT NULL DEFAULT 'ready',
    risk_level       TEXT NOT NULL DEFAULT 'low',
    requires_confirm INTEGER NOT NULL DEFAULT 0,
    last_seen        TEXT NOT NULL,
    created_at       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tools_registry_server   ON tools_registry(server_id);
  CREATE INDEX IF NOT EXISTS idx_tools_registry_category ON tools_registry(category);
  CREATE INDEX IF NOT EXISTS idx_tools_registry_source   ON tools_registry(source);

  CREATE TABLE IF NOT EXISTS tools_credentials (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL,
    service_name     TEXT NOT NULL,
    field_name       TEXT NOT NULL,
    ciphertext_b64   TEXT NOT NULL,
    iv_b64           TEXT NOT NULL,
    auth_tag_b64     TEXT NOT NULL,
    scopes           TEXT NOT NULL DEFAULT '[]',
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    expires_at       TEXT,
    UNIQUE(user_id, service_name, field_name)
  );
  CREATE INDEX IF NOT EXISTS idx_tools_credentials_user_service
    ON tools_credentials(user_id, service_name);

  CREATE TABLE IF NOT EXISTS tools_pending_confirm (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    tool_id         TEXT NOT NULL,
    args_json       TEXT NOT NULL,
    risk_level      TEXT NOT NULL,
    reason          TEXT NOT NULL,
    estimated_cost  TEXT,
    status          TEXT NOT NULL DEFAULT 'pending',
    created_at      TEXT NOT NULL,
    decided_at      TEXT,
    expires_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tools_pending_user
    ON tools_pending_confirm(user_id, status);

  CREATE TABLE IF NOT EXISTS mcp_external_servers (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    transport        TEXT NOT NULL CHECK(transport IN ('http', 'stdio')),
    endpoint         TEXT NOT NULL,
    auth_token_b64   TEXT,
    install_status   TEXT NOT NULL DEFAULT 'pending',
    last_seen        TEXT,
    tools_count      INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_mcp_external_servers_status
    ON mcp_external_servers(install_status);
`);

try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN name TEXT NOT NULL DEFAULT ''"); } catch { /* déjà là */ }
// P1 #24 — dernier message d'erreur d'un serveur MCP. Un connecteur en panne
// s'affichait « FAILED » sans la moindre explication ni action possible : on
// conserve la cause du dernier échec pour l'exposer dans l'UI.
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN last_error TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN transport TEXT NOT NULL DEFAULT 'http'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN endpoint TEXT NOT NULL DEFAULT ''"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN auth_token_b64 TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN install_status TEXT NOT NULL DEFAULT 'pending'"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN last_seen TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE mcp_external_servers ADD COLUMN tools_count INTEGER NOT NULL DEFAULT 0"); } catch { /* déjà là */ }

// Plan v3 2.5 — pièces jointes d'une discussion (conversation_files.ts).
// message_id NULL = déposé, pas encore annoncé aux IA.
db.exec(`
  CREATE TABLE IF NOT EXISTS conversation_files (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id      TEXT,
    original_name   TEXT NOT NULL,
    storage_name    TEXT NOT NULL,
    mime            TEXT NOT NULL,
    size            INTEGER NOT NULL,
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_conversation_files_conv ON conversation_files(conversation_id, message_id);
`);

// Données d'un logiciel créé dans une discussion (conversation_data.ts) : enregistrements JSON rangés par collection.
db.exec(`
  CREATE TABLE IF NOT EXISTS conversation_data (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    collection      TEXT NOT NULL,
    id              TEXT NOT NULL,
    json            TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (conversation_id, collection, id)
  );
`);

// ---------------------------------------------------------------------------
// PR-OMEGA PR-2 — Multimodal media (v0.87.0)
// media_generations : trace de chaque génération (image/vidéo) avec cost +
//                     storage path + status. Référence un tool de la
//                     gateway pour l'audit chain. Servira aussi /media UI.
db.exec(`
  CREATE TABLE IF NOT EXISTS media_generations (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    tool_id         TEXT NOT NULL,                    -- ex: "fal.veo-3-1"
    media_type      TEXT NOT NULL CHECK(media_type IN ('image', 'video', 'audio')),
    prompt          TEXT NOT NULL,
    negative_prompt TEXT,
    duration_s      REAL,                             -- vidéo
    resolution      TEXT,                             -- "1080p" / "4K"
    aspect_ratio    TEXT,                             -- "16:9" / "9:16" / "1:1"
    seed            INTEGER,
    provider        TEXT NOT NULL,                    -- 'fal' | 'replicate' | 'direct'
    provider_request_id TEXT,
    status          TEXT NOT NULL DEFAULT 'queued',   -- queued | running | done | failed
    output_path     TEXT,                             -- data/media/<id>.mp4
    thumbnail_path  TEXT,                             -- data/media/<id>_thumb.jpg
    cost_usd        REAL NOT NULL DEFAULT 0,
    error           TEXT,
    meta            TEXT NOT NULL DEFAULT '{}',       -- JSON pour stocker model_version, options
    created_at      TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_media_gen_user_created ON media_generations(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_media_gen_status      ON media_generations(status);

  CREATE TABLE IF NOT EXISTS media_budget (
    user_id           TEXT PRIMARY KEY,
    daily_cap_usd     REAL NOT NULL DEFAULT 10,
    monthly_cap_usd   REAL NOT NULL DEFAULT 200,
    spent_today_usd   REAL NOT NULL DEFAULT 0,
    spent_month_usd   REAL NOT NULL DEFAULT 0,
    last_reset_day    TEXT NOT NULL,
    last_reset_month  TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// PR-OMEGA PR-4 — Agentic workflows (v0.89.0)
// workflows           : goal utilisateur + DAG planifié + état d'exécution
// workflow_steps      : un step du DAG (tool_id, args, status, result, etc.)
// workflow_audit      : trace JSONL miroir (mirror dans data/workflows/audit.log.jsonl)
db.exec(`
  CREATE TABLE IF NOT EXISTS workflows (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    title           TEXT NOT NULL,
    goal            TEXT NOT NULL,
    dag_json        TEXT NOT NULL DEFAULT '[]',     -- JSON array de steps
    status          TEXT NOT NULL DEFAULT 'planned',-- planned | running | paused | done | failed | cancelled
    current_step    INTEGER NOT NULL DEFAULT 0,
    confirm_id      TEXT,                            -- ref vers tools_pending_confirm si checkpoint actif
    test_mode       INTEGER NOT NULL DEFAULT 0,      -- 1 = skip checkpoints (E2E test)
    cost_usd        REAL NOT NULL DEFAULT 0,
    error           TEXT,
    created_at      TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_workflows_user_created ON workflows(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_workflows_status      ON workflows(status);

  CREATE TABLE IF NOT EXISTS workflow_steps (
    id              TEXT PRIMARY KEY,
    workflow_id     TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    step_index      INTEGER NOT NULL,
    tool_id         TEXT NOT NULL,
    args_json       TEXT NOT NULL DEFAULT '{}',
    depends_on      TEXT NOT NULL DEFAULT '[]',     -- JSON array of step_index
    status          TEXT NOT NULL DEFAULT 'pending',-- pending | running | done | failed | skipped
    result_json     TEXT,
    error           TEXT,
    started_at      TEXT,
    finished_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_workflow_steps_wf ON workflow_steps(workflow_id, step_index);
`);

// --- PR-B v0.96 — Lien N-N projects ↔ workflows + ordre -------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS project_workflows (
    project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    workflow_id  TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    order_index  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (project_id, workflow_id)
  );
  CREATE INDEX IF NOT EXISTS idx_project_workflows_wf ON project_workflows(workflow_id);
`);

// PR-AGENCY v0.93.0 — workflows proposés par IA via chat.
//   payload_sha256       : hash SHA-256 du JSON canonique des steps au moment
//                          de la proposition. Vérifié à l'approve pour
//                          empêcher la substitution (anti-tampering).
//   proposal_message_id  : lien vers le message chat où l'IA a proposé le
//                          workflow (alimente le bandeau UI).
//   expires_at           : TTL pending_approval (1h par défaut). Au-delà,
//                          status → "expired" automatiquement.
try { db.exec("ALTER TABLE workflows ADD COLUMN payload_sha256 TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE workflows ADD COLUMN proposal_message_id TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE workflows ADD COLUMN expires_at TEXT"); } catch { /* déjà là */ }

// ---------------------------------------------------------------------------
// PR-HEALTH-MONITOR — v0.89.3
// connector_health_log : trace périodique du healthCheck() de chaque connector
// Retention 7 jours (cleanup quotidien dans health/monitor.ts).
db.exec(`
  CREATE TABLE IF NOT EXISTS connector_health_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    connector_id  TEXT NOT NULL,
    checked_at    TEXT NOT NULL,
    status        TEXT NOT NULL,   -- ok | degraded | down
    latency_ms    INTEGER,
    error         TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_chl_connector_time
    ON connector_health_log(connector_id, checked_at DESC);
`);

// ---------------------------------------------------------------------------
// L1.3 (frontier P1.x) — Persistance des runs de la boucle agentique.
//   agentic_runs        : un run = un objectif + son transcript (messages OpenAI)
//                         + état resumable (pending_json) quand needs_confirm.
//   agentic_run_events  : trace ordonnée des appels d'outils (panneau cockpit).
// `messages_json` / `pending_json` portent l'état COMPLET de reprise (cf.
// agentic/store.ts + loop.ts::resume). Colonnes JSON suffixées `_json`
// (gotcha dag_json). Index user/created pour le listing du panneau.
db.exec(`
  CREATE TABLE IF NOT EXISTS agentic_runs (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    goal            TEXT NOT NULL,
    model           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'running', -- running|needs_confirm|done|max_iterations|aborted|error|cost_exceeded
    messages_json   TEXT NOT NULL DEFAULT '[]',      -- transcript OpenAI (system/user/assistant/tool)
    pending_json    TEXT,                            -- état resumable {queue,iteration,total_tool_calls} si needs_confirm
    confirm_id      TEXT,                            -- ref tools_pending_confirm si en pause
    pending_tool_id TEXT,                            -- tool_id qui a déclenché la pause
    iterations      INTEGER NOT NULL DEFAULT 0,
    tool_calls      INTEGER NOT NULL DEFAULT 0,
    test_mode       INTEGER NOT NULL DEFAULT 0,
    final_text      TEXT,
    error           TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    finished_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_agentic_runs_user_created ON agentic_runs(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_agentic_runs_status       ON agentic_runs(status);

  CREATE TABLE IF NOT EXISTS agentic_run_events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          TEXT NOT NULL REFERENCES agentic_runs(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    iteration       INTEGER NOT NULL,
    fn_name         TEXT NOT NULL,
    tool_id         TEXT,
    args_json       TEXT NOT NULL DEFAULT '{}',
    ok              INTEGER NOT NULL DEFAULT 0,
    blocked_by_safety INTEGER NOT NULL DEFAULT 0,
    error           TEXT,
    result_preview  TEXT,
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agentic_run_events_run ON agentic_run_events(run_id, seq);
`);
// Preserve historical rows; an unpinned legacy run cannot silently resume.
if (!(db.prepare("PRAGMA table_info(agentic_runs)").all() as Array<{ name: string }>).some(c => c.name === "driver_identity_json")) {
  db.exec("ALTER TABLE agentic_runs ADD COLUMN driver_identity_json TEXT");
}


// engine_runs (boby builder) — un run du MOTEUR multi-IA générique : un objectif
// orchestré en 4 phases (plan council → exécution agent → revue council →
// livraison patch). État cross-phase resumable. Référence les artefacts produits
// par chaque phase (workflow_plan_id, agentic_run_id, patch_proposal_id).
db.exec(`
  CREATE TABLE IF NOT EXISTS engine_runs (
    id                 TEXT PRIMARY KEY,
    conversation_id    TEXT NOT NULL,
    project_id         TEXT,                            -- workspace ciblé/auto-créé (null avant Phase2)
    goal               TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'created', -- created|planning|awaiting_plan_approval|executing|reviewing|delivering|done|aborted|error|interrupted
    phase              TEXT,                            -- plan|execute|review|deliver|null
    workflow_plan_id   TEXT,                            -- plan structuré du council (Phase1)
    agentic_run_id     TEXT,                            -- run boucle agentique (Phase2)
    patch_proposal_id  TEXT,                            -- patch livré (Phase4)
    access_mode        TEXT NOT NULL DEFAULT 'WRITE',   -- READ_ONLY|WRITE
    test_mode          INTEGER NOT NULL DEFAULT 0,
    error              TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    finished_at        TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_engine_runs_conv    ON engine_runs(conversation_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_engine_runs_project ON engine_runs(project_id);
  CREATE INDEX IF NOT EXISTS idx_engine_runs_status  ON engine_runs(status);
`);
// PR#3 (cerveau) — confirm_id : ref vers tools_pending_confirm quand un run est
// en pause d'approbation de plan (status='awaiting_plan_approval'). Migration
// idempotente (colonne ajoutée a posteriori, pattern workflows.payload_sha256).
// MISSION-10 : un patch exportable doit dire s'il a été TESTÉ. Sans cette
// colonne, « testé vert » et « jamais testé » sortaient identiques de la base.
// Défaut `unverified` : l'historique est repris comme non vérifié, ce qui est
// la vérité — aucun patch antérieur n'a jamais été produit avec la cage armée.
try { db.exec("ALTER TABLE engine_runs ADD COLUMN confirm_id TEXT"); } catch { /* déjà là */ }
try { db.exec("ALTER TABLE engine_runs ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'WRITE'"); } catch { /* déjà là */ }
// SELF_EVOLUTION_INTAKE_V1 — mode : intention persistée de la mission, pour
// distinguer une évolution ('evolution') d'un auto-audit ('audit') alors que
// les deux ciblent le même clone boby-self. 'engine' = run générique (legacy).
// FAIL-CLOSED (cross-review) : seule « colonne déjà présente » est tolérée ;
// toute autre erreur SQLite (base verrouillée, table absente, contrainte…) est
// relancée telle quelle et interrompt le démarrage, plutôt que de continuer
// avec un schéma que le store va aussitôt lire/écrire.
export function migrateAddColumn(sql: string, column: string): void {
  try {
    db.exec(sql);
  } catch (e) {
    if (e instanceof Error && e.message === `duplicate column name: ${column}`) return;
    throw e;
  }
}
migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'engine'", "mode");
// Revue indépendante (MEDIUM `migration-fail-open`) : un `catch` nu acceptait
// silencieusement N'IMPORTE QUEL échec d'ALTER — base en lecture seule, disque
// plein, corruption — et laissait démarrer sur l'ancien schéma ; `createPatchProposal()`
// échouait alors bien plus loin, sans rapport apparent. `migrateAddColumn` ne
// tolère QUE la colonne déjà présente et relaie tout le reste.
migrateAddColumn(
  "ALTER TABLE patch_proposals ADD COLUMN verification TEXT NOT NULL DEFAULT 'unverified'",
  "verification",
);
// Spec 007 — garde-fou gradué : palier et motif lisibles dans le cockpit. NULL =
// run antérieur ou jamais évalué ; les compteurs restent en mémoire, non persistés.
migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN guard_level TEXT", "guard_level");
migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN guard_reason TEXT", "guard_reason");
migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN guard_level TEXT", "guard_level");
migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN guard_reason TEXT", "guard_reason");
// Spec 025 §6.1 : version du credential, incrémentée à chaque remplacement (rotation détectée par le courtier).
migrateAddColumn("ALTER TABLE tools_credentials ADD COLUMN version INTEGER NOT NULL DEFAULT 1", "version");
// Coût par tâche : montant USD et nature (`real` | `estimated`) ; NULL = non mesuré.
// `workflows.cost_usd` vaut 0 par défaut : c'est `cost_kind` qui dit s'il est mesuré.
migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN cost_usd REAL", "cost_usd");
migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN cost_kind TEXT", "cost_kind");
migrateAddColumn("ALTER TABLE workflows ADD COLUMN cost_kind TEXT", "cost_kind");
db.exec("CREATE INDEX IF NOT EXISTS idx_agentic_runs_conv ON agentic_runs(conversation_id)");
/** Runs déjà en pause avant ces colonnes : leur cumul estimé est dans `pending_json`. Idempotent. */
export function backfillPausedRunCosts(): void {
  db.exec(`UPDATE agentic_runs SET cost_usd = json_extract(pending_json, '$.cost_usd'), cost_kind = 'estimated'
    WHERE cost_usd IS NULL AND json_valid(pending_json)
      AND json_type(pending_json, '$.cost_usd') IN ('real', 'integer') AND json_extract(pending_json, '$.cost_usd') > 0`);
}
backfillPausedRunCosts();
// Plan v3 (questions 15-16) — un effet parti vraiment, et son retour (effect_log.ts).
db.exec(`
  CREATE TABLE IF NOT EXISTS effect_dispatches (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,   -- engine:<mission> | workflow:<id> | conversation du run
    run_id          TEXT,            -- run agentique, s'il y en a un
    tool            TEXT NOT NULL,
    started_at      TEXT NOT NULL,
    finished_at     TEXT,
    outcome         TEXT             -- NULL en cours | ok | failed | cut (coupé par l'extinction)
  );
  CREATE INDEX IF NOT EXISTS idx_effect_dispatches_conv ON effect_dispatches(conversation_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_effect_dispatches_run  ON effect_dispatches(run_id, started_at);
`);

// « Je le fais moi-même » : demande retirée de la file de l'IA, que l'utilisateur
// fera lui-même. `taken` puis `done` quand il dit l'avoir faite ; aucun résultat
// n'est enregistré. Une seule prise en charge ouverte par demande (`item_key`).
db.exec(`
  CREATE TABLE IF NOT EXISTS human_takeovers (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    item_key   TEXT NOT NULL,                 -- clé de /api/day : agentic_run:<id>, workflow:<id>, engine_plan:<id>
    kind       TEXT NOT NULL,
    source_id  TEXT NOT NULL,
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'taken', -- taken|done
    taken_at   TEXT NOT NULL,
    done_at    TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_human_takeovers_open ON human_takeovers(item_key) WHERE status = 'taken';
  CREATE INDEX IF NOT EXISTS idx_human_takeovers_user ON human_takeovers(user_id, status, taken_at DESC);
`);

// V3.29 — migrations réversibles de continuité. Appel après `engine_runs`,
// racine mission canonique référencée par toutes les tables d'extension.
applyContinuityMigrations(db);

// Attribution réelle : IA du registre qui exécutent le travail (JSON, sans doublon,
// ordre d'entrée), écrites quand l'exécution les connaît. Historique = `[]`, soit
// « sans IA identifiée » : rien n'est déduit après coup.
migrateAddColumn("ALTER TABLE agentic_runs ADD COLUMN agent_ids_json TEXT NOT NULL DEFAULT '[]'", "agent_ids_json");
migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN agent_ids_json TEXT NOT NULL DEFAULT '[]'", "agent_ids_json");
migrateAddColumn("ALTER TABLE workflows ADD COLUMN agent_ids_json TEXT NOT NULL DEFAULT '[]'", "agent_ids_json");
// S.3 — propriétaire de la mission, même identité que `agentic_runs.user_id` / `workflows.user_id`.
// Les missions antérieures n'ont pas de propriétaire déductible (ni conversation ni projet n'en
// portent), sauf celles dont la confirmation de plan nomme déjà l'utilisateur (ancien filtre
// d'À valider) : elles lui reviennent. Les autres vont à « bibi », l'utilisateur unique par
// défaut de toutes les routes. Ajout et rétro-remplissage dans une seule transaction : une
// interruption entre les deux ne laisse jamais la colonne sans son rétro-remplissage.
if (!(db.prepare("PRAGMA table_info(engine_runs)").all() as Array<{ name: string }>).some((c) => c.name === "user_id")) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("ALTER TABLE engine_runs ADD COLUMN user_id TEXT NOT NULL DEFAULT 'bibi'");
    db.exec(`UPDATE engine_runs SET user_id = (SELECT c.user_id FROM tools_pending_confirm c WHERE c.id = engine_runs.confirm_id)
      WHERE confirm_id IN (SELECT id FROM tools_pending_confirm)`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
db.exec("CREATE INDEX IF NOT EXISTS idx_engine_runs_user ON engine_runs(user_id, created_at DESC)");

// ---------------------------------------------------------------------------
// Types du modèle
// ---------------------------------------------------------------------------
export type Mode = "direct" | "group" | "debate" | "discussion" | "boss" | "agentique" | "projet" | "boby";
export type MsgStatus = "pending" | "streaming" | "done" | "error" | "cooldown";

export interface Conversation {
  id: string;
  title: string;
  mode: Mode;
  context_path: string | null;
  project_id: string | null;
  created_at: string;
  updated_at: string;
  /** Non-null = sortie de la liste (P1 #21). */
  archived_at?: string | null;
  /** Non-null = conversation avec un assistant personnel : son IA, son rôle, son carnet. */
  assistant_id?: string | null;
}

export interface Project {
  id: string;
  name: string;
  root_path: string | null;
  color: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  // PR2 — slug unique stable côté URL + repo_path géré par boby (sous /var/lib/boby/projects).
  slug: string | null;
  repo_path: string | null;
  // PR-B v0.96 — project lifecycle + templates
  status: string;
  template_id: string | null;
  env_scope_json: string;
  secrets_scope_json: string;
  acceptance_criteria_json: string;
  last_workflow_id: string | null;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "judge" | "system";
  author_id: string;
  author_name: string;
  tier: number;
  round: number;
  content: string;
  status: MsgStatus;
  meta: Record<string, unknown>;
  /** Reasoning/thinking tokens du connecteur (Claude extended-thinking, OpenAI o-series…). NULL si absent. */
  thinking: string | null;
  created_at: string;
}

export interface WorkOrderRow {
  id: string;
  conversation_id: string | null;
  payload: string;
  status: "draft" | "approved" | "rejected" | "consumed";
  created_at: string;
  decided_at: string | null;
  consumed_at: string | null;
  consumed_by_run_id: string | null;
}

export interface ExecutorRun {
  id: string;
  work_order_id: string;
  executor: "claude-code" | "codex" | "gemini";
  project_path: string;
  /**
   * `review` = run sandbox terminé, diff capturé, en attente de la décision
   * humaine (appliquer ou jeter). Il n'existe que pour l'isolation sandbox.
   */
  status: "queued" | "running" | "done" | "error" | "interrupted" | "review";
  exit_code: number | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  /** État du worktree sandbox sérialisé (SandboxRunState), null en mode hôte. */
  sandbox_json: string | null;
}

export interface AuditEvent {
  id: string;
  ts: string;
  kind: string;
  actor: string;
  payload: Record<string, unknown>;
  prev_event_id: string | null;
}

export interface ClientCommand {
  idempotency_key: string;
  body_hash: string;
  status_code: number;
  response_json: string;
  created_at: string;
  expires_at: string;
}

export interface AuthSession {
  id: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  ip: string | null;
  user_agent: string | null;
  revoked_at: string | null;
}

export interface RunAttempt {
  id: string;
  run_id: string;
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  status: "running" | "done" | "error" | "interrupted";
  host: string | null;
  pid: number | null;
  last_heartbeat_at: string;
}

const now = (): string => new Date().toISOString();

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------
export function createConversation(
  title: string,
  mode: Mode,
  projectId: string | null = null,
  assistantId: string | null = null,
): Conversation {
  const c: Conversation = {
    id: randomUUID(),
    title,
    mode,
    context_path: null,
    project_id: projectId,
    created_at: now(),
    updated_at: now(),
    assistant_id: assistantId,
  };
  db.prepare(
    "INSERT INTO conversations (id,title,mode,project_id,assistant_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
  ).run(c.id, c.title, c.mode, c.project_id, assistantId, c.created_at, c.updated_at);
  return c;
}

export function updateConversation(
  id: string,
  fields: { title?: string; mode?: Mode; contextPath?: string | null }
): boolean {
  const parts: string[] = [];
  const params: Array<string | null> = [];
  if (fields.title !== undefined) {
    parts.push("title = ?");
    params.push(fields.title);
  }
  if (fields.mode !== undefined) {
    parts.push("mode = ?");
    params.push(fields.mode);
  }
  if (fields.contextPath !== undefined) {
    parts.push("context_path = ?");
    params.push(fields.contextPath);
  }
  if (parts.length === 0) return true;
  parts.push("updated_at = ?");
  params.push(now());

  params.push(id);
  const info = db.prepare(
    `UPDATE conversations SET ${parts.join(", ")} WHERE id = ?`
  ).run(...params);
  return info.changes > 0;
}

/**
 * Lie une conversation « nouveau projet automatique » au projet effectivement
 * provisionné. CAS one-shot : jamais de retarget d'une conversation existante.
 */
export function bindConversationProjectIfUnset(id: string, projectId: string): boolean {
  const info = db.prepare(
    "UPDATE conversations SET project_id=?, updated_at=? WHERE id=? AND project_id IS NULL",
  ).run(projectId, now(), id);
  if (info.changes > 0) return true;
  return getConversation(id)?.project_id === projectId;
}


// --- Projets -----------------------------------------------------------
export function createProject(
  name: string,
  rootPath: string | null,
  color?: string,
  slug?: string | null,
  repoPath?: string | null,
): Project {
  const p: Project = {
    id: randomUUID(),
    name,
    root_path: rootPath,
    color: color ?? "#7c9cff",
    created_at: now(),
    updated_at: now(),
    archived_at: null,
    slug: slug ?? null,
    repo_path: repoPath ?? null,
    status: "idle",
    template_id: null,
    env_scope_json: "{}",
    secrets_scope_json: "{}",
    acceptance_criteria_json: "[]",
    last_workflow_id: null,
  };
  db.prepare(
    "INSERT INTO projects (id,name,root_path,color,created_at,updated_at,slug,repo_path) VALUES (?,?,?,?,?,?,?,?)",
  ).run(p.id, p.name, p.root_path, p.color, p.created_at, p.updated_at, p.slug, p.repo_path);
  return p;
}

/** PR2 : lookup par slug pour valider unicité avant insertion. */
export function getProjectBySlug(slug: string): Project | null {
  return (db.prepare("SELECT * FROM projects WHERE slug = ?").get(slug) as unknown as Project) ?? null;
}

/** PR2 : tous les slugs existants (pour génération auto avec suffix). */
export function listProjectSlugs(): string[] {
  const rows = db.prepare("SELECT slug FROM projects WHERE slug IS NOT NULL").all() as Array<{ slug: string }>;
  return rows.map((r) => r.slug);
}

export type ProjectListScope = "active" | "archived" | "all";

export function listProjects(scope: ProjectListScope | boolean = "active"): Project[] {
  const normalized = scope === true ? "all" : scope === false ? "active" : scope;
  const sql = normalized === "all"
    ? "SELECT * FROM projects ORDER BY updated_at DESC"
    : normalized === "archived"
      ? "SELECT * FROM projects WHERE archived_at IS NOT NULL ORDER BY updated_at DESC"
      : "SELECT * FROM projects WHERE archived_at IS NULL ORDER BY updated_at DESC";
  return db.prepare(sql).all() as unknown as Project[];
}

export function getProject(id: string): Project | null {
  return (db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as Project) ?? null;
}

export function updateProject(
  id: string,
  patch: {
    name?: string;
    root_path?: string | null;
    color?: string;
    status?: string;
    template_id?: string | null;
    env_scope_json?: string;
    secrets_scope_json?: string;
    acceptance_criteria_json?: string;
    last_workflow_id?: string | null;
  },
): boolean {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); args.push(patch.name); }
  if (patch.root_path !== undefined) { sets.push("root_path = ?"); args.push(patch.root_path); }
  if (patch.color !== undefined) { sets.push("color = ?"); args.push(patch.color); }
  if (patch.status !== undefined) { sets.push("status = ?"); args.push(patch.status); }
  if (patch.template_id !== undefined) { sets.push("template_id = ?"); args.push(patch.template_id); }
  if (patch.env_scope_json !== undefined) { sets.push("env_scope_json = ?"); args.push(patch.env_scope_json); }
  if (patch.secrets_scope_json !== undefined) { sets.push("secrets_scope_json = ?"); args.push(patch.secrets_scope_json); }
  if (patch.acceptance_criteria_json !== undefined) { sets.push("acceptance_criteria_json = ?"); args.push(patch.acceptance_criteria_json); }
  if (patch.last_workflow_id !== undefined) { sets.push("last_workflow_id = ?"); args.push(patch.last_workflow_id); }
  if (sets.length === 0) return false;
  sets.push("updated_at = ?"); args.push(now());
  args.push(id);
  const r = db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...args as never[]);
  return (r.changes ?? 0) === 1;
}

/**
 * Remet à NULL les `work_orders.conversation_id` qui pointent vers une
 * conversation disparue.
 *
 * La colonne est déclarée `ON DELETE SET NULL` : ces lignes auraient dû être
 * nettoyées par SQLite. Elles ne l'ont pas été — des conversations ont été
 * supprimées en masse alors que `PRAGMA foreign_keys` n'était pas actif (cf la
 * sauvegarde `council.sqlite.bak-chat-wipe-20260615`). Résultat : 54 violations
 * de clé étrangère dormantes, qui font échouer tout `PRAGMA foreign_key_check`
 * global et donc toute future migration qui voudrait s'y fier.
 *
 * On applique exactement ce que la contrainte prescrivait. Renvoie le nombre de
 * lignes réparées.
 */
export function reconcileOrphanWorkOrderConversations(): number {
  const r = db
    .prepare(
      `UPDATE work_orders SET conversation_id = NULL
       WHERE conversation_id IS NOT NULL
         AND conversation_id NOT IN (SELECT id FROM conversations)`,
    )
    .run();
  // `changes` est number | bigint côté node:sqlite.
  return Number(r.changes ?? 0);
}

export function archiveProject(id: string): boolean {
  return setProjectArchived(id, true);
}

/** Archive ou restaure sans supprimer le projet ni ses artefacts. */
export function setProjectArchived(id: string, archived: boolean): boolean {
  const r = db.prepare("UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ?")
    .run(archived ? now() : null, now(), id);
  return (r.changes ?? 0) === 1;
}

export function conversationsForProject(projectId: string): Conversation[] {
  return db
    .prepare("SELECT * FROM conversations WHERE project_id = ? ORDER BY updated_at DESC")
    .all(projectId) as unknown as Conversation[];
}

// --- PR-B v0.96 — project_workflows helpers --------------------------------
export interface ProjectWorkflowLink {
  project_id: string;
  workflow_id: string;
  order_index: number;
  created_at: string;
}

export function linkProjectWorkflow(project_id: string, workflow_id: string, order_index = 0): void {
  db.prepare(
    "INSERT INTO project_workflows (project_id, workflow_id, order_index, created_at) VALUES (?,?,?,?)",
  ).run(project_id, workflow_id, order_index, now());
}

export function getProjectWorkflows(project_id: string): ProjectWorkflowLink[] {
  return db
    .prepare("SELECT * FROM project_workflows WHERE project_id = ? ORDER BY order_index, created_at")
    .all(project_id) as unknown as ProjectWorkflowLink[];
}

export function listActiveProjects(): Project[] {
  return db
    .prepare("SELECT * FROM projects WHERE status IN ('building','review') AND archived_at IS NULL")
    .all() as unknown as Project[];
}

// --- PR2 : patch_proposals -------------------------------------------------
export interface PatchProposal {
  id: string;
  project_id: string;
  title: string;
  diff_text: string;
  base_ref: string | null;
  author: string;
  status: "pending" | "approved" | "rejected";
  /** Le travail a-t-il été VÉRIFIÉ ? `verified` exige une exécution de test réelle et verte. */
  verification: "verified" | "unverified" | "failed";
  created_at: string;
  decided_at: string | null;
  decision_reason: string | null;
}

export function createPatchProposal(input: {
  projectId: string;
  title: string;
  diffText: string;
  baseRef?: string | null;
  author?: string;
  verification?: "verified" | "unverified" | "failed";
}): PatchProposal {
  const row: PatchProposal = {
    id: randomUUID(),
    project_id: input.projectId,
    title: input.title,
    diff_text: input.diffText,
    base_ref: input.baseRef ?? null,
    author: input.author ?? "agent",
    status: "pending",
    // Fail-closed : sans preuve explicite de vérification, le patch est NON VÉRIFIÉ.
    verification: input.verification ?? "unverified",
    created_at: now(),
    decided_at: null,
    decision_reason: null,
  };
  db.prepare(
    "INSERT INTO patch_proposals (id,project_id,title,diff_text,base_ref,author,status,verification,created_at,decided_at,decision_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    row.id, row.project_id, row.title, row.diff_text, row.base_ref,
    row.author, row.status, row.verification, row.created_at, row.decided_at, row.decision_reason,
  );
  return row;
}

export function listPatchProposals(projectId: string): PatchProposal[] {
  return db
    .prepare("SELECT * FROM patch_proposals WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId) as unknown as PatchProposal[];
}

export function getPatchProposal(id: string): PatchProposal | null {
  return (db.prepare("SELECT * FROM patch_proposals WHERE id = ?").get(id) as unknown as PatchProposal) ?? null;
}

/**
 * PR2 : décide d'un patch. Idempotent : ne change pas le statut s'il est
 * déjà décidé. Retourne true si la décision a été appliquée (premier vote).
 */
export function decidePatchProposal(
  id: string,
  decision: "approved" | "rejected",
  reason: string | null,
): boolean {
  const r = db
    .prepare(
      "UPDATE patch_proposals SET status = ?, decided_at = ?, decision_reason = ? WHERE id = ? AND status = 'pending'",
    )
    .run(decision, now(), reason, id);
  return (r.changes ?? 0) === 1;
}

export function setContextPath(id: string, contextPath: string | null): boolean {
  const r = db
    .prepare("UPDATE conversations SET context_path = ?, updated_at = ? WHERE id = ?")
    .run(contextPath, now(), id);
  return (r.changes ?? 0) === 1;
}

export function listConversations(includeArchived = false): Conversation[] {
  return listConversationsByScope(includeArchived ? "all" : "active");
}

export function listConversationsByScope(
  scope: "active" | "archived" | "all",
  page?: { limit: number; offset: number },
): Conversation[] {
  const filter = { active: "WHERE archived_at IS NULL", archived: "WHERE archived_at IS NOT NULL", all: "" }[scope];
  // Deux mises à jour dans la même milliseconde gardent leur ordre d’insertion à la frontière des pages.
  const sql = `SELECT * FROM conversations ${filter} ORDER BY updated_at DESC, rowid ASC`;
  const rows = page ? db.prepare(`${sql} LIMIT ? OFFSET ?`).all(page.limit, page.offset) : db.prepare(sql).all();
  return rows as unknown as Conversation[];
}

/**
 * Archive (ou désarchive) une conversation. Réversible par construction :
 * aucun message n'est touché. Renvoie false si l'id n'existe pas.
 */
export function setConversationArchived(id: string, archived: boolean): boolean {
  const info = db
    .prepare("UPDATE conversations SET archived_at = ?, updated_at = ? WHERE id = ?")
    .run(archived ? now() : null, now(), id);
  return info.changes > 0;
}

export function getConversation(id: string): Conversation | null {
  return (db
    .prepare("SELECT * FROM conversations WHERE id = ?")
    .get(id) as unknown as Conversation) ?? null;
}

export function touchConversation(id: string): void {
  db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now(), id);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
export interface NewMessage {
  conversation_id: string;
  role: Message["role"];
  author_id: string;
  author_name: string;
  tier?: number;
  round?: number;
  content?: string;
  status?: MsgStatus;
  meta?: Record<string, unknown>;
  thinking?: string | null;
}

export function insertMessage(m: NewMessage): Message {
  const row: Message = {
    id: randomUUID(),
    conversation_id: m.conversation_id,
    role: m.role,
    author_id: m.author_id,
    author_name: m.author_name,
    tier: m.tier ?? 1,
    round: m.round ?? 0,
    content: m.content ?? "",
    status: m.status ?? "done",
    meta: m.meta ?? {},
    thinking: m.thinking ?? null,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO messages
       (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,thinking,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.conversation_id, row.role, row.author_id, row.author_name,
    row.tier, row.round, row.content, row.status, JSON.stringify(row.meta),
    row.thinking, row.created_at,
  );
  touchConversation(row.conversation_id);
  return row;
}

/**
 * Au démarrage aucune réponse ne peut plus être en cours : celles restées « en train de répondre » sont
 * marquées interrompues (même forme qu'un arrêt demandé : le texte déjà reçu est gardé, « Relancer » reste possible).
 */
export function reconcileStreamingMessagesAtBoot(): number {
  const rows = db.prepare("SELECT id, content, meta FROM messages WHERE status IN ('streaming','pending')").all() as Array<{ id: string; content: string; meta: string }>;
  const marker = "⏹️ Réponse interrompue par un redémarrage de Boby.";
  for (const r of rows) {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(r.meta) as Record<string, unknown>; } catch { /* méta illisible : repart de zéro */ }
    updateMessage(r.id, {
      content: r.content.trim().length > 0 ? `${r.content}\n\n${marker}` : marker,
      status: "error",
      meta: { ...meta, user_aborted: true },
    });
  }
  return rows.length;
}

export function updateMessage(
  id: string,
  patch: { content?: string; status?: MsgStatus; meta?: Record<string, unknown>; thinking?: string | null },
): void {
  if (patch.content !== undefined) {
    db.prepare("UPDATE messages SET content = ? WHERE id = ?").run(patch.content, id);
  }
  if (patch.status !== undefined) {
    db.prepare("UPDATE messages SET status = ? WHERE id = ?").run(patch.status, id);
  }
  if (patch.meta !== undefined) {
    db.prepare("UPDATE messages SET meta = ? WHERE id = ?").run(
      JSON.stringify(patch.meta), id,
    );
  }
  if (patch.thinking !== undefined) {
    db.prepare("UPDATE messages SET thinking = ? WHERE id = ?").run(patch.thinking, id);
  }
}

interface RawMessage extends Omit<Message, "meta"> { meta: string; }

/** Retrouve l’accusé d’un envoi après une reconnexion, y compris si le serveur a redémarré. */
export function findSentRequest(conversationId: string, requestId: string): Message | null {
  const row = db.prepare(
    "SELECT * FROM messages WHERE conversation_id = ? AND role = 'user' " +
    "AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.client_request_id') END = ? LIMIT 1",
  ).get(conversationId, requestId) as RawMessage | undefined;
  return row ? { ...row, meta: safeParse(row.meta), thinking: row.thinking ?? null } : null;
}

export function listMessages(conversationId: string): Message[] {
  const rows = db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid")
    .all(conversationId) as unknown as RawMessage[];
  return rows.map((r) => ({ ...r, meta: safeParse(r.meta), thinking: r.thinking ?? null }));
}

// ---------------------------------------------------------------------------
// Work orders
// ---------------------------------------------------------------------------
export function insertWorkOrder(
  conversationId: string | null,
  payload: unknown,
): WorkOrderRow {
  const row: WorkOrderRow = {
    id: randomUUID(),
    conversation_id: conversationId,
    payload: JSON.stringify(payload),
    status: "draft",
    created_at: now(),
    decided_at: null,
    consumed_at: null,
    consumed_by_run_id: null,
  };
  db.prepare(
    "INSERT INTO work_orders (id,conversation_id,payload,status,created_at,decided_at) VALUES (?,?,?,?,?,?)",
  ).run(row.id, row.conversation_id, row.payload, row.status, row.created_at, row.decided_at);
  return row;
}

/**
 * PR3 — work order lié à un projet avec title/goal/assigned_agent.
 * Réutilise la table existante (pas de système parallèle). status part
 * en 'draft' comme insertWorkOrder ; Bibi le passe en 'approved' via
 * decideWorkOrder existant si besoin.
 */
export function insertProjectWorkOrder(input: {
  projectId: string;
  title: string;
  goal: string;
  assignedAgent?: string | null;
}): WorkOrderRow {
  const id = randomUUID();
  const ts = now();
  db.prepare(
    `INSERT INTO work_orders (id, conversation_id, payload, status, created_at, decided_at, project_id, title, goal, assigned_agent)
     VALUES (?, NULL, '{}', 'draft', ?, NULL, ?, ?, ?, ?)`,
  ).run(id, ts, input.projectId, input.title, input.goal, input.assignedAgent ?? null);
  return {
    id,
    conversation_id: null,
    payload: "{}",
    status: "draft",
    created_at: ts,
    decided_at: null,
    consumed_at: null,
    consumed_by_run_id: null,
  };
}

/** PR3 — liste des work orders d'un projet. */
export function listProjectWorkOrders(projectId: string): Array<WorkOrderRow & {
  project_id: string | null;
  title: string | null;
  goal: string | null;
  assigned_agent: string | null;
}> {
  return db
    .prepare("SELECT * FROM work_orders WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId) as unknown as Array<WorkOrderRow & {
      project_id: string | null;
      title: string | null;
      goal: string | null;
      assigned_agent: string | null;
    }>;
}

/**
 * Marque un work order comme « consommé » par un run, de façon atomique.
 * Renvoie true si la consommation a réussi, false si le WO n'est pas approuvé
 * ou si un run l'a déjà consommé (approval one-shot).
 */
export function consumeWorkOrder(id: string, runId: string): boolean {
  const r = db
    .prepare(
      "UPDATE work_orders SET status = 'consumed', consumed_at = ?, consumed_by_run_id = ? " +
        "WHERE id = ? AND status = 'approved' AND consumed_at IS NULL",
    )
    .run(now(), runId, id);
  return (r.changes ?? 0) === 1;
}

// ---------------------------------------------------------------------------
// Audit events (append-only, immuable au niveau base)
// ---------------------------------------------------------------------------
// Miroir JSONL append-only de l'audit log (en plus du SQLite avec triggers).
// Sert de cross-check : un attaquant qui drop des triggers SQL laisse une
// divergence entre le fichier et la table. Permissions 0600 fixées au boot.
// BOBY_AUDIT_JSONL_PATH : override test-only pour isoler le miroir (les tests
// isolent déjà BOBY_DB_PATH mais pas ce fichier — finding Codex). Défaut prod
// INCHANGÉ : data/audit.jsonl relatif au cwd.
const AUDIT_JSONL = process.env.BOBY_AUDIT_JSONL_PATH
  ? resolve(process.env.BOBY_AUDIT_JSONL_PATH)
  : dataPath("audit.jsonl");

// Atomicité miroir JSONL / transaction (audit Codex MED, fix 7-juin). Le miroir
// est best-effort et la DB reste authoritative ; MAIS quand insertAuditEvent est
// appelé DANS une transaction (cf activateHmacChain), un appendFileSync immédiat
// écrirait une ligne qu'un ROLLBACK ne reprendrait pas → phantom-en-JSONL. Un
// appelant transactionnel ouvre donc un buffer (begin), puis flush APRÈS COMMIT
// ou discard sur ROLLBACK. Choix ASSUMÉ : missing-en-JSONL (flush oublié) plutôt
// que phantom-en-JSONL — la DB est la source de vérité, verifyAuditChain lit la DB.
// (Pas d'atomicité durable face à un crash entre COMMIT et flush : acceptable, le
// miroir reste best-effort.)
let auditJsonlBuffer: string[] | null = null;
// Autres journaux fichier (ex. workflows/audit.log.jsonl) écrits pendant le même buffer : même règle.
let bufferedFileAppends: Array<[path: string, text: string]> = [];

/** Append à un journal fichier ; différé au flush (après COMMIT) si un buffer est ouvert. */
export function appendAuditFile(path: string, text: string): void {
  if (auditJsonlBuffer !== null) bufferedFileAppends.push([path, text]);
  else appendFileSync(path, text, "utf8");
}

/** Ouvre un buffer JSONL pour un appelant transactionnel. Throw si déjà ouvert (anti ré-entrance, Codex MED). */
export function beginAuditJsonlBuffering(): void {
  if (auditJsonlBuffer !== null) {
    throw new Error("auditJsonlBuffer déjà actif — flush/discard manquant (ré-entrance interdite)");
  }
  auditJsonlBuffer = [];
  bufferedFileAppends = [];
}

/**
 * Flush le buffer dans le fichier — à appeler APRÈS COMMIT uniquement.
 * NON-THROWING (Codex HIGH) : remet le buffer à null AVANT l'I/O, donc un échec
 * d'écriture ne peut jamais retomber dans le catch de l'appelant (ce qui tenterait
 * un ROLLBACK post-COMMIT et masquerait une activation DB réussie).
 */
export function flushAuditJsonlBuffer(): void {
  const buf = auditJsonlBuffer;
  const files = bufferedFileAppends;
  auditJsonlBuffer = null;
  bufferedFileAppends = [];
  for (const [path, text] of files) {
    try { appendFileSync(path, text, "utf8"); } catch { /* miroir best-effort */ }
  }
  if (!buf || buf.length === 0) return;
  try {
    appendFileSync(AUDIT_JSONL, buf.join(""));
  } catch {
    /* miroir best-effort : la DB (committée) reste authoritative */
  }
}

/** Abandonne le buffer sans écrire (chemin ROLLBACK). */
export function discardAuditJsonlBuffer(): void {
  auditJsonlBuffer = null;
  bufferedFileAppends = [];
}

/** Item 3 : la chaîne est-elle passée en mode HMAC-keyed ? (lecture live settings) */
function isHmacActive(): boolean {
  return getSetting("audit.chain.hmac_active") === "1";
}

/**
 * Empreinte d'un `sid` pour la journalisation. Le `sid` EST la valeur du cookie
 * de session : l'écrire tel quel dans `audit_events` publie un secret
 * d'authentification dans une table append-only (triggers no-update/no-delete)
 * que `/api/audit` rediffuse. L'empreinte reste stable, donc corrélable d'une
 * ligne à l'autre, mais ne permet plus de s'authentifier. Vit ici, à côté de
 * `insertAuditEvent`, pour que tout émetteur d'audit y ait accès sans importer app.ts.
 */
export function auditSid(sid: string): string {
  return createHash("sha256").update(sid).digest("hex").slice(0, 16);
}

export function insertAuditEvent(
  kind: string,
  actor: string,
  payload: Record<string, unknown>,
): AuditEvent {
  const ownsTransaction = !db.isTransaction;
  if (ownsTransaction) db.exec("BEGIN IMMEDIATE");
  let row: AuditEvent;
  try {
    const prevRow = db
      .prepare("SELECT id, event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1")
      .get() as { id: string; event_hash: string | null } | undefined;
    // Redaction systématique du payload avant persistance (audit Codex v0.2.0).
    const safePayload = redactDeep(payload);
    row = {
      id: randomUUID(),
      ts: now(),
      kind,
      actor,
      payload: safePayload,
      prev_event_id: prevRow?.id ?? null,
    };
    // Hardening 28-mai H4 — Hash chain. Le hash inclut le hash précédent → tout
    // insert/modify dans la chaîne casse les hashes des events postérieurs.
    // Item 3 (audit Codex 6-juin) : si la chaîne est passée en mode HMAC-keyed
    // (`audit.chain.hmac_active=1`), les NOUVEAUX events sont signés en
    // HMAC-SHA256(sous-clé HKDF) — infalsifiables sans la master key (qui n'est
    // plus en DB après purge). Sinon SHA-256 (comportement historique). Le mode
    // HMAC est FAIL-CLOSED : si actif et clé absente, `hmacEventHash` throw (jamais
    // de fallback SHA-256 silencieux qui rouvrirait la faille de forge). Le boot
    // invariant (index.ts) garantit clé présente ⟺ hmac actif, donc ce throw est
    // inatteignable en prod servie.
    const prevHash = prevRow?.event_hash ?? "";
    const payloadJson = JSON.stringify(row.payload);
    const message = prevHash + row.id + row.ts + row.kind + row.actor + payloadJson;
    const eventHash = isHmacActive()
      ? hmacEventHash(message)
      : createHash("sha256").update(message).digest("hex");
    db.prepare(
      "INSERT INTO audit_events (id, ts, kind, actor, payload_json, prev_event_id, prev_event_hash, event_hash) VALUES (?,?,?,?,?,?,?,?)",
    ).run(row.id, row.ts, row.kind, row.actor, payloadJson, row.prev_event_id, prevHash || null, eventHash);
    if (ownsTransaction) db.exec("COMMIT");
  } catch (error) {
    if (ownsTransaction) {
      try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    }
    throw error;
  }
  // Miroir append-only sur disque (best-effort, ne fait jamais planter). Si un
  // appelant transactionnel a ouvert un buffer, on DIFFÈRE l'écriture jusqu'au
  // flush post-COMMIT (atomicité miroir/DB, audit Codex MED).
  const line = JSON.stringify(row) + "\n";
  if (auditJsonlBuffer !== null) {
    auditJsonlBuffer.push(line);
  } else {
    try {
      appendFileSync(AUDIT_JSONL, line);
    } catch {
      /* miroir indisponible : la base reste authoritative */
    }
  }
  return row;
}

/**
 * Test helper : tente une mutation interdite sur audit_events. Renvoie
 * `true` si la base a bien rejeté (triggers SQL actifs), `false` si la
 * mutation a réussi (= incident grave).
 */
export function _testAuditTriggersBlock(): boolean {
  const last = db
    .prepare("SELECT id FROM audit_events ORDER BY rowid DESC LIMIT 1")
    .get() as { id: string } | undefined;
  if (!last) return true; // pas d'événement encore : rien à muter
  try {
    db.prepare("UPDATE audit_events SET kind = 'tampered' WHERE id = ?").run(last.id);
    return false;
  } catch {
    return true;
  }
}

/** Page du journal d'audit, du plus récent au plus ancien. */
export interface PageAudit {
  events: AuditEvent[];
  /** Curseur à passer en `before` pour la page suivante ; null = fin du journal. */
  next_before: string | null;
}

/**
 * Lecture paginée du journal, pour `/api/audit`. Le curseur est l'`id` d'un
 * événement, pas son `rowid` : le rowid est un détail de stockage qu'on ne
 * publie pas, et un curseur inconnu doit être une erreur franche plutôt qu'un
 * silencieux « depuis le début ».
 *
 * Distinct de `listAuditEvents`, gardé tel quel pour les appelants internes
 * (smoke, bot Telegram) qui veulent les événements complets.
 */
export function listAuditEventsPage(limit: number, beforeId?: string): PageAudit {
  let borne: number | null = null;
  if (beforeId !== undefined) {
    const curseur = db
      .prepare("SELECT rowid FROM audit_events WHERE id = ?")
      .get(beforeId) as { rowid: number } | undefined;
    if (!curseur) throw new Error("curseur d'audit inconnu");
    borne = curseur.rowid;
  }
  // limit + 1 : la ligne excédentaire dit s'il reste une page, sans COUNT(*).
  const rows = (
    borne === null
      ? db
          .prepare(
            "SELECT id, ts, kind, actor, payload_json, prev_event_id FROM audit_events ORDER BY rowid DESC LIMIT ?",
          )
          .all(limit + 1)
      : db
          .prepare(
            "SELECT id, ts, kind, actor, payload_json, prev_event_id FROM audit_events WHERE rowid < ? ORDER BY rowid DESC LIMIT ?",
          )
          .all(borne, limit + 1)
  ) as unknown as {
    id: string;
    ts: string;
    kind: string;
    actor: string;
    payload_json: string;
    prev_event_id: string | null;
  }[];
  // `rows.length > limit` implique `page.length === limit >= 1` : la borne du
  // curseur ne peut donc pas être indéfinie. Écrit ainsi plutôt qu'avec un `&&`
  // dont le second opérande serait inatteignable.
  const reste = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    events: page.map((r) => ({
      id: r.id,
      ts: r.ts,
      kind: r.kind,
      actor: r.actor,
      payload: safeParse(r.payload_json),
      prev_event_id: r.prev_event_id,
    })),
    next_before: reste ? page[page.length - 1]!.id : null,
  };
}

export function listAuditEvents(limit = 100): AuditEvent[] {
  const rows = db
    .prepare(
      "SELECT id, ts, kind, actor, payload_json, prev_event_id FROM audit_events ORDER BY rowid DESC LIMIT ?",
    )
    .all(limit) as unknown as {
    id: string;
    ts: string;
    kind: string;
    actor: string;
    payload_json: string;
    prev_event_id: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    actor: r.actor,
    payload: safeParse(r.payload_json),
    prev_event_id: r.prev_event_id,
  }));
}

// ---------------------------------------------------------------------------
// Vérification d'intégrité de la chaîne d'audit (6.A.5)
// ---------------------------------------------------------------------------
// La chaîne audit_events est SHA-256 append-only : event_hash = SHA256(prev_hash
// + id + ts + kind + actor + payload_json). NB de franchise (à ne pas survendre) :
//   - Détecte toute altération/insertion qui NE recalcule pas la suite de la
//     chaîne (corruption accidentelle, édition naïve d'une ligne).
//   - N'est PAS keyed (pas d'HMAC secret) : un attaquant ayant l'écriture DB
//     peut recalculer toute la chaîne après tampering → indétectable depuis la
//     SEULE DB. La vraie tamper-evidence repose donc sur un ANCRAGE EXTERNE
//     (miroir WORM R2 Object Lock, cf. 6.A.4) ou un passage à HMAC-keyed
//     (migration = décision Bibi, casse les hashes existants).
// Cette fonction rend la vérif CALLABLE (boot/restore/health), plus seulement
// via scripts/verify_audit_chain.ts manuel.
export interface AuditChainResult {
  ok: boolean;
  total: number;
  hashedOk: number;
  /** Events legacy sans hash (pré-hardening H4) : non garantis, non comptés en rupture. */
  unhashed: number;
  breaks: number;
  firstBreak: { id: string; ts: string; kind: string; reason: string } | null;
}

export function verifyAuditChain(): AuditChainResult {
  // Genesis anchor (6-juin) : point de scellement de la chaîne. Tout event de
  // rowid < genesis (legacy pré-hardening H4 + chevauchement de migration 28-mai)
  // = baseline acceptée, hors-chaîne. La vérif crypto commence AU genesis ; une
  // vraie rupture APRÈS le genesis déclenche toujours l'alarme. Absent (=0) →
  // comportement historique (tolère le préfixe NULL initial).
  const genesisRowid = Number(getSetting("audit.chain.genesis_rowid") ?? "0") || 0;
  // Item 3 : frontière dual-algo. rowid >= hmacFrom → vérif HMAC-SHA256(sous-clé) ;
  // sinon SHA-256 (segment historique). 0 = pas de segment HMAC (chaîne SHA-256 pure).
  // Le chaînage reste continu à la frontière (prevHash = event_hash stocké de M-1,
  // qu'il soit SHA-256 ou HMAC). NB : déplacer genesis AU-DELÀ de hmacFrom sauterait
  // des events HMAC → procédure explicite requise (ne pas faire sans ré-audit).
  const hmacFrom = Number(getSetting("audit.chain.hmac_from_rowid") ?? "0") || 0;
  const hmacActive = isHmacActive();
  // On charge la sous-clé dès qu'un segment HMAC existe OU que le mode est actif
  // (pour pouvoir fail-closer sur l'invariant même si hmac_from est corrompu).
  const auditKey = hmacFrom > 0 || hmacActive ? getAuditKey() : null;
  const rows = db
    .prepare(
      "SELECT rowid, id, ts, kind, actor, payload_json, prev_event_id, prev_event_hash, event_hash FROM audit_events ORDER BY rowid ASC",
    )
    .all() as Array<{
    rowid: number;
    id: string;
    ts: string;
    kind: string;
    actor: string;
    payload_json: string;
    prev_event_id: string | null;
    prev_event_hash: string | null;
    event_hash: string | null;
  }>;
  let prevHash = "";
  let prevId: string | null = null;
  let breaks = 0;
  let unhashed = 0;
  let hashedOk = 0;
  let seenHashed = false;
  let firstBreak: AuditChainResult["firstBreak"] = null;
  if (genesisRowid > 0) {
    // Ancrage en pleine chaîne : on amorce prevHash/prevId avec l'event juste
    // AVANT le genesis (son event_hash STOCKÉ, "" si NULL legacy). Le 1er event
    // post-genesis a été chaîné sur ce prédécesseur à l'insert → il vérifie alors
    // juste, même si le genesis est posé après un fork (event pré-genesis exclu).
    const pred = db
      .prepare("SELECT id, event_hash FROM audit_events WHERE rowid = ?")
      .get(genesisRowid - 1) as { id: string; event_hash: string | null } | undefined;
    prevHash = pred?.event_hash ?? "";
    prevId = pred?.id ?? null;
    seenHashed = true;
  }
  const flagBreak = (r: { id: string; ts: string; kind: string }, reason: string): void => {
    breaks++;
    if (!firstBreak) firstBreak = { id: r.id, ts: r.ts, kind: r.kind, reason };
  };
  // Invariant FAIL-CLOSED (audit Codex MEDIUM) : si le mode HMAC est actif, il
  // EXIGE hmac_from_rowid>0 ET la sous-clé. Sinon (settings corrompu, clé absente)
  // on ne retombe PAS en SHA-256 pur (qui rouvrirait la forge) — on signale rupture.
  if (hmacActive && hmacFrom <= 0) {
    flagBreak({ id: "-", ts: now(), kind: "audit.chain.invariant" }, "hmac_active=1 mais hmac_from_rowid invalide (intégrité HMAC non garantie)");
  }
  if (hmacActive && !auditKey) {
    flagBreak({ id: "-", ts: now(), kind: "audit.chain.invariant" }, "hmac_active=1 mais clé audit indisponible (vérif fail-closed)");
  }
  for (const r of rows) {
    if (genesisRowid > 0 && r.rowid < genesisRowid) {
      // Pré-genesis : baseline legacy acceptée, jamais comptée en rupture.
      unhashed++;
      continue;
    }
    if (r.event_hash === null) {
      unhashed++;
      // Legacy (pré-hardening H4) toléré UNIQUEMENT en préfixe initial. Après la
      // 1re ligne hashée, insertAuditEvent écrit TOUJOURS un hash → un null ici
      // = insertion non chaînée (faux négatif sinon — audit Codex HIGH #1).
      if (seenHashed) flagBreak(r, "event_hash null après début de chaîne hashée (insertion non chaînée)");
      continue;
    }
    seenHashed = true;
    const message = prevHash + r.id + r.ts + r.kind + r.actor + r.payload_json;
    const useHmac = hmacFrom > 0 && r.rowid >= hmacFrom;
    if (useHmac && !auditKey) {
      // Fail-closed : segment HMAC mais clé indisponible → on NE peut PAS vérifier.
      // On compte la rupture (intégrité non garantie) mais on avance le chaînage.
      flagBreak(r, "segment HMAC mais clé audit indisponible (vérif fail-closed)");
      prevHash = r.event_hash;
      prevId = r.id;
      continue;
    }
    const expected = useHmac
      ? createHmac("sha256", auditKey!).update(message).digest("hex") // non-null (guard ci-dessus)
      : createHash("sha256").update(message).digest("hex");
    if (expected !== r.event_hash) {
      flagBreak(r, "event_hash mismatch (contenu altéré ou inséré hors-séquence)");
    } else {
      hashedOk++;
    }
    // Pointeur de chaînage stocké : insertAuditEvent persiste prev_event_hash =
    // prevHash || null. On le vérifie aussi (audit Codex HIGH #2), null↔"" normalisés.
    if ((r.prev_event_hash ?? "") !== prevHash) {
      flagBreak(r, "prev_event_hash mismatch (pointeur de chaînage altéré)");
    }
    if (prevId !== null && r.prev_event_id !== prevId) {
      flagBreak(r, "prev_event_id mismatch (maillon réordonné)");
    }
    prevHash = r.event_hash;
    prevId = r.id;
  }
  return { ok: breaks === 0, total: rows.length, hashedOk, unhashed, breaks, firstBreak };
}

// Tête de la chaîne d'audit (dernier event inséré). Lecture O(1) (rowid DESC LIMIT 1).
// Utilisé par l'ancrage WORM pour ancrer le hash de tête sans scanner toute la chaîne
// (dédup avant full-verify). eventHash NULL = event legacy non-haché (pré-hardening H4).
export function getAuditChainTip(): { rowid: number; eventHash: string | null } | null {
  const row = db
    .prepare("SELECT rowid AS rowid, event_hash AS eventHash FROM audit_events ORDER BY rowid DESC LIMIT 1")
    .get() as { rowid: number; eventHash: string | null } | undefined;
  return row ? { rowid: row.rowid, eventHash: row.eventHash } : null;
}

export interface HmacActivationResult {
  ok: boolean;
  hmacFromRowid: number;
  sentinelId: string | null;
  verify: AuditChainResult | null;
  /** true si la chaîne était DÉJÀ en mode HMAC (relance idempotente = succès). */
  alreadyActive?: boolean;
  error?: string;
}

/**
 * Item 3 — bascule la chaîne d'audit en mode HMAC-keyed, de façon ATOMIQUE
 * (audit Codex : `BEGIN IMMEDIATE` + sentinelle dans la même transaction).
 *
 * Pose `audit.chain.hmac_from_rowid = max(rowid)+1` et `audit.chain.hmac_active=1`,
 * puis insère un event sentinelle `audit.chain.hmac_started` qui — settings déjà
 * posés dans la transaction — est le 1er event HMAC (rowid == hmacFrom, garanti par
 * le verrou writer de BEGIN IMMEDIATE). Vérifie la chaîne après COMMIT.
 *
 * PRÉ-REQUIS (sinon refus fail-closed) : la sous-clé doit être dérivable
 * (`getAuditKey()` non-null) — donc resolver injecté + master key dispo. NB
 * sécurité : n'a de sens qu'APRÈS purge de `settings.gateway.master_key` (sinon
 * théâtre de sécurité, cf audit Codex). Idempotent : refuse si déjà actif.
 */
export function activateHmacChain(actor: string): HmacActivationResult {
  if (!getAuditKey()) {
    return { ok: false, hmacFromRowid: 0, sentinelId: null, verify: null, error: "clé audit indisponible — activation refusée (fail-closed)" };
  }
  // Idempotent (audit Codex HIGH) : déjà actif → renvoie l'état existant. MAIS
  // `ok` reflète la VÉRIF réelle (audit Codex re-pass) — ne JAMAIS forcer ok:true,
  // sinon une chaîne déjà active mais CASSÉE serait masquée.
  if (getSetting("audit.chain.hmac_active") === "1") {
    const existingFrom = Number(getSetting("audit.chain.hmac_from_rowid") ?? "0") || 0;
    const verify = verifyAuditChain();
    return {
      ok: verify.ok,
      alreadyActive: true,
      hmacFromRowid: existingFrom,
      sentinelId: null,
      verify,
      error: verify.ok ? undefined : "chaîne déjà en mode HMAC mais vérif KO (intégrité non garantie)",
    };
  }
  // Le miroir JSONL de la sentinelle est BUFFERISÉ : sans ça, un appendFileSync
  // immédiat laisserait une ligne phantom si on ROLLBACK (audit Codex MED). Flush
  // après COMMIT ; discard sinon (finally robuste, même si ROLLBACK throw).
  // beginAuditJsonlBuffering() AVANT le BEGIN et HORS du try (audit Codex APRÈS MED) :
  // s'il throw (ré-entrance), aucune transaction SQLite n'est ouverte → pas de tx fuitée.
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const maxRow = db.prepare("SELECT MAX(rowid) AS m FROM audit_events").get() as { m: number | null };
    const hmacFrom = (maxRow.m ?? 0) + 1;
    // Settings AVANT l'insert → insertAuditEvent voit hmac_active=1 (même connexion,
    // même transaction) et signe la sentinelle en HMAC. writeSettingRaw : seul
    // chemin autorisé à écrire les clés réservées audit.chain.* (cf. setSetting, F4).
    writeSettingRaw("audit.chain.hmac_from_rowid", String(hmacFrom));
    writeSettingRaw("audit.chain.hmac_active", "1");
    const sentinel = insertAuditEvent("audit.chain.hmac_started", actor, {
      hmac_from_rowid: hmacFrom,
      algo: "hmac-sha256",
      subkey_derivation: "hkdf-sha256:boby.audit-chain.v1",
    });
    // ATOMICITÉ (audit Codex HIGH) : on vérifie la chaîne DANS la transaction
    // (la sentinelle non-commitée est visible sur la même connexion). Si la vérif
    // échoue, on ROLLBACK → aucune activation partielle commitée.
    const verify = verifyAuditChain();
    if (!verify.ok) {
      db.exec("ROLLBACK");
      return { ok: false, hmacFromRowid: 0, sentinelId: null, verify, error: "vérif KO après activation → rollback (aucune bascule commitée)" };
    }
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer(); // non-throwing : le miroir de la sentinelle est durci après COMMIT
    return { ok: true, hmacFromRowid: hmacFrom, sentinelId: sentinel.id, verify };
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* best-effort : peut déjà être rollback */ }
    return { ok: false, hmacFromRowid: 0, sentinelId: null, verify: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    // Tout chemin non commité → on jette le buffer (jamais de phantom JSONL).
    if (!committed) discardAuditJsonlBuffer();
  }
}

// ---------------------------------------------------------------------------
// Council verdict lookup (6.A.3 — enforcement serveur du BLOCK à l'apply)
// ---------------------------------------------------------------------------
export interface CouncilVerdictLookup {
  sessionId: string;
  verdict: "PASS" | "WARN" | "BLOCK" | "ERROR";
  votes: { agent: string; verdict: string }[];
  finishedAt: string;
}

/**
 * Retourne le verdict agrégé de la dernière session council TERMINÉE *à signal
 * réel* pour un jobId donné (les reviews de patch utilisent patch.id comme
 * job_id, cf. reviewPatchWithCouncil). Null si aucune.
 *
 * IMPORTANT (audit Codex P2) : on IGNORE les sessions entièrement ERROR
 * (reviewer indispo / budget dépassé). Sinon un rerun raté EFFACERAIT un
 * BLOCK antérieur — un patch bloqué redeviendrait applicable sans override ni
 * audit. La clause EXISTS ne retient que les sessions avec ≥1 vote non-ERROR,
 * donc un BLOCK reste « sticky » jusqu'à une VRAIE review ultérieure (PASS/WARN).
 *
 * Agrégation = MAX(severity) : BLOCK > WARN > PASS > ERROR. Inline ici pour
 * éviter une dépendance circulaire db.ts ← review.ts.
 */
export function getLatestCouncilVerdict(jobId: string): CouncilVerdictLookup | null {
  const session = db
    .prepare(
      `SELECT s.id AS id, s.finished_at AS finished_at
         FROM council_sessions s
        WHERE s.job_id = ? AND s.finished_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM council_votes v WHERE v.session_id = s.id AND v.verdict != 'ERROR')
          -- Revue coupée par l'arrêt de la mission : jamais un verdict exploitable.
          AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.kind = 'patch.review.interrupted'
                           AND json_extract(a.payload_json, '$.sessionId') = s.id)
        ORDER BY s.created_at DESC, s.rowid DESC
        LIMIT 1`,
    )
    .get(jobId) as { id: string; finished_at: string } | undefined;
  if (!session) return null;
  const voteRows = db
    .prepare("SELECT agent, verdict FROM council_votes WHERE session_id = ?")
    .all(session.id) as { agent: string; verdict: string }[];
  const verdicts = voteRows.map((v) => v.verdict);
  let verdict: CouncilVerdictLookup["verdict"];
  if (verdicts.length === 0) verdict = "ERROR";
  else if (verdicts.includes("BLOCK")) verdict = "BLOCK";
  else if (verdicts.includes("WARN")) verdict = "WARN";
  else if (verdicts.every((v) => v === "ERROR")) verdict = "ERROR";
  else verdict = "PASS";
  return { sessionId: session.id, verdict, votes: voteRows, finishedAt: session.finished_at };
}

// ---------------------------------------------------------------------------
// Idempotency keys (REST critique)
// ---------------------------------------------------------------------------
export function getClientCommand(key: string): ClientCommand | null {
  const r = db
    .prepare("SELECT * FROM client_commands WHERE idempotency_key = ?")
    .get(key) as ClientCommand | undefined;
  if (!r) return null;
  if (r.expires_at < now()) {
    db.prepare("DELETE FROM client_commands WHERE idempotency_key = ?").run(key);
    return null;
  }
  return r;
}

export function insertClientCommand(c: {
  idempotency_key: string;
  body_hash: string;
  status_code: number;
  response_json: string;
  ttlSeconds?: number;
}): ClientCommand {
  const created_at = now();
  const expires_at = new Date(
    Date.now() + (c.ttlSeconds ?? 86_400) * 1000,
  ).toISOString();
  const row: ClientCommand = {
    idempotency_key: c.idempotency_key,
    body_hash: c.body_hash,
    status_code: c.status_code,
    response_json: c.response_json,
    created_at,
    expires_at,
  };
  db.prepare(
    "INSERT INTO client_commands (idempotency_key, body_hash, status_code, response_json, created_at, expires_at) VALUES (?,?,?,?,?,?)",
  ).run(
    row.idempotency_key, row.body_hash, row.status_code, row.response_json,
    row.created_at, row.expires_at,
  );
  return row;
}

export type ReserveResult =
  | { kind: "fresh" }                          // 1ère utilisation : exécuter
  | { kind: "in-flight" }                      // même clé, requête en cours
  | { kind: "replay"; statusCode: number; response: string }  // déjà complétée
  | { kind: "conflict" };                      // clé réutilisée avec body/route/session différents

/**
 * Réserve atomiquement une idempotency-key avant l'effet de bord.
 * Le state passe à 'pending' ; l'appelant doit ensuite appeler
 * `completeClientCommand` pour mémoriser la réponse, OU laisser
 * expirer si l'effet n'a pas eu lieu.
 */
/**
 * Réserve une commande idempotente.
 *
 * `session_id` reçoit la valeur du cookie de session, c'est-à-dire le SECRET
 * d'authentification lui-même. Elle était stockée en clair (colonne
 * `client_commands.session_id`, ajoutée par la migration db.ts:192) : moins grave
 * que `audit_events` — table ordinaire, purgée par TTL, jamais rediffusée par une
 * route — mais c'est le même secret au repos, et le même défaut.
 *
 * Le hachage est fait ICI, au point d'étranglement, et pas chez l'appelant :
 * l'unique appelant de production (app.ts, garde d'idempotence) n'est pas le
 * seul possible, et un futur appelant qui passerait le cookie brut serait alors
 * protégé sans le savoir. Le champ ne sert qu'à une COMPARAISON d'égalité
 * (« la même clé rejouée vient-elle de la même session ? ») : une empreinte
 * remplit ce rôle exactement, et rend la valeur inutilisable pour s'authentifier.
 *
 * `auditSid` plutôt qu'un HMAC à clé : c'est déjà l'empreinte utilisée par
 * `audit_events` pour le MÊME secret — deux empreintes différentes de la même
 * valeur seraient une verrue — et la sous-clé HMAC (audit_key.ts) peut être
 * absente au boot, ce qui introduirait une panne possible sur le chemin chaud de
 * toute écriture idempotente. L'entrée est un UUID v4 (122 bits d'aléa) : une
 * empreinte SHA-256 non clefée n'y est pas énumérable.
 */
export function reserveClientCommand(args: {
  idempotency_key: string;
  body_hash: string;
  route: string;
  /** Valeur brute du cookie de session. Hachée avant écriture, jamais stockée telle quelle. */
  session_id: string;
  ttlSeconds?: number;
}): ReserveResult {
  const expires_at = new Date(
    Date.now() + (args.ttlSeconds ?? 86_400) * 1000,
  ).toISOString();
  const empreinteSession = auditSid(args.session_id);
  try {
    db.prepare(
      "INSERT INTO client_commands (idempotency_key, body_hash, status_code, response_json, created_at, expires_at, route, session_id, state) " +
        "VALUES (?,?,?,?,?,?,?,?, 'pending')",
    ).run(args.idempotency_key, args.body_hash, 0, "", now(), expires_at, args.route, empreinteSession);
    return { kind: "fresh" };
  } catch {
    // PK conflict : la clé existe déjà.
    const existing = getClientCommand(args.idempotency_key);
    if (!existing) return { kind: "fresh" }; // expirée entre-temps
    // Vérifie scope (route + empreinte de session) + body identique. La
    // comparaison se fait empreinte contre empreinte : le scope est préservé.
    if (
      existing.body_hash !== args.body_hash ||
      (existing as { route?: string }).route !== args.route ||
      (existing as { session_id?: string }).session_id !== empreinteSession
    ) {
      return { kind: "conflict" };
    }
    if ((existing as { state?: string }).state === "pending") {
      return { kind: "in-flight" };
    }
    return {
      kind: "replay",
      statusCode: existing.status_code,
      response: existing.response_json,
    };
  }
}

export function completeClientCommand(
  key: string,
  statusCode: number,
  responseJson: string,
): void {
  db.prepare(
    "UPDATE client_commands SET status_code = ?, response_json = ?, state = 'done' WHERE idempotency_key = ?",
  ).run(statusCode, responseJson, key);
}

export function pruneClientCommands(): void {
  db.prepare("DELETE FROM client_commands WHERE expires_at < ?").run(now());
}

// ---------------------------------------------------------------------------
// Recovery au démarrage : tout run encore 'queued'/'running' au boot a été
// interrompu par un crash/restart. On le marque pour traitement explicite.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Sessions d'authentification (cookie HttpOnly côté UI)
// ---------------------------------------------------------------------------
export function createAuthSession(
  ttlSeconds: number,
  meta: { ip?: string | null; userAgent?: string | null; interactive?: boolean } = {},
): AuthSession {
  const created = now();
  const expires = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const row: AuthSession = {
    id: randomUUID(),
    created_at: created,
    expires_at: expires,
    last_seen_at: created,
    ip: meta.ip ?? null,
    user_agent: meta.userAgent ?? null,
    revoked_at: null,
  };
  db.prepare(
    "INSERT INTO auth_sessions (id, created_at, expires_at, last_seen_at, ip, user_agent, revoked_at, interactive) VALUES (?,?,?,?,?,?,?,?)",
  ).run(row.id, row.created_at, row.expires_at, row.last_seen_at, row.ip, row.user_agent, row.revoked_at, meta.interactive ? 1 : 0);
  return row;
}

/** Spec 025 §7.4 : session active ET née d'une connexion interactive ; seule elle peut décider d'un effet du courtier. */
export function isInteractiveAuthSession(id: string): boolean {
  return db.prepare("SELECT 1 FROM auth_sessions WHERE id = ? AND interactive = 1 AND revoked_at IS NULL AND expires_at >= ?")
    .get(id, now()) !== undefined;
}

/** Durée de vie maximale d'une session, glissement compris : au-delà il faut se reconnecter. */
export const AUTH_SESSION_MAX_AGE_SECONDS = 7 * 24 * 3600;

/** Renvoie la session si valide, en rafraîchissant `last_seen_at` (expiration glissante, plafonnée). */
export function getAuthSession(id: string, slideTtlSeconds = 12 * 3600): AuthSession | null {
  const r = db.prepare("SELECT * FROM auth_sessions WHERE id = ?").get(id) as
    | AuthSession
    | undefined;
  if (!r) return null;
  // AH4 : session révoquée explicitement → invalide même si pas encore expirée.
  if (r.revoked_at) return null;
  // Plafond absolu : sans lui le glissement gardait un cookie volé valide indéfiniment.
  const hardLimit = Date.parse(r.created_at) + AUTH_SESSION_MAX_AGE_SECONDS * 1000;
  if (r.expires_at < now() || Date.now() >= hardLimit) {
    db.prepare("DELETE FROM auth_sessions WHERE id = ?").run(id);
    return null;
  }
  // Glissement : on prolonge à chaque hit pour éviter la déconnexion en cours d'usage.
  const seen = now();
  const expires = new Date(Math.min(Date.now() + slideTtlSeconds * 1000, hardLimit)).toISOString();
  db.prepare(
    "UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?",
  ).run(seen, expires, id);
  return { ...r, last_seen_at: seen, expires_at: expires };
}

/**
 * Validité d'une session SANS glissement du TTL. `getAuthSession` prolonge
 * `expires_at` de 12 h à chaque appel : s'en servir pour une revérification
 * PÉRIODIQUE (heartbeat WebSocket) maintiendrait la session vivante à l'infini
 * — le filet censé faire respecter l'expiration l'annulerait.
 */
export function isAuthSessionActive(id: string): boolean {
  const r = db
    .prepare(
      "SELECT 1 FROM auth_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at >= ?",
    )
    .get(id, now());
  return r !== undefined;
}

/**
 * AH4 : on marque `revoked_at` au lieu de DELETE pour garder une trace
 * audit. Le pruning supprimera la ligne plus tard.
 */
export function revokeAuthSession(id: string): void {
  db.prepare(
    "UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
  ).run(now(), id);
}

/** Révoque toutes les sessions actives sauf `keepId` ; renvoie les ids révoqués (pour fermer leurs sockets). */
export function revokeAllAuthSessions(keepId: string | null = null): string[] {
  const ids = listActiveAuthSessions().map((s) => s.id).filter((id) => id !== keepId);
  for (const id of ids) revokeAuthSession(id);
  return ids;
}

/**
 * Supprime les sessions expirées ou révoquées depuis plus de 7 jours.
 * Garde un peu d'historique pour audit.
 */
export function pruneAuthSessions(): void {
  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  db.prepare(
    "DELETE FROM auth_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)",
  ).run(now(), cutoff);
}

/**
 * AH4 : liste des sessions actives (non révoquées, non expirées) pour
 * l'endpoint /api/auth/sessions.
 */
export function listActiveAuthSessions(): AuthSession[] {
  return db
    .prepare(
      "SELECT * FROM auth_sessions WHERE revoked_at IS NULL AND expires_at >= ? ORDER BY last_seen_at DESC",
    )
    .all(now()) as unknown as AuthSession[];
}

// ---------------------------------------------------------------------------
// Run attempts (v0.2.0b — résilience executor)
// ---------------------------------------------------------------------------
export function insertRunAttempt(runId: string, pid: number): RunAttempt {
  const ts = now();
  const row: RunAttempt = {
    id: randomUUID(),
    run_id: runId,
    started_at: ts,
    finished_at: null,
    exit_code: null,
    status: "running",
    host: hostname(),
    pid,
    last_heartbeat_at: ts,
  };
  db.prepare(
    "INSERT INTO run_attempts (id, run_id, started_at, finished_at, exit_code, status, host, pid, last_heartbeat_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    row.id, row.run_id, row.started_at, row.finished_at, row.exit_code,
    row.status, row.host, row.pid, row.last_heartbeat_at,
  );
  return row;
}

export function heartbeatRunAttempt(attemptId: string): void {
  db.prepare(
    "UPDATE run_attempts SET last_heartbeat_at = ? WHERE id = ? AND status = 'running'",
  ).run(now(), attemptId);
}

export function finishRunAttempt(
  attemptId: string,
  status: "done" | "error" | "interrupted",
  exitCode: number | null,
): void {
  db.prepare(
    "UPDATE run_attempts SET status = ?, exit_code = ?, finished_at = ? WHERE id = ?",
  ).run(status, exitCode, now(), attemptId);
}

/**
 * Tentatives orphelines : marquées `running` mais sans heartbeat depuis
 * `staleMs` ms = process Node mort entre-temps. Atomique via UPDATE ...
 * RETURNING (audit Codex v0.2.1). Synchronise aussi executor_runs et
 * tente de tuer le PGID orphelin éventuel.
 */
export function reconcileStaleAttempts(staleMs = 60_000): RunAttempt[] {
  const threshold = new Date(Date.now() - staleMs).toISOString();
  const finished = now();
  const updated = db
    .prepare(
      "UPDATE run_attempts SET status = 'interrupted', finished_at = ? " +
        "WHERE status = 'running' AND last_heartbeat_at < ? RETURNING *",
    )
    .all(finished, threshold) as unknown as RunAttempt[];
  for (const r of updated) {
    // Tentative best-effort de tuer le groupe de processus orphelin
    // (PGID = PID quand spawn detached). No-op si déjà mort.
    if (r.pid && r.pid > 0) {
      try {
        process.kill(-r.pid, "SIGKILL");
      } catch {
        /* déjà mort ou propriétaire différent */
      }
    }
    // Synchronisation avec executor_runs : un run dont la tentative est
    // interrompue est lui-même interrompu (sauf s'il a déjà été marqué done/error).
    db.prepare(
      "UPDATE executor_runs SET status = 'interrupted', finished_at = ? " +
        "WHERE id = ? AND status IN ('queued','running')",
    ).run(finished, r.run_id);
  }
  return updated;
}

export function reconcileRunningRunsAtBoot(): ExecutorRun[] {
  const rows = db
    .prepare("SELECT * FROM executor_runs WHERE status IN ('queued','running')")
    .all() as unknown as ExecutorRun[];
  const finished = now();
  for (const r of rows) {
    db.prepare(
      "UPDATE executor_runs SET status = 'interrupted', finished_at = ? WHERE id = ?",
    ).run(finished, r.id);
  }
  return rows;
}

export function getWorkOrder(id: string): WorkOrderRow | null {
  return (db
    .prepare("SELECT * FROM work_orders WHERE id = ?")
    .get(id) as unknown as WorkOrderRow) ?? null;
}

export function latestConversationWorkOrder(conversationId: string): WorkOrderRow | null {
  return (db.prepare("SELECT * FROM work_orders WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .get(conversationId) as unknown as WorkOrderRow) ?? null;
}

/**
 * Décide d'un work order. AUTORISE uniquement la transition `draft → approved|rejected`.
 * Renvoie `true` si la transition a eu lieu, `false` sinon (déjà décidé / consommé /
 * rejeté). L'appelant peut alors renvoyer un 409 (audit Codex v0.2.0).
 */
export function decideWorkOrder(
  id: string,
  status: "approved" | "rejected",
): boolean {
  const r = db
    .prepare(
      "UPDATE work_orders SET status = ?, decided_at = ? WHERE id = ? AND status = 'draft'",
    )
    .run(status, now(), id);
  return (r.changes ?? 0) === 1;
}

// ---------------------------------------------------------------------------
// Executor runs
// ---------------------------------------------------------------------------
/**
 * Atomique : consomme le work order (one-shot) ET crée le run, en une
 * transaction. Renvoie `null` si le WO n'est pas approuvé ou a déjà été
 * consommé (impossible à relancer une 2e fois).
 */
export function consumeAndCreateRun(
  workOrderId: string,
  executor: ExecutorRun["executor"],
  projectPath: string,
): ExecutorRun | null {
  const runId = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const consumed = consumeWorkOrder(workOrderId, runId);
    if (!consumed) {
      db.exec("ROLLBACK");
      return null;
    }
    const row: ExecutorRun = {
      id: runId,
      work_order_id: workOrderId,
      executor,
      project_path: projectPath,
      status: "queued",
      exit_code: null,
      started_at: null,
      finished_at: null,
      created_at: now(),
      sandbox_json: null,
    };
    db.prepare(
      `INSERT INTO executor_runs
         (id,work_order_id,executor,project_path,status,exit_code,started_at,finished_at,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(
      row.id, row.work_order_id, row.executor, row.project_path, row.status,
      row.exit_code, row.started_at, row.finished_at, row.created_at,
    );
    db.exec("COMMIT");
    return row;
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* déjà annulé */ }
    throw err;
  }
}

// `insertRun` (non-transactionnel) supprimé par l'audit Codex v0.2.0 :
// la seule voie autorisée pour créer un run est désormais
// `consumeAndCreateRun`, qui consomme atomiquement le work order.
// (Conservé sous nom interne `_insertRunUnsafe` à des fins de tests
// futurs uniquement ; non exporté.)
function _insertRunUnsafe(
  workOrderId: string,
  executor: ExecutorRun["executor"],
  projectPath: string,
): ExecutorRun {
  const row: ExecutorRun = {
    id: randomUUID(),
    work_order_id: workOrderId,
    executor,
    project_path: projectPath,
    status: "queued",
    exit_code: null,
    started_at: null,
    finished_at: null,
    created_at: now(),
    sandbox_json: null,
  };
  db.prepare(
    `INSERT INTO executor_runs
       (id,work_order_id,executor,project_path,status,exit_code,started_at,finished_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.work_order_id, row.executor, row.project_path, row.status,
    row.exit_code, row.started_at, row.finished_at, row.created_at,
  );
  return row;
}

export function updateRun(
  id: string,
  patch: Partial<
    Pick<ExecutorRun, "status" | "exit_code" | "started_at" | "finished_at" | "sandbox_json">
  >,
): void {
  const allowed = ["status", "exit_code", "started_at", "finished_at", "sandbox_json"];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) {
      throw new Error(`Colonnage dynamique invalide pour updateRun: ${k}`);
    }
    db.prepare(`UPDATE executor_runs SET ${k} = ? WHERE id = ?`).run(v as never, id);
  }
}

export function getRun(id: string): ExecutorRun | null {
  return (db
    .prepare("SELECT * FROM executor_runs WHERE id = ?")
    .get(id) as unknown as ExecutorRun) ?? null;
}

// ---------------------------------------------------------------------------
// Settings (clé/valeur)
// ---------------------------------------------------------------------------
export function getSetting(key: string): string | null {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

// Clés de settings RÉSERVÉES : le setter PUBLIC les refuse. `audit.chain.*`
// pilote l'intégrité de la chaîne d'audit (hmac_active, hmac_from_rowid,
// genesis_rowid) ; une bascule `hmac_active→0` ou un déplacement de genesis
// casserait la garantie. Seul le chemin interne contrôlé (`activateHmacChain`,
// atomique + audité + vérifié-puis-commité) y écrit, via `writeSettingRaw`.
//
// PORTÉE (honnêteté, audit F4) : c'est de la DÉFENSE-EN-PROFONDEUR sur le setter
// public — elle ferme l'écriture depuis une route / du code applicatif, PAS un
// accès SQL brut via l'instance `db` exportée ni une RCE/vol de disque. La vraie
// défense externe contre la forge reste l'ancrage WORM/R2 (append-only) + la
// sous-clé HMAC env-only (cf. audit_key.ts). (Audit sécu 2026-06-15, F4.)
const RESERVED_SETTING_PREFIXES = ["audit.chain."] as const;

/** Écriture brute d'un setting. INTERNE : ne JAMAIS exporter (contourne le verrou). */
function writeSettingRaw(key: string, value: string): void {
  db.prepare(
    "INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = ?",
  ).run(key, value, value);
}

export function setSetting(key: string, value: string): void {
  if (RESERVED_SETTING_PREFIXES.some((p) => key.startsWith(p))) {
    throw new Error(
      `setSetting refusé sur une clé réservée (${key}) : les clés audit.chain.* ` +
        `ne sont écrites que par le chemin interne contrôlé (activateHmacChain), ` +
        `pas via le setter public (intégrité de la chaîne d'audit, F4).`,
    );
  }
  writeSettingRaw(key, value);
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Project Memory (v0.3) — fiche vivante par projet
// ---------------------------------------------------------------------------

export interface ProjectDecision {
  /** ISO date. */
  at: string;
  /** Sujet court : ex. "auth strategy", "DB choice". */
  topic: string;
  /** Décision prise. */
  choice: string;
  /** Pourquoi cette décision (contraintes, contexte). */
  rationale: string;
  /** Tags pour recherche cross-projet (ex: ["auth", "jwt", "session"]). */
  tags: string[];
}

export interface ProjectMemory {
  project_id: string;
  /** Technologies utilisées (ex: ["TypeScript", "Fastify", "SQLite", "React"]). */
  stack: string[];
  /** Commandes courantes (ex: { test: "npm run smoke", check: "npm run check" }). */
  commands: Record<string, string>;
  /** Notes d'architecture en markdown. */
  architecture_notes: string;
  /** Conventions de code (ex: ["paths explicites en git add", "no -A"]). */
  conventions: string[];
  /** Pièges connus / incidents passés. */
  gotchas: string[];
  /** Décisions structurées avec date + rationale. */
  decisions: ProjectDecision[];
  updated_at: string;
}

interface ProjectMemoryRow {
  project_id: string;
  stack_json: string;
  commands_json: string;
  architecture_notes: string;
  conventions_json: string;
  gotchas_json: string;
  decisions_json: string;
  updated_at: string;
}

function memoryFromRow(row: ProjectMemoryRow): ProjectMemory {
  return {
    project_id: row.project_id,
    stack: safeParseArray<string>(row.stack_json),
    commands: safeParse(row.commands_json) as Record<string, string>,
    architecture_notes: row.architecture_notes,
    conventions: safeParseArray<string>(row.conventions_json),
    gotchas: safeParseArray<string>(row.gotchas_json),
    decisions: safeParseArray<ProjectDecision>(row.decisions_json),
    updated_at: row.updated_at,
  };
}

function safeParseArray<T>(s: string): T[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** Renvoie la mémoire d'un projet, ou null si pas encore initialisée. */
export function getProjectMemory(projectId: string): ProjectMemory | null {
  const row = db
    .prepare("SELECT * FROM project_memory WHERE project_id = ?")
    .get(projectId) as ProjectMemoryRow | undefined;
  return row ? memoryFromRow(row) : null;
}

/**
 * Crée ou remplace l'intégralité de la mémoire d'un projet.
 * Pour une mise à jour partielle, préférer mergeProjectMemory().
 */
export function setProjectMemory(
  projectId: string,
  memory: Omit<ProjectMemory, "project_id" | "updated_at">,
): ProjectMemory {
  const updated_at = now();
  db.prepare(`
    INSERT INTO project_memory (
      project_id, stack_json, commands_json, architecture_notes,
      conventions_json, gotchas_json, decisions_json, updated_at
    ) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      stack_json         = excluded.stack_json,
      commands_json      = excluded.commands_json,
      architecture_notes = excluded.architecture_notes,
      conventions_json   = excluded.conventions_json,
      gotchas_json       = excluded.gotchas_json,
      decisions_json     = excluded.decisions_json,
      updated_at         = excluded.updated_at
  `).run(
    projectId,
    JSON.stringify(memory.stack ?? []),
    JSON.stringify(memory.commands ?? {}),
    memory.architecture_notes ?? "",
    JSON.stringify(memory.conventions ?? []),
    JSON.stringify(memory.gotchas ?? []),
    JSON.stringify(memory.decisions ?? []),
    updated_at,
  );
  return { project_id: projectId, ...memory, updated_at };
}

/**
 * Mise à jour partielle (patch). Les listes/objets fournis remplacent
 * la valeur existante ; pour ajouter sans remplacer, utiliser
 * appendProjectDecision / appendProjectGotcha.
 */
export function mergeProjectMemory(
  projectId: string,
  patch: Partial<Omit<ProjectMemory, "project_id" | "updated_at">>,
): ProjectMemory {
  const current = getProjectMemory(projectId) ?? {
    project_id: projectId,
    stack: [],
    commands: {},
    architecture_notes: "",
    conventions: [],
    gotchas: [],
    decisions: [],
    updated_at: now(),
  };
  return setProjectMemory(projectId, {
    stack: patch.stack ?? current.stack,
    commands: patch.commands ?? current.commands,
    architecture_notes: patch.architecture_notes ?? current.architecture_notes,
    conventions: patch.conventions ?? current.conventions,
    gotchas: patch.gotchas ?? current.gotchas,
    decisions: patch.decisions ?? current.decisions,
  });
}

/** Ajoute une décision à l'historique (append-only, jamais d'overwrite). */
export function appendProjectDecision(
  projectId: string,
  decision: ProjectDecision,
): ProjectMemory {
  const current = getProjectMemory(projectId);
  const decisions = [...(current?.decisions ?? []), decision];
  return mergeProjectMemory(projectId, { decisions });
}

/** Ajoute un piège/incident à la liste (append-only). */
export function appendProjectGotcha(
  projectId: string,
  gotcha: string,
): ProjectMemory {
  const current = getProjectMemory(projectId);
  const gotchas = [...(current?.gotchas ?? []), gotcha];
  return mergeProjectMemory(projectId, { gotchas });
}

/**
 * Recherche cross-projet : retrouve les décisions taguées sur un mot-clé,
 * tous projets confondus. Base du "Bibi-Graph" — boby peut suggérer
 * "tu as choisi X dans tel projet, l'appliquer ici ?".
 */
export interface CrossProjectDecisionHit {
  project_id: string;
  decision: ProjectDecision;
}

export function findDecisionsByTag(tag: string): CrossProjectDecisionHit[] {
  const rows = db
    .prepare("SELECT project_id, decisions_json FROM project_memory")
    .all() as { project_id: string; decisions_json: string }[];
  const needle = tag.toLowerCase();
  const out: CrossProjectDecisionHit[] = [];
  for (const r of rows) {
    const decisions = safeParseArray<ProjectDecision>(r.decisions_json);
    for (const d of decisions) {
      if (d.tags.some((t) => t.toLowerCase() === needle)) {
        out.push({ project_id: r.project_id, decision: d });
      }
    }
  }
  return out;
}

/** Liste tous les projets ayant une mémoire initialisée. */
export function listProjectMemories(): ProjectMemory[] {
  const rows = db
    .prepare("SELECT * FROM project_memory ORDER BY updated_at DESC")
    .all() as unknown as ProjectMemoryRow[];
  return rows.map(memoryFromRow);
}

// ---------------------------------------------------------------------------
// Push subscriptions (Web Push) — phase mobile-push 2026-05-20
// ---------------------------------------------------------------------------

export interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
}

export function insertPushSubscription(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent?: string;
  label?: string | null;
}): PushSubscriptionRow {
  const row: PushSubscriptionRow = {
    id: randomUUID(),
    endpoint: input.endpoint,
    p256dh: input.p256dh,
    auth: input.auth,
    user_agent: input.user_agent ?? "",
    label: input.label ?? null,
    created_at: now(),
    last_used_at: null,
  };
  // INSERT OR REPLACE par endpoint : si l'abonnement existe déjà, on
  // remplace ses clés (qui peuvent avoir changé) sans dupliquer.
  db.prepare(`
    INSERT INTO push_subscriptions
      (id, endpoint, p256dh, auth, user_agent, label, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(endpoint) DO UPDATE SET
      p256dh     = excluded.p256dh,
      auth       = excluded.auth,
      user_agent = excluded.user_agent,
      label      = COALESCE(excluded.label, push_subscriptions.label)
  `).run(
    row.id, row.endpoint, row.p256dh, row.auth,
    row.user_agent, row.label, row.created_at,
  );
  return row;
}

export function listPushSubscriptions(): PushSubscriptionRow[] {
  return db.prepare("SELECT * FROM push_subscriptions ORDER BY created_at DESC")
    .all() as unknown as PushSubscriptionRow[];
}

export function getPushSubscription(id: string): PushSubscriptionRow | null {
  const row = db.prepare("SELECT * FROM push_subscriptions WHERE id = ?").get(id);
  return (row as PushSubscriptionRow | undefined) ?? null;
}

export function deletePushSubscription(id: string): boolean {
  const r = db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(id);
  return (r.changes ?? 0) > 0;
}

export function deletePushSubscriptionByEndpoint(endpoint: string): boolean {
  const r = db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?")
    .run(endpoint);
  return (r.changes ?? 0) > 0;
}

export function markPushSubscriptionUsed(id: string): void {
  db.prepare("UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?")
    .run(now(), id);
}

// ---------------------------------------------------------------------------
// MCP counters persistants (résout race conditions et perte au crash)
// Suite cross-review Codex+Gemini PR #11.
// ---------------------------------------------------------------------------

const ONE_HOUR_MS = 3_600_000;

/**
 * Lit le compteur horaire pour un projet. Si la fenêtre a expiré
 * (> 1h depuis windowStart), réinitialise atomiquement.
 * Retourne le nombre d'appels dans la fenêtre courante.
 */
export function getMCPHourlyCount(projectId: string): number {
  const t = Date.now();
  const row = db.prepare(
    "SELECT window_start_ms, count FROM mcp_call_counters WHERE project_id = ?",
  ).get(projectId) as { window_start_ms: number; count: number } | undefined;

  if (!row || t - row.window_start_ms >= ONE_HOUR_MS) {
    return 0;
  }
  return row.count;
}

/**
 * Incrémente le compteur horaire de manière ATOMIQUE.
 * UPSERT : crée la row ou incrémente selon l'état de la fenêtre.
 * Cette transaction résout la race condition signalée par Gemini.
 */
export function incrementMCPHourlyCount(projectId: string): number {
  const t = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(
      "SELECT window_start_ms, count FROM mcp_call_counters WHERE project_id = ?",
    ).get(projectId) as { window_start_ms: number; count: number } | undefined;

    let newCount = 1;
    if (!row || t - row.window_start_ms >= ONE_HOUR_MS) {
      db.prepare(`
        INSERT INTO mcp_call_counters (project_id, window_start_ms, count)
        VALUES (?, ?, 1)
        ON CONFLICT(project_id) DO UPDATE SET window_start_ms = ?, count = 1
      `).run(projectId, t, t);
    } else {
      newCount = row.count + 1;
      db.prepare(
        "UPDATE mcp_call_counters SET count = ? WHERE project_id = ?",
      ).run(newCount, projectId);
    }
    db.exec("COMMIT");
    return newCount;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Lit le coût journalier accumulé pour un projet (USD). */
export function getMCPDailyCostUsd(projectId: string): number {
  const row = db.prepare(
    "SELECT usd FROM mcp_cost_counters WHERE project_id = ? AND day_key = ?",
  ).get(projectId, todayKey()) as { usd: number } | undefined;
  return row?.usd ?? 0;
}

/**
 * Ajoute du coût au compteur journalier. Atomique via transaction.
 */
export function addMCPDailyCostUsd(projectId: string, usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return getMCPDailyCostUsd(projectId);
  const day = todayKey();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      INSERT INTO mcp_cost_counters (project_id, day_key, usd)
      VALUES (?, ?, ?)
      ON CONFLICT(project_id, day_key) DO UPDATE SET usd = usd + ?
    `).run(projectId, day, usd, usd);
    const r = db.prepare(
      "SELECT usd FROM mcp_cost_counters WHERE project_id = ? AND day_key = ?",
    ).get(projectId, day) as { usd: number };
    db.exec("COMMIT");
    return r.usd;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Réservations atomiques MCP (fix Codex round 2 PR #25)
// ---------------------------------------------------------------------------
// Le pattern "check puis call puis record" laissait une fenêtre TOCTOU :
// 2 appels parallèles voyaient "budget OK", partaient, puis dépassaient.
// FIX : tryReserve*** fait SELECT+UPDATE en une seule transaction
// `BEGIN IMMEDIATE` — la 2e requête attend la 1ère, voit le compteur
// déjà incrémenté, et refuse si limit dépassée.
// En cas d'échec d'appel ultérieur, release***() rollback la réservation.

export interface MCPReservationResult {
  reserved: boolean;
  currentCount?: number;
  currentUsd?: number;
  reason?: string;
}

/**
 * RÉSERVE atomiquement un slot dans la fenêtre horaire (check+inc).
 * Si la fenêtre a expiré, la réinitialise ET réserve = 1.
 * Si le budget est plein, retourne reserved:false sans incrémenter.
 */
export function tryReserveMCPHourlySlot(
  projectId: string,
  maxPerHour: number,
): MCPReservationResult {
  const t = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(
      "SELECT window_start_ms, count FROM mcp_call_counters WHERE project_id = ?",
    ).get(projectId) as { window_start_ms: number; count: number } | undefined;

    // Fenêtre expirée ou inexistante → reset à 1
    if (!row || t - row.window_start_ms >= ONE_HOUR_MS) {
      db.prepare(`
        INSERT INTO mcp_call_counters (project_id, window_start_ms, count)
        VALUES (?, ?, 1)
        ON CONFLICT(project_id) DO UPDATE SET window_start_ms = ?, count = 1
      `).run(projectId, t, t);
      db.exec("COMMIT");
      return { reserved: true, currentCount: 1 };
    }
    // Fenêtre active : vérifie qu'on n'atteint pas la limite
    if (row.count >= maxPerHour) {
      db.exec("ROLLBACK");
      return {
        reserved: false,
        currentCount: row.count,
        reason: `budget horaire atteint (${row.count}/${maxPerHour})`,
      };
    }
    // OK, incrémente et réserve
    const newCount = row.count + 1;
    db.prepare(
      "UPDATE mcp_call_counters SET count = ? WHERE project_id = ?",
    ).run(newCount, projectId);
    db.exec("COMMIT");
    return { reserved: true, currentCount: newCount };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* déjà rollback */ }
    throw err;
  }
}

/**
 * Libère un slot précédemment réservé (rollback en cas d'échec d'appel).
 * Décrément atomique sans descendre sous 0.
 */
export function releaseMCPHourlySlot(projectId: string): void {
  db.prepare(`
    UPDATE mcp_call_counters
    SET count = MAX(0, count - 1)
    WHERE project_id = ?
  `).run(projectId);
}

/**
 * RÉSERVE atomiquement du budget USD pour la journée (check+add).
 * Si l'ajout dépasserait maxUsdPerDay, refuse sans ajouter.
 */
export function tryReserveMCPDailyCost(
  projectId: string,
  costUsd: number,
  maxUsdPerDay: number,
): MCPReservationResult {
  if (!Number.isFinite(costUsd) || costUsd < 0) {
    return { reserved: false, reason: "cost invalide" };
  }
  if (costUsd === 0) {
    return { reserved: true, currentUsd: 0 };
  }
  const day = todayKey();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(
      "SELECT usd FROM mcp_cost_counters WHERE project_id = ? AND day_key = ?",
    ).get(projectId, day) as { usd: number } | undefined;
    const currentUsd = row?.usd ?? 0;
    if (currentUsd + costUsd > maxUsdPerDay) {
      db.exec("ROLLBACK");
      return {
        reserved: false,
        currentUsd,
        reason:
          `budget journalier dépasserait : ${currentUsd.toFixed(4)} + ` +
          `${costUsd.toFixed(4)} > ${maxUsdPerDay.toFixed(2)} $`,
      };
    }
    db.prepare(`
      INSERT INTO mcp_cost_counters (project_id, day_key, usd)
      VALUES (?, ?, ?)
      ON CONFLICT(project_id, day_key) DO UPDATE SET usd = usd + ?
    `).run(projectId, day, costUsd, costUsd);
    db.exec("COMMIT");
    return { reserved: true, currentUsd: currentUsd + costUsd };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* déjà rollback */ }
    throw err;
  }
}

/** Libère un budget USD précédemment réservé (en cas d'échec d'appel). */
export function releaseMCPDailyCost(projectId: string, costUsd: number): void {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return;
  const day = todayKey();
  db.prepare(`
    UPDATE mcp_cost_counters
    SET usd = MAX(0, usd - ?)
    WHERE project_id = ? AND day_key = ?
  `).run(costUsd, projectId, day);
}

/**
 * Ajuste un coût réservé vs le coût réel mesuré post-appel.
 * Ex : on réserve worst-case $0.10, mesuré réel $0.03 → on libère $0.07.
 * Utilisé après server.call() pour préserver le budget restant.
 */
export function adjustMCPDailyCost(
  projectId: string,
  reservedUsd: number,
  actualUsd: number,
): void {
  if (!Number.isFinite(reservedUsd) || !Number.isFinite(actualUsd)) return;
  const delta = reservedUsd - actualUsd;
  if (delta > 0) {
    // Surévalué → libérer la différence
    releaseMCPDailyCost(projectId, delta);
  } else if (delta < 0) {
    // Sous-évalué (rare) → ajouter la différence
    addMCPDailyCostUsd(projectId, -delta);
  }
}

/** Pour tests : reset les compteurs MCP. */
export function _resetMCPCountersDb(): void {
  db.exec("DELETE FROM mcp_call_counters; DELETE FROM mcp_cost_counters;");
}

// ---------------------------------------------------------------------------
// PR4 — Project Memory V1 (memory_items)
// ---------------------------------------------------------------------------
export type MemoryKind =
  | "decision" | "fact" | "convention" | "command" | "gotcha"
  | "stack" | "preference" | "risk" | "todo" | "summary";
export type MemoryStatus = "draft" | "active" | "superseded" | "archived";
export type MemorySourceType =
  | "manual" | "message" | "conversation" | "work_order" | "patch" | "audit" | "system";

export interface MemoryItem {
  id: string;
  project_id: string;
  kind: MemoryKind;
  title: string;
  content: string;
  source_type: MemorySourceType;
  source_id: string | null;
  confidence: number;
  status: MemoryStatus;
  supersedes_id: string | null;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}

export interface CreateMemoryItemInput {
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  sourceType: MemorySourceType;
  sourceId?: string | null;
  confidence?: number;
  status?: MemoryStatus;          // default 'active' pour source=manual, 'draft' pour le reste
  supersedesId?: string | null;
}

export function createMemoryItemRow(input: CreateMemoryItemInput): MemoryItem {
  const ts = now();
  const row: MemoryItem = {
    id: randomUUID(),
    project_id: input.projectId,
    kind: input.kind,
    title: input.title,
    content: input.content,
    source_type: input.sourceType,
    source_id: input.sourceId ?? null,
    confidence: input.confidence ?? 1.0,
    status: input.status ?? (input.sourceType === "manual" ? "active" : "draft"),
    supersedes_id: input.supersedesId ?? null,
    created_at: ts,
    updated_at: ts,
    last_used_at: null,
  };
  db.prepare(
    `INSERT INTO memory_items
      (id, project_id, kind, title, content, source_type, source_id, confidence,
       status, supersedes_id, created_at, updated_at, last_used_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.project_id, row.kind, row.title, row.content, row.source_type,
    row.source_id, row.confidence, row.status, row.supersedes_id,
    row.created_at, row.updated_at, row.last_used_at,
  );
  return row;
}

export interface ListMemoryItemsFilter {
  projectId: string;
  kind?: MemoryKind;
  sourceType?: MemorySourceType;
  /** Si omis : status active seulement. "all" pour tout récupérer. */
  status?: MemoryStatus | "all";
  limit?: number;
}

export function listMemoryItemsRow(filter: ListMemoryItemsFilter): MemoryItem[] {
  const where: string[] = ["project_id = ?"];
  const args: unknown[] = [filter.projectId];
  if (filter.status === undefined) {
    where.push("status = 'active'");
  } else if (filter.status !== "all") {
    where.push("status = ?");
    args.push(filter.status);
  }
  if (filter.kind) {
    where.push("kind = ?");
    args.push(filter.kind);
  }
  if (filter.sourceType) {
    where.push("source_type = ?");
    args.push(filter.sourceType);
  }
  // NaN-safe (fix audit) : `NaN ?? 200` = NaN (NaN n'est ni null ni undefined) →
  // "LIMIT NaN" interpolé = SQL invalide / 500. On retombe sur le défaut si non-fini.
  const limit = Math.min(Math.max(Number.isFinite(filter.limit) ? (filter.limit as number) : 200, 1), 1000);
  const sql = `SELECT * FROM memory_items WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ${limit}`;
  return db.prepare(sql).all(...args as never[]) as unknown as MemoryItem[];
}

export function getMemoryItemRow(id: string): MemoryItem | null {
  return (db.prepare("SELECT * FROM memory_items WHERE id = ?").get(id) as unknown as MemoryItem) ?? null;
}

/** Marque archived. Idempotent : ne change pas si déjà archived. */
export function archiveMemoryItemRow(id: string): boolean {
  const r = db
    .prepare("UPDATE memory_items SET status = 'archived', updated_at = ? WHERE id = ? AND status != 'archived'")
    .run(now(), id);
  return (r.changes ?? 0) === 1;
}

/** Marque superseded. Lié à un new item (qui doit déjà exister). */
export function supersedeMemoryItemRow(oldId: string, newId: string): boolean {
  const r = db
    .prepare(
      "UPDATE memory_items SET status = 'superseded', updated_at = ?, supersedes_id = NULL WHERE id = ? AND status IN ('draft','active')",
    )
    .run(now(), oldId);
  if (r.changes !== 1) return false;
  // Le NEW item référence le OLD via supersedes_id (lien forward).
  db.prepare("UPDATE memory_items SET supersedes_id = ?, updated_at = ? WHERE id = ?")
    .run(oldId, now(), newId);
  return true;
}

/** Promote draft → active (validation humaine). */
export function activateMemoryItemRow(id: string): boolean {
  const r = db
    .prepare("UPDATE memory_items SET status = 'active', updated_at = ? WHERE id = ? AND status = 'draft'")
    .run(now(), id);
  return (r.changes ?? 0) === 1;
}

/** Touch last_used_at — appelé quand l'item est inclus dans un context pack. */
export function touchMemoryItemRow(id: string): void {
  db.prepare("UPDATE memory_items SET last_used_at = ? WHERE id = ?").run(now(), id);
}

/**
 * Recherche full-text via FTS5 si dispo, sinon fallback LIKE.
 * Filtre par project_id (jamais de leak inter-projets).
 */
export function searchMemoryItemsRow(input: {
  projectId: string;
  query: string;
  status?: MemoryStatus | "all";
  kind?: MemoryKind;
  sourceType?: MemorySourceType;
  limit?: number;
}): MemoryItem[] {
  const limit = Math.min(Math.max(Number.isFinite(input.limit) ? (input.limit as number) : 50, 1), 200);
  const statusClause =
    input.status === undefined ? "AND mi.status = 'active'" :
    input.status === "all" ? "" :
    "AND mi.status = ?";
  const statusArgs = input.status && input.status !== "all" ? [input.status] : [];
  const kindClause = input.kind ? "AND mi.kind = ?" : "";
  const kindArgs = input.kind ? [input.kind] : [];
  const sourceClause = input.sourceType ? "AND mi.source_type = ?" : "";
  const sourceArgs = input.sourceType ? [input.sourceType] : [];

  if (isMemoryFtsAvailable()) {
    // FTS5 match : escape les caractères réservés en wrappant en quotes.
    // Recherche par préfixe par défaut pour matcher comme attendu.
    const ftsQuery = sanitizeFtsQuery(input.query);
    const sql = `
      SELECT mi.* FROM memory_items mi
      JOIN memory_items_fts ON memory_items_fts.rowid = mi.rowid
      WHERE memory_items_fts MATCH ?
        AND mi.project_id = ?
        ${statusClause}
        ${kindClause}
        ${sourceClause}
      ORDER BY bm25(memory_items_fts) ASC
      LIMIT ${limit}
    `;
    return db.prepare(sql).all(
      ftsQuery,
      input.projectId,
      ...statusArgs as never[],
      ...kindArgs as never[],
      ...sourceArgs as never[],
    ) as unknown as MemoryItem[];
  }
  // Fallback LIKE — pas d'ordering pertinent, juste matchage.
  const like = `%${input.query.replace(/[%_]/g, (c) => `\\${c}`)}%`;
  const sql = `
    SELECT * FROM memory_items mi
    WHERE mi.project_id = ?
      AND (mi.title LIKE ? ESCAPE '\\' OR mi.content LIKE ? ESCAPE '\\')
      ${statusClause}
      ${kindClause}
      ${sourceClause}
    ORDER BY updated_at DESC
    LIMIT ${limit}
  `;
  return db.prepare(sql).all(
    input.projectId,
    like,
    like,
    ...statusArgs as never[],
    ...kindArgs as never[],
    ...sourceArgs as never[],
  ) as unknown as MemoryItem[];
}

/**
 * Échappe les caractères réservés FTS5 et enveloppe les tokens en quotes.
 * Préserve la sémantique préfixe en ajoutant * sur le dernier token.
 */
function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/["()]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 16);
  if (tokens.length === 0) return '""';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" ");
}

// ---------------------------------------------------------------------------
// PR-HEALTH-MONITOR — Helpers connector_health_log
// ---------------------------------------------------------------------------

export interface ConnectorHealthRow {
  id: number;
  connector_id: string;
  checked_at: string;
  status: "ok" | "degraded" | "down";
  latency_ms: number | null;
  error: string | null;
}

export function insertConnectorHealth(row: {
  connector_id: string;
  status: "ok" | "degraded" | "down";
  latency_ms: number | null;
  error: string | null;
}): void {
  db.prepare(
    `INSERT INTO connector_health_log (connector_id, checked_at, status, latency_ms, error)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    row.connector_id,
    new Date().toISOString(),
    row.status,
    row.latency_ms,
    row.error,
  );
}

/** Dernière entrée par connector. Utilisé par /api/health/connectors. */
export function latestConnectorHealth(): Map<string, ConnectorHealthRow> {
  const rows = db
    .prepare(
      `SELECT chl.* FROM connector_health_log chl
       INNER JOIN (
         SELECT connector_id, MAX(id) AS max_id
         FROM connector_health_log
         GROUP BY connector_id
       ) latest ON chl.id = latest.max_id`,
    )
    .all() as unknown as ConnectorHealthRow[];
  const map = new Map<string, ConnectorHealthRow>();
  for (const r of rows) map.set(r.connector_id, r);
  return map;
}

/** N dernières entrées pour un connector (timeline debug). */
export function recentConnectorHealth(
  connectorId: string,
  limit = 50,
): ConnectorHealthRow[] {
  return db
    .prepare(
      `SELECT * FROM connector_health_log
       WHERE connector_id = ?
       ORDER BY id DESC LIMIT ?`,
    )
    .all(connectorId, limit) as unknown as ConnectorHealthRow[];
}

/** Compte les N derniers statuts "down" consécutifs (pour détection escalade). */
export function consecutiveDownCount(connectorId: string): number {
  const rows = db
    .prepare(
      `SELECT status FROM connector_health_log
       WHERE connector_id = ?
       ORDER BY id DESC LIMIT 20`,
    )
    .all(connectorId) as { status: string }[];
  let n = 0;
  for (const r of rows) {
    if (r.status === "down") n++;
    else break;
  }
  return n;
}

/** Cleanup retention (7 jours par défaut). */
export function pruneConnectorHealth(retentionDays = 7): number {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
  const r = db
    .prepare(`DELETE FROM connector_health_log WHERE checked_at < ?`)
    .run(cutoff);
  return Number(r.changes);
}

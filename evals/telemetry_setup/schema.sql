CREATE TABLE telemetry_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    model TEXT,
    mode TEXT,
    project_id TEXT,
    tokens_in INTEGER,
    tokens_out INTEGER,
    latency_ms INTEGER,
    cost_usd REAL,
    eval_score REAL,
    request_hash TEXT,
    error TEXT
);

CREATE INDEX idx_telemetry_ts ON telemetry_events(ts);
CREATE INDEX idx_telemetry_model ON telemetry_events(model);
CREATE INDEX idx_telemetry_mode ON telemetry_events(mode);
CREATE INDEX idx_telemetry_project ON telemetry_events(project_id);

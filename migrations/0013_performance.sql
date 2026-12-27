-- Performance: scorecards, goals, rocks, meetings. Also created on first request by performance/core.mjs.
CREATE TABLE IF NOT EXISTS perf_state(k TEXT PRIMARY KEY,v TEXT,who TEXT NOT NULL,at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS perf_state_at ON perf_state(at);
CREATE TABLE IF NOT EXISTS perf_history(id TEXT PRIMARY KEY,k TEXT NOT NULL,old TEXT,v TEXT,who TEXT NOT NULL,at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS perf_history_k ON perf_history(k,at);
CREATE TABLE IF NOT EXISTS perf_docs(k TEXT PRIMARY KEY,v TEXT NOT NULL,who TEXT NOT NULL,at TEXT NOT NULL);

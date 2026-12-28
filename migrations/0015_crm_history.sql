-- CRM edit history for stores and contacts (panel review, Dec 27 2026). The app also creates this on first use.
CREATE TABLE IF NOT EXISTS crm_history(id TEXT PRIMARY KEY,kind TEXT NOT NULL,record_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,field TEXT NOT NULL,before TEXT,after TEXT);
CREATE INDEX IF NOT EXISTS crm_history_record ON crm_history(kind,record_id,at);

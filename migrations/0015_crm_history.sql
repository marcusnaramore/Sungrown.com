-- CRM edit history for stores and contacts, and the export log (panel review, Dec 27 2026). The app also creates these on first use.
CREATE TABLE IF NOT EXISTS crm_history(id TEXT PRIMARY KEY,kind TEXT NOT NULL,record_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,field TEXT NOT NULL,before TEXT,after TEXT);
CREATE INDEX IF NOT EXISTS crm_history_record ON crm_history(kind,record_id,at);
CREATE TABLE IF NOT EXISTS crm_exports(id TEXT PRIMARY KEY,at TEXT NOT NULL,email TEXT NOT NULL,who TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,rows INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS crm_exports_at ON crm_exports(at);

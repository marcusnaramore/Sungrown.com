-- Sungrown VMI workflow: orders, buyer-link hashes, events (comments and history), store accounts, PO files.
-- Also created on first request by vmi/core.mjs.
CREATE TABLE IF NOT EXISTS vmi_orders(id TEXT PRIMARY KEY,week TEXT NOT NULL,store TEXT NOT NULL,status TEXT NOT NULL,link_hash TEXT,data TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_orders_week ON vmi_orders(week);
CREATE UNIQUE INDEX IF NOT EXISTS vmi_orders_link ON vmi_orders(link_hash);
CREATE TABLE IF NOT EXISTS vmi_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,side TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_events_order ON vmi_events(order_id,at);
CREATE TABLE IF NOT EXISTS vmi_accounts(store TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vmi_files(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,name TEXT NOT NULL,data TEXT NOT NULL,at TEXT NOT NULL);

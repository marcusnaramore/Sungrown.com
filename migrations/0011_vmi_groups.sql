-- One buyer, several locations: a shared private link per group of VMI orders. The app also creates this if missing.
CREATE TABLE IF NOT EXISTS vmi_groups(id TEXT PRIMARY KEY,week TEXT NOT NULL,name TEXT NOT NULL,link_hash TEXT,ids TEXT NOT NULL,data TEXT,created TEXT NOT NULL,updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vmi_groups_link ON vmi_groups(link_hash);

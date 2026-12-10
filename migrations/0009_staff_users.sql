-- Users page: teams and level per person, plus an audit trail. The app also creates these if missing.
CREATE TABLE IF NOT EXISTS staff_users(email TEXT PRIMARY KEY, data TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS staff_user_events(id TEXT PRIMARY KEY, email TEXT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL, data TEXT);
CREATE INDEX IF NOT EXISTS staff_user_events_email ON staff_user_events(email, at);

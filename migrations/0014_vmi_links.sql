-- Extra buyer links from reminders: the proposal's link keeps working after a reminder. The app also creates this if missing.
CREATE TABLE IF NOT EXISTS vmi_links(hash TEXT PRIMARY KEY,kind TEXT NOT NULL,ref TEXT NOT NULL,created TEXT NOT NULL);

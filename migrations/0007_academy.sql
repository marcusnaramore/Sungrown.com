-- Sungrown Academy: private lesson content (uploaded by leadership) and rep progress.
CREATE TABLE IF NOT EXISTS academy_content(key TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS academy_progress(email TEXT NOT NULL,item TEXT NOT NULL,data TEXT NOT NULL,updated TEXT NOT NULL,PRIMARY KEY(email,item));

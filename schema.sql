CREATE TABLE IF NOT EXISTS workouts(id TEXT PRIMARY KEY, revision TEXT UNIQUE, started TEXT, sport TEXT, subtype TEXT, meters REAL, seconds REAL, hr REAL, best_km REAL, zones TEXT);
CREATE INDEX IF NOT EXISTS dates ON workouts(started);
CREATE INDEX IF NOT EXISTS sports ON workouts(sport,started);
CREATE TABLE IF NOT EXISTS pages(revision TEXT, kind TEXT, n INTEGER, body TEXT, PRIMARY KEY(revision,kind,n));
CREATE TABLE IF NOT EXISTS sources(source TEXT PRIMARY KEY, version TEXT, workout TEXT, failed INTEGER);
CREATE TABLE IF NOT EXISTS sync(singleton INTEGER PRIMARY KEY, attempted TEXT, completed TEXT, failed INTEGER);
CREATE TABLE IF NOT EXISTS drive_watch_channels(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, resource_id TEXT, expires_at INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS drive_watch_cursor(singleton INTEGER PRIMARY KEY CHECK(singleton=1), page_token TEXT NOT NULL);

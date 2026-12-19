CREATE TABLE IF NOT EXISTS been_to_countries (
  user_login TEXT NOT NULL,
  country_code TEXT NOT NULL,
  visited INTEGER NOT NULL DEFAULT 0 CHECK (visited IN (0,1)),
  lived INTEGER NOT NULL DEFAULT 0 CHECK (lived IN (0,1)),
  notes TEXT NOT NULL DEFAULT '',
  pros TEXT NOT NULL DEFAULT '[]',
  cons TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, country_code),
  CHECK (lived = 0 OR visited = 1)
);
CREATE TABLE IF NOT EXISTS been_to_cities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login TEXT NOT NULL,
  country_code TEXT NOT NULL,
  name TEXT NOT NULL,
  latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE (user_login, country_code, name, latitude, longitude),
  FOREIGN KEY (user_login, country_code) REFERENCES been_to_countries(user_login, country_code)
);
CREATE INDEX IF NOT EXISTS idx_been_to_cities_user ON been_to_cities(user_login, country_code);

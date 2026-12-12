CREATE TABLE proxy_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proxy_id INTEGER REFERENCES proxies(id) ON DELETE RESTRICT,
  domains TEXT NOT NULL CHECK (json_array_length(domains) > 0)
);

-- Per-site translation budget for the managed Gemini proxy (zero PII: site slug and unix timestamp only).
CREATE TABLE translate_budget (
  site_slug TEXT NOT NULL,
  started_at INTEGER NOT NULL
);
CREATE INDEX translate_budget_site_time ON translate_budget(site_slug, started_at);

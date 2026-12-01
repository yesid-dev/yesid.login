-- Covering indexes for People last-edit lookup, hourly IP retention, Owner notices, and Site retirement.
CREATE INDEX IF NOT EXISTS edit_log_site_editor_time ON edit_log(site_slug, editor_id, created_at);
CREATE INDEX IF NOT EXISTS rateLimit_lastRequest ON rateLimit(lastRequest);
CREATE INDEX IF NOT EXISTS invitation_notice_user ON invitation_notice(user_id);
CREATE INDEX IF NOT EXISTS session_site_slug ON session(site_slug);

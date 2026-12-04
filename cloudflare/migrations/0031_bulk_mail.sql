CREATE TABLE mail_campaigns(
  id TEXT PRIMARY KEY,
  actor INTEGER NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created REAL NOT NULL
);

CREATE TABLE mail_campaign_recipients(
  campaign_id TEXT NOT NULL REFERENCES mail_campaigns(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  email_verified_at REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','sending','accepted','failed','unknown','skipped')),
  claimed_at REAL,
  PRIMARY KEY(campaign_id,user_id)
);

CREATE INDEX mail_campaign_dispatch
ON mail_campaign_recipients(status,campaign_id,user_id);

-- Keep the queued destination until delivery finishes so address changes never
-- redirect a queued message, including when the address was not yet verified.
ALTER TABLE mail_campaign_recipients ADD COLUMN queued_email TEXT;

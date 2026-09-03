-- v46: reversible folders for invitation outreach.
--
-- An invitation can be marked declined or moved to the deleted folder without
-- destroying its code, redemption history, or prepared email. A separately
-- hidden email draft covers codes handed out in person: the code stays usable,
-- while the artist leaves the Outlook preparation queue.

ALTER TABLE invites ADD COLUMN declined_at INTEGER;
ALTER TABLE invites ADD COLUMN archived_at INTEGER;
ALTER TABLE invite_email_drafts ADD COLUMN hidden_at INTEGER;

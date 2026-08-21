-- Public-profile section visibility (likes / follows / purchases).
ALTER TABLE users ADD COLUMN pub_sections TEXT DEFAULT '{}';

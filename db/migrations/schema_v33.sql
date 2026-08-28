-- v33: count an invitation in the same SQLite statement that records its
-- unique redemption. The INSERT itself checks uses < max_uses; this trigger is
-- atomic with that insert, so two concurrent requests cannot both win the last
-- slot or increment one user's retry twice.
CREATE TRIGGER IF NOT EXISTS invite_redemption_count
AFTER INSERT ON invite_redemptions
BEGIN
  UPDATE invites SET uses = uses + 1
   WHERE code = NEW.code AND uses < max_uses;
END;


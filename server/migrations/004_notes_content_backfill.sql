
-- Backfill content for existing notes.
-- Previous migration incorrectly checked for non-NULL content.
UPDATE notes
SET content = body
WHERE content IS NULL;


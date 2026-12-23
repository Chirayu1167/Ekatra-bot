/** v16 (append-only): reusable photo/video attachments for broadcasts. */
export const BROADCAST_MEDIA_SQL = `
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS media_urls JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE broadcasts ADD COLUMN IF NOT EXISTS media_position TEXT NOT NULL DEFAULT 'after'
  CHECK (media_position IN ('before', 'after'));
`;

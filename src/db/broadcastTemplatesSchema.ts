/** v17 (append-only): persist the selected WhatsApp template and its variable values per broadcast. */
export const BROADCAST_TEMPLATES_SQL = `
ALTER TABLE broadcasts ADD COLUMN template_sid TEXT;
ALTER TABLE broadcasts ADD COLUMN template_variables JSONB;
`;

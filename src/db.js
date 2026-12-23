const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('supabase')
    ? { rejectUnauthorized: false }
    : undefined,
});

async function initDb() {
  if (!process.env.DATABASE_URL) {
    console.warn('DATABASE_URL is not set. Skipping Postgres initialization.');
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS conversations (
      conversation_id TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL,
      lead_data JSONB NOT NULL DEFAULT '{}'::jsonb,
      messages JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'active',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS faq_rules (
      id SERIAL PRIMARY KEY,
      source TEXT NOT NULL,
      question_or_trigger TEXT NOT NULL,
      rule_or_answer TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider TEXT PRIMARY KEY,
      access_token TEXT NOT NULL,
      refresh_token TEXT,
      expires_at BIGINT,
      raw_json JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS escalations (
      id SERIAL PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      contact_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      question TEXT NOT NULL,
      lead_summary TEXT,
      owner_answer TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      answered_at TIMESTAMPTZ
    );
  `);
}

async function getConversation(conversationId) {
  const { rows } = await pool.query(
    'SELECT * FROM conversations WHERE conversation_id = $1',
    [conversationId]
  );
  if (!rows[0]) return null;
  return rows[0];
}

async function upsertConversation({ conversationId, contactId, leadData, messages, status = 'active' }) {
  const cappedMessages = Array.isArray(messages) ? messages.slice(-20) : [];
  await pool.query(
    `
    INSERT INTO conversations (conversation_id, contact_id, lead_data, messages, status, updated_at)
    VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, NOW())
    ON CONFLICT (conversation_id) DO UPDATE SET
      contact_id = EXCLUDED.contact_id,
      lead_data = EXCLUDED.lead_data,
      messages = EXCLUDED.messages,
      status = EXCLUDED.status,
      updated_at = NOW()
    `,
    [
      conversationId,
      contactId,
      JSON.stringify(leadData || {}),
      JSON.stringify(cappedMessages),
      status,
    ]
  );
}

async function getActiveRules() {
  const { rows } = await pool.query(
    'SELECT id, source, question_or_trigger, rule_or_answer FROM faq_rules WHERE active = TRUE ORDER BY id ASC'
  );
  return rows;
}

async function addRule({ source, questionOrTrigger, ruleOrAnswer }) {
  const { rows } = await pool.query(
    'INSERT INTO faq_rules (source, question_or_trigger, rule_or_answer) VALUES ($1, $2, $3) RETURNING id',
    [source, questionOrTrigger, ruleOrAnswer]
  );
  return rows[0].id;
}

async function saveOAuthToken(provider, tokenPayload) {
  const expiresAt = tokenPayload.expires_in
    ? Date.now() + Number(tokenPayload.expires_in) * 1000
    : null;
  await pool.query(
    `
    INSERT INTO oauth_tokens (provider, access_token, refresh_token, expires_at, raw_json, updated_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
    ON CONFLICT (provider) DO UPDATE SET
      access_token = EXCLUDED.access_token,
      refresh_token = COALESCE(EXCLUDED.refresh_token, oauth_tokens.refresh_token),
      expires_at = EXCLUDED.expires_at,
      raw_json = EXCLUDED.raw_json,
      updated_at = NOW()
    `,
    [
      provider,
      tokenPayload.access_token,
      tokenPayload.refresh_token || null,
      expiresAt,
      JSON.stringify(tokenPayload),
    ]
  );
}

async function getOAuthToken(provider) {
  const { rows } = await pool.query(
    'SELECT * FROM oauth_tokens WHERE provider = $1',
    [provider]
  );
  return rows[0] || null;
}

async function deleteRule(id) {
  await pool.query('DELETE FROM faq_rules WHERE id = $1', [id]);
}

async function createEscalation({ conversationId, contactId, reason, question, leadSummary }) {
  const { rows } = await pool.query(
    `INSERT INTO escalations (conversation_id, contact_id, reason, question, lead_summary)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [conversationId, contactId, reason, question, leadSummary || '']
  );
  return rows[0];
}

async function getPendingEscalations() {
  const { rows } = await pool.query(
    `SELECT * FROM escalations WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50`
  );
  return rows;
}

async function answerEscalation(id, ownerAnswer) {
  const { rows } = await pool.query(
    `UPDATE escalations
     SET owner_answer = $2, status = 'answered', answered_at = NOW()
     WHERE id = $1 RETURNING *`,
    [id, ownerAnswer]
  );
  return rows[0] || null;
}

async function deleteConversationByContact(contactId) {
  await pool.query('DELETE FROM conversations WHERE contact_id = $1', [contactId]);
}

module.exports = {
  pool,
  initDb,
  getConversation,
  upsertConversation,
  deleteConversationByContact,
  getActiveRules,
  addRule,
  deleteRule,
  createEscalation,
  getPendingEscalations,
  answerEscalation,
  saveOAuthToken,
  getOAuthToken,
};

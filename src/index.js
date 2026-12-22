require('dotenv').config();
const express = require('express');
const markateOAuthRoutes = require('./routes/markateOAuth');
const ghlWebhookRoutes = require('./routes/ghlWebhook');
const { initDb, getConversation, upsertConversation } = require('./db');
const { runJessicaTurn } = require('./services/grok');

const app = express();
app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'raz-n-shine-grokbot' });
});

app.use('/markate/oauth', markateOAuthRoutes);
app.use('/webhook/ghl', ghlWebhookRoutes);

// Local / staging test endpoint for Milestone 1
app.post('/test/chat', async (req, res) => {
  const { conversationId = 'test-conv-1', contactId = 'test-contact-1', message } = req.body;
  if (!message) return res.status(400).json({ error: 'message is required' });

  try {
    let conv = (await getConversation(conversationId)) || {
      conversation_id: conversationId,
      contact_id: contactId,
      lead_data: {},
      messages: [],
      status: 'active',
    };

    const updatedMessages = [...conv.messages, { role: 'user', content: message }];
    let leadData = { ...conv.lead_data };

    const result = await runJessicaTurn({
      messages: updatedMessages,
      leadData,
      toolHandlers: {
        update_lead_state: async (args) => {
          leadData = { ...leadData, ...args };
          return { saved: true, leadData };
        },
        get_smart_slots: async ({ address, zip }) => ({
          note: 'Mock slots until Milestone 3 Markate live integration',
          slots: ['Thursday, Dec 24th from 3:30-4:30 PM', 'Friday, Dec 25th from 4:30-5:30 PM'],
          area_matched: zip || address,
        }),
        book_markate_estimate: async (args) => ({
          booked: true,
          note: 'Mock booking until Milestone 3 Markate live integration',
          details: args,
        }),
        escalate_to_brandon: async (args) => ({
          escalated: true,
          details: args,
        }),
      },
    });

    updatedMessages.push({ role: 'assistant', content: result.reply });
    await upsertConversation({
      conversationId,
      contactId,
      leadData,
      messages: updatedMessages,
      status: result.escalated ? 'needs-human' : 'active',
    });

    return res.json({
      reply: result.reply,
      escalated: result.escalated,
      leadData,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Raz N' Shine Grok Bot running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });

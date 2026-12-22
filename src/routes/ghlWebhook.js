const express = require('express');
const { getConversation, upsertConversation } = require('../db');
const { runJessicaTurn } = require('../services/grok');
const { getContact, sendMessage, addTag, setContactDnd } = require('../services/ghl');

const router = express.Router();

// In-memory debounce buffer per conversationId
const pendingBuffers = new Map();

const STOP_REGEX = /^(stop|unsubscribe|cancel|quit|end|wrong number|moved away)\b/i;

function getHumanDelayMs() {
  if (process.env.RESPONSE_DELAY_MS !== undefined && process.env.RESPONSE_DELAY_MS !== '') {
    return Number(process.env.RESPONSE_DELAY_MS);
  }
  return 20000 + Math.floor(Math.random() * 20000); // 20-40 seconds
}

function normalizeChannel(rawType) {
  if (!rawType) return 'SMS';
  const t = String(rawType).toLowerCase();
  if (t.includes('whatsapp')) return 'WhatsApp';
  if (t.includes('fb') || t.includes('facebook')) return 'FB';
  if (t.includes('ig') || t.includes('instagram')) return 'IG';
  if (t.includes('chat') || t.includes('web')) return 'Live_Chat';
  return 'SMS';
}

function extractInboundPayload(body = {}) {
  const contactId = body.contactId || body.contact_id || (body.contact && body.contact.id);
  const conversationId = body.conversationId || body.conversation_id || contactId;
  const rawMessage =
    (typeof body.message === 'string' ? body.message : body.message && body.message.body) ||
    body.body ||
    '';
  const channel = normalizeChannel(body.messageType || body.channel || body.type);

  return {
    contactId: contactId ? String(contactId).trim() : null,
    conversationId: conversationId ? String(conversationId).trim() : null,
    messageText: String(rawMessage).trim(),
    channel,
  };
}

async function processBufferedMessages(conversationId) {
  const entry = pendingBuffers.get(conversationId);
  if (!entry) return;
  pendingBuffers.delete(conversationId);

  const { contactId, channel, texts } = entry;
  const combinedText = texts.join('\n').trim();
  if (!combinedText) return;

  try {
    const contact = await getContact(contactId);
    const contactName = `${contact.firstName || ''} ${contact.lastName || ''}`.trim().toLowerCase();
    const tags = Array.isArray(contact.tags) ? contact.tags.map((t) => String(t).toLowerCase()) : [];

    // Guardrails: ignore DnD, needs-human, and AnswerFirst noise
    if (contact.dnd) return;
    if (tags.includes('needs-human')) return;
    if (contactName.includes('answerfirst')) return;

    let conv = (await getConversation(conversationId)) || {
      conversation_id: conversationId,
      contact_id: contactId,
      lead_data: {},
      messages: [],
      status: 'active',
    };

    if (conv.status === 'needs-human' || conv.status === 'dnd') return;

    // Handle STOP / unsubscribe / wrong number
    if (STOP_REGEX.test(combinedText)) {
      const optOutReply = "Got it, we've removed you from our list and won't text again. Have a great day!";
      await sendMessage({ contactId, type: channel, message: optOutReply });
      await setContactDnd(contactId, true);
      const updatedMessages = [
        ...conv.messages,
        { role: 'user', content: combinedText },
        { role: 'assistant', content: optOutReply },
      ];
      await upsertConversation({
        conversationId,
        contactId,
        leadData: conv.lead_data,
        messages: updatedMessages,
        status: 'dnd',
      });
      return;
    }

    const updatedMessages = [...conv.messages, { role: 'user', content: combinedText }];
    let leadData = {
      first_name: contact.firstName || undefined,
      last_name: contact.lastName || undefined,
      phone: contact.phone || undefined,
      email: contact.email || undefined,
      ...conv.lead_data,
    };
    let bookedEstimate = false;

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
        book_markate_estimate: async (args) => {
          bookedEstimate = true;
          return {
            booked: true,
            note: 'Mock booking until Milestone 3 Markate live integration',
            details: args,
          };
        },
        escalate_to_brandon: async (args) => ({
          escalated: true,
          details: args,
        }),
      },
    });

    if (result.reply) {
      await sendMessage({ contactId, type: channel, message: result.reply });
      updatedMessages.push({ role: 'assistant', content: result.reply });
    }

    if (result.escalated) {
      await addTag(contactId, 'needs-human');
    } else if (bookedEstimate) {
      await addTag(contactId, 'estimate - scheduled');
    }

    await upsertConversation({
      conversationId,
      contactId,
      leadData,
      messages: updatedMessages,
      status: result.escalated ? 'needs-human' : 'active',
    });
  } catch (err) {
    console.error(`Error processing GHL message for ${conversationId}:`, err.message);
  }
}

router.post('/', (req, res) => {
  const { contactId, conversationId, messageText, channel } = extractInboundPayload(req.body);

  if (!contactId || !messageText) {
    return res.status(200).json({ ignored: true, reason: 'Missing contactId or messageText' });
  }

  // Return 200 OK immediately so GHL never retries
  res.status(200).json({ queued: true, conversationId });

  const existing = pendingBuffers.get(conversationId);
  if (existing) {
    clearTimeout(existing.timer);
    existing.texts.push(messageText);
  }

  const texts = existing ? existing.texts : [messageText];
  const delayMs = getHumanDelayMs();
  const timer = setTimeout(() => processBufferedMessages(conversationId), delayMs);

  pendingBuffers.set(conversationId, {
    contactId,
    channel,
    texts,
    timer,
  });
});

module.exports = router;

const express = require('express');
const {
  getConversation,
  upsertConversation,
  deleteConversationByContact,
  createEscalation,
  getPendingEscalations,
  answerEscalation,
  addRule,
} = require('../db');
const { runJessicaTurn, parseAnswerFirstSummary } = require('../services/grok');
const { getContact, sendMessage, addTag, removeTags, setContactDnd, notifyOwnerPhone, findOrCreateLeadContact } = require('../services/ghl');
const { getSmartSlots, bookEstimate, lookupBooking } = require('../services/markate');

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
  const rawAttachments = body.attachments || (body.message && body.message.attachments) || [];
  const attachments = Array.isArray(rawAttachments)
    ? rawAttachments.filter(Boolean)
    : String(rawAttachments || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  const channel = normalizeChannel(body.messageType || body.channel || body.type);

  return {
    contactId: contactId ? String(contactId).trim() : null,
    conversationId: conversationId ? String(conversationId).trim() : null,
    messageText: String(rawMessage).trim(),
    attachments,
    channel,
  };
}

function samePhone(a, b) {
  const da = String(a || '').replace(/\D/g, '').slice(-10);
  const dbDigits = String(b || '').replace(/\D/g, '').slice(-10);
  return da.length === 10 && da === dbDigits;
}

async function handleAnswerFirstSummary(combinedText) {
  const parsed = await parseAnswerFirstSummary(combinedText);
  console.log('[AnswerFirst] Parsed:', JSON.stringify({ category: parsed.category, name: `${parsed.first_name || ''} ${parsed.last_name || ''}`.trim(), phone: parsed.phone }));
  if (parsed.category === 'vendor_or_spam') {
    console.log('[AnswerFirst] Ignored vendor_or_spam');
    return;
  }

  if (parsed.category === 'existing_or_reschedule' || !parsed.phone) {
    console.log('[AnswerFirst] Forwarding existing_or_reschedule to owner');
    await notifyOwnerPhone({
      ownerPhone: process.env.OWNER_PHONE,
      message: `[AnswerFirst Alert] ${parsed.first_name || ''} ${parsed.last_name || ''} (${parsed.phone || 'no phone'}): ${parsed.request_summary || combinedText}`.trim(),
    }).catch((e) => console.error('AnswerFirst owner notify error:', e.message));
    return;
  }

  // new_lead: find or create customer contact in GHL and have Jessica text them
  const leadContact = await findOrCreateLeadContact({
    firstName: parsed.first_name,
    lastName: parsed.last_name,
    phone: parsed.phone,
    email: parsed.email,
  });
  if (!leadContact || !leadContact.id) return;

  const leadTags = Array.isArray(leadContact.tags) ? leadContact.tags.map((t) => String(t).toLowerCase()) : [];
  if (leadContact.dnd || leadTags.some((t) => t === 'needs-human' || t.includes('facebook'))) return;

  const leadConvId = leadContact.id;
  const existingConv = await getConversation(leadConvId);
  if (existingConv && (existingConv.status === 'needs-human' || existingConv.status === 'dnd')) return;

  let leadData = {
    first_name: parsed.first_name || leadContact.firstName || undefined,
    last_name: parsed.last_name || leadContact.lastName || undefined,
    phone: leadContact.phone || parsed.phone || undefined,
    email: parsed.email || leadContact.email || undefined,
    ...(existingConv ? existingConv.lead_data : {}),
  };

  const syntheticPrompt = `[Customer called AnswerFirst answering service. Caller: ${parsed.first_name || ''} ${parsed.last_name || ''}. Summary: ${parsed.request_summary}]`;
  const updatedMessages = [
    ...(existingConv ? existingConv.messages : []),
    { role: 'user', content: syntheticPrompt },
  ];

  const result = await runJessicaTurn({
    messages: updatedMessages,
    leadData,
    toolHandlers: {
      update_lead_state: async (args) => {
        leadData = { ...leadData, ...args };
        return { saved: true, leadData };
      },
      get_smart_slots: async ({ city, address, zip, preferred_day }) =>
        getSmartSlots({ city, address, zip, preferred_day }),
      book_markate_estimate: async (args) => bookEstimate(args),
      escalate_to_brandon: async ({ reason, question, lead_summary }) => {
        const esc = await createEscalation({
          conversationId: leadConvId,
          contactId: leadContact.id,
          reason: reason || 'AnswerFirst escalation',
          question: question || parsed.request_summary,
          leadSummary: lead_summary || JSON.stringify(leadData),
        });
        await notifyOwnerPhone({
          ownerPhone: process.env.OWNER_PHONE,
          message: `[Raz N' Shine Bot] Escalation #${esc.id}\nQuestion: ${esc.question}\nReason: ${esc.reason}`,
        }).catch(() => {});
        return { escalated: true, escalation_id: esc.id };
      },
    },
  });

  if (result.reply) {
    await sendMessage({ contactId: leadContact.id, type: 'SMS', message: result.reply });
    updatedMessages.push({ role: 'assistant', content: result.reply });
    console.log(`[AnswerFirst] Sent Jessica SMS to leadContact=${leadContact.id} escalated=${result.escalated}`);
  }
  if (result.escalated) {
    await addTag(leadContact.id, 'needs-human');
  }
  await upsertConversation({
    conversationId: leadConvId,
    contactId: leadContact.id,
    leadData,
    messages: updatedMessages,
    status: result.escalated ? 'needs-human' : 'active',
  });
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

    // If Brandon (owner) is replying to an escalation via SMS
    if (process.env.OWNER_PHONE && samePhone(contact.phone, process.env.OWNER_PHONE)) {
      const pending = await getPendingEscalations();
      if (pending.length > 0) {
        const latest = pending[0];
        await answerEscalation(latest.id, combinedText);
        await addRule({
          source: 'owner-sms',
          questionOrTrigger: latest.question,
          ruleOrAnswer: combinedText,
        });
        await sendMessage({
          contactId,
          type: 'SMS',
          message: `Saved to Jessica's memory for "${latest.question}". She'll handle it automatically next time!`,
        });
      }
      return;
    }

    const contactName = `${contact.firstName || ''} ${contact.lastName || ''}`.trim().toLowerCase();
    const tags = Array.isArray(contact.tags) ? contact.tags.map((t) => String(t).toLowerCase()) : [];

    // Allow test contacts (tagged ai-test) to reset their conversation anytime with #reset
    if (tags.includes('ai-test') && /^#reset$/i.test(combinedText)) {
      console.log(`[GHL] #reset triggered for contact=${contactId}`);
      await deleteConversationByContact(contactId);
      await removeTags(contactId, ['needs-human', 'estimate - scheduled']).catch(() => {});
      await sendMessage({
        contactId,
        type: channel,
        message: 'Test conversation reset! Send a new message to start fresh.',
      });
      return;
    }

    // Handle AnswerFirst SMS summaries (route new leads to Jessica, reschedules to Brandon, ignore vendors)
    if (contactName.includes('answerfirst') || samePhone(contact.phone, '8558137005')) {
      await handleAnswerFirstSummary(combinedText);
      return;
    }

    // Guardrails: ignore DnD and needs-human
    if (contact.dnd) {
      console.log(`[GHL] Skipped contact=${contactId} (dnd=true)`);
      return;
    }
    if (tags.some((t) => t === 'needs-human' || t.includes('facebook'))) {
      console.log(`[GHL] Skipped contact=${contactId} (tag=needs-human/facebook)`);
      return;
    }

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
        get_smart_slots: async (args) => getSmartSlots(args),
        lookup_customer_booking: async (args) => lookupBooking({ phone: contact.phone, ...args }),
        book_markate_estimate: async (args) => {
          bookedEstimate = true;
          return bookEstimate(args);
        },
        escalate_to_brandon: async ({ reason, question, lead_summary }) => {
          const esc = await createEscalation({
            conversationId,
            contactId,
            reason: reason || 'Needs owner review',
            question: question || combinedText,
            leadSummary: lead_summary || JSON.stringify(leadData),
          });
          const alertText = `[Raz N' Shine Bot] Escalation #${esc.id}\nQuestion: ${esc.question}\nReason: ${esc.reason}\nReply here with the answer to save it for future leads.`;
          const notifyRes = await notifyOwnerPhone({
            ownerPhone: process.env.OWNER_PHONE,
            message: alertText,
          }).catch((e) => ({ sent: false, error: e.message }));
          return { escalated: true, escalation_id: esc.id, owner_notified: notifyRes };
        },
      },
    });

    if (result.reply) {
      await sendMessage({ contactId, type: channel, message: result.reply });
      updatedMessages.push({ role: 'assistant', content: result.reply });
      console.log(`[GHL] Reply sent to contact=${contactId} escalated=${result.escalated} booked=${bookedEstimate}`);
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
  const { contactId, conversationId, messageText, attachments, channel } = extractInboundPayload(req.body);

  const effectiveText = messageText ||
    (attachments.length > 0 ? `[Customer sent ${attachments.length} photo attachment(s): ${attachments.join(', ')}]` : '');

  if (!contactId || !effectiveText) {
    return res.status(200).json({ ignored: true, reason: 'Missing contactId or messageText' });
  }

  // Return 200 OK immediately so GHL never retries
  console.log(`[GHL] Queued inbound contact=${contactId} conv=${conversationId} channel=${channel} text=${JSON.stringify(effectiveText.slice(0, 80))}`);
  res.status(200).json({ queued: true, conversationId });

  const existing = pendingBuffers.get(conversationId);
  if (existing) {
    clearTimeout(existing.timer);
    existing.texts.push(effectiveText);
  }

  const texts = existing ? existing.texts : [effectiveText];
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

const OpenAI = require('openai');
const { buildSystemPrompt } = require('../prompts/jessica');
const { getActiveRules } = require('../db');

const xai = new OpenAI({
  apiKey: process.env.XAI_API_KEY,
  baseURL: 'https://api.x.ai/v1',
});

const MODEL = process.env.XAI_MODEL || 'grok-4.20-0309-non-reasoning';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'update_lead_state',
      description: 'Save or update extracted lead details (name, phone, email, address, zip, service, details).',
      parameters: {
        type: 'object',
        properties: {
          first_name: { type: 'string' },
          last_name: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          city: { type: 'string' },
          address: { type: 'string' },
          zip: { type: 'string' },
          service: { type: 'string' },
          details: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_smart_slots',
      description: 'Read Markate calendar and return exact verified open 1-hour arrival windows with day and date matching the customer city/ZIP. ONLY pass city/zip if the customer explicitly stated them (never guess from a street name). ALWAYS offer slots[0] (the first/soonest slot) unless the customer asked for a different day. NEVER mention any day or time in your reply unless this tool returned open slots.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'City name, e.g. Missouri City, Sienna, Sugar Land, Fresno, Richmond, Rosenberg, Pearland, Houston, Bellaire, West U' },
          address: { type: 'string' },
          zip: { type: 'string' },
          preferred_day: { type: 'string', description: 'Day name if the customer asked for a specific day of the week (e.g. "Saturday", "Sunday", "Monday"). ALWAYS pass this when the customer mentions a preferred day.' },
          after_date: { type: 'string', description: 'Optional YYYY-MM-DD earliest date if customer is out of town until a specific date' },
          allow_weekday_for_houston: { type: 'boolean', description: 'Set true only if a Houston/Bellaire customer explicitly says Saturdays do not work' },
          weekend_only: { type: 'boolean', description: 'Set true if customer can only do weekends' },
          home_at_4pm: { type: 'boolean', description: 'Set true ONLY if a weekday 3:30pm-4:30pm slot was offered and the customer says they are not home until 4:00/4pm (shifts window to between 4pm and 5pm).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_customer_booking',
      description: 'Look up an existing Markate estimate/appointment by phone, name, or address when a customer asks to reschedule or check their booking.',
      parameters: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
          name: { type: 'string' },
          address: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_markate_estimate',
      description: 'Book the confirmed estimate appointment in Markate CRM. MUST be called before telling the customer they are booked or on the calendar.',
      parameters: {
        type: 'object',
        properties: {
          first_name: { type: 'string' },
          last_name: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          address: { type: 'string' },
          zip: { type: 'string' },
          service: { type: 'string' },
          selected_slot: { type: 'string', description: 'Exact day, date, and arrival window chosen by customer' },
        },
        required: ['first_name', 'address', 'service', 'selected_slot'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'escalate_to_brandon',
      description: 'Pause the bot and notify Brandon on his personal phone for unusual questions or hard escalation triggers.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
          question: { type: 'string' },
          lead_summary: { type: 'string' },
        },
        required: ['reason', 'question'],
      },
    },
  },
];

async function runJessicaTurn({ messages, leadData, toolHandlers }) {
  const learnedRules = await getActiveRules();
  const systemPrompt = buildSystemPrompt({ leadData, learnedRules });

  const conversation = [
    { role: 'system', content: systemPrompt },
    ...messages,
  ];

  let escalated = false;
  let lastSlotResult = null;
  const knownLocationText = [
    ...messages.filter((m) => m.role === 'user').map((m) => String(m.content || '')),
    leadData?.address || '',
    leadData?.city || '',
    leadData?.zip || '',
  ].join(' ').toLowerCase();
  const hasKnownCityOrZip = /\b(77\d{3}|missouri city|mo city|sugar land|sugarland|pearland|sienna|fresno|arcola|rosharon|richmond|rosenberg|fulshear|stafford|meadows place|bellaire|west u|west university|meyerland|galleria|memorial|katy|houston|spring|cypress)\b/i.test(knownLocationText);

  for (let step = 0; step < 5; step++) {
    const response = await xai.chat.completions.create({
      model: MODEL,
      messages: conversation,
      tools: TOOLS,
      tool_choice: 'auto',
      temperature: 0.4,
    });

    const msg = response.choices[0].message;
    conversation.push(msg);

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      let replyText = msg.content || '';
      const mentionsDayOrTime = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{1,2}(:\d{2})?\s*(am|pm))\b/i.test(replyText);
      if ((!hasKnownCityOrZip || lastSlotResult?.unknown_area) && mentionsDayOrTime && (!lastSlotResult || lastSlotResult.unknown_area || lastSlotResult.slots?.length === 0)) {
        conversation.push({
          role: 'system',
          content: 'BLOCKED: You do NOT have a verified city or ZIP yet. Rewrite your reply with ZERO days, dates, or times. Only answer their question and ask for their full street address with city or ZIP.',
        });
        const retry = await xai.chat.completions.create({
          model: MODEL,
          messages: conversation,
          temperature: 0.1,
        });
        replyText = retry.choices?.[0]?.message?.content || replyText;
      } else if (lastSlotResult?.slots?.length > 0 && mentionsDayOrTime) {
        const offeredDays = lastSlotResult.slots.map((s) => s.split(',')[0].toLowerCase());
        const mentionedDay = replyText.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[1]?.toLowerCase();
        if (mentionedDay && !offeredDays.includes(mentionedDay)) {
          conversation.push({
            role: 'system',
            content: `BLOCKED: ${mentionedDay} was NOT returned by get_smart_slots! Rewrite your reply offering ONLY ${lastSlotResult.slots[0]} (and explain Pearland is weekday-only if they asked for weekends).`,
          });
          const retry = await xai.chat.completions.create({
            model: MODEL,
            messages: conversation,
            temperature: 0.1,
          });
          replyText = retry.choices?.[0]?.message?.content || replyText;
        }
      }
      return {
        reply: replyText,
        escalated,
      };
    }

    for (const tc of msg.tool_calls) {
      const fnName = tc.function.name;
      const args = JSON.parse(tc.function.arguments || '{}');
      if (fnName === 'escalate_to_brandon') escalated = true;

      if (fnName === 'get_smart_slots') {
        const knownText = [
          ...messages.filter((m) => m.role === 'user').map((m) => String(m.content || '')),
          leadData?.address || '',
          leadData?.city || '',
          leadData?.zip || '',
        ].join(' ').toLowerCase();
        if (args.city) {
          const c = String(args.city).trim().toLowerCase();
          if (!knownText.includes(c) && !(c === 'missouri city' && knownText.includes('mo city'))) {
            args.city = '';
          }
        }
        if (args.zip && !knownText.includes(String(args.zip).trim().toLowerCase())) {
          args.zip = '';
        }
        if (args.address) {
          args.address = String(args.address)
            .replace(/\b\d{5}\b/g, (z) => (knownText.includes(z) ? z : ''))
            .replace(/\b(missouri city|sugar land|pearland|sienna|fresno|arcola|rosharon|richmond|rosenberg|fulshear|stafford|meadows place|bellaire|west u|west university|meyerland|galleria|memorial|katy|houston|spring|cypress)\b/gi, (c) => (knownText.includes(c.toLowerCase()) ? c : ''))
            .replace(/\s+,/g, ',')
            .trim();
        }
      }

      const handler = toolHandlers[fnName];
      const result = handler
        ? await handler(args)
        : { error: `No handler registered for ${fnName}` };
      if (fnName === 'get_smart_slots') lastSlotResult = result;

      conversation.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(result),
      });
    }
  }

  return {
    reply: 'Let me check with Brandon and get right back to you.',
    escalated: true,
  };
}

async function extractRuleFromFeedback({ instruction, imageBase64, mimeType = 'image/png' }) {
  const userContent = [
    {
      type: 'text',
      text: `You are configuring Jessica, the SMS scheduling assistant for Raz N' Shine.
The owner gave this feedback: "${instruction}"
${imageBase64 ? 'A screenshot of the conversation or issue is attached.' : ''}
Convert this into a concise, clear permanent rule in JSON format:
{"trigger": "short situation or topic", "rule": "exact instruction on what to do / not do"}
Return ONLY valid JSON.`,
    },
  ];

  if (imageBase64) {
    userContent.push({
      type: 'image_url',
      image_url: { url: `data:${mimeType};base64,${imageBase64}` },
    });
  }

  const response = await xai.chat.completions.create({
    model: MODEL,
    messages: [{ role: 'user', content: userContent }],
    temperature: 0.2,
  });

  const raw = response.choices[0].message.content || '{}';
  const cleaned = raw.replace(/```json|```/g, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    return {
      trigger: parsed.trigger || 'Owner feedback',
      rule: parsed.rule || instruction,
    };
  } catch {
    return {
      trigger: 'Owner feedback',
      rule: instruction,
    };
  }
}

async function parseAnswerFirstSummary(text) {
  const response = await xai.chat.completions.create({
    model: MODEL,
    messages: [
      {
        role: 'user',
        content: `Parse this AnswerFirst answering service SMS summary into JSON.
Classify category as one of:
- "new_lead": calling for a new estimate, service inquiry, or quote
- "existing_or_reschedule": canceling/rescheduling an existing scheduled service, complaint, or billing/callback for Brandon about an existing issue
- "vendor_or_spam": salesperson, vendor pitch, marketing/software call, or spam

Return ONLY valid JSON with keys:
{"category":"new_lead|existing_or_reschedule|vendor_or_spam","first_name":"","last_name":"","phone":"","email":"","request_summary":""}

SMS text:
"""${text}"""`,
      },
    ],
    temperature: 0.1,
  });

  const raw = response.choices[0].message.content || '{}';
  const cleaned = raw.replace(/```json|```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return { category: 'existing_or_reschedule', first_name: '', last_name: '', phone: '', email: '', request_summary: text };
  }
}

module.exports = { runJessicaTurn, extractRuleFromFeedback, parseAnswerFirstSummary, xai, MODEL };

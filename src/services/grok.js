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
      description: 'Read Markate calendar and return two open 1-hour arrival windows grouped near the lead address/ZIP.',
      parameters: {
        type: 'object',
        properties: {
          address: { type: 'string' },
          zip: { type: 'string' },
          preferred_day: { type: 'string', description: 'Optional day or time preference from customer' },
        },
        required: ['address', 'zip'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_markate_estimate',
      description: 'Book the confirmed estimate appointment in Markate CRM.',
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
          selected_slot: { type: 'string', description: 'Exact date and arrival window chosen by customer' },
        },
        required: ['first_name', 'last_name', 'phone', 'email', 'address', 'service', 'selected_slot'],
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
      return {
        reply: msg.content || '',
        escalated,
      };
    }

    for (const tc of msg.tool_calls) {
      const fnName = tc.function.name;
      const args = JSON.parse(tc.function.arguments || '{}');
      if (fnName === 'escalate_to_brandon') escalated = true;

      const handler = toolHandlers[fnName];
      const result = handler
        ? await handler(args)
        : { error: `No handler registered for ${fnName}` };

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

module.exports = { runJessicaTurn, xai, MODEL };

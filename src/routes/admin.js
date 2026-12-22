const express = require('express');
const {
  getActiveRules,
  addRule,
  deleteRule,
  getPendingEscalations,
  answerEscalation,
} = require('../db');
const { extractRuleFromFeedback } = require('../services/grok');

const router = express.Router();

router.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Raz N' Shine — Grok Command Center</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; max-width: 720px; margin: 0 auto; padding: 20px; }
    h1 { font-size: 1.4rem; margin-bottom: 4px; }
    p.sub { color: #94a3b8; margin-top: 0; font-size: 0.9rem; }
    .card { background: #1e293b; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
    label { display: block; font-size: 0.85rem; color: #cbd5e1; margin-bottom: 6px; }
    textarea, input[type="text"], input[type="file"] { width: 100%; box-sizing: border-box; background: #0f172a; color: #fff; border: 1px solid #334155; border-radius: 8px; padding: 10px; margin-bottom: 12px; }
    button { background: #22c55e; color: #052e16; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
    button.del { background: #ef4444; color: #fff; padding: 4px 10px; font-size: 0.8rem; margin-left: 8px; }
    .item { border-top: 1px solid #334155; padding: 10px 0; }
    .item:first-child { border-top: none; }
    .tag { display: inline-block; background: #334155; padding: 2px 8px; border-radius: 6px; font-size: 0.75rem; margin-right: 6px; }
    #status { margin-top: 8px; color: #4ade80; font-size: 0.9rem; }
  </style>
</head>
<body>
  <h1>Jessica AI — Grok Command Center</h1>
  <p class="sub">Send a screenshot or tweak so Jessica learns and improves automatically.</p>

  <div class="card">
    <h3 style="margin-top:0">Teach Jessica (Screenshot or Text Tweak)</h3>
    <label>Optional Screenshot</label>
    <input type="file" id="screenshot" accept="image/*" />
    <label>Instruction (e.g. "Don't do X, do Y instead")</label>
    <textarea id="instruction" rows="3" placeholder="Example: When someone asks about pavers, tell them we clean and seal pavers too."></textarea>
    <button onclick="sendFeedback()">Save Rule via Grok</button>
    <div id="status"></div>
  </div>

  <div class="card">
    <h3 style="margin-top:0">Pending Escalations (Weird Questions)</h3>
    <div id="escalations">Loading...</div>
  </div>

  <div class="card">
    <h3 style="margin-top:0">Active Learned Rules</h3>
    <div id="rules">Loading...</div>
  </div>

  <script>
    async function loadAll() {
      const [escRes, ruleRes] = await Promise.all([
        fetch('/admin/api/escalations').then(r => r.json()),
        fetch('/admin/api/rules').then(r => r.json())
      ]);
      const escEl = document.getElementById('escalations');
      escEl.innerHTML = escRes.length ? escRes.map(e => \`
        <div class="item">
          <div><span class="tag">#\${e.id}</span> <strong>\${e.question}</strong></div>
          <div style="color:#94a3b8;font-size:0.85rem;margin:4px 0;">Reason: \${e.reason}</div>
          <input type="text" id="ans-\${e.id}" placeholder="Type your answer so Jessica remembers it..." />
          <button onclick="answerEsc(\${e.id})">Save Answer</button>
        </div>\`).join('') : '<p style="color:#94a3b8">No pending escalations.</p>';

      const ruleEl = document.getElementById('rules');
      ruleEl.innerHTML = ruleRes.length ? ruleRes.map(r => \`
        <div class="item">
          <span class="tag">\${r.source}</span>
          <strong>\${r.question_or_trigger}</strong> → \${r.rule_or_answer}
          <button class="del" onclick="delRule(\${r.id})">Delete</button>
        </div>\`).join('') : '<p style="color:#94a3b8">No learned rules yet.</p>';
    }

    function toBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = reader.result.split(',');
          resolve({ base64: res[1], mimeType: file.type || 'image/png' });
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }

    async function sendFeedback() {
      const instruction = document.getElementById('instruction').value.trim();
      const file = document.getElementById('screenshot').files[0];
      if (!instruction) return alert('Please enter an instruction.');
      document.getElementById('status').textContent = 'Analyzing with Grok...';
      let imageBase64 = null, mimeType = 'image/png';
      if (file) {
        const img = await toBase64(file);
        imageBase64 = img.base64;
        mimeType = img.mimeType;
      }
      const res = await fetch('/admin/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction, imageBase64, mimeType })
      }).then(r => r.json());
      document.getElementById('status').textContent = res.error ? res.error : 'Saved rule: ' + res.rule;
      document.getElementById('instruction').value = '';
      document.getElementById('screenshot').value = '';
      loadAll();
    }

    async function answerEsc(id) {
      const answer = document.getElementById('ans-' + id).value.trim();
      if (!answer) return;
      await fetch('/admin/api/escalations/' + id + '/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer })
      });
      loadAll();
    }

    async function delRule(id) {
      await fetch('/admin/api/rules/' + id, { method: 'DELETE' });
      loadAll();
    }

    loadAll();
  </script>
</body>
</html>`);
});

router.get('/api/rules', async (req, res) => {
  res.json(await getActiveRules());
});

router.post('/api/feedback', async (req, res) => {
  const { instruction, imageBase64, mimeType } = req.body;
  if (!instruction) return res.status(400).json({ error: 'instruction is required' });
  try {
    const extracted = await extractRuleFromFeedback({ instruction, imageBase64, mimeType });
    const id = await addRule({
      source: imageBase64 ? 'screenshot-feedback' : 'owner-tweak',
      questionOrTrigger: extracted.trigger,
      ruleOrAnswer: extracted.rule,
    });
    res.json({ id, ...extracted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/rules/:id', async (req, res) => {
  await deleteRule(Number(req.params.id));
  res.json({ deleted: true });
});

router.get('/api/escalations', async (req, res) => {
  res.json(await getPendingEscalations());
});

router.post('/api/escalations/:id/answer', async (req, res) => {
  const { answer } = req.body;
  if (!answer) return res.status(400).json({ error: 'answer is required' });
  const esc = await answerEscalation(Number(req.params.id), answer);
  if (!esc) return res.status(404).json({ error: 'Escalation not found' });
  const ruleId = await addRule({
    source: 'escalation-answer',
    questionOrTrigger: esc.question,
    ruleOrAnswer: answer,
  });
  res.json({ escalation: esc, ruleId });
});

module.exports = router;

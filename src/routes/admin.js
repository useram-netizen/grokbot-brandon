const express = require('express');
const {
  getActiveRules,
  addRule,
  deleteRule,
  getPendingEscalations,
  answerEscalation,
} = require('../db');
const { extractRuleFromFeedback } = require('../services/grok');
const { listEvents, deleteEvent } = require('../services/markate');

const router = express.Router();

router.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Raz N' Shine | Jessica AI Command Center</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --primary: #0f766e;
      --primary-hover: #0d9488;
      --danger: #dc2626;
      --danger-bg: #fef2f2;
      --badge-bg: #f1f5f9;
      --success-bg: #ecfdf5;
      --success-text: #065f46;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .topbar {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 16px 24px;
    }
    .topbar-inner {
      max-width: 840px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand {
      font-size: 1.15rem;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .brand span { color: var(--primary); }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: var(--success-bg);
      color: var(--success-text);
      font-size: 0.78rem;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #10b981;
    }
    .container {
      max-width: 840px;
      margin: 28px auto;
      padding: 0 20px 48px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 22px;
      margin-bottom: 20px;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    }
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
    }
    .card-title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
    }
    .card-desc {
      margin: 4px 0 16px;
      font-size: 0.875rem;
      color: var(--muted);
    }
    label {
      display: block;
      font-size: 0.82rem;
      font-weight: 600;
      color: #334155;
      margin-bottom: 6px;
    }
    textarea, input[type="text"] {
      width: 100%;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 0.9rem;
      font-family: inherit;
      color: var(--text);
      background: #fff;
      margin-bottom: 14px;
      transition: border-color 0.15s;
    }
    textarea:focus, input[type="text"]:focus {
      outline: none;
      border-color: var(--primary);
    }
    .upload-box {
      border: 1.5px dashed #cbd5e1;
      border-radius: 8px;
      padding: 14px;
      background: #f8fafc;
      margin-bottom: 14px;
      font-size: 0.85rem;
      color: var(--muted);
    }
    input[type="file"] {
      width: 100%;
      font-size: 0.85rem;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--primary);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 10px 18px;
      font-size: 0.875rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s;
    }
    .btn:hover { background: var(--primary-hover); }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .btn-sm { padding: 7px 12px; font-size: 0.8rem; }
    .btn-danger {
      background: var(--danger-bg);
      color: var(--danger);
      border: 1px solid #fecaca;
    }
    .btn-danger:hover { background: #fee2e2; }
    .status-msg {
      margin-top: 10px;
      font-size: 0.85rem;
      font-weight: 500;
      color: var(--primary);
    }
    .status-msg.error { color: var(--danger); }
    .list-item {
      border-top: 1px solid var(--border);
      padding: 14px 0;
    }
    .list-item:first-child { border-top: none; padding-top: 4px; }
    .list-item:last-child { padding-bottom: 0; }
    .rule-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .tag {
      display: inline-block;
      background: var(--badge-bg);
      color: #334155;
      font-size: 0.72rem;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 6px;
      margin-right: 8px;
      text-transform: uppercase;
      letter-spacing: 0.02em;
    }
    .empty {
      color: var(--muted);
      font-size: 0.875rem;
      margin: 4px 0 0;
    }
    .inline-form {
      display: flex;
      gap: 8px;
      margin-top: 10px;
    }
    .inline-form input { margin-bottom: 0; flex: 1; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">Raz N' Shine <span>Jessica AI</span></div>
      <div class="pill"><span class="dot"></span> Grok Connected</div>
    </div>
  </header>

  <main class="container">
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Teach Jessica (Screenshot or Instruction)</h2>
      </div>
      <p class="card-desc">Upload a conversation screenshot or enter a quick instruction so Grok updates Jessica's behavior automatically.</p>

      <label for="screenshot">Screenshot (Optional)</label>
      <div class="upload-box">
        <input type="file" id="screenshot" accept="image/*" />
      </div>

      <label for="instruction">Instruction</label>
      <textarea id="instruction" rows="3" placeholder="Example: Do not offer Sunday slots. Always mention our free 5 to 10 minute in-person estimate."></textarea>

      <button class="btn" id="saveBtn" onclick="sendFeedback()">Save Rule with Grok</button>
      <div id="status" class="status-msg"></div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Pending Escalations</h2>
      </div>
      <p class="card-desc">Questions Jessica escalated to you. Saving an answer teaches her how to reply automatically next time.</p>
      <div id="escalations"><p class="empty">Loading...</p></div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Active Learned Rules</h2>
      </div>
      <div id="rules"><p class="empty">Loading...</p></div>
    </section>
  </main>

  <script>
    function escHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    async function loadAll() {
      const [escRes, ruleRes] = await Promise.all([
        fetch('/admin/api/escalations').then(r => r.json()),
        fetch('/admin/api/rules').then(r => r.json())
      ]);

      const escEl = document.getElementById('escalations');
      escEl.innerHTML = escRes.length ? escRes.map(e => \`
        <div class="list-item">
          <div><span class="tag">#\${e.id}</span><strong>\${escHtml(e.question)}</strong></div>
          <div style="color:#64748b;font-size:0.82rem;margin-top:4px;">Reason: \${escHtml(e.reason)}</div>
          <div class="inline-form">
            <input type="text" id="ans-\${e.id}" placeholder="Type your answer so Jessica learns it..." />
            <button class="btn btn-sm" onclick="answerEsc(\${e.id})">Save Answer</button>
          </div>
        </div>\`).join('') : '<p class="empty">No pending escalations right now.</p>';

      const ruleEl = document.getElementById('rules');
      ruleEl.innerHTML = ruleRes.length ? ruleRes.map(r => \`
        <div class="list-item rule-row">
          <div>
            <span class="tag">\${escHtml(r.source)}</span>
            <strong>\${escHtml(r.question_or_trigger)}:</strong> \${escHtml(r.rule_or_answer)}
          </div>
          <button class="btn btn-sm btn-danger" onclick="delRule(\${r.id})">Delete</button>
        </div>\`).join('') : '<p class="empty">No learned rules saved yet.</p>';
    }

    function toBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const parts = reader.result.split(',');
          resolve({ base64: parts[1], mimeType: file.type || 'image/png' });
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }

    async function sendFeedback() {
      const instruction = document.getElementById('instruction').value.trim();
      const file = document.getElementById('screenshot').files[0];
      const statusEl = document.getElementById('status');
      const btn = document.getElementById('saveBtn');

      if (!instruction) {
        statusEl.className = 'status-msg error';
        statusEl.textContent = 'Please enter an instruction before saving.';
        return;
      }

      btn.disabled = true;
      statusEl.className = 'status-msg';
      statusEl.textContent = 'Analyzing feedback with Grok...';

      try {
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

        if (res.error) {
          statusEl.className = 'status-msg error';
          statusEl.textContent = res.error;
        } else {
          statusEl.className = 'status-msg';
          statusEl.textContent = 'Saved rule: ' + res.rule;
          document.getElementById('instruction').value = '';
          document.getElementById('screenshot').value = '';
          loadAll();
        }
      } catch (err) {
        statusEl.className = 'status-msg error';
        statusEl.textContent = 'Failed to save rule. Please try again.';
      } finally {
        btn.disabled = false;
      }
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

router.get('/api/markate/events', async (req, res) => {
  const { date_start = '2026-12-23', date_end = '2026-12-24' } = req.query;
  try {
    const events = await listEvents(String(date_start), String(date_end));
    res.json({ count: events.length, events });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/markate/events/:id', async (req, res) => {
  try {
    const result = await deleteEvent(req.params.id);
    res.json({ deleted: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

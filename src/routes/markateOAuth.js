const express = require('express');
const { saveOAuthToken, getOAuthToken } = require('../db');

const router = express.Router();

router.get('/start', (req, res) => {
  const clientId = process.env.MARKATE_CLIENT_ID;
  const redirectUri = process.env.MARKATE_REDIRECT_URI;
  const authUrl =
    `https://www.markate.com/connect/oauth/authorize` +
    `?client_id=${encodeURIComponent(clientId)}` +
    `&scope=read_write` +
    `&response_type=code` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}`;
  res.redirect(authUrl);
});

router.get('/callback', async (req, res) => {
  const { code, error } = req.query;
  if (error) {
    return res.status(400).send(`Markate OAuth error: ${error}`);
  }
  if (!code) {
    return res.status(400).send('Missing ?code parameter from Markate.');
  }

  try {
    const tokenRes = await fetch('https://www.markate.com/connect/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.MARKATE_CLIENT_ID,
        client_secret: process.env.MARKATE_CLIENT_SECRET,
        redirect_uri: process.env.MARKATE_REDIRECT_URI,
        code: String(code),
      }),
    });

    const data = await tokenRes.json();
    if (!tokenRes.ok || !data.access_token) {
      return res.status(500).json({ error: 'Token exchange failed', details: data });
    }

    await saveOAuthToken('markate', data);
    return res.send('Markate Connected Successfully! You can close this tab.');
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/status', async (req, res) => {
  const token = await getOAuthToken('markate');
  res.json({
    connected: Boolean(token && token.access_token),
    updated_at: token ? token.updated_at : null,
    expires_at: token ? token.expires_at : null,
  });
});

module.exports = router;

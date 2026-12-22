const GHL_BASE_URL = 'https://services.leadconnectorhq.com';
const GHL_VERSION = '2021-04-15';

function getHeaders() {
  const token = process.env.GHL_PRIVATE_TOKEN;
  if (!token) throw new Error('GHL_PRIVATE_TOKEN is not set');
  return {
    Authorization: `Bearer ${token}`,
    Version: GHL_VERSION,
    'Content-Type': 'application/json',
  };
}

async function ghlRequest(path, options = {}) {
  const res = await fetch(`${GHL_BASE_URL}${path}`, {
    ...options,
    headers: {
      ...getHeaders(),
      ...(options.headers || {}),
    },
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    throw new Error(`GHL API ${res.status} on ${path}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function getContact(contactId) {
  const data = await ghlRequest(`/contacts/${encodeURIComponent(contactId)}`, {
    method: 'GET',
  });
  return data.contact || data;
}

async function sendMessage({ contactId, type = 'SMS', message }) {
  return ghlRequest('/conversations/messages', {
    method: 'POST',
    body: JSON.stringify({
      type,
      contactId,
      message,
    }),
  });
}

async function addTag(contactId, tag) {
  return ghlRequest(`/contacts/${encodeURIComponent(contactId)}/tags`, {
    method: 'POST',
    body: JSON.stringify({ tags: [tag] }),
  });
}

async function setContactDnd(contactId, dnd = true) {
  return ghlRequest(`/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body: JSON.stringify({ dnd }),
  });
}

module.exports = {
  getContact,
  sendMessage,
  addTag,
  setContactDnd,
};

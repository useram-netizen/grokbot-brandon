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

async function removeTags(contactId, tags) {
  return ghlRequest(`/contacts/${encodeURIComponent(contactId)}/tags`, {
    method: 'DELETE',
    body: JSON.stringify({ tags }),
  });
}

async function setContactDnd(contactId, dnd = true) {
  return ghlRequest(`/contacts/${encodeURIComponent(contactId)}`, {
    method: 'PUT',
    body: JSON.stringify({ dnd }),
  });
}

async function notifyOwnerPhone({ ownerPhone, message }) {
  if (!ownerPhone) return { sent: false, reason: 'OWNER_PHONE not configured' };
  const cleanDigits = String(ownerPhone).replace(/\D/g, '').slice(-10);
  if (!cleanDigits) return { sent: false, reason: 'Invalid OWNER_PHONE' };

  const locationId = process.env.GHL_LOCATION_ID;
  const searchPath = locationId
    ? `/contacts/?locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(cleanDigits)}`
    : `/contacts/?query=${encodeURIComponent(cleanDigits)}`;

  const searchRes = await ghlRequest(searchPath, { method: 'GET' });
  let ownerContact = Array.isArray(searchRes.contacts) ? searchRes.contacts[0] : null;

  if (!ownerContact && locationId) {
    const created = await ghlRequest('/contacts/', {
      method: 'POST',
      body: JSON.stringify({
        locationId,
        firstName: 'Brandon',
        lastName: 'Owner',
        phone: ownerPhone,
        tags: ['owner-escalation'],
      }),
    });
    ownerContact = created.contact || created;
  }

  if (!ownerContact || !ownerContact.id) {
    return { sent: false, reason: 'Owner contact not found in GHL' };
  }

  await sendMessage({ contactId: ownerContact.id, type: 'SMS', message });
  return { sent: true, ownerContactId: ownerContact.id };
}

async function findOrCreateLeadContact({ firstName, lastName, phone, email }) {
  const cleanDigits = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!cleanDigits || cleanDigits.length < 10) return null;

  const locationId = process.env.GHL_LOCATION_ID;
  const searchPath = locationId
    ? `/contacts/?locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(cleanDigits)}`
    : `/contacts/?query=${encodeURIComponent(cleanDigits)}`;

  const searchRes = await ghlRequest(searchPath, { method: 'GET' });
  if (Array.isArray(searchRes.contacts) && searchRes.contacts.length > 0) {
    return searchRes.contacts[0];
  }

  if (!locationId) return null;
  const created = await ghlRequest('/contacts/', {
    method: 'POST',
    body: JSON.stringify({
      locationId,
      firstName: firstName || '',
      lastName: lastName || '',
      phone: `+1${cleanDigits}`,
      email: email || undefined,
      tags: ['answerfirst-lead'],
    }),
  });
  return created.contact || created;
}

module.exports = {
  getContact,
  sendMessage,
  addTag,
  removeTags,
  setContactDnd,
  notifyOwnerPhone,
  findOrCreateLeadContact,
};

const { getOAuthToken, saveOAuthToken } = require('../db');

const MARKATE_BASE = 'https://www.markate.com';
const MARKATE_VERSION = '20240601';
const TIMEZONE = 'America/Chicago';

// Observed estimate windows from Raz N' Shine audit doc
const WEEKDAY_WINDOWS = [
  { label: '3:30-4:30 PM', startHour: 15, startMin: 30, endHour: 16, endMin: 30 },
  { label: '4:30-5:30 PM', startHour: 16, startMin: 30, endHour: 17, endMin: 30 },
  { label: '5:00-6:00 PM', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
  { label: '5:30-6:30 PM', startHour: 17, startMin: 30, endHour: 18, endMin: 30 },
  { label: '6:00-7:00 PM', startHour: 18, startMin: 0, endHour: 19, endMin: 0 },
];

const SATURDAY_WINDOWS = [
  { label: '8:00-9:00 AM', startHour: 8, startMin: 0, endHour: 9, endMin: 0 },
  { label: '9:00-10:00 AM', startHour: 9, startMin: 0, endHour: 10, endMin: 0 },
  { label: '4:00-5:00 PM', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
];

// Neighboring service area ZIP clusters around Missouri City, TX
const AREA_CLUSTERS = [
  ['77459', '77489', '77583'], // Missouri City, Sienna, Rosharon
  ['77478', '77479', '77498'], // Sugar Land
  ['77401', '77005', '77025', '77096'], // Bellaire, West U / SW Houston
];

async function getValidAccessToken() {
  const tok = await getOAuthToken('markate');
  if (!tok || !tok.access_token) {
    throw new Error('Markate OAuth is not connected yet.');
  }

  const expiresAt = tok.expires_at ? Number(tok.expires_at) : 0;
  const needsRefresh = expiresAt && Date.now() > expiresAt - 5 * 60 * 1000;

  if (!needsRefresh) {
    return tok.access_token;
  }

  if (!tok.refresh_token) {
    throw new Error('Markate access token expired and no refresh_token is available.');
  }

  const res = await fetch(`${MARKATE_BASE}/connect/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.MARKATE_CLIENT_ID,
      client_secret: process.env.MARKATE_CLIENT_SECRET,
      refresh_token: tok.refresh_token,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Markate token refresh failed: ${JSON.stringify(data)}`);
  }

  await saveOAuthToken('markate', data);
  return data.access_token;
}

async function markateRequest(path, { method = 'GET', formBody = null } = {}) {
  const token = await getValidAccessToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Markate-Version': MARKATE_VERSION,
  };

  const options = { method, headers };
  if (formBody) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    options.body = new URLSearchParams(formBody).toString();
  }

  const res = await fetch(`${MARKATE_BASE}${path}`, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    throw new Error(`Markate API ${res.status} on ${path}: ${JSON.stringify(data)}`);
  }
  return data;
}

function getCentralDateParts(dateObj) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  });
  const parts = Object.fromEntries(fmt.formatToParts(dateObj).map((p) => [p.type, p.value]));
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    monthName: dateObj.toLocaleString('en-US', { timeZone: TIMEZONE, month: 'short' }),
    dayNum: Number(parts.day),
  };
}

function formatOrdinal(n) {
  if (n > 3 && n < 21) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function toCentralMinutes(datetimeStr) {
  // Expected format: "YYYY-MM-DD HH:mm:ss"
  const m = String(datetimeStr || '').match(/(\d{2}):(\d{2}):\d{2}/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function sameCluster(zipA, zipB) {
  if (!zipA || !zipB) return false;
  if (zipA === zipB) return true;
  return AREA_CLUSTERS.some((cluster) => cluster.includes(zipA) && cluster.includes(zipB));
}

async function listEvents(dateStart, dateEnd) {
  const data = await markateRequest(
    `/connect/api/v1/events?date_start=${encodeURIComponent(dateStart)}&date_end=${encodeURIComponent(dateEnd)}`
  );
  return Array.isArray(data?.events) ? data.events : [];
}

async function deleteEvent(eventId) {
  return markateRequest(`/connect/api/v1/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
  });
}

async function getSmartSlots({ address = '', zip = '', preferred_day = '' } = {}) {
  const cleanZip = String(zip || '').trim().slice(0, 5);
  const now = new Date();
  const startParts = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000)); // start tomorrow
  const endDate = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
  const endParts = getCentralDateParts(endDate);

  const events = await listEvents(startParts.ymd, endParts.ymd);
  const candidates = [];

  for (let offset = 1; offset <= 7; offset++) {
    const d = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const info = getCentralDateParts(d);
    if (info.weekday === 'Sunday') continue;

    const windows = info.weekday === 'Saturday' ? SATURDAY_WINDOWS : WEEKDAY_WINDOWS;
    const dayEvents = events.filter((ev) => String(ev.datetime_start || '').startsWith(info.ymd));

    // Area score based on existing jobs that day
    let areaScore = 1;
    let matchedZip = null;
    for (const ev of dayEvents) {
      const evZip = String(ev.location?.zip || '').trim().slice(0, 5);
      if (cleanZip && evZip === cleanZip) {
        areaScore = 3;
        matchedZip = evZip;
        break;
      }
      if (cleanZip && sameCluster(cleanZip, evZip)) {
        areaScore = Math.max(areaScore, 2);
        matchedZip = matchedZip || evZip;
      }
    }

    const prefMatch =
      preferred_day &&
      info.weekday.toLowerCase().includes(String(preferred_day).trim().toLowerCase());
    if (prefMatch) areaScore += 2;

    for (const win of windows) {
      const winStart = win.startHour * 60 + win.startMin;
      const winEnd = win.endHour * 60 + win.endMin;

      const overlaps = dayEvents.some((ev) => {
        const evStart = toCentralMinutes(ev.datetime_start);
        const evEnd = toCentralMinutes(ev.datetime_end);
        if (evStart === null || evEnd === null) return false;
        return winStart < evEnd + 15 && winEnd + 15 > evStart;
      });

      if (!overlaps) {
        candidates.push({
          score: areaScore,
          ymd: info.ymd,
          startHour: win.startHour,
          startMin: win.startMin,
          endHour: win.endHour,
          endMin: win.endMin,
          formatted: `${info.weekday}, ${info.monthName} ${formatOrdinal(info.dayNum)} from ${win.label}`,
          matchedZip,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.ymd.localeCompare(b.ymd));

  // Pick 2 slots (preferring two different days or distinct times)
  const chosen = [];
  for (const c of candidates) {
    if (chosen.length === 0) {
      chosen.push(c);
    } else if (chosen.length === 1 && (c.ymd !== chosen[0].ymd || chosen.every((x) => x.formatted !== c.formatted))) {
      chosen.push(c);
      break;
    }
  }

  return {
    slots: chosen.map((c) => c.formatted),
    slot_details: chosen,
    area_zip: cleanZip || address,
    events_checked: events.length,
  };
}

async function findOrCreateCustomer({ first_name, last_name, phone, email, address, zip }) {
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  if (cleanPhone.length >= 7) {
    const res = await markateRequest(`/connect/api/v1/customers?phone=${encodeURIComponent(cleanPhone)}`);
    if (Array.isArray(res?.customers) && res.customers.length > 0) {
      return res.customers[0];
    }
  }

  if (email) {
    const res = await markateRequest(`/connect/api/v1/customers?email=${encodeURIComponent(email)}`);
    if (Array.isArray(res?.customers) && res.customers.length > 0) {
      return res.customers[0];
    }
  }

  const created = await markateRequest('/connect/api/v1/customers', {
    method: 'POST',
    formBody: {
      first_name: first_name || '',
      last_name: last_name || '',
      phone: cleanPhone || phone || '',
      email: email || '',
      address: address || '',
      zip: zip || '',
      type_service: '1',
    },
  });

  return created.customer || created;
}

function parseSlotToDatetimes(selectedSlot) {
  // Match e.g. "Thursday, Dec 24th from 3:30-4:30 PM" or fallback to tomorrow 3:30 PM
  const now = new Date();
  const year = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric' }).format(now)
  );
  const m = String(selectedSlot || '').match(
    /([A-Za-z]+)\s+(\d+)(?:st|nd|rd|th)?\s+from\s+(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\s*(AM|PM)/i
  );

  if (!m) {
    const fallback = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000));
    return {
      datetime_start: `${fallback.ymd} 15:30:00`,
      datetime_end: `${fallback.ymd} 16:30:00`,
    };
  }

  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const mon = months[m[1].slice(0, 3).toLowerCase()] || 1;
  const day = Number(m[2]);
  const ampm = m[7].toUpperCase();

  let sh = Number(m[3]);
  const sm = Number(m[4]);
  let eh = Number(m[5]);
  const em = Number(m[6]);

  if (ampm === 'PM') {
    if (eh < 12) eh += 12;
    if (sh < 12 && sh <= eh - 12 + 12) {
      // Handle e.g. 3:30-4:30 PM vs 11:00-12:00 PM
      if (sh <= eh - 12 || sh < 12) sh += 12;
    }
  } else if (ampm === 'AM' && sh === 12) {
    sh = 0;
  }

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = `${year}-${pad(mon)}-${pad(day)}`;
  return {
    datetime_start: `${ymd} ${pad(sh)}:${pad(sm)}:00`,
    datetime_end: `${ymd} ${pad(eh)}:${pad(em)}:00`,
  };
}

async function bookEstimate({ first_name, last_name, phone, email, address, zip, service, selected_slot }) {
  const customer = await findOrCreateCustomer({ first_name, last_name, phone, email, address, zip });
  const customerId = customer.id;
  const { datetime_start, datetime_end } = parseSlotToDatetimes(selected_slot);

  const eventRes = await markateRequest('/connect/api/v1/events', {
    method: 'POST',
    formBody: {
      type: '1',
      color_id: '1',
      color: '1',
      customer_id: String(customerId),
      name: `Estimate: ${first_name || ''} ${last_name || ''} - ${service || 'Exterior Cleaning'}`.trim(),
      datetime_start,
      datetime_end,
      description: `Service: ${service || ''}\nAddress: ${address || ''} ${zip || ''}\nBooked by Jessica AI`,
    },
  });

  return {
    booked: true,
    customer_id: customerId,
    datetime_start,
    datetime_end,
    selected_slot,
    event: eventRes,
  };
}

module.exports = {
  getValidAccessToken,
  listEvents,
  deleteEvent,
  getSmartSlots,
  findOrCreateCustomer,
  bookEstimate,
};

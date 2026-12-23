const { getOAuthToken, saveOAuthToken } = require('../db');

const MARKATE_BASE = 'https://www.markate.com';
const MARKATE_VERSION = '20240601';
const TIMEZONE = 'America/Chicago';

// Brandon's exact weekly area schedule
const DAILY_SCHEDULE = {
  Monday: {
    areas: ['missouri city', 'sienna', '77459', '77489'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Wednesday: {
    areas: ['missouri city', 'sienna', '77459', '77489'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Friday: {
    areas: ['missouri city', 'sienna', '77459', '77489'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Sunday: {
    areas: ['missouri city', 'sienna', '77459', '77489'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Tuesday: {
    areas: ['sugar land', 'sugarland', '77478', '77479', '77498'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Thursday: {
    areas: ['sugar land', 'sugarland', '77478', '77479', '77498'],
    windows: [
      { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
      { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
    ],
  },
  Saturday: {
    areas: ['bellaire', 'west u', 'west university', 'houston', 'pearland', '77401', '77005', '77025', '77096', '77581', '77584', '77588'],
    windows: [
      { label: 'between 9:30am and 10:30am', startHour: 9, startMin: 30, endHour: 10, endMin: 30 },
      { label: 'between 10:30am and 11:30am', startHour: 10, startMin: 30, endHour: 11, endMin: 30 },
    ],
  },
};

function isUsHoliday(ymd, weekday, monthNum, dayNum) {
  const mmdd = ymd.slice(5); // MM-DD
  if (['01-01', '07-04', '12-24', '12-25', '12-31'].includes(mmdd)) return true;
  // Memorial Day (last Monday of May)
  if (monthNum === 5 && weekday === 'Monday' && dayNum >= 25) return true;
  // Labor Day (first Monday of Sept)
  if (monthNum === 9 && weekday === 'Monday' && dayNum <= 7) return true;
  // Thanksgiving (4th Thursday of Nov)
  if (monthNum === 11 && weekday === 'Thursday' && dayNum >= 22 && dayNum <= 28) return true;
  return false;
}

async function getValidAccessToken() {
  const tok = await getOAuthToken('markate');
  if (!tok || !tok.access_token) {
    throw new Error('Markate OAuth is not connected yet.');
  }

  const expiresAt = tok.expires_at ? Number(tok.expires_at) : 0;
  const needsRefresh = expiresAt && Date.now() > expiresAt - 5 * 60 * 1000;
  if (!needsRefresh) return tok.access_token;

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
    monthNum: Number(parts.month),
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
  const m = String(datetimeStr || '').match(/(\d{2}):(\d{2}):\d{2}/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function matchesDayArea(dayAreas, queryText) {
  const q = String(queryText || '').toLowerCase();
  return dayAreas.some((area) => q.includes(area));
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

async function getSmartSlots({ city = '', address = '', zip = '', preferred_day = '' } = {}) {
  const locationQuery = `${city} ${address} ${zip}`.toLowerCase();
  const now = new Date();
  const startParts = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const endParts = getCentralDateParts(new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000));

  const events = await listEvents(startParts.ymd, endParts.ymd);
  const candidates = [];

  for (let offset = 1; offset <= 10; offset++) {
    const d = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const info = getCentralDateParts(d);

    if (isUsHoliday(info.ymd, info.weekday, info.monthNum, info.dayNum)) continue;

    const schedule = DAILY_SCHEDULE[info.weekday];
    if (!schedule) continue;

    const areaMatched = matchesDayArea(schedule.areas, locationQuery);
    if (!areaMatched && locationQuery.trim()) continue;

    const dayEvents = events.filter((ev) => String(ev.datetime_start || '').startsWith(info.ymd));
    let score = areaMatched ? 3 : 1;

    if (preferred_day && info.weekday.toLowerCase().includes(String(preferred_day).trim().toLowerCase())) {
      score += 2;
    }

    for (const win of schedule.windows) {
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
          score,
          ymd: info.ymd,
          formatted: `${info.weekday}, ${info.monthName} ${formatOrdinal(info.dayNum)} ${win.label}`,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.ymd.localeCompare(b.ymd));

  const chosen = [];
  for (const c of candidates) {
    if (chosen.length === 0) {
      chosen.push(c);
    } else if (chosen.length === 1 && c.ymd !== chosen[0].ymd) {
      chosen.push(c);
      break;
    }
  }
  if (chosen.length < 2 && candidates.length >= 2) {
    for (const c of candidates) {
      if (!chosen.some((x) => x.formatted === c.formatted)) {
        chosen.push(c);
        if (chosen.length === 2) break;
      }
    }
  }

  if (chosen.length === 0) {
    console.log(`[Markate] getSmartSlots city="${city}" => NO OPEN SLOTS (events=${events.length})`);
    return {
      slots: [],
      no_open_slots: true,
      note: 'All matching area windows in the next 10 days are full. Call escalate_to_brandon to see if Brandon can make an exception.',
      events_checked: events.length,
    };
  }

  console.log(`[Markate] getSmartSlots city="${city}" => slots=${JSON.stringify(chosen.map((c) => c.formatted))}`);
  return {
    slots: chosen.map((c) => c.formatted),
    no_open_slots: false,
    area_matched: city || address || zip,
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

function to24Hour(hour, ampm) {
  let h = Number(hour);
  const ap = String(ampm || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h;
}

function parseSlotToDatetimes(selectedSlot) {
  const now = new Date();
  const year = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric' }).format(now)
  );
  const text = String(selectedSlot || '');

  // Resolve target date (Month + Day, or Weekday name like "Thursday")
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const dateMatch = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
  let ymd = null;

  if (dateMatch) {
    const mon = months[dateMatch[1].slice(0, 3).toLowerCase()];
    const day = Number(dateMatch[2]);
    const pad = (n) => String(n).padStart(2, '0');
    ymd = `${year}-${pad(mon)}-${pad(day)}`;
  } else {
    const weekdayMatch = text.match(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i);
    for (let offset = 1; offset <= 10; offset++) {
      const info = getCentralDateParts(new Date(now.getTime() + offset * 24 * 60 * 60 * 1000));
      if (weekdayMatch && info.weekday.toLowerCase() === weekdayMatch[1].toLowerCase()) {
        ymd = info.ymd;
        break;
      }
    }
    if (!ymd) {
      ymd = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000)).ymd;
    }
  }

  // Match "4pm and 5pm", "9:30am and 10:30am", "4:00 to 5:00 PM", or "3:30-4:30 PM"
  const timeMatch = text.match(
    /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:and|to|-)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i
  );

  let sh = 16, sm = 0, eh = 17, em = 0;
  if (timeMatch) {
    const endAmPm = timeMatch[6];
    const startAmPm = timeMatch[3] || endAmPm;
    sh = to24Hour(timeMatch[1], startAmPm);
    sm = Number(timeMatch[2] || 0);
    eh = to24Hour(timeMatch[4], endAmPm);
    em = Number(timeMatch[5] || 0);
  }

  const pad = (n) => String(n).padStart(2, '0');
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

  console.log(`[Markate] bookEstimate customer=${customerId} start="${datetime_start}" eventId=${eventRes?.event?.id || eventRes?.id || 'ok'}`);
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
  parseSlotToDatetimes,
};

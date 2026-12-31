const { getOAuthToken, saveOAuthToken } = require('../db');

const MARKATE_BASE = 'https://www.markate.com';
const MARKATE_VERSION = '20240601';
const TIMEZONE = 'America/Chicago';

// Area groups & ZIP mappings from Raz N' Shine Training Notes (Dec 24)
const HOUSTON_BELLAIRE_KEYS = [
  'houston', 'bellaire', 'west u', 'west university', 'memorial',
  'bunker hill', 'piney point', 'meyerland', 'river oaks', 'galleria',
  '77005', '77006', '77007', '77008', '77019', '77024', '77025',
  '77027', '77030', '77042', '77055', '77056', '77057', '77063',
  '77079', '77096', '77098', '77401',
];

const FORT_BEND_KEYS = [
  'missouri city', 'sienna', 'sugar land', 'sugarland', 'new territory',
  'greatwood', 'riverstone', 'fresno', 'richmond', 'rosenberg', 'pearland',
  '77459', '77489', '77478', '77479', '77498', '77545', '77406', '77407',
  '77469', '77471', '77581', '77583', '77584', '77588',
];

const WEEKDAY_AFTERNOON_WINDOWS = [
  { label: 'between 3:30pm and 4:30pm', startHour: 15, startMin: 30, endHour: 16, endMin: 30 },
  { label: 'between 4:30pm and 5:30pm', startHour: 16, startMin: 30, endHour: 17, endMin: 30 },
];

const WEEKEND_AFTERNOON_WINDOWS = [
  { label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 },
  { label: 'between 5pm and 6pm', startHour: 17, startMin: 0, endHour: 18, endMin: 0 },
];

const SATURDAY_MORNING_WINDOWS = [
  { label: 'between 9:30am and 10:30am', startHour: 9, startMin: 30, endHour: 10, endMin: 30 },
  { label: 'between 10:30am and 11:30am', startHour: 10, startMin: 30, endHour: 11, endMin: 30 },
];

function isUsHoliday(ymd, weekday, monthNum, dayNum) {
  const mmdd = ymd.slice(5);
  if (['01-01', '07-04', '12-24', '12-25'].includes(mmdd)) return true;
  if (monthNum === 5 && weekday === 'Monday' && dayNum >= 25) return true; // Memorial Day
  if (monthNum === 9 && weekday === 'Monday' && dayNum <= 7) return true; // Labor Day
  if (monthNum === 11 && weekday === 'Thursday' && dayNum >= 22 && dayNum <= 28) return true; // Thanksgiving
  return false;
}

function classifyArea(locationText) {
  const q = String(locationText || '').toLowerCase();
  if (HOUSTON_BELLAIRE_KEYS.some((k) => q.includes(k))) return 'houston_bellaire';
  if (FORT_BEND_KEYS.some((k) => q.includes(k))) return 'fort_bend_south';
  return 'unknown';
}

function getAllowedWindowsForDay(areaGroup, weekday, { allowWeekdayFallback = false, allowWeekendOnly = false } = {}) {
  if (areaGroup === 'houston_bellaire') {
    if (weekday === 'Saturday') return SATURDAY_MORNING_WINDOWS;
    if (allowWeekdayFallback && ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].includes(weekday)) {
      return WEEKDAY_AFTERNOON_WINDOWS;
    }
    return [];
  }

  // Missouri City, Sienna, Sugar Land, Fresno, Richmond, Rosenberg, Pearland
  if (['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].includes(weekday)) {
    if (allowWeekendOnly) return [];
    return WEEKDAY_AFTERNOON_WINDOWS;
  }
  if (weekday === 'Saturday') {
    return WEEKEND_AFTERNOON_WINDOWS;
  }
  return [];
}

async function getValidAccessToken() {
  const tok = await getOAuthToken('markate');
  if (!tok || !tok.access_token) throw new Error('Markate OAuth is not connected yet.');

  const expiresAt = tok.expires_at ? Number(tok.expires_at) : 0;
  if (!expiresAt || Date.now() <= expiresAt - 5 * 60 * 1000) return tok.access_token;

  if (!tok.refresh_token) throw new Error('Markate access token expired and no refresh_token is available.');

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
  if (!res.ok || !data.access_token) throw new Error(`Markate token refresh failed: ${JSON.stringify(data)}`);
  await saveOAuthToken('markate', data);
  return data.access_token;
}

async function markateRequest(path, { method = 'GET', formBody = null } = {}) {
  const token = await getValidAccessToken();
  const headers = { Authorization: `Bearer ${token}`, 'Markate-Version': MARKATE_VERSION };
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
  if (!res.ok) throw new Error(`Markate API ${res.status} on ${path}: ${JSON.stringify(data)}`);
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

async function listEvents(dateStart, dateEnd) {
  const data = await markateRequest(
    `/connect/api/v1/events?date_start=${encodeURIComponent(dateStart)}&date_end=${encodeURIComponent(dateEnd)}`
  );
  return Array.isArray(data?.events) ? data.events : [];
}

async function deleteEvent(eventId) {
  return markateRequest(`/connect/api/v1/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
}

const NEIGHBORHOOD_KEYS = [
  'sugar creek', 'greatwood', 'new territory', 'riverstone', 'sienna',
  'quail valley', 'first colony', 'sweetwater', 'avalon', 'telfair',
  'commonwealth', 'lake olympia', 'brightwater', 'shadow creek', 'silverlake',
];

function extractZip(text) {
  const m = String(text || '').match(/\b(77\d{3})\b/);
  return m ? m[1] : '';
}

function extractNeighborhood(text) {
  const q = String(text || '').toLowerCase();
  return NEIGHBORHOOD_KEYS.find((n) => q.includes(n)) || '';
}

function isSameCloseArea(ev, customerCtx) {
  const evZip = extractZip(`${ev.location?.zip || ''} ${ev.location?.address || ''} ${ev.customer?.display_name || ''}`);
  const evHood = extractNeighborhood(`${ev.location?.address || ''} ${ev.customer?.display_name || ''} ${ev.name || ''}`);
  if (customerCtx.zip && evZip && customerCtx.zip === evZip) return true;
  if (customerCtx.neighborhood && evHood && customerCtx.neighborhood === evHood) return true;
  return false;
}

function isWindowBlocked(dayEvents, winStart, winEnd, customerCtx = {}) {
  const overlapping = dayEvents.filter((ev) => {
    const evStart = toCentralMinutes(ev.datetime_start);
    const evEnd = toCentralMinutes(ev.datetime_end);
    if (evStart === null || evEnd === null) return false;
    return winStart < evEnd && winEnd > evStart;
  });

  if (overlapping.length === 0) return false;

  // Cleaning jobs / work orders / manual blocks always block the slot
  const hasBlockingJob = overlapping.some(
    (ev) =>
      ev.is_type_work_order === true ||
      ev.is_type_blocked === true ||
      (ev.work_order_id && String(ev.work_order_id) !== '0')
  );
  if (hasBlockingJob) return true;

  if (overlapping.length >= 2) return true;

  // 1 existing estimate: only allow a 2nd estimate if same ZIP or same neighborhood (~5 min apart)
  return !isSameCloseArea(overlapping[0], customerCtx);
}

async function getSmartSlots({
  city = '',
  address = '',
  zip = '',
  preferred_day = '',
  after_date = '',
  allow_weekday_for_houston = false,
  weekend_only = false,
  home_at_4pm = false,
} = {}) {
  const locationQuery = `${city} ${address} ${zip}`.toLowerCase().trim();
  const areaGroup = classifyArea(locationQuery);
  const isPearland = locationQuery.includes('pearland') || locationQuery.includes('77581') || locationQuery.includes('77584') || locationQuery.includes('77588');

  if (areaGroup === 'unknown') {
    return {
      slots: [],
      unknown_area: true,
      note: 'Ask the customer for their full street address with city or ZIP before offering slots (or escalate if clearly outside Greater Houston/Fort Bend).',
    };
  }

  const now = new Date();
  const todayParts = getCentralDateParts(now);
  const tomorrowParts = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  let startOffset = 1; // NEVER offer same-day
  if (after_date && after_date > tomorrowParts.ymd) {
    const diffDays = Math.ceil((new Date(`${after_date}T12:00:00Z`) - new Date(`${todayParts.ymd}T12:00:00Z`)) / (24 * 60 * 60 * 1000));
    if (diffDays > 1) startOffset = diffDays;
  }
  const maxOffset = startOffset + 21;
  const startParts = getCentralDateParts(new Date(now.getTime() + startOffset * 24 * 60 * 60 * 1000));
  const endParts = getCentralDateParts(new Date(now.getTime() + maxOffset * 24 * 60 * 60 * 1000));
  const customerCtx = {
    zip: extractZip(`${zip} ${address}`),
    neighborhood: extractNeighborhood(`${city} ${address}`),
  };

  const events = await listEvents(startParts.ymd, endParts.ymd);
  const candidates = [];

  for (let offset = startOffset; offset <= maxOffset; offset++) {
    const d = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const info = getCentralDateParts(d);

    if (after_date && info.ymd < after_date) continue;
    if (isUsHoliday(info.ymd, info.weekday, info.monthNum, info.dayNum)) continue;

    // Pearland: weekday-only (no Saturday/Sunday estimates); if weekend_only requested, offer latest 4:30-5:30pm weekday slot first
    if (isPearland && (info.weekday === 'Saturday' || info.weekday === 'Sunday')) continue;

    let windows = getAllowedWindowsForDay(areaGroup, info.weekday, {
      allowWeekdayFallback: allow_weekday_for_houston,
      allowWeekendOnly: isPearland ? false : weekend_only,
    });
    if (isPearland && weekend_only) {
      windows = WEEKDAY_AFTERNOON_WINDOWS.filter((w) => w.startHour === 16 && w.startMin === 30);
    }
    if (windows.length === 0) continue;

    // Customer offered 3:30-4:30pm who won't be home until 4:00 -> shift weekday window to 4pm-5pm
    if (home_at_4pm && info.weekday !== 'Saturday' && info.weekday !== 'Sunday' && areaGroup !== 'houston_sat') {
      windows = [{ label: 'between 4pm and 5pm', startHour: 16, startMin: 0, endHour: 17, endMin: 0 }];
    }

    const dayEvents = events.filter((ev) => String(ev.datetime_start || '').startsWith(info.ymd));
    let score = 100 - offset; // Soonest valid slot first!

    if (preferred_day && info.weekday.toLowerCase().includes(String(preferred_day).trim().toLowerCase())) {
      score += 50;
    }

    for (const win of windows) {
      const winStart = win.startHour * 60 + win.startMin;
      const winEnd = win.endHour * 60 + win.endMin;

      if (!isWindowBlocked(dayEvents, winStart, winEnd, customerCtx)) {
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
    } else if (chosen.length < 3 && c.ymd !== chosen[chosen.length - 1].ymd) {
      chosen.push(c);
    }
    if (chosen.length === 3) break;
  }

  if (chosen.length === 0) {
    console.log(`[Markate] getSmartSlots location="${locationQuery}" => NO OPEN SLOTS (events=${events.length})`);
    return {
      slots: [],
      no_open_slots: true,
      note: 'All matching area windows are full. Call escalate_to_brandon to see if Brandon can make an exception.',
      events_checked: events.length,
    };
  }

  console.log(`[Markate] getSmartSlots location="${locationQuery}" area=${areaGroup} => slots=${JSON.stringify(chosen.map((c) => c.formatted))}`);
  return {
    slots: chosen.map((c) => c.formatted),
    no_open_slots: false,
    today_date: `${todayParts.weekday}, ${todayParts.monthName} ${formatOrdinal(todayParts.dayNum)}`,
    tomorrow_date: `${tomorrowParts.weekday}, ${tomorrowParts.monthName} ${formatOrdinal(tomorrowParts.dayNum)}`,
    area_group: areaGroup,
    events_checked: events.length,
  };
}

async function lookupBooking({ phone = '', name = '', address = '' } = {}) {
  const now = new Date();
  const startParts = getCentralDateParts(now);
  const endParts = getCentralDateParts(new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000));
  const events = await listEvents(startParts.ymd, endParts.ymd);

  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const cleanName = String(name || '').trim().toLowerCase();
  const cleanAddr = String(address || '').trim().toLowerCase();

  const matches = events.filter((ev) => {
    const evPhone = String(ev.customer?.phone || '').replace(/\D/g, '').slice(-10);
    const evName = String(ev.customer?.display_name || ev.name || '').toLowerCase();
    const evAddr = String(ev.location?.address || '').toLowerCase();
    if (cleanPhone && evPhone === cleanPhone) return true;
    if (cleanName && evName.includes(cleanName)) return true;
    if (cleanAddr && evAddr.includes(cleanAddr)) return true;
    return false;
  });

  return {
    found: matches.length > 0,
    bookings: matches.map((ev) => ({
      event_id: ev.id,
      name: ev.name,
      datetime_start: ev.datetime_start,
      datetime_end: ev.datetime_end,
      address: ev.location?.address || '',
    })),
  };
}

async function findOrCreateCustomer({ first_name, last_name, phone, email, address, zip }) {
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  if (cleanPhone.length >= 7) {
    const res = await markateRequest(`/connect/api/v1/customers?phone=${encodeURIComponent(cleanPhone)}`);
    if (Array.isArray(res?.customers) && res.customers.length > 0) return res.customers[0];
  }

  if (email) {
    const res = await markateRequest(`/connect/api/v1/customers?email=${encodeURIComponent(email)}`);
    if (Array.isArray(res?.customers) && res.customers.length > 0) return res.customers[0];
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
  const currentYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric' }).format(now));
  const currentMonth = Number(new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, month: 'numeric' }).format(now));
  const text = String(selectedSlot || '');

  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const dateMatch = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
  let ymd = null;

  if (dateMatch) {
    const mon = months[dateMatch[1].slice(0, 3).toLowerCase()];
    const day = Number(dateMatch[2]);
    const year = mon < currentMonth ? currentYear + 1 : currentYear;
    const pad = (n) => String(n).padStart(2, '0');
    ymd = `${year}-${pad(mon)}-${pad(day)}`;
  } else {
    const weekdayMatch = text.match(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i);
    for (let offset = 1; offset <= 14; offset++) {
      const info = getCentralDateParts(new Date(now.getTime() + offset * 24 * 60 * 60 * 1000));
      if (weekdayMatch && info.weekday.toLowerCase() === weekdayMatch[1].toLowerCase()) {
        ymd = info.ymd;
        break;
      }
    }
    if (!ymd) ymd = getCentralDateParts(new Date(now.getTime() + 24 * 60 * 60 * 1000)).ymd;
  }

  const timeMatch = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:and|to|-)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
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
  lookupBooking,
  findOrCreateCustomer,
  bookEstimate,
  parseSlotToDatetimes,
};

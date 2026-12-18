const DAY = 86400000;
const idPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
const rowFields = ['id', 'label', 'date', 'daysBefore', 'scheduledSince'];

export function validateAnnual({ events, at, enabledAt }) {
  if (!timestamp(enabledAt) || typeof at !== 'string') throw Error('Annual routines need enabledAt and one HH:mm time.');
  if (!Array.isArray(events) || !events.length || events.length > 100) throw Error('Choose 1 to 100 occasions.');
  const ids = new Set();
  for (const row of events) {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => !rowFields.includes(key))) throw Error('Invalid occasion fields.');
    if (typeof row.id !== 'string' || !idPattern.test(row.id) || ids.has(row.id)) throw Error('Each occasion needs a distinct ID.');
    ids.add(row.id);
    if (typeof row.label !== 'string' || !row.label.trim() || row.label.length > 160 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(row.label)) throw Error('Give each occasion a single-line name.');
    if (typeof row.date !== 'string' || !/^\d\d-\d\d$/.test(row.date) || !reminderDates(row.date, 2000, 0)) throw Error('Use a real month and day, MM-DD.');
    if (!Number.isInteger(row.daysBefore) || row.daysBefore < 0 || row.daysBefore > 365) throw Error('Notice must be 0 to 365 whole days.');
    if (!timestamp(row.scheduledSince)) throw Error('Each occasion needs a scheduledSince timestamp.');
  }
}

export function stampEvents(schedule, rows, at, now) {
  if (!Array.isArray(rows)) throw Error('Occasions must be a list.');
  const existingById = new Map();
  for (const item of schedule.events) {
    if (!existingById.has(item.id)) existingById.set(item.id, item);
  }
  const nowIso = new Date(now).toISOString();
  const sameAt = schedule.at === at;
  return rows.map(row => {
    const old = existingById.get(row.id);
    const unchanged = old && sameAt && old.date === row.date && old.daysBefore === row.daysBefore;
    return { ...row, scheduledSince: unchanged ? old.scheduledSince : nowIso };
  });
}

function reminderDatesFromParts(month, day, year, lead) {
  const occasion = new Date(Date.UTC(year, month - 1, day));
  if (occasion.getUTCMonth() !== month - 1 || occasion.getUTCDate() !== day) return null;
  const reminder = new Date(occasion.getTime() - lead * DAY);
  return { occasion: occasion.toISOString().slice(0, 10), reminder: { year: reminder.getUTCFullYear(), month: reminder.getUTCMonth() + 1, day: reminder.getUTCDate() } };
}

function reminderDates(date, year, lead) {
  const [month, day] = date.split('-').map(Number);
  return reminderDatesFromParts(month, day, year, lead);
}

/** Calendar-year lookup, never a day-by-day scan. Eight years covers the leap gap across a non-leap century. */
export function annualSlots(schedule, today, runs, notBefore, slotAt, years) {
  const admitted = new Set(runs.map(run => run.id));
  const localDate = new Date(Date.UTC(today.year, today.month - 1, today.day)).toISOString().slice(0, 10);
  const baseCutoff = Math.max(Date.parse(schedule.enabledAt), notBefore ? Date.parse(notBefore) : 0);
  const slots = [];
  for (const event of schedule.events) {
    const cutoff = Math.max(Date.parse(event.scheduledSince), baseCutoff);
    const [month, day] = event.date.split('-').map(Number);
    for (let year = today.year; year <= today.year + years; year++) {
      const id = `${schedule.id}:annual:${event.id}:${year}`;
      if (admitted.has(id)) continue;
      const dates = reminderDatesFromParts(month, day, year, event.daysBefore);
      if (!dates || dates.occasion < localDate) continue;
      const slot = slotAt(dates.reminder);
      if (!slot || Date.parse(slot.scheduledAt) <= cutoff) continue;
      slots.push({
        ...slot, id,
        occasion: { id: event.id, label: event.label, date: dates.occasion, daysBefore: event.daysBefore, reminderDate: slot.localDate },
      });
      // Enough for both next-run and the two-month calendar, even with a notice that spans New Year.
      if (dates.reminder.year > today.year + 1) break;
    }
  }
  return slots.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.id.localeCompare(b.id));
}

// dates.js — time-zone aware date helpers.

const formats = new Map(); // by time zone: constructing one is slow

// Calendar date ('YYYY-MM-DD') of an instant as seen in `timeZone`.
function localDate(instant, timeZone = 'UTC') {
  if (!formats.has(timeZone)) {
    formats.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }));
  }
  return formats.get(timeZone).format(new Date(instant));
}

// The UTC instants [start, end) of a local calendar day: 23 or 25 hours long
// across a DST change.
function dayBounds(date, timeZone = 'UTC') {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  const next = new Date(utcMidnight + 86400000).toISOString().slice(0, 10);
  // First whole minute whose local date has reached `day`. Searching, rather than
  // applying an offset, also copes with zones whose midnight is skipped.
  const startOf = (day) => {
    const midnight = Date.parse(`${day}T00:00:00Z`) / 60000;
    let low = midnight - 36 * 60;
    let high = midnight + 36 * 60;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (localDate(mid * 60000, timeZone) < day) low = mid + 1;
      else high = mid;
    }
    return new Date(low * 60000).toISOString();
  };
  return [startOf(date), startOf(next)];
}

module.exports = { localDate, dayBounds };

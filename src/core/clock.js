// clock.js — statistics on times of day (minutes after local midnight), where
// 23:30 and 00:30 are one hour apart.

const DAY = 1440;
const formats = new Map(); // by time zone: constructing one is slow

function clockMinutes(instant, timeZone = 'UTC') {
  if (!formats.has(timeZone)) {
    formats.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric',
    }));
  }
  const parts = Object.fromEntries(formats.get(timeZone)
    .formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}

const finite = (minutes) => minutes.filter((m) => Number.isFinite(m));

// Signed shortest difference a - b, in [-720, 720).
const wrap = (a, b) => ((((a - b + DAY / 2) % DAY) + DAY) % DAY) - DAY / 2;

// Direction of the mean vector; null when the times cancel out.
function circularMean(minutes) {
  const values = finite(minutes);
  let x = 0;
  let y = 0;
  for (const m of values) {
    const angle = (m / DAY) * 2 * Math.PI;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  if (!values.length || Math.hypot(x, y) / values.length < 1e-6) return null;
  return (Math.round((Math.atan2(y, x) / (2 * Math.PI)) * DAY) + DAY) % DAY;
}

function circularSd(minutes) {
  const values = finite(minutes);
  const mean = circularMean(values);
  if (values.length < 2 || mean === null) return null;
  const diffs = values.map((m) => wrap(m, mean));
  const centre = diffs.reduce((sum, d) => sum + d, 0) / diffs.length;
  return Math.sqrt(diffs.reduce((sum, d) => sum + (d - centre) ** 2, 0) / (diffs.length - 1));
}

const clockGap = (a, b) => Math.abs(wrap(a, b));

// 0 = Sunday, for a 'YYYY-MM-DD' calendar date.
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

module.exports = { clockMinutes, circularMean, circularSd, clockGap, weekday };

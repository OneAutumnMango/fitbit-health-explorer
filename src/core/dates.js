// dates.js — time-zone aware date helpers.

// Calendar date ('YYYY-MM-DD') of an instant as seen in `timeZone`.
function localDate(instant, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(instant));
}

module.exports = { localDate };

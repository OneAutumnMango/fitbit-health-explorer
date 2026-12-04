// export.js — stored data as CSV or JSON, produced piece by piece.
const { setImmediate: nextTurn } = require('timers/promises');
const { dayBounds, localDate } = require('./dates');

const PAGE = 5000; // rows per chunk of samples
const RECORD_PAGE = 200; // rows per chunk of other records
const FORMATS = { csv: 'text/csv', json: 'application/json' };

// Spreadsheets run text that starts like a formula; numbers are left alone.
function csvField(value) {
  if (value == null) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = `'${text}`;
  return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// Samples: [kind in the store, columns].
const SAMPLES = {
  'heart-rate': ['hr', ['minute', 'avg', 'min', 'max', 'n']],
  steps: ['steps', ['minute', 'steps']],
  spo2: ['spo2', ['ts', 'value']],
  'hrv-samples': ['hrvSample', ['ts', 'rmssd', 'sdnn']],
};

// Other records: all rows of the local dates [from, to] and the columns. Without
// fixed columns they are the keys found in the rows.
const dated = (rows, { from, to, timeZone }, instant) => rows.filter((row) => {
  if (!from && !to) return true;
  if (!row[instant]) return false;
  const date = localDate(row[instant], timeZone);
  return (!from || date >= from) && (!to || date <= to);
});
// One page per recording; one without samples still has its row.
function* samplesOf(recordings) {
  for (const { waveform, ...recording } of recordings) {
    yield waveform?.length ? waveform.map((value, sample) => ({ ...recording, sample, value })) : [recording];
  }
}

const RECORDS = {
  daily: { rows: (store, { from, to }) => store.getMetricsRange(from, to) },
  scores: { rows: (store, { from, to }) => store.getScoresRange(from, to) },
  sleep: {
    columns: ['date', 'start', 'end', 'durationMin', 'asleepMin', 'toSleepMin', 'afterWakeMin', 'type', 'nap', 'main', 'device', 'stages', 'stageTimeline'],
    rows: (store, { from, to }) => store.getSleepSessions(from, to),
  },
  workouts: {
    columns: ['id', 'type', 'displayName', 'start', 'durationMin', 'activeMin', 'calories', 'distanceM', 'avgHr', 'steps', 'azm', 'zones', 'device'],
    rows: (store, range) => dated(store.getWorkouts({ limit: -1 }).reverse(), range, 'start'),
  },
  body: {
    columns: ['ts', 'weightKg', 'heightCm'],
    rows: (store, range) => dated(store.getBody(), range, 'ts'),
  },
  ecg: {
    columns: ['id', 'start', 'avgHr', 'result', 'samplingHz', 'scaling', 'waveform'],
    rows: (store, range) => dated(store.getEcg().reverse(), range, 'start'),
    // A waveform in one cell is longer than a spreadsheet takes, so CSV has a
    // row per sample.
    csv: { columns: ['id', 'start', 'avgHr', 'result', 'samplingHz', 'scaling', 'sample', 'value'], pages: samplesOf },
  },
  irn: {
    columns: ['id', 'start', 'end', 'windows'],
    rows: (store, range) => dated(store.getIrn().reverse(), range, 'start'),
  },
};

const DATASETS = ['daily', 'scores', 'sleep', 'workouts', 'heart-rate', 'steps', 'spo2', 'hrv-samples', 'body', 'ecg', 'irn'];

function* samplePages(store, kind, { from, to, timeZone }) {
  const range = {
    from: from ? dayBounds(from, timeZone)[0] : '0000-01-01T00:00:00Z',
    to: to ? dayBounds(to, timeZone)[1] : '9999-12-31T00:00:00Z',
  };
  let after = '';
  for (;;) {
    const page = store.getSamplePage(kind, { ...range, after, limit: PAGE });
    if (page.length) yield page;
    if (page.length < PAGE) return;
    after = page.at(-1).ts ?? page.at(-1).minute;
  }
}

function* slices(rows) {
  for (let i = 0; i < rows.length; i += RECORD_PAGE) yield rows.slice(i, i + RECORD_PAGE);
}

// The file as a series of strings. `from` and `to` are optional local dates.
async function* exportChunks(store, { dataset, format, from, to, timeZone }) {
  const range = { from, to, timeZone };
  let columns;
  let pages;
  if (Object.hasOwn(SAMPLES, dataset)) {
    const [kind, names] = SAMPLES[dataset];
    columns = names;
    pages = samplePages(store, kind, range);
  } else {
    const rows = RECORDS[dataset].rows(store, range);
    const shape = (format === 'csv' && RECORDS[dataset].csv) || { columns: RECORDS[dataset].columns, pages: slices };
    columns = shape.columns || [...new Set(['date', ...rows.flatMap((row) => Object.keys(row))])];
    pages = shape.pages(rows);
  }

  // The first page is read before anything is produced, so that a failure to
  // read shows before the download starts.
  const iterator = pages[Symbol.iterator]();
  let step = iterator.next();

  const csv = format === 'csv';
  const line = (values) => `${values.map(csvField).join(',')}\r\n`;
  yield csv ? line(columns) : '[';
  let separator = '';
  for (; !step.done; step = iterator.next()) {
    const page = step.value;
    if (csv) yield page.map((row) => line(columns.map((c) => row[c]))).join('');
    else {
      yield separator + page.map((row) => JSON.stringify(row)).join(',');
      separator = ',';
    }
    await nextTurn(); // let other requests run between chunks
  }
  if (!csv) yield ']';
}

module.exports = { csvField, exportChunks, DATASETS, FORMATS };

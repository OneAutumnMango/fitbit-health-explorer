// api.js — fetch wrapper for the server's JSON API. Failures come back as
// { success: false, message } instead of throwing.
(() => {
  function createApi(fetchFn) {
    async function call(url, options) {
      try { return await (await fetchFn(url, options)).json(); }
      catch (e) { return { success: false, message: e.message }; }
    }
    const post = (url, body = {}) => call(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const days = (value) => `?days=${encodeURIComponent(value)}`;
    // The day that a view ends on; without one the server shows the latest.
    const asOf = (date) => (date ? `&date=${encodeURIComponent(date)}` : '');
    const view = (path) => ({ days: n, date }) => call(path + days(n) + asOf(date));
    const getCachedInsights = view('/api/insights');

    return {
      status: () => call('/api/status'),
      getCachedInsights,
      // Sync with Google now, then read the result.
      getInsights: async (opts) => {
        const synced = await post('/api/sync');
        return synced.success ? getCachedInsights(opts) : synced;
      },
      getSettings: () => call('/api/settings'),
      saveSettings: (settings) => call('/api/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
      }),
      getTrends: view('/api/trends'),
      getSleep: view('/api/sleep'),
      getTraining: view('/api/training'),
      getLongTerm: ({ date }) => call(`/api/long-term${date ? `?date=${encodeURIComponent(date)}` : ''}`),
      getWorkouts: ({ limit, offset, date }) => call(`/api/workouts?limit=${limit}&offset=${offset}${asOf(date)}`),
      getHeatmap: view('/api/heatmap'),
      getBody: view('/api/body'),
      getDay: ({ date }) => call(`/api/day?date=${encodeURIComponent(date)}`),
      getHeartRhythm: () => call('/api/heart-rhythm'),
      getEcg: ({ id }) => call(`/api/heart-rhythm/ecg?id=${encodeURIComponent(id)}`),
      // The browser downloads this address itself.
      exportUrl: (options) => '/api/export?' + new URLSearchParams(
        Object.entries(options).filter(([, value]) => value)).toString(),
      // Fetch the whole file once, so that an error, or a download cut part way,
      // is shown instead of saved.
      fetchExport: async (url, { signal } = {}) => {
        try {
          const res = await fetchFn(url, { signal });
          if (!res.ok) {
            const body = await res.json().catch(() => null);
            return { success: false, message: body?.message || `HTTP ${res.status}` };
          }
          const blob = await res.blob();
          const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1];
          return { success: true, blob, name: name || 'export' };
        } catch (e) { return { success: false, message: e.message }; }
      },
      startAuth: () => call('/api/auth/start'),
      completeAuth: (url) => post('/api/auth/complete', { url }),
      logout: () => post('/api/auth/disconnect'),
      getBackups: () => call('/api/backup'),
      createBackup: () => post('/api/backup'),
    };
  }

  if (typeof module !== 'undefined') module.exports = { createApi };
  else window.healthAPI = createApi(window.fetch.bind(window));
})();

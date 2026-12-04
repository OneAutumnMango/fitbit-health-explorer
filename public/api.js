// api.js — fetch wrapper for the server's JSON API. Failures come back as
// { success: false, message } instead of throwing.
(function () {
  function createApi(fetchFn) {
    async function call(url, options) {
      try { return await (await fetchFn(url, options)).json(); }
      catch (e) { return { success: false, message: e.message }; }
    }
    const post = (url, body = {}) => call(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const days = (value) => `?days=${encodeURIComponent(value)}`;
    const getCachedInsights = ({ days: n }) => call('/api/insights' + days(n));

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
      getTrends: ({ days: n }) => call('/api/trends' + days(n)),
      getSleep: ({ days: n }) => call('/api/sleep' + days(n)),
      getTraining: ({ days: n }) => call('/api/training' + days(n)),
      getWorkouts: ({ limit, offset }) => call(`/api/workouts?limit=${limit}&offset=${offset}`),
      getHeatmap: ({ days: n }) => call('/api/heatmap' + days(n)),
      getBody: ({ days: n }) => call('/api/body' + days(n)),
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
}());

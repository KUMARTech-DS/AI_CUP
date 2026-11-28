/** Shared page helpers (loaded after session.js, before each page's own script). */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeHtml(value) { return esc(value); }

/**
 * Load a third-party library the first time it is needed (not in <head>, so it never blocks first paint).
 * loadLib('leaflet' | 'chartjs' | 'echarts') -> Promise; repeat calls share one request; a failure can be retried.
 */
const LAZY_LIBS = {
  leaflet: { css: ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'], js: ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'], ready: () => !!window.L },
  chartjs: { js: ['https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'], ready: () => !!window.Chart },
  echarts: { js: ['https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js'], ready: () => !!window.echarts },
};
const _libPromises = {};
function loadLib(name) {
  const lib = LAZY_LIBS[name];
  if (!lib) return Promise.reject(new Error('Unknown library: ' + name));
  if (lib.ready()) return Promise.resolve();
  if (_libPromises[name]) return _libPromises[name];
  const loadCss = (href) => new Promise((resolve) => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href;
    l.onload = resolve; l.onerror = resolve; // a missing stylesheet must not block the script
    // Before the page's own styles, so they keep winning (same order as a <link> in <head>).
    document.head.insertBefore(l, document.head.querySelector('link[rel="stylesheet"], style'));
  });
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + name));
    document.head.appendChild(s);
  });
  _libPromises[name] = Promise.all((lib.css || []).map(loadCss)).then(() => lib.js).then((srcs) => srcs.reduce((p, src) => p.then(() => loadScript(src)), Promise.resolve()))
    .catch((e) => { delete _libPromises[name]; throw e; });
  return _libPromises[name];
}

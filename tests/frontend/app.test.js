/* web/app.js: shared escape helper + the on-demand library loader (fake DOM, no browser). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScript } = require('./harness');

function fakeDom() {
  const added = [];
  const el = (tag) => ({ tag, set src(v) { this._src = v; }, get src() { return this._src; }, set href(v) { this._href = v; }, get href() { return this._href; } });
  const document = {
    createElement: el,
    head: {
      insertBefore: (n) => { added.push(n); }, appendChild: (n) => { added.push(n); },
      querySelector: () => null,
    },
  };
  return { document, added };
}
const load = (extra = {}) => { const dom = fakeDom(); const ctx = runScript('app.js', { document: dom.document, ...extra }); return { ctx, added: dom.added }; };
const scripts = (added) => added.filter((n) => n.tag === 'script');

test('esc escapes the five HTML characters and tolerates null/0', () => {
  const { ctx } = load();
  assert.equal(ctx.esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(ctx.esc(null), ''); assert.equal(ctx.esc(0), '0'); assert.equal(ctx.escapeHtml('<'), '&lt;');
});

test('loadLib rejects an unknown library and skips one that is already loaded', async () => {
  const { ctx, added } = load();
  await assert.rejects(ctx.loadLib('nope'), /Unknown library/);
  ctx.window.Chart = function Chart() {};
  await ctx.loadLib('chartjs');
  assert.equal(added.length, 0, 'no <script> added when window.Chart exists');
});

test('concurrent loadLib calls share one request and resolve on load', async () => {
  const { ctx, added } = load();
  const a = ctx.loadLib('echarts'), b = ctx.loadLib('echarts');
  await new Promise((r) => setImmediate(r));
  assert.equal(scripts(added).length, 1);
  assert.match(scripts(added)[0].src, /echarts@5\.5\.1/);
  scripts(added)[0].onload();
  await Promise.all([a, b]);
});

test('leaflet loads its stylesheet first, then the script; a failed load can be retried', async () => {
  const { ctx, added } = load();
  const p = ctx.loadLib('leaflet');
  await new Promise((r) => setImmediate(r));
  const css = added.filter((n) => n.tag === 'link');
  assert.equal(css.length, 1); assert.equal(scripts(added).length, 0, 'script waits for the css');
  css[0].onload();
  await new Promise((r) => setImmediate(r));
  assert.equal(scripts(added).length, 1);
  scripts(added)[0].onerror();
  await assert.rejects(p, /Could not load leaflet/);
  const again = ctx.loadLib('leaflet');   // cache was cleared: a new attempt is made
  await new Promise((r) => setImmediate(r));
  assert.ok(added.filter((n) => n.tag === 'link').length >= 2);
  added.filter((n) => n.tag === 'link').pop().onload();
  await new Promise((r) => setImmediate(r));
  scripts(added).pop().onload();
  await again;
});

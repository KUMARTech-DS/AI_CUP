/* Page-level checks: every page's inline JS parses, markup is sane, and the pure helpers
   embedded in the pages behave (tested in place, extracted from the inline scripts). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { read, inlineScripts, pageHelpers, PAGES } = require('./harness');

const XSS = `<img src=x onerror="alert('1')">&`;
const XSS_SAFE = '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;';

for (const page of PAGES) {
  test(`${page}: inline scripts parse`, () => {
    for (const { code, line } of inlineScripts(page)) {
      assert.doesNotThrow(() => new vm.Script(code, { filename: `${page}:${line}` }), `<script> at line ${line}`);
    }
  });

  test(`${page}: no duplicate ids or merge-conflict markers`, () => {
    const src = read(page);
    const seen = new Set();
    const dupes = [...src.matchAll(/\bid="([^"$]+)"/g)].map((m) => m[1]).filter((id) => seen.has(id) || !seen.add(id));
    assert.deepEqual(dupes, []);
    assert.doesNotMatch(src, /^(<<<<<<<|>>>>>>>) /m);
  });
}

test('pages load the shared session + config scripts before their own code', () => {
  for (const page of PAGES) {
    const src = read(page);
    const cfg = src.indexOf('src="./config.js"'), ses = src.indexOf('src="./session.js"');
    assert.ok(cfg > -1 && ses > cfg, `${page}: config.js then session.js`);
    const firstInline = src.search(/<script(?![^>]*\bsrc=)[^>]*>/);
    assert.ok(firstInline === -1 || firstInline > ses, `${page}: inline code runs after session.js`);
  }
});

test('pages that escape HTML load the shared app.js after session.js', () => {
  for (const page of ['admin.html', 'campaigns.html', 'geo.html', 'ads_lab.html', 'style_assistant.html']) {
    const src = read(page);
    const ses = src.indexOf('src="./session.js"'), app = src.indexOf('src="./app.js"');
    assert.ok(app > ses && ses > -1, `${page}: app.js after session.js`);
    assert.doesNotMatch(src, /\bconst esc\b|function esc\(/, `${page}: no private copy of esc`);
  }
});

test('every page escapes HTML the same way', () => {
  const helpers = [
    ['admin.html', 'esc'], ['campaigns.html', 'esc'], ['geo.html', 'esc'],
    ['ads_lab.html', 'esc'], ['style_assistant.html', 'escapeHtml'],
  ];
  for (const [page, name] of helpers) {
    const fn = pageHelpers(page, [...new Set(['esc', name])])[name]; // esc / escapeHtml live in shared app.js
    assert.equal(fn(XSS), XSS_SAFE, `${page} ${name}`);
    assert.equal(fn(null), '', `${page} ${name}(null)`);
    assert.equal(fn(0), '0', `${page} ${name}(0)`);
  }
});

test('shell clean-URL paths match the server routes', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'command_center', 'main.py'), 'utf8');
  const server = JSON.parse(main.match(/SHELL_PATHS = \(([^)]*)\)/)[1].replace(/'/g, '"').replace(/^/, '[').replace(/,?\s*$/, ']'));
  const location = { pathname: '/' };
  const shell = pageHelpers('index.html', ['TAB_PATHS', 'tabFromPath'], { location });
  assert.deepEqual([...Object.values(shell.TAB_PATHS)].sort(), [...server].sort());
  for (const [tab, seg] of Object.entries(shell.TAB_PATHS)) {
    for (const p of [`/${seg}`, `/${seg}/`, `/${seg.toUpperCase()}`]) {
      location.pathname = p;
      assert.equal(shell.tabFromPath(), tab, p);
    }
  }
  for (const p of ['/', '/index.html', '/unknown', '/geo/extra']) {
    location.pathname = p;
    assert.equal(shell.tabFromPath(), '', p);
  }
});

test('geo: haversineKm and norm01', () => {
  const { haversineKm, norm01 } = pageHelpers('geo.html', ['haversineKm', 'norm01']);
  assert.equal(haversineKm(12.97, 77.59, 12.97, 77.59), 0);
  assert.ok(Math.abs(haversineKm(12, 77, 13, 77) - 111.2) < 0.1, '1° latitude ≈ 111.2 km');
  // MG Road → Koramangala, Bengaluru: about 4.5 km, the size the 4 km guardrail works at
  const km = haversineKm(12.9756, 77.6050, 12.9352, 77.6245);
  assert.ok(km > 4.5 && km < 5.2, String(km));

  const n = norm01([10, 20, NaN, 30]);
  assert.deepEqual([n(10), n(20), n(30)], [0, 0.5, 1]);
  assert.equal(norm01([])(5), 0);
  assert.equal(norm01([7, 7])(7), 1, 'all-equal positive values rank as top');
  assert.equal(norm01([0, 0])(0), 0);
});

test('ads lab: audience value normalisation and formatting', () => {
  const h = pageHelpers('ads_lab.html', ['normal', 'normalizedGender', 'normalizedValue', 'fmtDuration']);
  assert.equal(h.normal('  Smart_Casual--Wear  '), 'smart casual wear');
  for (const g of ['F', 'female', 'Women']) assert.equal(h.normalizedGender(g), 'f');
  for (const g of ['m', 'MALE', 'men']) assert.equal(h.normalizedGender(g), 'm');
  assert.equal(h.normalizedGender('Unisex'), 'u');
  assert.equal(h.normalizedValue('pin_code', '560034.0'), '560034');
  assert.equal(h.normalizedValue('pin_code', 560034), '560034');
  assert.equal(h.normalizedValue('fabric', 'Pure_Cotton'), 'pure cotton');

  assert.equal(h.fmtDuration(-5), '0s');
  assert.equal(h.fmtDuration('abc'), '0s');
  assert.equal(h.fmtDuration(59.4), '59s');
  assert.equal(h.fmtDuration(60), '1 min');
  assert.equal(h.fmtDuration(3725), '1h 02m');
});

test('campaigns: links, slugs and audience labels', () => {
  const h = pageHelpers('campaigns.html', [
    'slug', 'stripUtm', 'splitList', 'displayGender', 'defaultName', 'statusLabel', 'localDay',
  ]);
  assert.equal(h.stripUtm('https://shop.example/p?utm_source=x&page=2&UTM_medium=y'), 'https://shop.example/p?page=2');
  assert.equal(h.stripUtm('https://shop.example/p?utm_source=x'), 'https://shop.example/p');
  assert.equal(h.stripUtm('  not a url '), 'not a url');
  assert.equal(h.stripUtm(null), '');

  assert.equal(h.slug('Diwali Sale — 50% Off!'), 'diwali-sale-50-off');
  assert.equal(h.slug('***'), 'campaign');
  assert.equal(h.slug('x'.repeat(80)).length, 48);

  assert.equal(h.displayGender('m, F'), 'Male, Female');
  assert.equal(h.displayGender(''), 'All genders');
  assert.equal(h.defaultName({ brand_name: 'Acme', pin_codes: ['560034'], rfm_segment: 'Champions' }), 'Acme · 560034 · Champions');
  assert.equal(h.defaultName({ pin_codes: ['1', '2', '3'] }), 'Brand · 3 PINs');
  assert.equal(h.defaultName({}), 'Brand · All PINs');

  assert.equal(h.statusLabel('launched'), 'Running');
  assert.equal(h.statusLabel('mystery'), 'mystery');
  assert.equal(h.localDay('garbage-value'), 'garbage-va');
  assert.match(h.localDay('2026-10-18T10:00:00'), /^2026-10-18$/);
});

test('ads lab: ranking status + carousel are the main screen; upload + filters live in a glass pop-up', () => {
  const src = read('ads_lab.html');
  const at = (id) => src.indexOf(`id="${id}"`);
  const main = ['stepJob', 'stepRanking', 'stepRunMode'].map(at);
  assert.ok(main.every((i) => i > -1) && [...main].sort((a, b) => a - b).join() === main.join(), 'job status, then carousel, then launch bar');
  const modal = at('runModal'), end = src.indexOf('id="createdModal"');
  assert.ok(modal > at('stepRunMode'), 'the pop-up comes after the main screen in the document');
  for (const id of ['stepUpload', 'dropzone', 'thumbs', 'stepSetup', 'filterBrand', 'filterArea', 'filterRfm', 'runButton']) {
    assert.ok(at(id) > modal && at(id) < end, `${id} is inside the pop-up`);
  }
  assert.ok(at('dropzone') < at('filterBrand') && at('filterBrand') < at('runButton'), 'upload on top, filters below, run button last');
  assert.equal(at('sidebar'), -1, 'no left rail');
  assert.match(src, /id="openRunModal"/, 'a header button reopens the pop-up');
});

test('ads lab: starting a run collapses the pop-up and shows the live ranking', () => {
  const js = read('js/ads_lab.js');
  assert.match(js, /function openRunModal/);
  assert.match(js, /function closeRunModal/);
  assert.match(js, /renderJob\(data\.job\);[\s\S]{0,260}closeRunModal\(\{ restoreFocus: false \}\)/, 'closes once the job is accepted');
  assert.match(js, /if \(!rememberedJob\(\)\) openRunModal\(\)/, 'opens first unless a job is already running');
});

test('ads lab: while a job runs the carousel shows the uploaded images, ranks only after completion', () => {
  const js = read('js/ads_lab.js');
  assert.match(js, /function showPendingDeck/);
  assert.match(js, /pending: true/);
  assert.match(js, /scrollToStep\('stepJob'\)/, 'submit scrolls to the live status');
  assert.doesNotMatch(js, /\bsetSidebar\b/, 'sidebar logic removed');
});

test('campaigns preview: In-app is the default first screen, lists ranked SKUs, has a Try it on 3D button', () => {
  const js = read('js/campaigns.js');
  assert.match(js, /const PV_ORDER = \['in_app', /, 'In-app is first (1P campaigns run on SuffAI)');
  assert.match(js, /\.sort\(\(a, b\) => \(\(a\.rank \|\| 999\) - \(b\.rank \|\| 999\)\)/, 'rail is ordered by rank');
  assert.match(js, /\.slice\(0, IN_APP_RAIL\)/, 'rail is capped, not limited to the picked creatives');
  assert.match(js, /data-t3d=/);
  assert.match(js, /Try it on 3D/);
  assert.match(js, /Preview only\./, 'the 3D view says it is a preview');
});

test('campaigns: a Create & run campaign card sits right after step 5, above the "Why run it" section', () => {
  const src = read('campaigns.html');
  const at = (s) => src.indexOf(s);
  assert.ok(at('id="s5"') > -1 && at('id="startBar"') > at('id="s5"'), 'start bar follows step 5');
  assert.ok(at('id="startBar"') < at('Why Run It as a 1P Campaign'), 'and comes before the comparison section');
  assert.match(src, /id="launchBtn2"[^>]*>[^<]*<i[^>]*><\/i> Create &amp; run campaign/);
});

test('ads lab: only JPG/PNG are accepted (HEIC refused with a clear message) and at least 3 SKU images are required', () => {
  const js = read('js/ads_lab.js'), html = read('ads_lab.html');
  const { isHeic, isAllowedImage } = pageHelpers('ads_lab.html', ['isHeic', 'isAllowedImage']);
  const f = (name, type) => ({ name, type });
  assert.equal(isAllowedImage(f('a.jpg', 'image/jpeg')), true);
  assert.equal(isAllowedImage(f('a.PNG', 'image/png')), true);
  assert.equal(isAllowedImage(f('a.jpeg', '')), true, 'type missing: judged by extension');
  assert.equal(isAllowedImage(f('IMG_0224.heic', 'image/heic')), false);
  assert.equal(isAllowedImage(f('IMG_0224.heic', '')), false);
  assert.equal(isAllowedImage(f('a.webp', 'image/webp')), false);
  assert.equal(isAllowedImage(f('a.gif', 'image/gif')), false);
  assert.equal(isHeic(f('IMG_1.HEIC', '')), true);
  assert.equal(isHeic(f('x', 'image/heif')), true);
  assert.equal(isHeic(f('a.png', 'image/png')), false);
  assert.match(js, /const MIN_SKUS = 3;/);
  assert.match(js, /iPhone HEIC photos are not supported/);
  assert.match(js, /state\.assets\.length >= MIN_SKUS/, 'the run is blocked below the minimum');
  assert.match(html, /accept="image\/jpeg,image\/png,\.jpg,\.jpeg,\.png"/);
  assert.doesNotMatch(html, /\.heic/i, 'the file picker does not offer HEIC');
});

test('AURA chat: paperclip takes JPG/PNG only (HEIC refused with a clear message), same as Ads Lab', () => {
  const html = read('index.html'), js = read('js/index.js');
  assert.match(html, /id="chatFile" type="file" accept="image\/jpeg,image\/png,\.jpg,\.jpeg,\.png"/);
  assert.doesNotMatch(html.match(/id="chatFile"[^>]*>/)[0], /webp|heic/i);
  assert.match(js, /iPhone HEIC photos are not supported/);
  assert.match(js, /\(JPG or PNG, at least 3\)/);
  assert.doesNotMatch(js, /JPEG, PNG or WebP/);
});

test('ads lab + AURA: a tracked job closes the pop-up, and a rejected pick disarms the auto-run', () => {
  const js = read('js/ads_lab.js');
  assert.match(js, /t === 'track_job'[\s\S]{0,300}closeRunModal\(\{ restoreFocus: false \}\)/, 'AURA starting a job closes the glass window');
  assert.match(js, /if \(!chosen\.length\) \{ agentAutoRunAfterFiles = false;/, 'nothing usable picked: auto-run is cleared');
});

test('campaigns: the required Headline starts filled, with the same wording AURA uses', () => {
  const { defaultHeadline } = pageHelpers('campaigns.html', ['defaultHeadline']);
  assert.equal(defaultHeadline({ attributes: { name: 'kurta' } }), 'New kurta picked for you');
  assert.equal(defaultHeadline({ attributes: { name: '  jeans ' } }), 'New jeans picked for you');
  assert.equal(defaultHeadline({ attributes: {} }), 'New styles picked for you');
  assert.equal(defaultHeadline(undefined), 'New styles picked for you');
  assert.ok(defaultHeadline({ attributes: { name: 'x'.repeat(200) } }).length <= 90, 'stays inside the 90-character limit');
  const js = read('js/campaigns.js');
  assert.match(js, /headAuto = !creative\.headline;/, 'a saved headline is kept, an empty one is generated');
  assert.match(js, /function renderAll\(\) \{\s*syncAutoHeadline\(\);/, 'the default follows the hero creative');
  assert.match(js, /if \(e\.target\.id === 'fHead'\) headAuto = false;/, 'typing takes over');
});

test('AURA chat has a New chat button that resets the conversation here and on the server', () => {
  const html = read('index.html'), js = read('js/index.js');
  const tools = html.match(/<div class="chat-tools">[\s\S]*?<\/div>/)[0];
  assert.ok(tools.indexOf('id="chatNew"') > -1 && tools.indexOf('id="chatNew"') < tools.indexOf('id="chatSize"'), 'first tool, before expand');
  assert.match(tools, /id="chatNew" aria-label="Start a new chat" title="New chat"/);
  assert.match(js, /fetch\('\/v1\/agent\/reset', \{\s*method: 'POST'/, 'tells the server to forget the conversation');
  assert.match(js, /chatEpoch\+\+/, 'a reply still on its way is dropped');
  assert.match(js, /if \(epoch !== chatEpoch\) return;/);
  assert.match(js, /stagedFiles = \[\];\s*renderStagedChips\(\);\s*document\.getElementById\('chatLog'\)\.innerHTML = chatWelcomeHTML;/, 'attached images cleared, welcome screen restored');
  assert.match(js, /function wireChatSuggestions\(\)/, 'suggestion buttons are wired again after the reset');
  assert.match(js, /document\.getElementById\('chatNew'\)\.addEventListener\('click', newChat\);/);
});

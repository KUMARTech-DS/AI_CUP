    'use strict';
    const $ = (id) => document.getElementById(id);
    const apiBase = () => (window.DASHBOARD_API || '').replace(/\/$/, '');
    const endpoint = (path) => apiBase() + path;
    const session = SuffaiSession.getSession() || {};
    const CHANNELS = {
      in_app: { name: 'In-app', ic: 'fa-solid fa-mobile-screen', sub: 'Style Assistant feed · CPM-based' },
      whatsapp: { name: 'WhatsApp', ic: 'fa-brands fa-whatsapp', sub: '₹0.80 / message · simulated' },
      sms: { name: 'SMS', ic: 'fa-solid fa-comment-sms', sub: '₹0.20 / message · simulated' },
    };
    // Preview-only phone screens: not deliverable by the campaign API yet
    const PREVIEW_ONLY = { email: 'Email', push: 'Push' };
    const PV_NAMES = { ...Object.fromEntries(Object.entries(CHANNELS).map(([k, c]) => [k, c.name])), ...PREVIEW_ONLY };
    const OBJECTIVES = [
      ['awareness', 'Awareness', 'Reach most of the audience'],
      ['consideration', 'Consideration', 'Drive product views and clicks'],
      ['conversion', 'Conversion', 'Fewer, higher-intent customers'],
    ];
    const EDITABLE = ['ranked', 'configured', 'exported'];
    const MAX_CREATIVES = 6;
    const IN_APP_RAIL = 6; // ranked SKUs shown in the in-app preview feed
    const state = {
      campaigns: [], histPage: 1, current: null, skus: [], thumbs: {}, rec: null, estimate: null,
      sourceContext: null, busy: false, pollTimer: null,
      picked: [], focus: null, mode: 'best', channels: ['in_app'], preview: 'in_app',
    };

    const inr = (v) => v == null || v === '' || !Number.isFinite(Number(v)) ? '—' : '₹' + Math.round(Number(v)).toLocaleString('en-IN');
    const num = (v) => v == null || v === '' || !Number.isFinite(Number(v)) ? '—' : Math.round(Number(v)).toLocaleString('en-IN');
    const pct = (v, d = 2) => v == null || v === '' ? '—' : Number(v).toFixed(d) + '%';
    const roas = (v) => v == null || v === '' ? '—' : Number(v).toFixed(1) + 'x';
    const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'campaign';
    function toast(msg, ic = 'fa-circle-check') {
      const t = $('toast'); t.innerHTML = `<i class="fa-solid ${ic}"></i><span>${esc(msg)}</span>`;
      t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 3600);
    }
    function goTab(tab, href) {
      if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'open-tab', tab }, location.origin);
      else location.href = href;
    }
    async function api(path, opts = {}) {
      let res;
      try {
        res = await fetch(endpoint(path), {
          ...opts,
          headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...SuffaiSession.authHeaders() },
        });
      } catch (_) {
        throw Object.assign(new Error('Could not reach the server. Check your connection and try again.'), { status: 0 });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(SuffaiSession.formatApiDetail(data && data.detail, 'Request failed (HTTP ' + res.status + ')')), { status: res.status });
      return data;
    }
    // 503 = no campaign database behind this backend; 0 = network down. Both mean "storage offline", not "you did something wrong".
    const storageOffline = (e) => e && (e.status === 503 || e.status === 0);
    const scrollBehavior = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
    // created_at is an ISO timestamp; show / filter by the viewer's local calendar day, not the UTC one.
    function localDay(v) {
      const d = v ? new Date(v) : null;
      if (!d || isNaN(d)) return String(v || '').slice(0, 10);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    // Remove utm_* params properly (a regex on the raw string broke links like ?utm_source=x&page=2).
    function stripUtm(raw) {
      const s = String(raw || '').trim();
      if (!s) return '';
      try {
        const u = new URL(s);
        [...u.searchParams.keys()].filter(k => /^utm_/i.test(k)).forEach(k => u.searchParams.delete(k));
        return u.toString().replace(/\?$/, '');
      } catch (_) { return s; }
    }
    const splitList = (v) => String(v ?? '').split(',').map(s => s.trim()).filter(Boolean);
    function displayGender(g) {
      const parts = splitList(g);
      return parts.length ? parts.map(p => p.toLowerCase().startsWith('m') ? 'Male' : p.toLowerCase().startsWith('f') ? 'Female' : p).join(', ') : 'All genders';
    }
    function audienceParts(c) {
      const pins = c.pin_codes || [];
      return [pins.length ? (pins.length <= 2 ? 'PIN ' + pins.join(', ') : pins.length + ' PINs') : 'No PIN',
        c.age_group || 'All ages', displayGender(c.gender), c.rfm_segment || 'All RFM'];
    }
    function defaultName(c) {
      const pins = c.pin_codes || [];
      return `${c.brand_name || 'Brand'} · ${!pins.length ? 'All PINs' : pins.length <= 2 ? pins.join(', ') : pins.length + ' PINs'}${c.rfm_segment ? ' · ' + c.rfm_segment : ''}`;
    }
    /* Headline is required, so it starts filled: the same wording AURA uses ("New <garment> picked for you"), built from
       the hero creative's garment type. It follows the hero until the user types their own headline. */
    const defaultHeadline = (sku) => `New ${String(((sku && sku.attributes) || {}).name || '').trim() || 'styles'} picked for you`.slice(0, 90);
    let headAuto = true; // true while the headline is the generated one (never overwrite what the user typed)
    function syncAutoHeadline() {
      if (!headAuto || $('configFields').disabled) return;
      const h = $('fHead'), v = defaultHeadline(skuById(state.focus || state.picked[0]));
      if (h.value !== v) h.value = v;
    }
    const campaignTitle = (c) => c.campaign_name || defaultName(c);
    const statusLabel = (s) => ({ draft: 'Draft', processing: 'Ranking…', ranked: 'Draft · Needs Setup', configured: 'Draft · Needs Setup', launched: 'Running', exported: 'Exported · Draft for 1P', ignored: 'Discarded', error: 'Error' }[s] || s);
    function todayIso() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function defaultTemplates(brand, name) {
      const n = (name || 'our new collection').trim();
      return {
        whatsapp: `Hi {first_name}! ${brand} picked styles from ${n} that match your wardrobe. Tap to see your picks: {link}`,
        sms: `${brand}: styles picked for you from ${n}. See them: {link}`,
      };
    }
    const editable = () => !!(state.current && EDITABLE.includes(state.current.status));
    const usable = (s) => s.extract_ok && s.process_status !== 'failed' && s.process_status !== 'pending';
    const skuScore = (s) => s.rank_score != null ? Math.round(Number(s.rank_score)) : (s.pin_fit != null ? Math.round(Number(s.pin_fit) * 100) : null);
    const skuById = (id) => state.skus.find(s => s.sku_uuid === id);
    const brandName = () => (state.current && state.current.brand_name) || session.brand_name || 'Your brand';

    function garmentImg(kind, c1, c2, o) {
      const body = {
        shirt: 'M72 50L48 62L34 150L50 155L62 98V206H138V98L150 155L166 150L152 62L128 50L112 50L100 70L88 50Z',
        skirt: 'M70 70H130L164 206Q100 222 36 206Z',
        tee: 'M76 50L44 66L56 98L70 90V202H130V90L144 98L156 66L124 50Q100 68 76 50Z',
        dress: 'M82 50Q100 62 118 50L124 104L160 210Q100 224 40 210L76 104Z',
      }[kind];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 230"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
        <path d="M100 40v-9a8 8 0 1 1 8-8" fill="none" stroke="#9C8B94" stroke-width="3" stroke-linecap="round"/><path d="M56 56Q100 34 144 56" fill="none" stroke="#9A6534" stroke-width="7" stroke-linecap="round"/>
        <path d="${body}" fill="url(#g)" stroke="${o}" stroke-width="1.6" stroke-linejoin="round"/>${kind === 'skirt' ? `<path d="M70 58H130V70H70Z" fill="${c2}" stroke="${o}"/>` : ''}</svg>`;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }
    const SAMPLE_CAMPAIGN = { brand_name: 'Your brand', pin_codes: ['560102'], age_group: '25-34', gender: 'F', rfm_segment: 'Loyal', est_audience: null, status: 'sample', channels: ['in_app', 'whatsapp'] };
    const SAMPLE_SKUS = [
      ['linen-shirt-beige.jpg', 94, 'shirt', '#F6EAD7', '#E0C9A8', '#8C7052', 'Beige', 'Shirt'],
      ['pleated-skirt-mustard.jpg', 90, 'skirt', '#E8BC5A', '#B9852A', '#6E4C10', 'Mustard', 'Skirt'],
      ['graphic-tee-rose.jpg', 86, 'tee', '#EDC3CF', '#C98FA2', '#8E5368', 'Rose', 'T-Shirt'],
      ['wrap-dress-burgundy.jpg', 81, 'dress', '#9A3657', '#5E1A33', '#3D0F21', 'Burgundy', 'Dress'],
    ].map(([name, score, kind, c1, c2, o, color, commodity], i) => ({
      sku_uuid: 'sample-' + i, original_filename: name, extract_ok: true, process_status: 'done', rank: i + 1, rank_score: score,
      attributes: { color, name: commodity }, thumb: garmentImg(kind, c1, c2, o),
    }));

    /* Ads Lab hands over local thumbnails for the campaign it just opened; used when the API has no signed image URL. */
    function readThumbs(campaignId) {
      try {
        const h = JSON.parse(localStorage.getItem('suffai_1p_handoff') || 'null');
        if (!h || h.campaign_id !== campaignId || !Array.isArray(h.creatives)) return {};
        return Object.fromEntries(h.creatives.filter(c => c.thumb).map(c => [String(c.name).toLowerCase(), c.thumb]));
      } catch (_) { return {}; }
    }
    const brokenImgs = new Set(); // signed URLs that failed (expired / unreachable): fall back instead of retrying
    const thumbOf = (s) => {
      if (!s) return '';
      const url = s.image_url && !brokenImgs.has(s.image_url) ? s.image_url : '';
      return s.thumb || url || state.thumbs[String(s.original_filename || '').toLowerCase()] || '';
    };
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (img.tagName !== 'IMG' || !(state.skus || []).some(s => s.image_url === img.getAttribute('src'))) return;
      brokenImgs.add(img.getAttribute('src'));
      renderCreatives(); renderPreview();
    }, true);

    /* ---------- Campaign list ---------- */
    async function loadCampaigns() {
      try {
        const data = await api('/v1/ads-lab/campaigns?limit=200');
        state.campaigns = (data.campaigns || []).filter(c => c.status !== 'ignored');
        refreshHistOptions();
        renderHistory();
        renderInsights();
        if (state.current) {
          const fresh = state.campaigns.find(c => c.campaign_id === state.current.campaign_id);
          if (fresh && fresh.status !== state.current.status) loadCampaign(fresh.campaign_id);
        } else if (!loadsInFlight && state.campaigns.length && state.campaigns[0].campaign_id !== autoOpened) {
          // Showing the sample but the brand has campaigns (opened directly, or one was just created / discarded):
          // open the newest. Tried once per campaign so a failing load doesn't repeat on every refresh.
          autoOpened = state.campaigns[0].campaign_id;
          loadCampaign(autoOpened);
        }
        clearTimeout(state.pollTimer);
        if (state.campaigns.some(c => c.status === 'processing')) state.pollTimer = setTimeout(loadCampaigns, 10000);
      } catch (e) {
        clearTimeout(state.pollTimer);
        $('histCount').textContent = '—';
        $('histPager').innerHTML = '';
        const offline = storageOffline(e);
        $('histBody').innerHTML = `<tr><td colspan="7" class="empty-row"><div class="unavail">
          <i class="fa-solid ${offline ? 'fa-database' : 'fa-triangle-exclamation'}" aria-hidden="true"></i>
          <b>${offline ? 'Campaign history is unavailable right now' : 'Could not load your campaigns'}</b>
          <span>${offline ? 'Campaign storage isn’t connected to this server. You can still explore the sample campaign above.' : esc(e.message)}</span>
          <button type="button" class="link" data-retry="1">Try again</button></div></td></tr>`;
        $('insNote').textContent = 'Insights appear once campaign history is available.';
        $('insBody').hidden = true; $('insEmpty').hidden = true;
      }
    }
    /* ---------- History filters (multi-select dropdowns + created-date range) ---------- */
    const HIST_PAGE = 10;
    const STATUS_GROUPS = { Draft: ['draft', 'ranked', 'configured'], Ranking: ['processing'], Running: ['launched'], Exported: ['exported'], Error: ['error'] };
    const statusGroup = (s) => Object.keys(STATUS_GROUPS).find(k => STATUS_GROUPS[k].includes(s)) || s;
    const chanName = (ch) => CHANNELS[ch]?.name || ch;
    function msRender(id, label, options) {
      const el = $(id);
      const keep = new Set(msValues(id)), wasOpen = el.open; // the 10s poll re-renders: keep the dropdown open
      el.dataset.label = label;
      el.innerHTML = '<summary></summary><div class="ms-pop">' + (options.length
        ? (options.length > 1 ? '<label class="opt all"><input type="checkbox" data-all="1" /> Select All</label>' : '')
          + options.map(o => `<label class="opt"><input type="checkbox" value="${esc(o)}"${keep.has(o) ? ' checked' : ''} /> ${esc(o)}</label>`).join('')
        : '<div class="empty-row" style="padding:8px">No options</div>') + '</div>';
      el.querySelectorAll('input:not([data-all])').forEach(i => i.addEventListener('change', () => { msSummary(el); applyHistFilters(); }));
      const all = el.querySelector('input[data-all]');
      if (all) all.addEventListener('change', () => {
        el.querySelectorAll('input:not([data-all])').forEach(i => { i.checked = all.checked; });
        msSummary(el); applyHistFilters();
      });
      msSummary(el);
      el.open = wasOpen && options.length > 0;
    }
    function msSummary(el) {
      if (!el.querySelector('summary')) return; // not rendered yet (campaign list failed to load)
      const vals = msValues(el.id);
      const total = el.querySelectorAll('input:not([data-all])').length;
      const all = el.querySelector('input[data-all]');
      if (all) { all.checked = total > 0 && vals.length === total; all.indeterminate = vals.length > 0 && vals.length < total; }
      el.querySelector('summary').textContent = !vals.length ? 'All ' + el.dataset.label
        : (total > 1 && vals.length === total) ? 'All selected (' + total + ')'
        : (vals.length <= 2 ? vals.join(', ') : vals.length + ' selected');
    }
    function msValues(id) { return [...document.querySelectorAll('#' + id + ' input:not([data-all]):checked')].map(i => i.value); }
    const uniqSorted = (vals) => [...new Set(vals.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
    function refreshHistOptions() {
      const cs = state.campaigns;
      const brands = uniqSorted(cs.map(c => c.brand_name));
      $('hfBrandWrap').hidden = brands.length < 2;
      msRender('hfBrand', 'brands', brands);
      msRender('hfStatus', 'statuses', Object.keys(STATUS_GROUPS).filter(g => cs.some(c => statusGroup(c.status) === g)));
      msRender('hfPin', 'PINs', uniqSorted(cs.flatMap(c => c.pin_codes || [])));
      msRender('hfChannel', 'channels', uniqSorted(cs.flatMap(c => (c.channels || []).map(chanName))));
      msRender('hfRfm', 'segments', uniqSorted(cs.flatMap(c => splitList(c.rfm_segment).length ? splitList(c.rfm_segment) : ['All RFM'])));
    }
    function filteredCampaigns() {
      const set = (id) => new Set(msValues(id));
      const brand = set('hfBrand'), status = set('hfStatus'), pin = set('hfPin'), chan = set('hfChannel'), rfm = set('hfRfm');
      const from = $('hfFrom').value, to = $('hfTo').value;
      return state.campaigns.filter(c => {
        const day = localDay(c.created_at);
        return (!brand.size || brand.has(c.brand_name))
          && (!status.size || status.has(statusGroup(c.status)))
          && (!pin.size || (c.pin_codes || []).some(p => pin.has(p)))
          && (!chan.size || (c.channels || []).some(ch => chan.has(chanName(ch))))
          && (!rfm.size || (splitList(c.rfm_segment).length ? splitList(c.rfm_segment) : ['All RFM']).some(r => rfm.has(r)))
          && (!from || (day && day >= from))
          && (!to || (day && day <= to));
      });
    }
    function applyHistFilters() { state.histPage = 1; renderHistory(); renderInsights(); }

    /* ---------- Campaign insights (aggregate of filtered running campaigns) ---------- */
    const insCharts = {};
    function insChart(key, config) {
      if (insCharts[key]) { insCharts[key].destroy(); delete insCharts[key]; }
      if (!config) return;
      if (!window.Chart) { loadLib('chartjs').then(() => insChart(key, config)).catch(() => {}); return; }
      insCharts[key] = new Chart($(key), config);
    }
    const n0 = (v) => Number.isFinite(Number(v)) ? Number(v) : 0;
    const shortName = (c) => { const t = campaignTitle(c); return t.length > 26 ? t.slice(0, 25) + '…' : t; };
    function renderInsights() {
      const matching = filteredCampaigns();
      const running = matching.filter(c => c.status === 'launched' && c.impact);
      $('insNote').textContent = `${running.length} running campaign${running.length === 1 ? '' : 's'} of ${matching.length} matching the filters above. Nothing is delivered to customers; all figures are simulated.`;
      const empty = !running.length;
      $('insBody').hidden = empty;
      $('insEmpty').hidden = !empty;
      if (empty) { Object.keys(insCharts).forEach(k => insChart(k, null)); return; }

      const t = { spend: 0, revenue: 0, reach: 0, impressions: 0, clicks: 0, conversions: 0, liftW: 0 };
      running.forEach(c => {
        const i = c.impact;
        ['spend', 'revenue', 'reach', 'impressions', 'clicks', 'conversions'].forEach(k => { t[k] += n0(i[k]); });
        t.liftW += n0(i.lift) * n0(i.spend);
      });
      const ratio = (a, b) => b > 0 ? a / b : null;
      const tiles = [
        ['Spend', inr(t.spend)], ['Revenue', inr(t.revenue)], ['ROAS', roas(ratio(t.revenue, t.spend))],
        ['Reach', num(t.reach)], ['Impressions', num(t.impressions)], ['Clicks', num(t.clicks)],
        ['CTR', pct(ratio(t.clicks * 100, t.impressions))], ['Conversions', num(t.conversions)],
        ['CVR', pct(ratio(t.conversions * 100, t.clicks))], ['Avg Lift', pct(ratio(t.liftW, t.spend), 1)],
      ];
      $('insTiles').innerHTML = tiles.map(([l, v]) => `<div class="tile"><span>${esc(l)}</span><b>${esc(v)}</b><small>Simulated</small></div>`).join('');

      const base = {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } } },
        scales: { x: { ticks: { font: { size: 9 } }, grid: { display: false } }, y: { ticks: { font: { size: 9 } } } },
      };
      const byRoas = running.slice().sort((a, b) => n0(b.impact.roas) - n0(a.impact.roas)).slice(0, 10);
      insChart('insRoas', {
        type: 'bar',
        data: { labels: byRoas.map(shortName), datasets: [{ label: 'ROAS (x)', data: byRoas.map(c => n0(c.impact.roas)), backgroundColor: '#6B3A55', borderRadius: 4 }] },
        options: { ...base, indexAxis: 'y', plugins: { legend: { display: false } },
          scales: { x: { ticks: { font: { size: 9 } } }, y: { ticks: { font: { size: 10 } }, grid: { display: false } } } },
      });
      const recent = running.slice(0, 10);
      insChart('insRevSpend', {
        type: 'bar',
        data: { labels: recent.map(shortName), datasets: [
          { label: 'Revenue', data: recent.map(c => n0(c.impact.revenue)), backgroundColor: '#6B3A55' },
          { label: 'Spend', data: recent.map(c => n0(c.impact.spend)), backgroundColor: '#C9A24A' },
        ] },
        options: base,
      });
      const chRev = {};
      running.forEach(c => {
        const br = c.impact.channel_breakdown || {};
        const entries = Object.keys(br).length ? Object.entries(br) : [['in_app', c.impact]];
        entries.forEach(([ch, r]) => { chRev[ch] = (chRev[ch] || 0) + n0(r.revenue); });
      });
      const chKeys = Object.keys(chRev);
      const palette = ['#6B3A55', '#25D366', '#C9A24A', '#7D8FB3', '#B5838D'];
      insChart('insChannels', chKeys.length ? {
        type: 'doughnut',
        data: { labels: chKeys.map(chanName), datasets: [{ data: chKeys.map(k => Math.round(chRev[k])), backgroundColor: chKeys.map((_, k) => palette[k % palette.length]) }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10 } } } } },
      } : null);
      const mix = {};
      matching.forEach(c => { const g = statusGroup(c.status); mix[g] = (mix[g] || 0) + 1; });
      const mixKeys = Object.keys(mix);
      const statusColor = { Running: '#1F6B45', Draft: '#C9A24A', Ranking: '#E8C46A', Exported: '#5B4B8A', Error: '#A3301F' };
      insChart('insStatus', {
        type: 'doughnut',
        data: { labels: mixKeys, datasets: [{ data: mixKeys.map(k => mix[k]), backgroundColor: mixKeys.map(k => statusColor[k] || '#7D8FB3') }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10 } } } } },
      });
    }
    function renderHistPager(total) {
      const pages = Math.max(1, Math.ceil(total / HIST_PAGE));
      $('histPager').innerHTML = total > HIST_PAGE
        ? `<span>Page ${state.histPage} of ${pages}</span>
           <button type="button" data-hp="${state.histPage - 1}"${state.histPage <= 1 ? ' disabled' : ''}>Previous</button>
           <button type="button" data-hp="${state.histPage + 1}"${state.histPage >= pages ? ' disabled' : ''}>Next</button>`
        : '';
    }

    function renderHistory() {
      const matching = filteredCampaigns();
      const pages = Math.max(1, Math.ceil(matching.length / HIST_PAGE));
      state.histPage = Math.min(Math.max(1, state.histPage), pages);
      const rows = matching.slice((state.histPage - 1) * HIST_PAGE, state.histPage * HIST_PAGE);
      $('histCount').textContent = matching.length === state.campaigns.length ? matching.length : `${matching.length} of ${state.campaigns.length}`;
      renderHistPager(matching.length);
      $('histBody').innerHTML = rows.length ? rows.map(c => {
        const active = state.current && state.current.campaign_id === c.campaign_id;
        const chans = (c.channels || []).map(ch => CHANNELS[ch]?.name || ch).join(', ') || '—';
        const i = c.impact || {};
        return `<tr class="${active ? 'active' : ''}">
          <td><b>${esc(campaignTitle(c))}</b><div style="font-size:11px;color:var(--muted)">${esc(localDay(c.created_at))}</div></td>
          <td style="max-width:260px">${esc(audienceParts(c).join(' · '))}</td>
          <td>${esc(chans)}</td>
          <td>${esc(c.sku_count ?? 0)}</td>
          <td class="mono">${esc(c.budget_inr ? inr(c.budget_inr) : '—')}${c.status === 'launched' && i.roas != null ? `<div style="font-size:10.5px;color:#1F6B45" title="Simulated">ROAS ${esc(roas(i.roas))}</div>` : ''}</td>
          <td><span class="st ${esc(c.status)}">${esc(statusLabel(c.status))}</span></td>
          <td><div class="row-act"><button type="button" data-load="${esc(c.campaign_id)}">${c.status === 'launched' ? 'Track' : 'Open'}</button></div></td>
        </tr>`;
      }).join('') : `<tr><td colspan="7" class="empty-row">${state.campaigns.length ? 'No campaigns match these filters.' : 'No campaigns yet. Create one from Ads Lab.'}</td></tr>`;
      renderHero();
    }
    function renderHero() {
      const running = state.campaigns.filter(c => c.status === 'launched');
      const c = state.current;
      if (c) {
        $('heroTitle').textContent = campaignTitle(c);
        $('heroSub').textContent = `${c.brand_name || brandName()} · ${audienceParts(c).join(' × ')}`;
        const ok = state.skus.filter(usable);
        const best = Math.max(...ok.map(skuScore).filter(Number.isFinite));
        $('hsCustomers').textContent = num(c.est_audience);
        $('hsCreatives').textContent = ok.length;
        $('hsBest').textContent = Number.isFinite(best) ? `${best}/100` : '—';
      } else {
        $('heroTitle').textContent = running.length ? `${running.length} campaign${running.length === 1 ? '' : 's'} running` : "You don't have any active campaigns yet";
        $('heroSub').textContent = 'Rank SKUs in Ads Lab, then reach that audience on In-app, WhatsApp and SMS.';
        // don't leave a discarded campaign's numbers in the hero
        $('hsCustomers').textContent = '—'; $('hsCreatives').textContent = '0'; $('hsBest').textContent = '—';
      }
      $('heroMatrixWrap').hidden = running.length > 0;
    }
    $('histBody').addEventListener('click', (e) => {
      if (e.target.closest('[data-retry]')) { $('histBody').innerHTML = '<tr><td colspan="7" class="empty-row">Loading campaigns…</td></tr>'; loadCampaigns(); return; }
      const b = e.target.closest('[data-load]');
      if (!b) return;
      const row = state.campaigns.find(c => c.campaign_id === b.dataset.load);
      if (row && row.status === 'launched') loadCampaign(b.dataset.load, null, { focus: 'analysis' });
      else { loadCampaign(b.dataset.load); window.scrollTo({ top: 0, behavior: scrollBehavior() }); }
    });

    /* ---------- Load + fill ---------- */
    let loadSeq = 0, loadsInFlight = 0, autoOpened = null;
    async function loadCampaign(id, sourceContext, opts) {
      if (!id) return;
      const seq = ++loadSeq; // a slower, older response must not overwrite the campaign the user picked last
      loadsInFlight++;
      try {
        const data = await api('/v1/ads-lab/campaigns/' + encodeURIComponent(id));
        if (seq !== loadSeq) return;
        if (sourceContext && typeof sourceContext === 'object') state.sourceContext = sourceContext;
        const c = data.campaign || {};
        if (!state.current || state.current.campaign_id !== c.campaign_id) {
          if (!sourceContext) state.sourceContext = c.source_context || readStoredSource(c.campaign_id);
          state.rec = null;
          state.estimate = null;
        }
        state.current = c;
        state.skus = (Array.isArray(data.skus) ? data.skus : []).slice().sort((a, b) => (a.rank || 999) - (b.rank || 999));
        state.thumbs = readThumbs(c.campaign_id);
        autoOpened = null; // only a failed auto-open is remembered
        endBoot();
        fillStudio(c);
        renderHistory();
        publishContext();
        if (opts && opts.focus === 'analysis') requestAnimationFrame(focusAnalysis);
      } catch (e) {
        if (seq !== loadSeq) return;
        endBoot();
        toast(storageOffline(e) ? 'Campaign storage is unavailable right now.' + (state.current ? '' : ' Showing the sample campaign.') : e.message, 'fa-triangle-exclamation');
      } finally {
        loadsInFlight--;
      }
    }
    function endBoot() {
      if (!document.body.classList.contains('booting')) return;
      document.body.classList.remove('booting');
      syncPreviewTabs(); // the active channel is read from the layout, which was empty while hidden
    }
    function readStoredSource(id) {
      try { const raw = sessionStorage.getItem('suffai_campaign_source_' + id); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
    }

    function showSample() {
      state.current = null;
      state.skus = SAMPLE_SKUS;
      state.thumbs = {};
      state.rec = null; state.estimate = null; state.sourceContext = null;
      $('noDraft').hidden = false;
      fillStudio(SAMPLE_CAMPAIGN);
      $('configFields').disabled = false; // let people play with the sample
      $('fName').value = 'Your brand · Loyal';
      $('fHead').value = 'New beige shirts picked for you';
      headAuto = false;
      $('campaignBudget').value = 25000;
      $('actionBar').hidden = false;
      $('launchBtn').innerHTML = '<i class="fa-solid fa-rocket"></i> Create &amp; run campaign';
      ['saveBtn', 'discardBtn'].forEach(id => { $(id).disabled = true; $(id).title = 'Available for a real campaign'; });
      renderRecommendation(null, 'Sample — the recommended budget appears for a real campaign.');
      renderAll();
    }

    function fillStudio(c) {
      // drop any in-flight recommendation / estimate for the previous campaign
      recSeq++; estSeq++; clearTimeout(recTimer); clearTimeout(estTimer);
      $('noDraft').hidden = c.status !== 'sample';
      $('launchBtn').innerHTML = '<i class="fa-solid fa-rocket"></i> Create &amp; run campaign';
      ['saveBtn', 'discardBtn'].forEach(id => { $(id).disabled = false; $(id).title = ''; });
      const brand = c.brand_name || brandName();
      const icons = ['fa-location-dot', 'fa-cake-candles', 'fa-venus-mars', 'fa-gem'];
      $('audChips').innerHTML = [`<span class="chip"><i class="fa-solid fa-tag"></i>${esc(brand)}</span>`]
        .concat(audienceParts(c).map((p, i) => `<span class="chip"><i class="fa-solid ${icons[i]}"></i>${esc(p)}</span>`))
        .concat([`<span class="chip"><i class="fa-solid fa-users"></i>${c.status === 'sample' ? 'Sample audience' : esc(num(c.est_audience)) + ' customers'}</span>`])
        .join('');
      $('statusPill').className = 'st st-head ' + c.status;
      $('statusPill').textContent = c.status === 'sample' ? 'Sample' : statusLabel(c.status);
      const src = state.sourceContext;
      $('sourceNote').hidden = !src;
      $('sourceNote').textContent = src ? 'From Geo: ' + (src.insight || 'opportunity carried over from the Geo tab.') : '';
      $('processingNote').hidden = c.status !== 'processing';
      $('errorNote').hidden = c.status !== 'error';

      const creative = c.creative && typeof c.creative === 'object' ? c.creative : {};
      const ok = state.skus.filter(usable).map(s => s.sku_uuid);
      const saved = (c.selected_sku_ids || []).filter(id => ok.includes(id));
      state.mode = creative.delivery_mode === 'ab' && saved.length > 1 ? 'ab' : 'best';
      const hero = ok.includes(creative.hero_sku_id) ? creative.hero_sku_id : (saved[0] || ok[0] || null);
      state.picked = state.mode === 'ab' ? saved : (hero ? [hero] : []);
      state.focus = hero;
      state.channels = (c.channels && c.channels.length ? c.channels : ['in_app']).filter(ch => CHANNELS[ch]);

      document.querySelectorAll('input[name="objective"]').forEach(r => { r.checked = r.value === (c.objective || 'consideration'); });
      const tpl = { ...defaultTemplates(brand, c.campaign_name), ...(c.message_template || {}) };
      $('fName').value = c.campaign_name || defaultName(c);
      headAuto = !creative.headline;
      $('fHead').value = creative.headline || defaultHeadline(skuById(hero));
      $('fWa').value = tpl.whatsapp || '';
      $('fSms').value = tpl.sms || '';
      $('fCta').value = creative.cta || 'Shop now';
      $('fCode').value = creative.offer_code || '';
      $('fUrl').value = stripUtm(creative.landing_url);
      $('fUtm').checked = creative.utm !== false;
      $('fCap').value = creative.frequency_cap || '3d';
      if (!$('fCap').value) $('fCap').value = '3d'; // unknown saved cap: no option selected would break the summary
      $('fQuiet').checked = creative.quiet_hours !== false;
      $('campaignDays').value = c.duration_days || 14;
      // a draft saved days ago may carry a start date that is now in the past: move it to today
      const savedStart = c.start_date ? String(c.start_date).slice(0, 10) : '';
      $('campaignStart').value = savedStart && (savedStart >= todayIso() || !EDITABLE.includes(c.status)) ? savedStart : todayIso();
      $('campaignStart').min = EDITABLE.includes(c.status) || c.status === 'sample' ? todayIso() : '';
      $('campaignBudget').value = c.budget_inr != null ? Math.round(Number(c.budget_inr)) : '';
      clearFieldErrs();

      const canEdit = editable();
      $('configFields').disabled = !canEdit;
      $('actionBar').hidden = !canEdit;
      $('rankingBar').hidden = c.status !== 'processing';
      renderAnalysis(c);
      renderCreatives(); renderChannels(); renderAll();
      if (canEdit) fetchRecommendation(c.budget_inr == null);
      else { renderRecommendation(null); $('estimateGrid').innerHTML = ''; $('estimateChannels').innerHTML = ''; $('estimateStatus').textContent = ''; }
      if (canEdit && c.status === 'exported') toast('Exported for 3P. You can still run it on SuffAI.', 'fa-circle-info');
    }

    /* ---------- Creatives ---------- */
    function renderCreatives() {
      $('crGrid').innerHTML = state.skus.length ? state.skus.map(s => {
        const ok = usable(s), on = state.picked.includes(s.sku_uuid), focus = on && s.sku_uuid === state.focus;
        const score = skuScore(s), a = s.attributes || {}, thumb = thumbOf(s);
        const sub = ok ? (score == null ? 'not scored' : `fit ${score}/100`) : (s.process_status === 'pending' ? 'pending' : 'failed');
        return `<button type="button" class="ctile ${focus ? 'focus' : ''}" data-id="${esc(s.sku_uuid)}" aria-pressed="${on}" ${ok ? '' : 'disabled'} title="${esc([a.color, a.pattern, a.name || a.commodity].filter(Boolean).join(' · '))}">${focus ? '<span class="eye"><i class="fa-regular fa-eye"></i> In Preview</span>' : ''}
          <div class="img">${thumb ? `<img src="${esc(thumb)}" alt="">` : '<i class="fa-solid fa-shirt"></i>'}</div>
          <span class="badge">#${esc(s.rank ?? '—')}</span><span class="tick"><i class="fa-solid fa-check"></i></span>
          <div class="meta"><b>${esc(s.original_filename || 'SKU')}</b><span>${esc(sub)}</span></div>
        </button>`;
      }).join('') : '<p class="hint">No SKUs in this campaign.</p>';
      $('crCount').textContent = state.mode === 'ab' ? `${state.picked.length} selected · 2 to ${MAX_CREATIVES}` : 'Pick one creative';
      const letters = 'ABCDEF';
      $('pvVars').innerHTML = state.mode === 'ab' && state.picked.length > 1
        ? state.picked.map((id, i) => `<button type="button" data-var="${esc(id)}" aria-pressed="${id === state.focus}" title="${esc(skuById(id)?.original_filename || '')}">${letters[i]}</button>`).join('') : '';
      document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
      const first = skuById(state.picked[0]);
      $('modeHint').textContent = state.mode === 'ab'
        ? (state.picked.length > 1 ? `The audience is split evenly across ${state.picked.length} creatives. Tap a selected creative to preview it; tap it again to remove it.` : 'Pick at least two creatives to A/B test.')
        : (first ? `Everyone gets “${first.original_filename}”. Tap another creative to switch.` : 'Tap a creative to send it.');
    }
    const rankOrder = (a, b) => (skuById(a)?.rank || 999) - (skuById(b)?.rank || 999);
    $('crGrid').addEventListener('click', (e) => {
      const t = e.target.closest('.ctile'); if (!t || t.disabled) return;
      const id = t.dataset.id, i = state.picked.indexOf(id);
      if (state.mode === 'best') { state.picked = [id]; state.focus = id; }
      else if (i >= 0 && state.focus !== id) state.focus = id;
      else if (i >= 0) { state.picked.splice(i, 1); state.focus = state.picked[0] || null; }
      else if (state.picked.length >= MAX_CREATIVES) { toast(`You can pick up to ${MAX_CREATIVES} creatives per campaign.`, 'fa-circle-info'); return; }
      else { state.picked.push(id); state.focus = id; }
      state.picked.sort(rankOrder);
      renderCreatives(); renderAll();
    });
    document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
      if (state.mode === b.dataset.mode || $('configFields').disabled) return;
      state.mode = b.dataset.mode;
      if (state.mode === 'best') state.picked = state.focus ? [state.focus] : state.picked.slice(0, 1);
      else if (state.picked.length < 2) { // start the test with the next best-ranked creative
        const next = state.skus.find(s => usable(s) && !state.picked.includes(s.sku_uuid));
        if (next) state.picked.push(next.sku_uuid);
        state.picked.sort(rankOrder);
      }
      state.focus = state.picked.includes(state.focus) ? state.focus : state.picked[0];
      renderCreatives(); renderAll();
    }));
    $('pvVars').addEventListener('click', (e) => { const v = e.target.closest('[data-var]'); if (!v) return; state.focus = v.dataset.var; renderCreatives(); renderPreview(); });

    /* ---------- Objective + channels ---------- */
    $('objGroup').innerHTML = OBJECTIVES.map(([v, label, sub]) =>
      `<label class="radio"><input type="radio" name="objective" value="${v}" ${v === 'consideration' ? 'checked' : ''}><span><b style="display:block;font-size:13px">${label}</b><span style="font-size:10.5px;color:var(--muted)">${sub}</span></span></label>`).join('');
    const selectedObjective = () => (document.querySelector('input[name="objective"]:checked') || {}).value || 'consideration';
    function renderChannels() {
      $('chGrid').innerHTML = Object.entries(CHANNELS).map(([k, c]) =>
        `<button type="button" class="chtile" data-ch="${k}" aria-pressed="${state.channels.includes(k)}"><span class="ic"><i class="${c.ic}"></i></span><span><b>${c.name}</b><span>${c.sub}</span></span></button>`).join('');
      $('eChannels').textContent = state.channels.length ? '' : 'Select at least one channel.';
      $('waWrap').hidden = !state.channels.includes('whatsapp');
      $('smsWrap').hidden = !state.channels.includes('sms');
    }
    $('chGrid').addEventListener('click', (e) => {
      const t = e.target.closest('.chtile'); if (!t) return;
      const k = t.dataset.ch, i = state.channels.indexOf(k);
      if (i >= 0) state.channels.splice(i, 1); else state.channels.push(k);
      state.channels.sort((a, b) => Object.keys(CHANNELS).indexOf(a) - Object.keys(CHANNELS).indexOf(b));
      renderChannels(); renderAll(); scheduleRecommendation();
      showChannel(k); // land the phone on the channel you just touched
    });
    $('pvTabs').addEventListener('click', (e) => { const t = e.target.closest('[data-pv]'); if (t) showChannel(t.dataset.pv); });

    /* ---------- Link ---------- */
    function finalUrl() {
      const raw = $('fUrl').value.trim();
      if (!raw) return '';
      try {
        const u = new URL(raw);
        if (!/^https?:$/.test(u.protocol)) return '';
        if ($('fUtm').checked) {
          u.searchParams.set('utm_source', 'suffai');
          u.searchParams.set('utm_medium', state.channels.length > 1 ? 'multi' : (state.channels[0] || 'in_app'));
          u.searchParams.set('utm_campaign', slug($('fName').value));
        }
        return u.toString();
      } catch (_) { return ''; }
    }

    /* ---------- Preview ---------- */
    function fill(text) {
      return String(text || '').replace(/\{first_name\}/g, 'Ananya').replace(/\{brand\}/g, brandName()).replace(/\{link\}/g, 'suff.ai/' + slug($('fName').value).slice(0, 10));
    }
    function previewHTML(ch) {
      const s = skuById(state.focus) || skuById(state.picked[0]) || state.skus[0];
      const imgOf = (x) => thumbOf(x) ? `<img class="pv-img" src="${esc(thumbOf(x))}" alt="">` : '<div class="pv-img"></div>';
      const img = imgOf(s);
      const brand = esc(brandName()), initial = esc(brandName().charAt(0).toUpperCase());
      const head = esc($('fHead').value || 'Your headline'), cta = esc($('fCta').value || 'Shop now');
      const codeV = esc($('fCode').value.trim().toUpperCase());
      const code = codeV ? `\nUse code ${codeV}` : '';
      const t = new Date();
      const body = esc(fill($('fWa').value || $('fSms').value) || 'Your message');
      const hhmm = t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?[ap]m/i, '');
      const sbar = (fg, bg = 'transparent') => `<div class="sbar" style="--sb:${fg};--sbg:${bg}"><span>${hhmm}</span><span><i class="fa-solid fa-signal"></i><i class="fa-solid fa-wifi"></i><i class="fa-solid fa-battery-three-quarters"></i></span></div>`;
      if (ch === 'email') return `<div class="scr" style="background:#fff">${sbar('#111', '#fff')}
        <div class="apphd"><i class="fa-solid fa-chevron-left" style="color:#1A56C4"></i><span style="color:#1A56C4">Inbox</span><span class="ico"><i class="fa-regular fa-folder"></i><i class="fa-regular fa-trash-can"></i><i class="fa-regular fa-envelope"></i></span></div>
        <div class="pv-body" style="padding-top:0"><div class="em-subj">${head}<span class="pv-tag">Promotions</span></div>
          <div class="em-from"><span class="em-av">${initial}</span><div><b>${brand}</b><div style="font-size:10px;color:#888">to me · ${hhmm}</div></div></div>
          <div class="em-card">${img}<h4>${head}</h4><p>${body}${code}</p><span class="pv-cta">${cta}</span></div>
          <div class="em-foot">You're receiving this because you shop with ${brand}. Unsubscribe</div></div></div>`;
      if (ch === 'push') return `<div class="scr"><div class="lock">${sbar('#fff')}
        <div class="lk"><i class="fa-solid fa-lock"></i></div><div class="date">${t.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
        <div class="time">${hhmm}</div>
        <div class="ntf"><span class="app"><i class="fa-solid fa-bag-shopping"></i></span><div style="flex:1;min-width:0"><b>${head}</b><p>${body}</p></div>${thumbOf(s) ? `<img src="${esc(thumbOf(s))}" alt="">` : ''}</div>
        <div class="ntf"><span class="app"></span><div style="flex:1"><b>&nbsp;</b><p>&nbsp;</p></div></div>
        <div class="lock-btns"><span><i class="fa-solid fa-lightbulb"></i></span><span><i class="fa-solid fa-camera"></i></span></div></div></div>`;
      if (ch === 'whatsapp') return `<div class="scr">${sbar('#111', '#fff')}
        <div class="wa-head"><i class="fa-solid fa-chevron-left" style="color:#128C7E"></i><span class="av">${initial}</span><div><b>${brand}</b><small>Business account <i class="fa-solid fa-circle-check" style="color:#25D366"></i></small></div><span class="ico"><i class="fa-solid fa-video"></i><i class="fa-solid fa-phone"></i></span></div>
        <div class="wa-chat"><span class="day">Today</span><div class="bubble">${img}<div class="txt"><b>${head}</b>\n${esc(fill($('fWa').value) || 'Your WhatsApp message')}${code}<span class="meta-t">${hhmm}</span></div></div><span class="wa-btn"><i class="fa-solid fa-arrow-up-right-from-square"></i> ${cta}</span></div>
        <div class="inputbar"><i class="fa-solid fa-plus"></i><span>Message</span><i class="fa-solid fa-microphone"></i></div></div>`;
      if (ch === 'sms') return `<div class="scr">${sbar('#111', 'rgba(250,250,252,.95)')}
        <div class="sms-head"><span class="sms-av">${initial}</span><b>${brand} <i class="fa-solid fa-chevron-right" style="font-size:8px;color:#999"></i></b></div>
        <div class="sms-chat"><span class="day" style="box-shadow:none;background:none">Text Message · Today ${hhmm}</span><div class="bubble">${esc(fill($('fSms').value) || 'Your SMS message')}${code}</div></div>
        <div class="inputbar"><i class="fa-solid fa-camera" style="color:#8e8e93"></i><span>Text Message</span><i class="fa-solid fa-microphone" style="color:#8e8e93"></i></div></div>`;
      // In-app: the brand's own app home, campaign as the hero banner + picked-for-you rail
      const c = state.current || {};
      const area = esc((c.pin_codes || [])[0] ? 'PIN ' + c.pin_codes[0] : 'Your area');
      // The feed rail lists the best-ranked SKUs for this audience (up to IN_APP_RAIL), not only the 1-2 chosen as creatives.
      const ranked = state.skus.filter(usable).slice()
        .sort((a, b) => ((a.rank || 999) - (b.rank || 999)) || ((skuScore(b) ?? -1) - (skuScore(a) ?? -1)))
        .slice(0, IN_APP_RAIL);
      const picks = ranked.length ? ranked : state.picked.map(skuById).filter(Boolean);
      return `<div class="scr">
        <div class="ah">${sbar('#fff')}<div class="ah-row"><span class="ah-av">AN</span><div><b>Ananya</b><small><i class="fa-solid fa-location-dot"></i> ${area} <i class="fa-solid fa-chevron-down" style="font-size:8px"></i></small></div>
          <span class="ah-ico"><span><i class="fa-regular fa-heart"></i></span><span><i class="fa-solid fa-bag-shopping"></i></span><span><i class="fa-regular fa-bell"></i></span></span></div></div>
        <div class="ah-body">
          <div class="banner"><div><h4>${head}</h4><p>Styles picked for you by ${brand}.</p>${codeV ? `<span class="code">${codeV}</span><br>` : ''}<span class="pv-cta">${cta}</span></div>${img}</div>
          <div class="chips2"><span><i class="b">%</i>View Coupons<i class="fa-solid fa-chevron-right"></i></span><span><i class="b">%</i>Refer &amp; Earn<i class="fa-solid fa-chevron-right"></i></span></div>
          <p class="sec-t">Picked for You</p>
          <div class="pgrid">${(picks.length ? picks : [s || {}]).map(x => `<div class="pcard"><span class="pc-rank">#${esc(x.rank ?? '—')}</span>${imgOf(x)}<div><b>${esc(x.original_filename || 'Your SKU')}</b><small>${skuScore(x) == null ? cta : 'Fit ' + skuScore(x) + '/100'}</small><button type="button" class="t3d" data-t3d="${esc(x.sku_uuid || '')}" aria-label="Try it on 3D: ${esc(x.original_filename || 'this SKU')}"><i class="fa-solid fa-cube" aria-hidden="true"></i> Try it on 3D</button></div></div>`).join('')}</div>
        </div>
        <div class="tabbar"><i class="fa-solid fa-house on"></i><i class="fa-solid fa-magnifying-glass"></i><i class="fa-solid fa-bag-shopping"></i><i class="fa-regular fa-user"></i></div></div>`;
    }
    const PV_ORDER = ['in_app', 'email', 'whatsapp', 'sms', 'push']; // In-app first: a 1P campaign runs on SuffAI
    const modeClass = (ch) => PREVIEW_ONLY[ch] ? 'off soon' : (state.channels.includes(ch) ? '' : 'off');
    // Update in place: replacing the nodes on every keystroke re-decodes the images and replays the fade-in, so the phone blinks.
    function patchChildren(from, to) {
      const olds = Array.from(from.childNodes), news = Array.from(to.childNodes);
      news.forEach((n, i) => {
        const o = olds[i];
        if (!o) from.appendChild(n);
        else if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) from.replaceChild(n, o);
        else if (o.nodeType !== Node.ELEMENT_NODE) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; }
        else {
          for (const a of Array.from(o.attributes)) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
          for (const a of Array.from(n.attributes)) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
          patchChildren(o, n);
        }
      });
      olds.slice(news.length).forEach(o => o.remove());
    }
    function patchHTML(el, html) {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      patchChildren(el, tpl.content);
    }
    function renderPreview() {
      const feed = $('screen'), top = feed.scrollTop;
      patchHTML(feed, PV_ORDER.map(ch => `<section class="mode ${modeClass(ch)}" data-mode="${ch}" aria-label="${PV_NAMES[ch]} preview">${previewHTML(ch)}</section>`).join(''));
      feed.scrollTop = top; // keep the reader's place while they type
      syncPreviewTabs();
    }
    function syncPreviewTabs() {
      const feed = $('screen'), modes = Array.from(feed.children);
      const cur = modes.reduce((acc, m) => (m.offsetTop <= feed.scrollTop + 60 ? m : acc), modes[0]);
      if (cur) state.preview = cur.dataset.mode;
      patchHTML($('pvTabs'), PV_ORDER.map(k => `<button type="button" role="tab" data-pv="${k}" class="${state.channels.includes(k) ? 'inc' : ''}" aria-selected="${k === state.preview}">${PV_NAMES[k]}</button>`).join(''));
      feed.parentElement.style.setProperty('--hi', state.preview === 'push' ? '#fff' : '#111');
      const n = PV_ORDER.indexOf(state.preview) + 1, len = $('fSms').value.length;
      $('pvNote').textContent = `${PV_NAMES[state.preview]} · ${n} of ${PV_ORDER.length}`
        + (state.preview === 'sms' ? ` · ≈ ${Math.max(1, Math.ceil(len / 160))} SMS segment${len > 160 ? 's' : ''}, no images` : '')
        + (PREVIEW_ONLY[state.preview] ? ' · preview only, not sent by SuffAI yet' : state.channels.includes(state.preview) ? '' : ' · not in this campaign') + ' · scroll the phone for every channel';
    }
    /* ---------- "Try it on 3D": preview-only turntable of a SKU, drawn inside the phone ---------- */
    let t3dClose = null;
    function open3D(skuId, opener) {
      const sku = skuById(skuId) || state.skus[0];
      if (!sku || t3dClose) return;
      const src = thumbOf(sku), name = sku.original_filename || 'Your SKU';
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const face = (cls) => src ? `<img class="t3d-face ${cls}" src="${esc(src)}" alt="" draggable="false">` : `<div class="t3d-face ${cls} t3d-ph"><i class="fa-solid fa-shirt"></i></div>`;
      const m = document.createElement('div');
      m.className = 't3d-modal'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', `Try it on 3D: ${name}`);
      m.innerHTML = `<div class="t3d-card">
          <button type="button" class="t3d-x" aria-label="Close 3D preview"><i class="fa-solid fa-xmark"></i></button>
          <p class="t3d-eyebrow"><i class="fa-solid fa-cube"></i> Try it on 3D</p>
          <h4>${esc(name)}</h4>
          <div class="t3d-stage" tabindex="0" aria-label="3D turntable. Drag, or use the left and right arrow keys, to rotate.">
            <div class="t3d-obj">${face('front')}${face('back')}</div><span class="t3d-shadow" aria-hidden="true"></span>
          </div>
          <p class="t3d-hint">Drag to rotate${reduce ? ' · ← →' : ''}</p>
          <p class="t3d-note">Preview only. A body-fitted 3D try-on isn't connected yet; this turns the uploaded image.</p>
        </div>`;
      const host = $('screen').parentElement; // .screen: outside the re-rendered feed, so typing never wipes it
      host.appendChild(m);
      const obj = m.querySelector('.t3d-obj'), stage = m.querySelector('.t3d-stage');
      let angle = 24, spin = !reduce, drag = null, raf = 0, last = 0;
      const paint = () => { obj.style.transform = `rotateY(${angle}deg)`; };
      const tick = (t) => { if (spin && last) angle += (t - last) * 0.03; last = t; paint(); raf = requestAnimationFrame(tick); };
      raf = requestAnimationFrame(tick);
      stage.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, a: angle }; spin = false; stage.setPointerCapture(e.pointerId); });
      stage.addEventListener('pointermove', (e) => { if (drag) { angle = drag.a + (e.clientX - drag.x) * 0.9; paint(); } });
      stage.addEventListener('pointerup', () => { drag = null; });
      stage.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') { angle -= 15; spin = false; paint(); e.preventDefault(); }
        if (e.key === 'ArrowRight') { angle += 15; spin = false; paint(); e.preventDefault(); }
      });
      const close = () => {
        cancelAnimationFrame(raf); m.remove(); document.removeEventListener('keydown', onKey, true); t3dClose = null;
        if (opener && opener.isConnected) opener.focus();
      };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
      document.addEventListener('keydown', onKey, true);
      m.querySelector('.t3d-x').addEventListener('click', close);
      m.addEventListener('click', (e) => { if (e.target === m) close(); });
      t3dClose = close; paint();
      m.querySelector('.t3d-x').focus();
    }
    $('screen').addEventListener('click', (e) => { const b = e.target.closest('[data-t3d]'); if (b) open3D(b.dataset.t3d, b); });
    function showChannel(ch) {
      const sec = $('screen').querySelector(`[data-mode="${ch}"]`);
      if (sec) $('screen').scrollTo({ top: sec.offsetTop, behavior: scrollBehavior() });
    }
    let pvRaf = 0;
    $('screen').addEventListener('scroll', () => { cancelAnimationFrame(pvRaf); pvRaf = requestAnimationFrame(syncPreviewTabs); }, { passive: true });

    /* ---------- Budget recommendation + estimate (simulated, from the API) ---------- */
    let recTimer = null, recSeq = 0, estTimer = null, estSeq = 0;
    const daysValue = () => Math.max(1, Math.min(365, Math.round(Number($('campaignDays').value) || 14)));
    function scheduleRecommendation() { clearTimeout(recTimer); recTimer = setTimeout(() => fetchRecommendation(false), 350); }
    async function fetchRecommendation(applyIfEmpty) {
      if (!editable()) return;
      if (!state.channels.length) { renderRecommendation(null); scheduleEstimate(); return; }
      const seq = ++recSeq;
      try {
        const data = await api('/v1/ads-lab/campaigns/' + encodeURIComponent(state.current.campaign_id) + '/budget-recommendation', {
          method: 'POST',
          body: JSON.stringify({ objective: selectedObjective(), duration_days: daysValue(), channels: state.channels }),
        });
        if (seq !== recSeq) return;
        state.rec = data.recommendation;
        renderRecommendation(state.rec);
        if (applyIfEmpty && !Number($('campaignBudget').value)) $('campaignBudget').value = Math.round(state.rec.recommended);
      } catch (e) {
        if (seq !== recSeq) return;
        renderRecommendation(null, e.message);
      }
      scheduleEstimate();
    }
    function renderRecommendation(rec, error) {
      $('useRecBtn').disabled = !rec || !editable();
      if (!rec) {
        $('recBudget').textContent = '—';
        $('recDaily').textContent = '';
        $('recRange').textContent = error || (state.channels.length ? '' : 'Select a channel to get a recommendation.');
        $('recBreakdown').innerHTML = '';
        $('recReasons').innerHTML = '';
        return;
      }
      $('recBudget').textContent = inr(rec.recommended);
      $('recDaily').textContent = '(' + inr(rec.daily_budget) + ' / day)';
      $('recRange').textContent = `Range ${inr(rec.min)} – ${inr(rec.max)} · expected ROAS ${roas(rec.expected_roas)} · target reach ${num(rec.target_reach)} of ${num(rec.audience)} customers`;
      $('recBreakdown').innerHTML = (rec.breakdown || []).map(b => `<div class="rec-bar">
        <div class="row"><b>${esc(b.label)}</b><span class="mono">${esc(inr(b.budget))} · ${esc(b.share_pct)}% · ${esc(num(b.units))} ${esc(b.unit)}</span></div>
        <div class="track"><i style="width:${Math.max(2, Math.min(100, Number(b.share_pct) || 0))}%"></i></div></div>`).join('');
      $('recReasons').innerHTML = (rec.reasons || []).map(r => `<li>${esc(r)}</li>`).join('');
    }
    function scheduleEstimate() { clearTimeout(estTimer); estTimer = setTimeout(fetchEstimate, 350); }
    async function fetchEstimate() {
      const budget = Number($('campaignBudget').value || 0), days = daysValue();
      $('dailyBudget').textContent = budget > 0 ? inr(budget / days) + ' / day' : '—';
      if (!editable()) return;
      if (!(budget > 0) || !state.channels.length) {
        $('estimateStatus').textContent = !state.channels.length ? 'Select a channel.' : 'Enter a budget.';
        $('estimateGrid').innerHTML = ''; $('estimateChannels').innerHTML = '';
        state.estimate = null; renderSummary();
        return;
      }
      const seq = ++estSeq;
      $('estimateStatus').textContent = 'Estimating…';
      try {
        const data = await api('/v1/ads-lab/campaigns/' + encodeURIComponent(state.current.campaign_id) + '/estimate', {
          method: 'POST',
          body: JSON.stringify({ objective: selectedObjective(), budget_inr: budget, duration_days: days, channels: state.channels }),
        });
        if (seq !== estSeq) return;
        state.estimate = data.estimate;
        renderEstimate(data.estimate);
      } catch (e) {
        if (seq !== estSeq) return;
        $('estimateStatus').textContent = e.message;
      }
      renderSummary();
    }
    function renderEstimate(est) {
      const tiles = [['Reach', 'reach', num], ['Impressions / Reads', 'impressions', num], ['CTR', 'ctr', v => pct(v)],
        ['Conversions', 'conversions', num], ['Revenue', 'revenue', inr], ['Lift', 'lift', v => pct(v, 1)], ['ROAS', 'roas', roas]];
      $('estimateGrid').innerHTML = tiles.map(([label, key, fmt]) => `<div class="tile"><span>${esc(label)}</span><b>${esc(fmt(est.expected[key]))}</b><small>${esc(fmt(est.low[key]))} – ${esc(fmt(est.high[key]))}</small></div>`).join('');
      const unspent = Number(est.expected.unspent || 0);
      $('estimateStatus').textContent = ` · audience ${num(est.audience)} · ${est.objective}` + (unspent > 0 ? ` · ${inr(unspent)} of budget would go unspent` : '');
      const rows = Object.entries(est.by_channel || {});
      $('estimateChannels').innerHTML = rows.length > 1 || (rows.length === 1 && rows[0][0] !== 'in_app') ? `<table class="mini">
        <thead><tr><th>Channel</th><th>Budget</th><th>Sent</th><th>Reach</th><th>Clicks</th><th>Conv.</th><th>ROAS</th></tr></thead>
        <tbody>${rows.map(([, r]) => `<tr><td>${esc(r.label)}</td><td>${esc(inr(r.budget))}</td><td>${esc(r.expected.messages != null ? num(r.expected.messages) : num(r.expected.impressions) + ' impr.')}</td><td>${esc(num(r.expected.reach))}</td><td>${esc(num(r.expected.clicks))}</td><td>${esc(num(r.expected.conversions))}</td><td>${esc(roas(r.expected.roas))}</td></tr>`).join('')}</tbody></table>` : '';
    }

    /* ---------- Impact & campaign analysis (launched) ---------- */
    const anCharts = {};
    function anChart(key, config) {
      if (anCharts[key]) { anCharts[key].destroy(); delete anCharts[key]; }
      if (!config) return;
      if (!window.Chart) { loadLib('chartjs').then(() => anChart(key, config)).catch(() => {}); return; }
      anCharts[key] = new Chart($(key), config);
    }
    function renderImpactTiles(c) {
      const i = c.impact || {};
      const tiles = [['Spend', inr(i.spend)], ['Reach', num(i.reach)], ['Impressions', num(i.impressions)], ['Clicks', num(i.clicks)],
        ['CTR', pct(i.ctr)], ['Conversions', num(i.conversions)], ['Revenue', inr(i.revenue)], ['ROAS', roas(i.roas)]];
      $('impactGrid').innerHTML = tiles.map(([l, v]) => `<div class="tile"><span>${esc(l)}</span><b>${esc(v)}</b></div>`).join('');
      const br = i.channel_breakdown || {};
      const entries = Object.keys(br).length ? Object.entries(br) : [['in_app', { label: 'In-app', ...i }]];
      $('channelTrackBody').innerHTML = entries.map(([ch, r]) => `<tr>
        <td>${esc(r.label || CHANNELS[ch]?.name || ch)}</td><td>${esc(inr(r.spend))}</td>
        <td>${esc(r.messages != null ? num(r.messages) : '—')}</td><td>${esc(r.delivered != null ? num(r.delivered) : '—')}</td>
        <td>${esc(num(r.reach))}</td><td>${esc(num(r.clicks))}</td><td>${esc(pct(r.ctr))}</td>
        <td>${esc(num(r.conversions))}</td><td>${esc(inr(r.revenue))}</td><td>${esc(roas(r.roas))}</td></tr>`).join('');
    }
    function renderAnalysis(c) {
      const show = c.status === 'launched';
      $('analysisSection').hidden = !show;
      if (!show) { Object.keys(anCharts).forEach(k => anChart(k, null)); return; }
      $('trackingNote').textContent = `${campaignTitle(c)} · started ${String(c.launched_at || '').slice(0, 10)} · ${c.duration_days || '—'} days from ${c.start_date || '—'} · ${inr(c.budget_inr)} budget`
        + (c.budget_recommended ? ` (recommended ${inr(c.budget_recommended)})` : '') + '. Nothing is delivered to customers; all figures are simulated.';
      renderImpactTiles(c);
      loadAnalysis(c.campaign_id);
    }
    function splitSeries(delivered, projected, field) {
      const all = delivered.concat(projected), n = delivered.length;
      return {
        solid: all.map((d, i) => (i < n ? d[field] : null)),
        dashed: all.map((d, i) => (i >= n || (n && i === n - 1) ? d[field] : null)),
      };
    }
    async function loadAnalysis(id) {
      $('anErr').hidden = true;
      let data;
      try {
        data = await api('/v1/ads-lab/campaigns/' + encodeURIComponent(id) + '/monitor');
      } catch (e) {
        if (!state.current || state.current.campaign_id !== id) return;
        Object.keys(anCharts).forEach(k => anChart(k, null)); // don't leave the previous campaign's charts on screen
        $('anErr').textContent = 'Trend charts are unavailable right now: ' + e.message;
        $('anErr').hidden = false;
        return;
      }
      if (!state.current || state.current.campaign_id !== id) return;
      const c = data.campaign || state.current;
      renderImpactTiles(c);
      const daily = data.daily || {};
      const delivered = daily.delivered || [], projected = daily.projected || [];
      const all = delivered.concat(projected), n = delivered.length;
      const labels = all.map(d => String(d.day).slice(5));
      const base = {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } } },
        scales: { x: { ticks: { font: { size: 9 } }, grid: { display: false } }, y: { ticks: { font: { size: 9 } } } },
      };
      const impr = splitSeries(delivered, projected, 'impressions'), clicks = splitSeries(delivered, projected, 'clicks');
      anChart('anDelivery', all.length ? {
        type: 'line',
        data: { labels, datasets: [
          { label: 'Impressions', data: impr.solid, borderColor: '#6B3A55', backgroundColor: 'rgba(107,58,85,.15)', fill: true, tension: .3, pointRadius: 0, yAxisID: 'y' },
          { label: 'Impressions (projected)', data: impr.dashed, borderColor: '#6B3A55', borderDash: [5, 4], pointRadius: 0, tension: .3, yAxisID: 'y' },
          { label: 'Clicks', data: clicks.solid, borderColor: '#C9A24A', tension: .3, pointRadius: 0, yAxisID: 'y1' },
          { label: 'Clicks (projected)', data: clicks.dashed, borderColor: '#C9A24A', borderDash: [5, 4], pointRadius: 0, tension: .3, yAxisID: 'y1' },
        ] },
        options: { ...base, scales: { ...base.scales, y1: { position: 'right', grid: { display: false }, ticks: { font: { size: 9 } } } } },
      } : null);
      anChart('anRevenue', all.length ? {
        type: 'bar',
        data: { labels, datasets: [
          { label: 'Revenue', data: all.map(d => d.revenue), backgroundColor: all.map((_, i) => (i < n ? '#6B3A55' : 'rgba(107,58,85,.3)')) },
          { label: 'Spend', data: all.map(d => d.spend), backgroundColor: all.map((_, i) => (i < n ? '#C9A24A' : 'rgba(201,162,74,.3)')) },
        ] },
        options: base,
      } : null);
      const chDaily = data.channel_daily || [];
      const chKeys = [...new Set(chDaily.map(r => r.channel))];
      const days = [...new Set(chDaily.map(r => r.day))].sort();
      const palette = ['#6B3A55', '#25D366', '#C9A24A', '#7D8FB3'];
      anChart('anChannels', chKeys.length ? {
        type: 'line',
        data: { labels: days.map(d => String(d).slice(5)), datasets: chKeys.map((ch, k) => ({
          label: CHANNELS[ch]?.name || ch, tension: .3, pointRadius: 0, borderColor: palette[k % palette.length],
          data: days.map(d => { const r = chDaily.find(x => x.day === d && x.channel === ch); return r ? r.conversions : 0; }),
        })) },
        options: base,
      } : null);
      const total = all.length;
      const spent = delivered.reduce((t, d) => t + Number(d.spend || 0), 0);
      const budget = Number(c.budget_inr || 0);
      const spentPct = budget ? Math.min(100, spent / budget * 100) : 0;
      const timePct = total ? n / total * 100 : 0;
      $('anSpendLabel').textContent = `${inr(spent)} / ${inr(budget)} (${spentPct.toFixed(0)}%)`;
      $('anSpendBar').style.width = spentPct + '%';
      $('anScheduleLabel').textContent = `Day ${n} of ${total || '—'}`;
      $('anTimeBar').style.width = timePct + '%';
      $('anStart').textContent = c.start_date || '';
      $('anEnd').textContent = c.end_date || '';
      const ins = data.insights || [];
      $('anInsights').innerHTML = ins.length
        ? ins.map(t => `<li><i class="fa-solid fa-lightbulb"></i><span>${esc(t)}</span></li>`).join('')
        : '<li style="color:var(--muted)">No insights yet.</li>';
      const skus = (data.skus || []).slice(0, 8);
      anChart('anSkus', skus.length ? {
        type: 'bar',
        data: { labels: skus.map(s => String((s.attributes || {}).name || s.original_filename || 'SKU').slice(0, 24)),
          datasets: [{ label: 'Avg PIN Fit', data: skus.map(s => Math.round((s.pin_fit || 0) * 100)), backgroundColor: '#6B3A55', borderRadius: 4 }] },
        options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
          scales: { x: { min: 0, max: 100, ticks: { font: { size: 9 } } }, y: { ticks: { font: { size: 10 } } } } },
      } : null);
    }
    function focusAnalysis() {
      const el = $('analysisSection');
      if (el.hidden) return;
      el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }
    /* ---------- Summary + validation ---------- */
    function renderSummary() {
      const c = state.current || {};
      const budget = Number($('campaignBudget').value || 0), days = daysValue();
      const est = state.estimate && state.estimate.expected;
      $('sumList').innerHTML = [
        ['Audience', state.current ? `${num(c.est_audience)} customers` : 'Sample audience'],
        ['Creatives', `${state.picked.length}${state.mode === 'ab' ? ' · A/B test' : ''}`],
        ['Channels', state.channels.map(k => CHANNELS[k].name).join(', ') || '—'],
        ['Objective', (OBJECTIVES.find(o => o[0] === selectedObjective()) || [])[1] || '—'],
        ['Budget', budget > 0 ? `${inr(budget)} · ${inr(budget / days)}/day` : '—'],
        ['Schedule', `${$('campaignStart').value || '—'} · ${days} days`],
        ['Est. ROAS', est ? roas(est.roas) + ' (sim)' : '—'],
        ['Frequency', $('fCap').selectedOptions[0].text],
        ['Quiet Hours', $('fQuiet').checked ? 'On' : 'Off'],
      ].map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    }
    function renderAll() {
      syncAutoHeadline();
      $('cHead').textContent = `${$('fHead').value.length}/90`;
      $('cWa').textContent = `${$('fWa').value.length}/1000`;
      $('cSms').textContent = `${$('fSms').value.length}/160`;
      const u = finalUrl(); $('urlOut').textContent = u ? `→ ${u}` : '';
      $('dailyBudget').textContent = Number($('campaignBudget').value) > 0 ? inr(Number($('campaignBudget').value) / daysValue()) + ' / day' : '—';
      $('s1').classList.add('done');
      $('s2').classList.toggle('done', state.picked.length > 0);
      $('s3').classList.toggle('done', state.channels.length > 0);
      $('s4').classList.toggle('done', !!($('fName').value.trim() && $('fHead').value.trim()));
      $('s5').classList.toggle('done', Number($('campaignBudget').value) > 0);
      renderSummary();
      renderPreview();
      syncStartBar();
      if (!$('errs').hidden) showErrs(validate(configBody()));
    }
    function syncStartBar() {
      const c = state.current;
      const show = !c || editable(); // right after step 5; hidden once the campaign is running
      $('startBar').hidden = !show;
      if (!show) return;
      $('sbName').textContent = c ? ($('fName').value.trim() || campaignTitle(c)) : 'Ready to create your campaign?';
      $('sbStatus').hidden = !c;
      $('sbStatus').className = 'st ' + (c ? c.status : '');
      $('sbStatus').textContent = c ? statusLabel(c.status) : '';
      $('sbHint').textContent = c
        ? 'All details filled? Create and run it now. Running is simulated: nothing is sent to customers.'
        : 'Rank your SKUs in Ads Lab first. Your campaign then opens here, ready to create and run.';
      $('launchBtn2').innerHTML = '<i class="fa-solid fa-rocket"></i> Create &amp; run campaign';
    }
    function setLaunching(on) {
      ['launchBtn', 'launchBtn2'].forEach(id => { $(id).disabled = on; });
    }
    function configBody() {
      const tpl = {};
      if (state.channels.includes('whatsapp')) tpl.whatsapp = $('fWa').value.trim();
      if (state.channels.includes('sms')) tpl.sms = $('fSms').value.trim();
      return {
        campaign_name: $('fName').value.trim(),
        objective: selectedObjective(),
        budget_inr: Number($('campaignBudget').value || 0),
        duration_days: daysValue(),
        start_date: $('campaignStart').value || null,
        selected_sku_ids: state.picked.slice(),
        creative: {
          headline: $('fHead').value.trim(), cta: $('fCta').value.trim() || 'Shop now',
          hero_sku_id: state.focus || state.picked[0] || null, delivery_mode: state.mode,
          offer_code: $('fCode').value.trim().toUpperCase() || null, landing_url: finalUrl() || null, utm: $('fUtm').checked,
          frequency_cap: $('fCap').value, quiet_hours: $('fQuiet').checked,
        },
        source_context: state.sourceContext || null,
        channels: state.channels.slice(),
        message_template: tpl,
      };
    }
    function validate(body) {
      const errs = [], mark = (id, eid, msg) => {
        $(id).classList.toggle('err', !!msg); $(id).setAttribute('aria-invalid', String(!!msg));
        $(eid).textContent = msg || ''; if (msg) errs.push(msg);
      };
      mark('fName', 'eName', body.campaign_name ? '' : 'Campaign name is required.');
      mark('fHead', 'eHead', body.creative.headline ? '' : 'Headline is required.');
      mark('fWa', 'eWa', body.channels.includes('whatsapp') && !body.message_template.whatsapp ? 'WhatsApp message is required.' : '');
      mark('fSms', 'eSms', body.channels.includes('sms') && !body.message_template.sms ? 'SMS message is required.' : '');
      const code = $('fCode').value.trim();
      mark('fCode', 'eCode', !code || /^[A-Za-z0-9_-]{3,15}$/.test(code) ? '' : 'Use 3–15 letters, numbers, - or _ (no spaces).');
      const url = $('fUrl').value.trim();
      let urlErr = '';
      if (url) { try { if (!/^https?:$/.test(new URL(url).protocol)) urlErr = 'Link must start with http:// or https://.'; } catch (_) { urlErr = 'Enter a full link, e.g. https://yourstore.com/sale'; } }
      mark('fUrl', 'eUrl', urlErr);
      const b = body.budget_inr;
      mark('campaignBudget', 'eBudget', !$('campaignBudget').value.trim() ? 'Budget is required. Enter an amount or use the recommended budget.'
        : !(Number.isFinite(b) && b > 0) ? 'Enter a budget above ₹0.'
        : b > 100000000 ? 'Budget can be at most ₹10,00,00,000.' : '');
      const rawDays = $('campaignDays').value.trim(), d = Number(rawDays);
      mark('campaignDays', 'eDays', !rawDays ? 'Duration is required.'
        : Number.isInteger(d) && d >= 1 && d <= 365 ? '' : 'Enter a whole number of days from 1 to 365.');
      const start = $('campaignStart').value;
      mark('campaignStart', 'eStart', !start ? '' : !/^\d{4}-\d{2}-\d{2}$/.test(start) ? 'Pick a valid start date.'
        : start < todayIso() ? 'Start date can’t be in the past.' : '');
      const crErr = !body.selected_sku_ids.length ? 'Select at least one creative.'
        : state.mode === 'ab' && body.selected_sku_ids.length < 2 ? 'A/B testing needs two or more creatives.' : '';
      $('eCreatives').textContent = crErr;
      if (crErr) errs.push(crErr);
      const chErr = body.channels.length ? '' : 'Select at least one channel.';
      $('eChannels').textContent = chErr;
      if (chErr) errs.push(chErr);
      return errs;
    }
    function showErrs(errs) {
      $('errs').hidden = !errs.length;
      $('errs').innerHTML = errs.map(e => `<li>${esc(e)}</li>`).join('');
    }
    function clearFieldErrs() {
      showErrs([]);
      document.querySelectorAll('#form .in.err').forEach(el => { el.classList.remove('err'); el.setAttribute('aria-invalid', 'false'); });
      document.querySelectorAll('#form .ferr').forEach(el => { el.textContent = ''; });
    }
    function checked() {
      const body = configBody(), errs = validate(body);
      showErrs(errs);
      if (errs.length) {
        toast('Fix the highlighted fields first.', 'fa-triangle-exclamation');
        const first = document.querySelector('#form .in.err, #form p.ferr:not(:empty)');
        if (first?.matches('.in')) first.focus(); else first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return null;
      }
      return body;
    }
    $('form').addEventListener('input', (e) => {
      if (e.target.id === 'fHead') headAuto = false; // the user is writing their own headline
      renderAll();
      if (e.target.id === 'campaignDays' || e.target.name === 'objective') scheduleRecommendation();
      if (e.target.id === 'campaignBudget') scheduleEstimate();
    });
    $('fHead').addEventListener('blur', () => { // a required field must not be left empty: bring the default back
      if (!$('fHead').value.trim() && !$('configFields').disabled) { headAuto = true; renderAll(); }
    });
    $('form').addEventListener('submit', (e) => e.preventDefault()); // Enter in a field must not reload the page
    $('form').addEventListener('change', (e) => { renderAll(); if (e.target.name === 'objective') scheduleRecommendation(); });

    /* ---------- Actions ---------- */
    async function saveConfig(body) {
      const data = await api('/v1/ads-lab/campaigns/' + encodeURIComponent(state.current.campaign_id) + '/config', { method: 'PATCH', body: JSON.stringify(body) });
      return data.campaign;
    }
    async function onSave() {
      if (state.busy || !editable()) return;
      const body = checked(); if (!body) return;
      state.busy = true;
      try {
        const c = await saveConfig(body);
        toast('Saved');
        await loadCampaign(c.campaign_id); loadCampaigns();
      } catch (e) { toast(e.message, 'fa-triangle-exclamation'); }
      finally { state.busy = false; }
    }
    async function onLaunch() {
      if (!state.current) { goTab('ads', './ads_lab.html'); return; }
      if (state.busy || !editable()) return;
      const body = checked(); if (!body) return;
      const chans = body.channels.map(c => CHANNELS[c].name).join(', ');
      const obj = (OBJECTIVES.find(o => o[0] === body.objective) || [])[1] || body.objective;
      if (!confirm(`Confirm and start this campaign?\n\nName: ${body.campaign_name}\nObjective: ${obj}\nChannels: ${chans}\nBudget: ${inr(body.budget_inr)}\nSchedule: ${body.start_date || todayIso()} for ${body.duration_days} days\n\nRunning is simulated: no messages or ads are sent. Simulated performance is generated for tracking.`)) return;
      state.busy = true;
      setLaunching(true);
      try {
        const c = await saveConfig(body);
        await api('/v1/ads-lab/campaigns/' + encodeURIComponent(c.campaign_id) + '/launch', { method: 'POST' });
        toast(`“${body.campaign_name}” is running (simulated)`, 'fa-rocket');
        state.histPage = 1;
        await loadCampaign(c.campaign_id, null, { focus: 'analysis' }); loadCampaigns();
      } catch (e) { toast(e.message, 'fa-triangle-exclamation'); }
      finally { state.busy = false; setLaunching(false); }
    }
    async function onDiscard() {
      if (state.busy || !editable()) return;
      if (!confirm('Discard this campaign? It will be hidden and cannot be launched.')) return;
      state.busy = true;
      try {
        await api('/v1/ads-lab/campaigns/' + encodeURIComponent(state.current.campaign_id) + '/ignore', { method: 'POST' });
        showSample();
        toast('Campaign discarded', 'fa-trash-can');
        loadCampaigns();
        publishContext();
      } catch (e) { toast(e.message, 'fa-triangle-exclamation'); }
      finally { state.busy = false; }
    }
    async function onCancelRanking() {
      const c = state.current;
      if (state.busy || !c || c.status !== 'processing') return;
      if (!confirm('Cancel the ranking job for this campaign? It stops after the image in progress, nothing is saved and the campaign is discarded.')) return;
      state.busy = true;
      const btn = $('cancelRankBtn');
      btn.disabled = true;
      try {
        const list = await api('/v1/ads-lab/campaign-jobs?active=true&limit=100');
        const job = (list.jobs || []).find(j => j.campaign_id === c.campaign_id);
        if (!job) {
          toast('The ranking job has already finished.', 'fa-circle-info');
          await loadCampaign(c.campaign_id);
          return;
        }
        await api('/v1/ads-lab/campaign-jobs/' + encodeURIComponent(job.job_id) + '/cancel', { method: 'POST' });
        showSample();
        toast('Ranking job cancelled', 'fa-circle-stop');
        loadCampaigns();
        publishContext();
      } catch (e) {
        toast(e.status === 409 ? 'The ranking job has already finished.' : e.message, 'fa-triangle-exclamation');
        if (e.status === 409) loadCampaign(c.campaign_id);
      } finally { state.busy = false; btn.disabled = false; }
    }
    /* ---------- Shell messaging ---------- */
    function publishContext() {
      if (!window.parent || window.parent === window) return;
      try {
        window.parent.postMessage({
          type: 'cc-context', source: 'campaigns',
          campaign_id: state.current ? (state.current.campaign_id || null) : null,
          campaign_name: state.current ? (state.current.campaign_name || null) : null,
          status: state.current ? state.current.status : null,
        }, '*');
      } catch (_) { /* ignore */ }
    }
    window.addEventListener('message', (ev) => {
      const data = ev.data;
      if (ev.source !== window.parent || window.parent === window) return; // only the Command Center shell may drive this page
      if (!data || typeof data !== 'object') return;
      if (data.type === 'cc-context-request') { publishContext(); return; }
      if (data.type !== 'cc-agent-command') return;
      const cmd = data.command || {};
      const t = String(cmd.type || '');
      if (t === 'load_campaign') { loadCampaign(String(cmd.campaign_id || ''), cmd.source_context, { focus: cmd.focus }); loadCampaigns(); }
      else if (t === 'refresh_campaigns') { loadCampaigns(); if (state.current) loadCampaign(state.current.campaign_id); }
      else return;
      try { window.parent.postMessage({ type: 'cc-agent-ack', source: 'campaigns', command: t, ok: true }, '*'); } catch (_) { /* ignore */ }
    });

    /* ---------- Wiring ---------- */
    ['backBtn', 'editAud', 'goAds', 'startBtn'].forEach(id => $(id).addEventListener('click', () => goTab('ads', './ads_lab.html')));
    $('useRecBtn').addEventListener('click', () => { if (state.rec) { $('campaignBudget').value = Math.round(state.rec.recommended); renderAll(); scheduleEstimate(); } });
    $('saveBtn').addEventListener('click', onSave);
    $('launchBtn').addEventListener('click', onLaunch);
    $('launchBtn2').addEventListener('click', onLaunch);
    $('discardBtn').addEventListener('click', onDiscard);
    $('cancelRankBtn').addEventListener('click', onCancelRanking);
    $('anRefreshBtn').addEventListener('click', () => { if (state.current) loadCampaign(state.current.campaign_id); });
    $('refreshBtn').addEventListener('click', loadCampaigns);
    $('histPager').addEventListener('click', (e) => {
      const b = e.target.closest('[data-hp]');
      if (!b || b.disabled) return;
      state.histPage = Number(b.dataset.hp);
      renderHistory();
    });
    ['hfFrom', 'hfTo'].forEach(id => $(id).addEventListener('change', () => {
      $('hfTo').min = $('hfFrom').value;
      $('hfFrom').max = $('hfTo').value;
      applyHistFilters();
    }));
    $('hfClear').addEventListener('click', () => {
      document.querySelectorAll('#histFilters details.ms input').forEach(i => { i.checked = false; i.indeterminate = false; });
      document.querySelectorAll('#histFilters details.ms').forEach(msSummary);
      $('hfFrom').value = ''; $('hfTo').value = ''; $('hfFrom').max = ''; $('hfTo').min = '';
      applyHistFilters();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      document.querySelectorAll('details.ms[open]').forEach(d => { d.removeAttribute('open'); if (d.contains(document.activeElement)) d.querySelector('summary').focus(); });
    });
    document.addEventListener('click', (e) => {
      document.querySelectorAll('details.ms[open]').forEach(d => { if (!d.contains(e.target)) d.removeAttribute('open'); });
    });
    $('tzNote').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone || '';

    showSample();
    const initialParams = new URLSearchParams(location.search);
    const initialId = initialParams.get('campaign_id');
    if (initialId) loadCampaign(initialId, null, { focus: initialParams.get('focus') });
    // loadCampaigns opens the newest campaign unless a load from the URL / AURA / Ads Lab is already running;
    // whichever load runs ends the boot state, otherwise (no campaigns, storage offline) the sample shows now.
    loadCampaigns().then(() => { if (!loadsInFlight) endBoot(); });
    setTimeout(endBoot, 10000); // requests have no timeout: never keep the studio hidden
  

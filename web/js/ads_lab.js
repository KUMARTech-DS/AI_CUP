    'use strict';
    const $ = (id) => document.getElementById(id);
    const state = {
      metrics: null, assets: [], profile: null, loading: false, campaign: null, campaignItems: [],
      sourceContext: null, pendingDraft: null, pendingCampaignId: null, job: null,
    };
    const CAMPAIGN_DRAFT_KEY = 'suffai_campaign_draft';
    const FILTER_KEYS = ['pin_code', 'age_group', 'gender', 'rfm_segment'];
    const GROUPS = {
      color: { keys: ['colors', 'color_counts', 'primary_colors', 'color_distribution'] },
      pattern: { keys: ['patterns', 'pattern_counts', 'pattern_distribution'] },
      commodity: { keys: ['commodities', 'commodity_types', 'garment_types', 'names'] },
      material: { keys: ['materials', 'material_types', 'material_counts'] },
      size: { keys: ['sizes', 'size_counts', 'size_distribution'] },
      brand: { keys: ['brands', 'brand_counts', 'brand_distribution'] }
    };
    const MIN_SKUS = 3; // a ranking job needs more than 2 SKU images (the server enforces the same minimum)
    const apiBase = () => (window.DASHBOARD_API || '').replace(/\/$/, '');
    const endpoint = (path) => (apiBase() ? apiBase() : '') + path;
    let session = SuffaiSession.getSession() || {};
    let lockedBrand = (session.role === 'brand' && session.brand_name) ? String(session.brand_name) : '';

    function applyBrandLock() {
      const el = $('filterBrand');
      if (!el || !lockedBrand) return;
      el.value = lockedBrand;
      el.readOnly = true;
      el.setAttribute('aria-readonly', 'true');
      el.title = 'Locked to your brand session';
      el.classList.add('opacity-80', 'cursor-not-allowed');
      updateBrandUploadLabel();
    }

    /** Collapse other brands → Competitors for brand-role taste panels */
    function maskBrandDistribution(dist) {
      if (!lockedBrand || !dist || typeof dist !== 'object') return dist || {};
      const own = lockedBrand.toLowerCase();
      const out = {};
      for (const [name, count] of Object.entries(dist)) {
        const key = String(name || '').toLowerCase() === own ? lockedBrand : 'Competitors';
        out[key] = (out[key] || 0) + Number(count || 0);
      }
      return out;
    }

    function normal(value) { return String(value ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '); }
    function normalizedGender(value) {
      const g = normal(value);
      if (['f','female','woman','women'].includes(g)) return 'f';
      if (['m','male','man','men'].includes(g)) return 'm';
      if (g === 'u' || g === 'unisex') return 'u';
      return g;
    }
    function normalizedValue(key, value) {
      if (key === 'gender') return normalizedGender(value);
      if (key === 'pin_code') return String(value ?? '').replace(/\.0$/, '').trim();
      return normal(value);
    }
    function selectedPinCodes() {
      const el = $('filterArea');
      return Array.from(el.selectedOptions || []).map(o => o.value).filter(Boolean);
    }
    /* Selected audience values as "a, b"; none or all selected means any. */
    function audienceChoice(id) {
      const opts = Array.from($(id).options).filter(o => o.value);
      const chosen = opts.filter(o => o.selected).map(o => o.value);
      return chosen.length && chosen.length < opts.length ? chosen.join(', ') : '';
    }
    const splitChoice = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(s => String(s).trim()).filter(Boolean);
    function setAudienceChoice(id, key, value) {
      const wanted = new Set(splitChoice(value).map(v => normalizedValue(key, v)));
      Array.from($(id).options).forEach(o => { o.selected = Boolean(o.value) && wanted.has(normalizedValue(key, o.value)); });
    }
    function currentFilters() {
      const pins = selectedPinCodes();
      return {
        pin_codes: pins,
        pin_code: pins.join(','),
        age_group: audienceChoice('filterAge'),
        gender: audienceChoice('filterGender'),
        rfm_segment: audienceChoice('filterRfm'),
        brand_name: ($('filterBrand').value || '').trim()
      };
    }
    function displayGender(value) {
      const parts = splitChoice(value);
      if (!parts.length) return 'All genders';
      return parts.map(v => {
        const g = normalizedGender(v);
        return g === 'f' ? 'Female' : g === 'm' ? 'Male' : g === 'u' ? 'Unisex' : v;
      }).join(', ');
    }

    /* Audience dropdowns: checkbox lists with "Select all", backed by hidden multi-selects (the source of truth). */
    const FILTER_DROPDOWNS = [
      ['filterArea', 'msArea', 'Select PIN codes', 'PIN Codes'],
      ['filterAge', 'msAge', 'All age groups', 'Age Bucket'],
      ['filterGender', 'msGender', 'All genders', 'Gender'],
      ['filterRfm', 'msRfm', 'All RFM segments', 'RFM Segment'],
    ];
    function syncFilterDropdown(selId, msId, emptyText, label) {
      const opts = Array.from($(selId).options).filter(o => o.value);
      const el = $(msId);
      const sig = opts.map(o => o.value).join('\u0001');
      if (el.dataset.sig !== sig || !el.querySelector('.ms-pop')) {
        el.dataset.sig = sig;
        el.innerHTML = '<summary></summary><div class="ms-pop">' + (opts.length
          ? (opts.length > 1 ? '<label class="opt all"><input type="checkbox" data-all="1" /> Select all</label>' : '')
            + opts.map((o, i) => `<label class="opt"><input type="checkbox" data-i="${i}" /> ${esc(o.textContent)}</label>`).join('')
          : '<div class="ms-empty">No options</div>') + '</div>';
      }
      el.querySelectorAll('input[data-i]').forEach(b => { b.checked = opts[Number(b.dataset.i)].selected; });
      const picked = opts.filter(o => o.selected);
      const all = el.querySelector('input[data-all]');
      if (all) { all.checked = picked.length > 0 && picked.length === opts.length; all.indeterminate = picked.length > 0 && picked.length < opts.length; }
      const sum = el.querySelector('summary');
      sum.textContent = !picked.length ? emptyText
        : (opts.length > 1 && picked.length === opts.length) ? `All selected (${picked.length})`
        : picked.length <= 2 ? picked.map(o => o.textContent).join(', ') : `${picked.length} selected`;
      if (label) sum.setAttribute('aria-label', `${label}: ${sum.textContent}`);
    }
    function syncFilterDropdowns() { FILTER_DROPDOWNS.forEach(([sel, ms, empty, label]) => syncFilterDropdown(sel, ms, empty, label)); }
    FILTER_DROPDOWNS.forEach(([selId, msId, emptyText, label]) => {
      $(msId).addEventListener('change', (e) => {
        const opts = Array.from($(selId).options).filter(o => o.value);
        if (e.target.dataset.all) opts.forEach(o => { o.selected = e.target.checked; });
        else if (e.target.dataset.i != null) opts[Number(e.target.dataset.i)].selected = e.target.checked;
        else return;
        syncFilterDropdown(selId, msId, emptyText, label);
        $(selId).dispatchEvent(new Event('change'));
      });
    });
    document.addEventListener('click', (e) => {
      document.querySelectorAll('details.ms[open]').forEach(d => { if (!d.contains(e.target)) d.removeAttribute('open'); });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      document.querySelectorAll('details.ms[open]').forEach(d => { d.removeAttribute('open'); if (d.contains(document.activeElement)) d.querySelector('summary').focus(); });
    });
    function labelForPin(pin) {
      const obj = state.metrics?.pin_geo?.[String(pin)];
      return obj?.area_label ? `${obj.area_label} (${pin})` : (pin ? String(pin) : 'All areas');
    }
    function filtersLabel(f = currentFilters()) {
      const pins = f.pin_codes || (f.pin_code ? [f.pin_code] : []);
      const pinLabel = !pins.length
        ? 'No PIN selected'
        : (pins.length <= 2 ? pins.map(labelForPin).join(', ') : pins.length + ' PINs');
      return [
        f.brand_name || 'No brand',
        pinLabel,
        f.age_group || 'All ages',
        displayGender(f.gender),
        f.rfm_segment || 'All RFM segments'
      ].join(' × ');
    }
    /* ---------- Upload + audience window: a glass pop-up over the live ranking ---------- */
    let runModalOpen = false, runModalOpener = null;
    function openRunModal(opener) {
      if (runModalOpen) return;
      runModalOpen = true; runModalOpener = opener || null;
      const m = $('runModal');
      m.hidden = false; m.classList.remove('closing'); m.classList.add('opening');
      $('mainScroll').setAttribute('inert', '');
      $('openRunModal').setAttribute('aria-expanded', 'true');
      requestAnimationFrame(() => $('runGlass').focus({ preventScroll: true }));
    }
    /** Collapses the window so the ranking behind it is visible. restoreFocus=false when the run itself closes it. */
    function closeRunModal({ restoreFocus = true } = {}) {
      if (!runModalOpen) return;
      runModalOpen = false;
      const m = $('runModal');
      $('mainScroll').removeAttribute('inert');
      $('openRunModal').setAttribute('aria-expanded', 'false');
      const done = () => {
        m.hidden = true; m.classList.remove('closing', 'opening');
        if (restoreFocus) ($('openRunModal') || runModalOpener || document.body).focus();
      };
      if (reduceMotion.matches) { done(); return; }
      m.classList.remove('opening'); m.classList.add('closing');
      setTimeout(done, 280);
    }
    function showRunError(msg, kind = '') {
      if (msg && !runModalOpen) openRunModal(); // errors point at fields inside the window
      const el = $('runError');
      el.textContent = msg || '';
      el.dataset.kind = msg ? kind : '';
      el.classList.toggle('hidden', !msg);
    }
    let runChecked = false; // after a blocked run, re-check the required fields as the user fills them in
    /** Flags missing required fields inline and in the run error; returns the first missing one ('' when complete). */
    function checkRequired() {
      const brand = lockedBrand || ($('filterBrand').value || '').trim();
      const errs = {
        brand: brand ? '' : 'Tell us your brand name.',
        pins: selectedPinCodes().length ? '' : 'Pick at least one area.',
        skus: state.assets.length >= MIN_SKUS ? ''
          : state.assets.length ? `Add ${MIN_SKUS - state.assets.length} more photo${MIN_SKUS - state.assets.length === 1 ? '' : 's'} (you have ${state.assets.length} of ${MIN_SKUS}).` : `Add at least ${MIN_SKUS} product photos.`,
      };
      $('brandErr').textContent = errs.brand;
      $('filterBrand').setAttribute('aria-invalid', String(!!errs.brand));
      $('pinErr').textContent = errs.pins;
      $('msArea').classList.toggle('invalid', !!errs.pins);
      $('skuErr').textContent = errs.skus;
      $('dropzone').classList.toggle('invalid', !!errs.skus);
      const missing = [errs.brand && 'brand name', errs.pins && 'areas', errs.skus && `${MIN_SKUS}+ photos`].filter(Boolean);
      if (missing.length) showRunError(`Almost there. Still needed: ${missing.join(', ')}.`, 'required');
      else if ($('runError').dataset.kind === 'required') showRunError('');
      return Object.keys(errs).find(k => errs[k]) || '';
    }
    function updatePinCount() {
      const n = selectedPinCodes().length;
      const total = Array.from($('filterArea').options).filter(o => o.value).length;
      $('pinCount').textContent = n ? (total > 1 && n === total ? `· all ${n} selected` : `· ${n} selected`) : '';
      syncFilterDropdowns();
    }
    function setApiStatus(ok, msg) {
      $('apiStatus').innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${ok ? 'bg-emerald-600' : 'bg-red-600'}"></span>${esc(msg)}`;
    }
    function setLoading(show, text = 'Working…') {
      state.loading = show; $('loadingText').textContent = text;
      $('loadingOverlay').classList.toggle('hidden', !show); $('loadingOverlay').classList.toggle('flex', show);$('runButton').disabled = show; $('clearSkus').disabled = show || state.assets.length === 0;
    }
    function selectOptions(el, firstLabel, rows, selected = '') {
      const isMulti = el.multiple;
      el.innerHTML = (isMulti ? '' : `<option value="">${esc(firstLabel)}</option>`) + rows.map((row) => {
        const value = typeof row === 'object' ? row.value : row;
        const label = typeof row === 'object' ? row.label : row;
        const sel = isMulti
          ? (Array.isArray(selected) ? selected.map(String).includes(String(value)) : String(value) === String(selected))
          : String(value) === String(selected);
        return `<option value="${esc(value)}" ${sel ? 'selected' : ''}>${esc(label)}</option>`;
      }).join('');
    }
    async function loadMetrics() {
      try {
        const res = await fetch(endpoint('/v1/metrics'), {
          cache: 'no-store',
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(apiError(data, `Metrics API returned HTTP ${res.status}`));
        state.metrics = data;
        const f = data.filters || {};
        const pins = (f.pin_codes || Object.keys(data.pin_geo || {})).map(String);
        selectOptions($('filterArea'), 'All areas', pins.map(pin => ({value:pin, label:labelForPin(pin)})), pins); // every area selected by default
        selectOptions($('filterAge'), 'All age groups', f.age_groups || []);
        selectOptions($('filterGender'), 'All genders', (f.genders || []).map(g => ({value:g, label:displayGender(g)})));
        selectOptions($('filterRfm'), 'All RFM segments', f.rfm_segments || []);
        applyBrandLock();
        setApiStatus(true, 'Audience data loaded');
        updatePinCount();
        if (state.pendingDraft) {
          const draft = state.pendingDraft;
          state.pendingDraft = null;
          applyCampaignDraft(draft);
        }
        if (state.pendingCampaignId) {
          const pendingId = state.pendingCampaignId;
          state.pendingCampaignId = null;
          loadCampaignById(pendingId);
        }
        refreshForFilters();
      } catch (e) {
        console.error('[ads_lab] unable to load metrics', e);
        setApiStatus(false, 'Audience data unavailable');
        $('segmentTitle').innerHTML = '<span class="tchip warn"><i class="fa-solid fa-triangle-exclamation"></i>Audience data unavailable</span>';
        $('targetWarn').textContent = 'Refresh the page to retry.';
        $('targetWarn').classList.remove('hidden');
        const ms = $('msArea').querySelector('summary'); if (ms) ms.textContent = 'Areas unavailable';
      }
    }

    function rowValue(row, key) {
      const aliases = {
        pin_code: ['pin_code','pin','geo_key','pincode'],
        age_group: ['age_group','age_bucket','age_band'],
        gender: ['gender','sex'],
        rfm_segment: ['rfm_segment','rfm','segment']
      }[key] || [key];
      for (const k of aliases) if (row && row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
      return undefined;
    }
    function matches(row, filters, keepKeys) {
      for (const key of keepKeys) {
        const wanted = splitChoice(filters[key]).map(v => normalizedValue(key, v));
        if (!wanted.length) continue;
        const actual = rowValue(row, key);
        if (actual === undefined || !wanted.includes(normalizedValue(key, actual))) return false;
      }
      return true;
    }
    function isKnownObservation(value) {
      return !['', 'unknown', 'n/a', 'na', 'null', 'none', 'not specified', 'not available'].includes(normal(value));
    }
    function asDistribution(raw) {
      const output = {};
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item == null) continue;
          if (typeof item === 'string' || typeof item === 'number') {
            const v = String(item); if (!isKnownObservation(v)) continue;
            output[v] = (output[v] || 0) + 1; continue;
          }
          const value = item.value ?? item.name ?? item.label ?? item.key ?? item.brand ?? item.color ?? item.pattern ?? item.size ?? item.material ?? item.commodity_type;
          const count = Number(item.count ?? item.n ?? item.quantity ?? item.total ?? 1);
          if (value !== undefined && isKnownObservation(value) && Number.isFinite(count)) output[String(value)] = (output[String(value)] || 0) + Math.max(0, count);
        }
      } else if (raw && typeof raw === 'object') {
        for (const [key, v] of Object.entries(raw)) {
          if (!isKnownObservation(key)) continue;
          const count = Number(typeof v === 'object' ? (v.count ?? v.n ?? v.quantity ?? 1) : v);
          if (Number.isFinite(count)) output[key] = Math.max(0, count);
        }
      } else if (typeof raw === 'string' && raw.trim() && isKnownObservation(raw)) output[raw.trim()] = 1;
      return output;
    }
    function categoryDistribution(cell, config) {
      for (const key of config.keys) {
        if (cell && cell[key] !== undefined) {
          const parsed = asDistribution(cell[key]);
          if (Object.keys(parsed).length) return parsed;
        }
      }
      const singulars = {
        colors: ['color','primary_color'], patterns: ['pattern'], sizes: ['size','size_normalized'],
        materials: ['material','material_type'], brands: ['brand','brand_name'], commodities: ['commodity','commodity_type','name']
      };
      for (const [plural, candidates] of Object.entries(singulars)) {
        if (config.keys.includes(plural)) {
          for (const k of candidates) if (cell?.[k] !== undefined && cell[k] !== null && cell[k] !== '') {
            const count = k === 'brand' || k === 'brand_name'
              ? Number(cell.garments ?? cell.brand_count ?? 1)
              : Number(cell[`${k}_count`] || 1);
            return { [String(cell[k])]: Number.isFinite(count) && count > 0 ? count : 1 };
          }
        }
      }
      return {};
    }
    function metricCellRows() {
      const m = state.metrics || {};
      const rows = m.garment_segment_cells || m.garment_cells || m.garmentCells || m.garment_profiles || m.segment_garment_cells || [];
      return Array.isArray(rows) ? rows : [];
    }
    /* Exact selection first, then relax RFM → gender → age → geo until garment observations exist. */
    function filterTiers(filters) {
      let keep = FILTER_KEYS.filter(k => filters[k]);
      const tiers = [keep];
      for (const key of ['rfm_segment', 'gender', 'age_group', 'pin_code']) {
        if (keep.includes(key)) { keep = keep.filter(k => k !== key); tiers.push(keep); }
      }
      return tiers;
    }
    function createProfile(filters) {
      const cells = metricCellRows();
      const tiers = filterTiers(filters);
      for (const keep of tiers) {
        const picked = cells.filter(c => matches(c, filters, keep));
        const dist = {};
        for (const [group, config] of Object.entries(GROUPS)) {
          dist[group] = {};
          for (const cell of picked) {
            const values = categoryDistribution(cell, config);
            for (const [value, count] of Object.entries(values)) dist[group][value] = (dist[group][value] || 0) + count;
          }
        }
        const available = Object.values(dist).some(d => Object.keys(d).length > 0);
        if (available) return { distributions: dist, cellCount: picked.length };
      }
      return { distributions: Object.fromEntries(Object.keys(GROUPS).map(k => [k, {}])), cellCount: 0 };
    }
    function topN(distribution, limit = 8) {
      return Object.entries(distribution || {}).filter(([, n]) => Number(n) > 0).sort((a,b) => b[1]-a[1]).slice(0, limit);
    }
    
    function renderTastePercentages(id, distribution) {
      const node = $(id); 
      const rows = topN(distribution, 10);
      if (!rows.length) {
        node.innerHTML = '<span class="text-[11px] text-[#8A7480]">No observations for this profile</span>';
        return;
      }
      const total = rows.reduce((sum, [, count]) => sum + Number(count), 0) || 1;
      node.innerHTML = rows.map(([name, count]) => {
        const pct = Math.round((Number(count) / total) * 100);
        return `<div class="text-[11px] mb-2">
          <div class="flex justify-between items-center mb-1">
            <span class="text-[#3B2733] truncate max-w-[140px]" title="${esc(name)}">${esc(name)}</span>
            <span class="font-mono text-[#6B3A55] text-[10px] font-semibold">${pct}% <span class="text-[#8A7480]">(${count})</span></span>
          </div>
          <div class="w-full bg-[#F6EEF0] rounded-full h-1 overflow-hidden border border-[#EAD9E0]">
            <div class="bg-[#6B3A55] h-full rounded-full" style="width: ${pct}%"></div>
          </div>
        </div>`;
      }).join('');
    }

    function metricRowsForAudience() {
      const m = state.metrics || {};
      for (const key of ['customer_cells','demographic_cells','segment_cells','audience_cells','customer_segments']) {
        if (Array.isArray(m[key])) return m[key];
      }
      return [];
    }
    function audienceStats(filters) {
      const rows = metricRowsForAudience();
      if (!rows.length) return { customers: null, empty: false }; // metrics payload has no customer cells
      const selectedKeys = FILTER_KEYS.filter(k => Boolean(filters[k]));
      const matched = rows.filter(r => matches(r, filters, selectedKeys)); // unselected dimensions are rolled up
      return {
        customers: matched.reduce((acc, r) => acc + (Number(r.customers ?? 0) || 0), 0),
        empty: selectedKeys.length > 0 && matched.length === 0
      };
    }

    function fmtNumber(n) { return n === null || n === undefined || !Number.isFinite(Number(n)) ? '—' : Number(n).toLocaleString('en-IN', {maximumFractionDigits:0}); }
    
    function renderTargetChips(f) {
      const pins = f.pin_codes || [];
      const chips = [
        f.brand_name ? ['fa-tag', f.brand_name] : ['fa-tag', 'No brand', 'muted'],
        ['fa-location-dot', !pins.length ? 'No PIN' : (pins.length <= 2 ? pins.map(labelForPin).join(', ') : pins.length + ' PINs'), pins.length ? '' : 'muted'],
        ['fa-cake-candles', f.age_group || 'All ages'],
        ['fa-venus-mars', displayGender(f.gender)],
        ['fa-gem', f.rfm_segment || 'All RFM'],
      ];
      $('segmentTitle').innerHTML = chips.map(([ic, t, cls]) => `<span class="tchip ${cls || ''}"><i class="fa-solid ${ic}"></i>${esc(t)}</span>`).join('');
    }
    try { if (localStorage.getItem('suffai_ads_target') === 'closed') $('stepOpportunity').open = false; } catch (_) {}
    $('stepOpportunity').addEventListener('toggle', () => { try { localStorage.setItem('suffai_ads_target', $('stepOpportunity').open ? 'open' : 'closed'); } catch (_) {} });

    function updateBrandUploadLabel() {
      const name = ($('filterBrand').value || '').trim();
      const el = $('brandUploadLabel');
      if (el) el.textContent = name || '(add your brand name above)';
    }

    function refreshForFilters() {
      updateBrandUploadLabel();
      if (runChecked && !checkRequired()) runChecked = false;
      if (!state.metrics) return;
      const filters = currentFilters();
      state.profile = createProfile(filters);
      renderTargetChips(filters);
      $('staleNote').classList.toggle('hidden', !state.rankedKey || state.rankedKey === JSON.stringify(filters));
      const stats = audienceStats(filters);
      $('audienceCustomers').textContent = fmtNumber(stats.customers);
      const warn = stats.empty ? 'No customers for this combination'
        : (!state.profile.cellCount ? 'No garment data for this audience' : '');
      $('targetWarn').textContent = warn;
      $('targetWarn').classList.toggle('hidden', !warn);

      renderTastePercentages('insightColors', state.profile.distributions.color);
      renderTastePercentages('insightPatterns', state.profile.distributions.pattern);
      renderTastePercentages('insightSizes', state.profile.distributions.size);
      renderTastePercentages('insightCommodities', state.profile.distributions.commodity);
      renderTastePercentages('insightMaterials', state.profile.distributions.material);
      renderTastePercentages('insightBrands', maskBrandDistribution(state.profile.distributions.brand));
      
      renderCreatives();
      publishAdsContext();
      updateWizard();
    }

    function publishAdsContext() {
      if (!window.parent || window.parent === window) return;
      try {
        const filters = currentFilters();
        const ranked = (rankingReady() ? makeRankedAssets() : []).slice(0, 20).map(row => ({
          filename: row.asset?.file?.name || '',
          rank: row.rank,
          score: row.fit?.score ?? null,
          attrs: row.attrs || {},
          reason: row.fit?.reason || '',
          ok: !!(row.item && row.item.ok)
        }));
        const job = state.job;
        window.parent.postMessage({
          type: 'cc-context',
          source: 'ads',
          filters,
          filters_label: filtersLabel(filters),
          ranked,
          campaign_id: state.campaign?.campaign_id || null,
          job: job && job.job_id ? { job_id: job.job_id, status: job.status || null, progress_pct: job.progress_pct ?? null } : null
        }, '*');
      } catch (e) {
        console.error('[ads_lab] postMessage failed', e);
      }
    }

    let agentAutoRunAfterFiles = false;

    function applyAgentAdsFilters(filters) {
      if (!filters || typeof filters !== 'object') return;
      const area = $('filterArea');
      if (area && Array.isArray(filters.pin_codes)) {
        const wanted = new Set(filters.pin_codes.map(String));
        Array.from(area.options || []).forEach((opt) => {
          opt.selected = wanted.has(String(opt.value));
        });
      }
      if ('age_group' in filters) setAudienceChoice('filterAge', 'age_group', filters.age_group);
      if ('gender' in filters) setAudienceChoice('filterGender', 'gender', filters.gender);
      if ('rfm_segment' in filters) setAudienceChoice('filterRfm', 'rfm_segment', filters.rfm_segment);
      updatePinCount();
      applyBrandLock();
      if (state.metrics) refreshForFilters();
      else publishAdsContext();
    }

    function resetAgentAdsFilters() {
      const area = $('filterArea');
      if (area) Array.from(area.options || []).forEach((opt) => { opt.selected = false; });
      setAudienceChoice('filterAge', 'age_group', '');
      setAudienceChoice('filterGender', 'gender', '');
      setAudienceChoice('filterRfm', 'rfm_segment', '');
      updatePinCount();
      applyBrandLock();
      if (state.metrics) refreshForFilters();
      else publishAdsContext();
    }

    function runAgentCampaign() {
      applyBrandLock();
      if (!state.assets.length) {
        agentAutoRunAfterFiles = true;
        $('uploadSummary').textContent = 'AURA: select SKU images to extract and rank…';
        if ($('fileInput')) $('fileInput').click();
        return;
      }
      runAnalysis();
    }

    async function loadCampaignById(campaignId) {
      if (!campaignId) return;
      if (!state.metrics) { state.pendingCampaignId = campaignId; return; }
      try {
        const res = await fetch(endpoint('/v1/ads-lab/campaigns/' + encodeURIComponent(campaignId)), {
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error('Campaign could not be loaded.');
        const c = data.campaign || {};
        const skus = Array.isArray(data.skus) ? data.skus : [];
        state.campaign = {
          campaign_id: c.campaign_id,
          brand_name: c.brand_name,
          filters: { pin_codes: c.pin_codes || [], age_group: c.age_group, gender: c.gender, rfm_segment: c.rfm_segment },
        };
        state.campaignItems = skus.map(s => ({
          sku_uuid: s.sku_uuid,
          filename: s.original_filename,
          image_url: s.image_url || '',
          ok: !!s.extract_ok && s.process_status !== 'failed',
          extract_ok: !!s.extract_ok,
          attributes: s.attributes || {},
          rank: s.rank,
          rank_score: s.rank_score != null ? Number(s.rank_score) : (s.pin_fit != null ? Math.round(Number(s.pin_fit) * 100) : null),
          sim_fit: s.sim_fit, attr_fit: s.attr_fit, freq_coverage: s.freq_coverage, pin_fit: s.pin_fit,
          error: s.process_status === 'failed' || !s.extract_ok ? (s.compare_error || s.extract_error || 'Could not be ranked') : null,
        }));
        if (c.source_context && typeof c.source_context === 'object') {
          state.sourceContext = c.source_context;
          renderGeoContext(c.source_context);
        }
        applyAgentAdsFilters({
          pin_codes: c.pin_codes || [],
          age_group: c.age_group || null,
          gender: c.gender || null,
          rfm_segment: c.rfm_segment || null,
        });
        state.campaign.status = c.status;
        state.campaign.campaign_name = c.campaign_name;
        renderCreatives();
        publishAdsContext();
        $('uploadSummary').textContent = c.status === 'processing'
          ? 'Ranking job is still running for this campaign.'
          : `Loaded ${state.campaignItems.filter(r => r.ok).length} ranked SKU(s).`;
        updateWizard();
        closeRunModal({ restoreFocus: false });
        scrollToStep('stepRanking'); // show the freshly ranked cards (the launch bar is right below)
      } catch (e) {
        console.error('[ads_lab] load campaign failed', e);
        $('uploadSummary').textContent = 'Campaign could not be loaded. Please refresh and try again.';
      }
    }

    function handleAgentCommand(cmd) {
      if (!cmd || typeof cmd !== 'object') return;
      const t = String(cmd.type || '');
      if (t === 'set_filters') {
        applyAgentAdsFilters(cmd.filters || {});
      } else if (t === 'reset_filters') {
        resetAgentAdsFilters();
      } else if (t === 'run_campaign') {
        runAgentCampaign();
      } else if (t === 'export_csv') {
        run3p();
      } else if (t === 'open_file_picker') {
        if ($('fileInput')) $('fileInput').click();
      } else if (t === 'prefill_campaign') {
        applyCampaignDraft(cmd.context || {});
      } else if (t === 'load_campaign') {
        loadCampaignById(String(cmd.campaign_id || ''));
      } else if (t === 'export_campaign') {
        const id = String(cmd.campaign_id || '');
        if (id) {
          if (!state.campaign || state.campaign.campaign_id !== id) state.campaign = { campaign_id: id, status: 'exported' };
          run3p();
          loadCampaignById(id);
        }
      } else if (t === 'track_job') {
        const jobId = String(cmd.job_id || '');
        if (jobId) { if (cmd.quiet) markQuietJob(jobId, true); closeRunModal({ restoreFocus: false }); rememberJob(jobId); pollJob(jobId); scrollToStep('stepJob'); }
      } else {
        return;
      }
      notifyParent({ type: 'cc-agent-ack', source: 'ads', command: t, ok: true });
    }

    window.addEventListener('message', (ev) => {
      const data = ev.data;
      if (ev.source !== window.parent || window.parent === window) return; // only the AURA shell (parent frame) talks to us
      if (!data || typeof data !== 'object') return;
      if (data.type === 'cc-context-request') {
        if (state.metrics) refreshForFilters();
        else publishAdsContext();
        return;
      }
      if (data.type === 'cc-agent-command') {
        handleAgentCommand(data.command || data);
      }
    });

    const r2 = (v) => v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : String(Math.round(Number(v) * 100) / 100);
    function makeRankedAssets() {
      const campaignByName = {};
      (state.campaignItems || []).forEach(row => {
        if (row && row.filename) campaignByName[normal(row.filename)] = row;
      });
      const assets = state.assets.length
        ? state.assets
        : (state.campaignItems || []).map(r => ({ file: { name: r.filename || 'SKU' }, src: r.image_url || '' }));
      const ranked = assets.map((asset, index) => {
        const camp = campaignByName[normal(asset.file.name)];
        const a = camp?.attributes || {};
        const attrs = {
          color: a.color || '', pattern: a.pattern || '', commodity: a.name || a.commodity || '',
          material: a.material || '', size: a.size || '', brand: a.brand || '', confidence: a.confidence || ''
        };
        const fit = camp && camp.rank_score != null
          ? {
              score: Math.round(Number(camp.rank_score)),
              reason: camp.sim_fit != null
                ? `Campaign rank · similarity ${r2(camp.sim_fit)} · attribute fit ${r2(camp.attr_fit)} · frequency coverage ${r2(camp.freq_coverage)}`
                : 'Rank from the Extract & Rank job'
            }
          : { score: null, reason: camp?.error || 'Run Extract & Rank to score' };
        return { asset, item: camp, camp, attrs, fit, originalIndex: index, campaignRank: camp?.rank };
      });
      ranked.sort((a,b) => {
        if (a.campaignRank != null && b.campaignRank != null && a.campaignRank !== b.campaignRank) return a.campaignRank - b.campaignRank;
        if (a.fit.score === null && b.fit.score !== null) return 1;
        if (a.fit.score !== null && b.fit.score === null) return -1;
        if (a.fit.score !== null && b.fit.score !== null && b.fit.score !== a.fit.score) return b.fit.score - a.fit.score;
        return a.originalIndex - b.originalIndex;
      });
      return ranked.map((item, i) => ({...item, rank: item.campaignRank || (i + 1)}));
    }
    function extractedTags(attrs) {
      return [attrs.color && `Colour: ${attrs.color}`, attrs.pattern && `Pattern: ${attrs.pattern}`, attrs.commodity && `Type: ${attrs.commodity}`, attrs.material && `Material: ${attrs.material}`, attrs.size && `Size: ${attrs.size}`, attrs.brand && `Brand: ${attrs.brand}`].filter(Boolean);
    }
    /* ---------- Ranking deck (shared by real results and the demo) ---------- */
    function cardHTML(c) {
      c = { ...c, rank: esc(c.rank) };
      const p = c.score ?? 0;
      const band = c.score == null ? '' : c.score >= 75 ? 'fit-hi' : c.score >= 50 ? 'fit-mid' : 'fit-lo';
      const rankBadge = c.pending
        ? '<span class="cr-rank"><i class="fa-solid fa-circle-notch animate-spin" aria-hidden="true"></i></span>'
        : `<span class="cr-rank"><b>#${c.rank}</b>${c.top ? '<em>Top Fit</em>' : ''}</span>`;
      return `<article class="cr-card ${c.pending ? 'pending' : ''} ${c.top ? 'top' : ''} ${band} ${c.rank <= 3 ? 'r' + c.rank : ''}" role="listitem" aria-label="${c.pending ? `${esc(c.name)}: ranking in progress` : `Rank ${c.rank}: ${esc(c.name)}, fit ${c.score === null ? 'not scored' : c.score + ' of 100'}`}">
          <div class="cr-media">${c.media}
            ${rankBadge}
            <span class="cr-status ${c.bad ? 'bad' : ''}">${esc(c.status)}</span>
            <span class="cr-ring ${c.score === null ? 'na' : ''}" style="--p:${p}"><b>${c.score === null ? 'N/A' : c.score}</b></span>
          </div>
          <div class="cr-body">
            <div><h4 class="cr-name" title="${esc(c.name)}">${esc(c.name)}</h4><p class="cr-sub">${c.pending ? `Uploaded SKU${c.of ? ` ${c.index} of ${c.of}` : ''} · ranking in progress` : `Rank #${c.rank}${c.of ? ` of ${c.of}` : ''} · Segment fit${c.score === null ? '' : ` ${c.score}/100`}`}</p></div>
            <div class="cr-bar" style="--p:${p}"><i></i></div>
            <div class="cr-tags">${c.tags.length ? c.tags.map(t => `<span class="tag tg-${esc(String(t).split(':')[0].trim().toLowerCase())}">${esc(t)}</span>`).join('') : (c.pending ? '' : '<span class="text-xs text-[#8A7480]">No normalised attributes returned</span>')}</div>
            <p class="cr-scroll-hint">Scroll for details <i class="fa-solid fa-arrow-down"></i></p>
            <div class="cr-sec"><h5>${c.pending ? 'Status' : 'Why This Rank'}</h5><p>${esc(c.reason)}</p></div>
            ${c.breakdown && c.breakdown.length ? `<div class="cr-sec"><h5>Audience Match by Attribute</h5>${c.breakdown.map(b => `<div class="cr-row"><span>${esc(b.label)}</span><b title="${esc(b.value)}">${esc(b.value)}</b><em class="${b.rank && b.rank <= 3 ? 'hit' : ''}">${b.rank ? `#${b.rank} · ${b.share}%` : 'not seen'}</em><u style="--p:${b.fill}"></u>${b.rank !== 1 && b.top ? `<small>Audience favours ${esc(b.top)}</small>` : ''}</div>`).join('')}</div>` : ''}
            ${c.signals && c.signals.length ? `<div class="cr-sec"><h5>Ranking Signals</h5><div class="cr-kv">${c.signals.map(([k, v]) => `<div><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></div>`).join('')}</div></div>` : ''}
            ${c.rankedFor ? `<div class="cr-sec"><h5>Ranked For</h5><p>${esc(c.rankedFor)}</p></div>` : ''}
            ${c.file && c.file.length ? `<div class="cr-sec"><h5>File</h5><div class="cr-kv">${c.file.map(([k, v]) => `<div><span>${esc(k)}</span><b title="${esc(v)}">${esc(v)}</b></div>`).join('')}</div></div>` : ''}
          </div>
        </article>`;
    }

    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    // Pose by distance from the centre card: x offset (% of card width), scale, opacity, z-index.
    const POSES = [[0, 1, 1, 50], [64, .84, 1, 40], [112, .7, .92, 30], [150, .58, .6, 20], [176, .5, 0, 10]];
    function makeDeck(root, { loop = false, autoplay = 0, label = 'creatives' } = {}) {
      root.classList.add('deck');
      root.tabIndex = 0;
      root.setAttribute('role', 'region');
      root.setAttribute('aria-roledescription', 'carousel');
      root.setAttribute('aria-label', label);
      root.innerHTML = `<div class="deck-glow" aria-hidden="true"></div><div class="deck-stage" role="list"></div>
        <button type="button" class="deck-nav prev" aria-label="Previous"><i class="fa-solid fa-chevron-left"></i></button>
        <button type="button" class="deck-nav next" aria-label="Next"><i class="fa-solid fa-chevron-right"></i></button>
        <div class="deck-dots" aria-hidden="true"></div>`;
      const stage = root.querySelector('.deck-stage'), dots = root.querySelector('.deck-dots');
      const prevBtn = root.querySelector('.prev'), nextBtn = root.querySelector('.next');
      const st = { cards: [], i: 0, timer: 0, hoverT: 0, px: 0, py: 0, lock: null, inside: false };

      function layout() {
        const n = st.cards.length;
        st.cards.forEach((c, k) => {
          let d = k - st.i;
          if (loop && n > 2) { d = ((d % n) + n) % n; if (d > n / 2) d -= n; }
          const [x, s, o, z] = POSES[Math.min(Math.abs(d), POSES.length - 1)];
          c.style.setProperty('--x', `${Math.sign(d) * x}%`);
          c.style.setProperty('--y', d ? '0px' : '-8px');
          c.style.setProperty('--s', s);
          c.style.setProperty('--o', o);
          c.style.setProperty('--z', z);
          c.classList.toggle('is-active', d === 0);
          c.classList.toggle('is-gone', o === 0);
          c.setAttribute('aria-current', d === 0 ? 'true' : 'false');
        });
        prevBtn.disabled = n < 2 || (!loop && st.i === 0);
        nextBtn.disabled = n < 2 || (!loop && st.i === n - 1);
        dots.innerHTML = n > 1 && n <= 20 ? st.cards.map((_, k) => `<i class="${k === st.i ? 'on' : ''}"></i>`).join('') : '';
      }
      function go(k, fromPointer = false) {
        const n = st.cards.length;
        if (!n) return;
        st.i = loop ? ((k % n) + n) % n : Math.max(0, Math.min(n - 1, k));
        // After a pointer-driven move the cards shift under the cursor: ignore hover until it really moves again.
        st.lock = fromPointer ? { x: st.px, y: st.py } : null;
        layout();
      }
      function play() {
        clearInterval(st.timer); st.timer = 0;
        if (autoplay && !st.inside && !reduceMotion.matches && st.cards.length > 1 && root.offsetParent) st.timer = setInterval(() => go(st.i + 1), autoplay);
      }
      function set(html) {
        stage.innerHTML = html;
        st.cards = Array.from(stage.children);
        st.i = 0; st.lock = null;
        layout(); play();
      }

      root.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') return;
        st.px = e.clientX; st.py = e.clientY;
        if (st.lock && Math.hypot(st.px - st.lock.x, st.py - st.lock.y) < 40) return;
        st.lock = null;
        const card = e.target.closest('.cr-card');
        clearTimeout(st.hoverT);
        if (!card || card.classList.contains('is-active')) return;
        // Hover intent: the pointer has to rest on a side card briefly before it comes to the centre.
        st.hoverT = setTimeout(() => {
          const under = document.elementFromPoint(st.px, st.py)?.closest('.cr-card');
          if (under === card) go(st.cards.indexOf(card), true);
        }, 170);
      });
      root.addEventListener('pointerenter', () => { st.inside = true; play(); });
      root.addEventListener('pointerleave', () => { st.inside = false; clearTimeout(st.hoverT); play(); });
      root.addEventListener('focusin', () => { st.inside = true; play(); });
      root.addEventListener('focusout', (e) => { if (!root.contains(e.relatedTarget)) { st.inside = root.matches(':hover'); play(); } });
      stage.addEventListener('click', (e) => {
        const card = e.target.closest('.cr-card');
        if (card && !card.classList.contains('is-active')) { clearTimeout(st.hoverT); go(st.cards.indexOf(card), true); }
      });
      prevBtn.addEventListener('click', () => go(st.i - 1));
      nextBtn.addEventListener('click', () => go(st.i + 1));
      root.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); go(st.i + (e.key === 'ArrowRight' ? 1 : -1)); }
        if (e.key === 'Home') { e.preventDefault(); go(0); }
        if (e.key === 'End') { e.preventDefault(); go(st.cards.length - 1); }
      });
      let swipeX = null;
      root.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') swipeX = e.clientX; });
      root.addEventListener('pointerup', (e) => {
        if (swipeX === null) return;
        const dx = e.clientX - swipeX; swipeX = null;
        if (Math.abs(dx) > 40) go(st.i + (dx < 0 ? 1 : -1));
      });
      return { set, play };
    }

    function renderRankStats(list) {
      const scored = list.filter(r => r.fit.score !== null);
      const el = $('rankStats');
      el.classList.toggle('hidden', !list.length);
      if (!list.length) return;
      const best = scored[0];
      const avg = scored.length ? Math.round(scored.reduce((a, r) => a + r.fit.score, 0) / scored.length) : null;
      const stat = (ic, label, value) => `<div class="rank-stat"><i class="ic fa-solid ${ic}"></i><div class="min-w-0"><p>${label}</p><b title="${esc(value)}">${esc(value)}</b></div></div>`;
      el.innerHTML = [
        stat('fa-trophy', 'Best Fit', best ? `${best.fit.score} · ${best.asset.file.name}` : 'Run ranking'),
        stat('fa-chart-simple', 'Average Fit', avg === null ? '—' : `${avg}/100`),
        stat('fa-circle-check', 'Scored', `${scored.length} of ${list.length}`),
        stat('fa-users', 'Audience', `${$('audienceCustomers').textContent} customers`),
      ].join('');
    }

    // Per-attribute comparison with the audience profile: where this SKU's value ranks among what the audience wears.
    function attrBreakdown(attrs, profile) {
      const dist = profile?.distributions || {};
      return [['color', 'Colour'], ['pattern', 'Pattern'], ['commodity', 'Type'], ['material', 'Material'], ['size', 'Size'], ['brand', 'Brand']].map(([k, label]) => {
        const pairs = topN(k === 'brand' ? maskBrandDistribution(dist[k]) : dist[k], 100);
        const v = attrs[k];
        if (!v) return null;
        const total = pairs.reduce((a, [, n]) => a + Number(n), 0) || 1;
        const idx = pairs.findIndex(([n]) => normal(n) === normal(v));
        const hit = idx >= 0 ? pairs[idx] : null;
        return { label, value: v, rank: hit ? idx + 1 : null, share: hit ? Math.round(hit[1] / total * 100) : 0,
          fill: hit ? Math.round(hit[1] / pairs[0][1] * 100) : 0, top: pairs[0]?.[0] || '' };
      }).filter(Boolean);
    }
    function fileInfo(a) {
      if (!a?.file?.size) return []; // campaign loaded from the server: no local file details
      const kb = a.file.size / 1024;
      return [['Size', kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`],
        ['Dimensions', a.w ? `${a.w} × ${a.h}px` : '—'], ['Format', (a.file.type || '').replace('image/', '').toUpperCase() || '—']];
    }
    function cardSignals(row) {
      const c = row.camp || {}, fmt = (v) => v === null || v === undefined || v === '' ? '—' : (Number.isFinite(Number(v)) ? String(Math.round(Number(v) * 100) / 100) : String(v));
      const out = [];
      if (row.camp) out.push(['Similarity Fit', fmt(c.sim_fit)], ['Attribute Fit', fmt(c.attr_fit)], ['Freq. Coverage', fmt(c.freq_coverage)], ['PIN Fit', fmt(c.pin_fit)], ['Rank Score', fmt(c.rank_score)]);
      if (row.attrs.confidence) out.push(['Extraction Conf.', fmt(row.attrs.confidence)]);
      return out.filter(([, v]) => v !== '—'); // the detail API may omit some signals; don't show empty tiles
    }

    const deck = makeDeck($('creativeGrid'), { loop: true, autoplay: 3200, label: 'Ranked creative cards' });
    const NO_IMAGE = '<div class="w-full h-full grid place-items-center"><i class="fa-solid fa-shirt text-5xl text-[#DCC3CE]"></i></div>';
    // signed image URLs expire: show the placeholder rather than a broken image
    $('creativeGrid').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.outerHTML = NO_IMAGE; }, true);
    // The deck + matrix show results only once Extract & Rank has produced scores.
    function rankingReady() { return state.campaignItems.length > 0; }
    /* While a job runs, the carousel shows the images the user uploaded (unranked). Ranks and scores
       replace them only when the job completes and the campaign loads (renderCreatives with a real list). */
    let pendingDeckJob = null;
    function showPendingDeck(job) {
      const n = state.assets.length;
      if (!job || !n || rankingReady()) return false;
      if (pendingDeckJob !== job.job_id) {
        pendingDeckJob = job.job_id;
        const ranked = filtersLabel();
        deck.set(state.assets.map((asset, i) => cardHTML({
          pending: true, media: asset.src ? `<img src="${esc(asset.src)}" alt="${esc(asset.file.name)}" loading="lazy">` : NO_IMAGE,
          rank: '', top: false, score: null, name: asset.file.name, status: 'Ranking in progress', bad: false, tags: [],
          index: i + 1, of: n, rankedFor: ranked, signals: [], breakdown: [], file: fileInfo(asset),
          reason: 'Extracting attributes and comparing this image with the audience. Its rank and fit score appear here when the job finishes.'
        })).join(''));
      }
      $('emptyState').classList.add('hidden');
      $('creativeGrid').classList.remove('hidden');
      $('rankStats').classList.add('hidden');
      $('rankCount').textContent = `${n} creative${n === 1 ? '' : 's'} · ranking…`;
      return true;
    }
    function renderCreatives() {
      const list = rankingReady() ? makeRankedAssets() : [];
      if (!list.length && isJobActive(state.job) && showPendingDeck(state.job)) return;
      if (list.length) pendingDeckJob = null;
      $('rankCount').textContent = `${list.length} creative${list.length === 1 ? '' : 's'}`;
      $('emptyState').classList.toggle('hidden', list.length > 0);
      $('creativeGrid').classList.toggle('hidden', !list.length);
      demoDeck.play();
      const ranked = filtersLabel();
      deck.set(list.map((row) => {
        const { asset, item, attrs, fit, rank } = row;
        return cardHTML({
          media: asset.src ? `<img src="${esc(asset.src)}" alt="${esc(asset.file.name)}" loading="lazy">` : NO_IMAGE,
          rank, top: rank === 1 && fit.score !== null, score: fit.score, name: asset.file.name,
          status: item ? (item.ok ? (item.status || 'Extracted') : 'Extraction failed') : 'Awaiting extraction',
          bad: item && !item.ok, tags: extractedTags(attrs), of: list.length, rankedFor: ranked,
          breakdown: attrBreakdown(attrs, state.profile), signals: cardSignals(row), file: fileInfo(asset),
          reason: fit.score === null ? (fit.reason || 'No comparable segment profile') : `${fit.reason}. Relative preference score.`
        });
      }).join(''));
      renderRankStats(list);
      renderMatrix(list);
      const scored = list.filter(r => r.fit.score !== null).length;
      $('launchMeta').innerHTML = `<span>${esc($('audienceCustomers').textContent)} customers</span><span>${scored} creative${scored === 1 ? '' : 's'} ranked</span>`;
    }

    /* Hand the current audience + ranked creatives to the 1P campaign page (same origin → localStorage). */
    function thumbOf(src, max = 320) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, max / Math.max(img.width, img.height));
          const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
          const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
          try { resolve(cv.toDataURL('image/jpeg', .82)); } catch (_) { resolve(''); }
        };
        img.onerror = () => resolve('');
        // campaign loaded from the server: Campaigns fetches its own signed image URLs (a cross-origin image would taint the canvas)
        if (!src || !src.startsWith('data:')) { resolve(''); return; }
        img.src = src;
      });
    }
    async function stashCampaignThumbs() {
      const f = currentFilters();
      if (lockedBrand) f.brand_name = lockedBrand;
      const list = makeRankedAssets().slice(0, 30); // every uploaded SKU (rank order) for the phone preview
      const thumbs = await Promise.all(list.map(r => thumbOf(r.asset.src)));
      const draft = {
        v: 1, created_at: new Date().toISOString(), campaign_id: state.campaign?.campaign_id || null,
        brand: f.brand_name || '', filters: f, filters_label: filtersLabel(f),
        customers: audienceStats(f).customers,
        creatives: list.map((r, i) => ({ name: r.asset.file.name, rank: r.rank, score: r.fit.score, attrs: r.attrs, reason: r.fit.reason || '', thumb: thumbs[i] }))
      };
      try { localStorage.setItem('suffai_1p_handoff', JSON.stringify(draft)); }
      catch (_) { // storage full: hand off without images
        try { localStorage.setItem('suffai_1p_handoff', JSON.stringify({ ...draft, creatives: draft.creatives.map(c => ({ ...c, thumb: '' })) })); } catch (__) { /* page still opens */ }
      }
    }

    /* ---------- Demo deck: illustrated garments on wooden hangers, looping until real SKUs arrive ---------- */
    const GARMENTS = {
      shirt: { c: ['#F6EAD7', '#E0C9A8', '#8C7052'],
        body: 'M72 50L48 62L34 150L50 155L62 98V206H138V98L150 155L166 150L152 62L128 50L112 50L100 70L88 50Z',
        extra: (o) => `<path d="M86 46L100 70L114 46L121 53L100 80L79 53Z" fill="#FFF8EE" stroke="${o}" stroke-width="1.4"/><path d="M100 72V206" stroke="${o}" stroke-opacity=".5"/>${[94, 118, 142, 166, 190].map(y => `<circle cx="104" cy="${y}" r="2.3" fill="${o}"/>`).join('')}<path d="M110 96h18v20h-18z" fill="none" stroke="${o}" stroke-opacity=".55"/><path d="M37 140l14 4M163 140l-14 4" stroke="${o}" stroke-opacity=".6" stroke-width="1.6"/>` },
      skirt: { c: ['#E8BC5A', '#B9852A', '#6E4C10'],
        body: 'M70 70H130L164 206Q100 222 36 206Z',
        extra: (o) => `<path d="M70 58H130V70H70Z" fill="#C9962F" stroke="${o}" stroke-width="1.4"/><path d="M84 70L64 210M100 70V216M116 70L136 210M92 70L82 214M108 70L118 214" stroke="${o}" stroke-opacity=".35"/><rect x="74" y="46" width="8" height="14" rx="2" fill="#9C8B94"/><rect x="118" y="46" width="8" height="14" rx="2" fill="#9C8B94"/>` },
      tee: { c: ['#EDC3CF', '#C98FA2', '#8E5368'],
        body: 'M76 50L44 66L56 98L70 90V202H130V90L144 98L156 66L124 50Q100 68 76 50Z',
        extra: (o) => `<path d="M76 50Q100 68 124 50" fill="none" stroke="#F8DCE4" stroke-width="5"/><path d="M76 50Q100 68 124 50" fill="none" stroke="${o}" stroke-width="1.2"/><path d="M70 194H130M48 88l10-4M152 88l-10-4" stroke="${o}" stroke-opacity=".5" stroke-dasharray="3 3"/><circle cx="100" cy="128" r="16" fill="none" stroke="#FFF" stroke-opacity=".7" stroke-width="3"/><path d="M93 128l5 5 9-10" fill="none" stroke="#FFF" stroke-opacity=".8" stroke-width="3"/>` },
      dress: { c: ['#9A3657', '#5E1A33', '#3D0F21'],
        body: 'M82 50Q100 62 118 50L124 104L160 210Q100 224 40 210L76 104Z',
        extra: (o) => `<path d="M82 50L78 38M118 50L122 38" stroke="${o}" stroke-width="2"/><path d="M76 104Q100 113 124 104" fill="none" stroke="#E0B654" stroke-width="4"/><path d="M88 120L72 208M112 120L128 208M100 118V216" stroke="#000" stroke-opacity=".18"/>` },
      hoodie: { c: ['#A9C0A5', '#6F8C6C', '#435940'],
        body: 'M72 54Q100 30 128 54L154 68L166 160L150 164L140 108V204H60V108L50 164L34 160L46 68Z',
        extra: (o) => `<path d="M80 54Q100 80 120 54" fill="#58714F" stroke="${o}" stroke-width="1.4"/><path d="M94 70V100M106 70V100" stroke="#F4F1E6" stroke-width="2" stroke-linecap="round"/><path d="M74 150H126L120 182H80Z" fill="none" stroke="${o}" stroke-opacity=".6"/><path d="M60 196H140M36 152l14 4M164 152l-14 4" stroke="${o}" stroke-opacity=".6" stroke-width="2"/>` },
      jacket: { c: ['#7797C6', '#45628E', '#2C4166'],
        body: 'M72 50L46 62L32 160L48 165L60 104V206H140V104L152 165L168 160L154 62L128 50Z',
        extra: (o) => `<path d="M72 50H88L96 70L82 78ZM128 50H112L104 70L118 78Z" fill="#5A7AAA" stroke="${o}" stroke-width="1.3"/><path d="M100 76V206M60 100Q100 110 140 100M70 114h22v18h-22zM108 114h22v18h-22zM60 194H140" fill="none" stroke="#E8C27A" stroke-dasharray="3 3" stroke-width="1.3"/>${[120, 150, 180].map(y => `<circle cx="104" cy="${y}" r="2.6" fill="#C9A24A"/>`).join('')}` },
      sweater: { c: ['#CDBBE6', '#9C86C2', '#5E4A85'],
        body: 'M74 52L46 64L36 170L54 174L62 104V204H138V104L146 174L164 170L154 64L126 52Q100 68 74 52Z',
        extra: (o) => `<path d="M74 52Q100 68 126 52" fill="none" stroke="#E6DCF4" stroke-width="6"/><path d="M62 196H138M38 162l16 4M162 162l-16 4" stroke="${o}" stroke-width="3" stroke-opacity=".5"/>${[84, 116].map(x => `<path d="M${x} 86q7 9 0 18q-7 9 0 18q7 9 0 18q-7 9 0 18q7 9 0 18" fill="none" stroke="${o}" stroke-opacity=".55" stroke-width="1.6"/>`).join('')}<path d="M100 84V190" stroke="${o}" stroke-opacity=".35" stroke-dasharray="1 4" stroke-width="2" stroke-linecap="round"/>` },
      trousers: { c: ['#4A4246', '#1F1B1D', '#0F0D0E'],
        body: 'M66 66H134L140 212H108L100 104L92 212H60Z',
        extra: (o) => `<path d="M66 54H134V66H66Z" fill="#2E282B" stroke="${o}"/><path d="M80 66V54M100 66V54M120 66V54" stroke="#6B6266"/><path d="M80 74L76 210M120 74L124 210" stroke="#FFF" stroke-opacity=".12"/><path d="M70 68Q78 88 90 76M130 68Q122 88 110 76" fill="none" stroke="#FFF" stroke-opacity=".2"/><rect x="73" y="44" width="8" height="12" rx="2" fill="#9C8B94"/><rect x="119" y="44" width="8" height="12" rx="2" fill="#9C8B94"/>` },
    };
    function garmentSVG(key, uid) {
      const g = GARMENTS[key], [c1, c2, o] = g.c, id = `gm${uid}`;
      return `<svg viewBox="0 0 200 230" aria-hidden="true">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
          <linearGradient id="${id}h" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient></defs>
        <path d="M100 40v-9a8 8 0 1 1 8-8" fill="none" stroke="#9C8B94" stroke-width="3" stroke-linecap="round"/>
        <path d="M56 56Q100 34 144 56" fill="none" stroke="#9A6534" stroke-width="7" stroke-linecap="round"/>
        <path d="M60 54Q100 35 140 54" fill="none" stroke="#D9A86C" stroke-width="2" stroke-linecap="round"/>
        <g stroke-linejoin="round" stroke-linecap="round">
          <path d="${g.body}" fill="url(#${id})" stroke="${o}" stroke-width="1.6"/>
          <path d="${g.body}" fill="url(#${id}h)"/>
          ${g.extra(o)}
        </g></svg>`;
    }
    const DEMO = [
      ['shirt', 'linen-shirt-beige.jpg', 94, ['Colour: Beige', 'Pattern: Striped', 'Type: Shirt', 'Material: Linen'], 'Matches the top colour, pattern and garment type for this audience.'],
      ['skirt', 'pleated-skirt-mustard.jpg', 90, ['Colour: Mustard', 'Pattern: Pleated', 'Type: Skirt', 'Material: Polyester'], 'Trending colour with a strong garment-type match.'],
      ['tee', 'graphic-tee-rose.jpg', 86, ['Colour: Rose', 'Pattern: Graphic Print', 'Type: T-Shirt', 'Material: Cotton'], 'Strong pattern and material match; colour is a secondary preference.'],
      ['dress', 'wrap-dress-burgundy.jpg', 81, ['Colour: Burgundy', 'Pattern: Solid', 'Type: Dress', 'Material: Silk'], 'Colour is a top-3 preference; garment type is less common here.'],
      ['hoodie', 'hoodie-sage.jpg', 76, ['Colour: Sage', 'Pattern: Solid', 'Type: Hoodie', 'Material: Fleece'], 'Popular silhouette, but the colour is rarely seen in this audience.'],
      ['jacket', 'denim-jacket.jpg', 71, ['Colour: Blue', 'Pattern: Plain', 'Type: Denim Jacket', 'Material: Denim'], 'Garment type matches; material is a weaker preference.'],
      ['sweater', 'cable-sweater-lilac.jpg', 66, ['Colour: Lilac', 'Pattern: Cable Knit', 'Type: Sweater', 'Material: Wool'], 'Seasonal piece — fewer matching observations in this segment.'],
      ['trousers', 'slim-trousers-black.jpg', 60, ['Colour: Black', 'Pattern: Solid', 'Type: Trousers', 'Material: Polyester'], 'Few attribute overlaps with this audience’s wardrobe.'],
    ];
    const demoDeck = makeDeck($('demoRail'), { loop: true, autoplay: 2800, label: 'Demo ranking' });
    demoDeck.set(DEMO.map(([g, name, score, tags, reason], i) => cardHTML({
      media: garmentSVG(g, i), rank: i + 1, of: DEMO.length, top: i === 0, score, name, status: 'Demo', tags, reason,
      rankedFor: 'Your brand × your PINs × age × gender × RFM',
      breakdown: tags.map((t, j) => {
        const [label, value] = t.split(': '), seen = score - j * 9 > 55;
        const rank = seen ? 1 + j + Math.round((94 - score) / 12) : null, share = seen ? Math.max(4, Math.round(score / 5) - j * 3) : 0;
        return { label, value, rank, share, fill: seen ? Math.max(12, score - j * 14) : 0, top: ['Beige', 'Striped', 'Shirt', 'Cotton'][j] };
      }),
      signals: [['Similarity Fit', (score / 100 - .04).toFixed(2)], ['Attribute Fit', (score / 100 - .09).toFixed(2)], ['Freq. Coverage', (score / 100 - .15).toFixed(2)], ['Rank Score', String(score)]]
    })).join(''));
    function renderMatrix(list) {
      const f = currentFilters();
      $('matrixBody').innerHTML = list.length ? list.map(row => {
        const a = row.attrs; const taste = extractedTags(a).join(' · ') || '—';
        const pins = f.pin_codes || (f.pin_code ? [f.pin_code] : []);
        const pinLabel = !pins.length ? 'No PIN' : (pins.length <= 2 ? pins.map(labelForPin).join(', ') : pins.length + ' PINs');
        return `<tr><td class="px-4 py-3 font-mono ${row.rank === 1 ? 'text-[#6B3A55] font-bold' : 'text-[#8A7480]'}">#${esc(row.rank)}</td><td class="px-4 py-3 text-[#3B2733] font-medium">${esc(row.asset.file.name)}</td><td class="px-4 py-3">${esc(pinLabel)}</td><td class="px-4 py-3">${esc(f.age_group || 'All ages')}</td><td class="px-4 py-3">${esc(displayGender(f.gender))}</td><td class="px-4 py-3">${esc(f.rfm_segment || 'All RFM')}</td><td class="px-4 py-3 whitespace-normal min-w-[220px]">${esc(taste)}</td><td class="px-4 py-3 text-right font-mono ${row.fit.score === null ? 'text-[#8A7480]' : 'text-[#6B3A55] font-bold'}">${row.fit.score === null ? 'N/A' : row.fit.score + '/100'}</td></tr>`;
      }).join('') : '<tr><td colspan="8" class="px-4 py-8 text-center text-[#8A7480]">Reveal your best sellers to see the ranking.</td></tr>';
    }

    function readAsDataUrl(file) {
      return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => { const img = new Image(); img.onload = () => resolve({file, src:reader.result, w:img.naturalWidth, h:img.naturalHeight}); img.onerror = () => resolve({file, src:reader.result}); img.src = reader.result; }; reader.onerror = () => reject(new Error(`Could not read ${file.name}`)); reader.readAsDataURL(file); });
    }
    function assetsChanged() {
      state.campaignItems = []; state.campaign = null; state.rankedKey = null; // old ranks don't apply to a changed set
      pendingDeckJob = null; // a changed set rebuilds the carousel if a job is still running
      const n = state.assets.length;
      $('thumbs').innerHTML = state.assets.map((x, i) => `<div class="thumb"><div class="ph"><img src="${esc(x.src)}" alt="${esc(x.file.name)}"></div>
        <small title="${esc(x.file.name)}">${esc(x.file.name)}</small>
        <button type="button" class="rm" data-rm="${i}" aria-label="Remove ${esc(x.file.name)}"><i class="fa-solid fa-xmark"></i></button></div>`).join('');
      $('uploadSummary').textContent = !n ? `Add ${MIN_SKUS} or more product photos to begin.`
        : n < MIN_SKUS ? `${n} photo${n === 1 ? '' : 's'} added · ${MIN_SKUS - n} more to unlock the ranking.`
        : `${n} photos ready · press Reveal my best sellers.`;
      $('runButton').disabled = state.loading;
      $('clearSkus').disabled = state.loading || !n;
      refreshForFilters();
      if (!state.metrics) renderCreatives();
    }
    /* Only JPG and PNG are accepted (HEIC from iPhones and other formats are refused before any job starts). */
    const isHeic = (f) => /\.(heic|heif)$/i.test(f.name || '') || /^image\/hei[cf]/i.test(f.type || '');
    const isAllowedImage = (f) => /^image\/(jpeg|png)$/i.test(f.type || '') || (!f.type && /\.(jpe?g|png)$/i.test(f.name || ''));
    const nameList = (files) => files.slice(0, 3).map(f => f.name).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
    async function processFiles(fileList) {
      const all = Array.from(fileList || []);
      const chosen = all.filter(isAllowedImage);
      const rejected = all.filter(f => !isAllowedImage(f));
      const notes = [];
      if (rejected.length) {
        const heic = rejected.filter(isHeic);
        notes.push(heic.length
          ? `iPhone HEIC photos are not supported (${nameList(heic)}). Please export them as JPG or PNG and add them again.`
          : `Only JPG and PNG images are supported (${nameList(rejected)} skipped).`);
      }
      if (!chosen.length) { agentAutoRunAfterFiles = false; showRunError(notes.join(' ') || 'Please choose JPG or PNG images.'); return; }
      try {
        const known = new Set(state.assets.map(a => a.file.name + '|' + a.file.size));
        const fresh = chosen.filter(f => !known.has(f.name + '|' + f.size));
        state.assets = state.assets.concat(await Promise.all(fresh.map(readAsDataUrl))); // add to the set, skip duplicates
        if (fresh.length < chosen.length) notes.push(`${chosen.length - fresh.length} duplicate image(s) skipped.`);
        showRunError(notes.join(' '));
        if (fresh.length) assetsChanged(); // all duplicates: keep the current ranking
        if (agentAutoRunAfterFiles && state.assets.length) {
          agentAutoRunAfterFiles = false;
          await runAnalysis();
        }
      } catch (e) { showRunError(e.message); }
    }
    $('thumbs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rm]'); if (!b || state.loading) return;
      state.assets.splice(Number(b.dataset.rm), 1);
      showRunError('');
      assetsChanged();
    });
    $('clearSkus').addEventListener('click', () => {
      if (state.loading || !state.assets.length) return;
      state.assets = []; showRunError('');
      assetsChanged();
    });
    const dropzone = $('dropzone'); const fileInput =$('fileInput');
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', e => { e.preventDefault(); dropzone.classList.remove('dragover'); processFiles(e.dataTransfer.files); });
    fileInput.addEventListener('change', e => { processFiles(e.target.files); fileInput.value = ''; });
    ['filterArea','filterAge','filterGender','filterRfm','filterBrand'].forEach(id => $(id).addEventListener('change', refreshForFilters));
    $('filterBrand').addEventListener('input', refreshForFilters);
    $('filterArea').addEventListener('change', updatePinCount);
    $('runButton').addEventListener('click', runAnalysis);
    $('cancelJobBtn').addEventListener('click', cancelJob);
    $('cancelSubmitBtn').addEventListener('click', cancelSubmit);
    applyBrandLock();
    if (session.role === 'brand' && !lockedBrand) {
      SuffaiSession.fetchMe().then((fresh) => {
        if (!fresh || !fresh.brand_name) return;
        session = fresh;
        lockedBrand = String(fresh.brand_name);
        applyBrandLock();
        refreshForFilters();
      }).catch(() => {});
    }

    const JOB_KEY = 'suffai_rank_job';
    const JOB_POLL_MS = 5000;
    let jobTimer = null;
    let submitAbort = null;
    const isJobActive = (job) => !!job && (job.status === 'queued' || job.status === 'running');

    function fmtDuration(sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0));
      if (sec < 60) return sec + 's';
      const m = Math.floor(sec / 60);
      if (m < 60) return m + ' min';
      const h = Math.floor(m / 60);
      return h + 'h ' + String(m % 60).padStart(2, '0') + 'm';
    }
    function apiError(data, fallback) {
      if (SuffaiSession.formatApiDetail) return SuffaiSession.formatApiDetail(data && data.detail, fallback);
      return (data && typeof data.detail === 'string' && data.detail) || fallback;
    }
    function rememberJob(jobId) {
      try { if (jobId) localStorage.setItem(JOB_KEY, jobId); else localStorage.removeItem(JOB_KEY); } catch (_) { /* ignore */ }
    }
    function rememberedJob() {
      try { return localStorage.getItem(JOB_KEY) || ''; } catch (_) { return ''; }
    }
    // Jobs started from AURA: the chat posts the next step, so no popup here.
    const QUIET_JOBS_KEY = 'suffai_rank_job_quiet';
    function quietJobs() {
      try { const v = JSON.parse(localStorage.getItem(QUIET_JOBS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    }
    function markQuietJob(jobId, on) {
      const ids = quietJobs().filter(id => id !== jobId);
      if (on) ids.push(jobId);
      try { localStorage.setItem(QUIET_JOBS_KEY, JSON.stringify(ids.slice(-10))); } catch (_) { /* ignore */ }
    }

    async function runAnalysis() {
      if (state.loading) return;
      if (lockedBrand) applyBrandLock();
      const f = currentFilters();
      if (lockedBrand) f.brand_name = lockedBrand;
      const missing = checkRequired();
      runChecked = !!missing;
      if (missing === 'brand') { $('filterBrand').focus(); return; }
      if (missing === 'pins') { setTimeout(() => { $('msArea').open = true; $('msArea').querySelector('summary')?.focus(); }); return; }
      if (missing === 'skus') { $('dropzone').focus(); return; }
      showRunError('');
      setLoading(true, 'Uploading SKU images · scheduling ranking job…');
      submitAbort = new AbortController();
      $('cancelSubmitBtn').classList.remove('hidden');
      try {
        const fd = new FormData();
        fd.append('brand_name', f.brand_name);
        fd.append('pin_codes', JSON.stringify(f.pin_codes));
        fd.append('age_group', f.age_group || '');
        fd.append('gender', f.gender || '');
        fd.append('rfm_segment', f.rfm_segment || '');
        state.assets.forEach(({file}) => fd.append('files', file, file.name));
        const res = await fetch(endpoint('/v1/ads-lab/campaign-jobs'), {
          method: 'POST',
          headers: { ...SuffaiSession.authHeaders() },
          body: fd,
          signal: submitAbort.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(apiError(data, `Job could not be submitted (HTTP ${res.status})`));
        state.campaign = null;
        state.campaignItems = [];
        state.rankedKey = JSON.stringify(f);
        rememberJob(data.job.job_id);
        renderJob(data.job);
        $('uploadSummary').textContent = `Ranking job submitted for ${data.job.total_images} image(s).`;
        closeRunModal({ restoreFocus: false }); // collapse the window: the ranking behind it is now live
        $('mainScroll').scrollTo({ top: 0 });
        requestAnimationFrame(() => scrollToStep('stepJob')); // live status + carousel
        scheduleJobPoll(data.job.job_id);
      } catch (e) {
        if (e.name === 'AbortError') {
          $('uploadSummary').textContent = 'Upload cancelled. No ranking job was started from this page.';
          // the server may have accepted the upload just before the abort: surface that job so it can be cancelled
          setTimeout(resumeJob, 1500);
        } else {
          console.error('[ads_lab] job submit failed', e);
          $('uploadSummary').textContent = `Job not submitted: ${e.message}`;
          showRunError(e.message);
        }
      } finally {
        submitAbort = null;
        $('cancelSubmitBtn').classList.add('hidden');
        setLoading(false);
      }
    }

    function cancelSubmit() {
      if (submitAbort) submitAbort.abort();
    }

    function jobEnded(job) {
      rememberJob('');
      markQuietJob(job.job_id, false);
      // AURA reads the real status, so a cancelled job is reported as cancelled, not as a failure
      notifyParent({ type: 'cc-campaign-job-failed', campaign_id: job.campaign_id, job_id: job.job_id });
    }

    async function cancelJob() {
      const job = state.job;
      if (!isJobActive(job)) return;
      if (!confirm('Cancel this Extract & Rank job? It stops after the image in progress, nothing is saved and the campaign is discarded.')) return;
      const btn = $('cancelJobBtn');
      btn.disabled = true;
      btn.querySelector('span').textContent = 'Cancelling…';
      clearTimeout(jobTimer); pollSeq++; // drop in-flight polls so they don't re-render the running state
      try {
        const res = await fetch(endpoint('/v1/ads-lab/campaign-jobs/' + encodeURIComponent(job.job_id) + '/cancel'), {
          method: 'POST',
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(apiError(data, `Job could not be cancelled (HTTP ${res.status})`)), { status: res.status });
        renderJob(data.job);
        jobEnded(data.job);
        $('uploadSummary').textContent = 'Ranking job cancelled. Adjust the audience or images and run Extract & Rank again.';
      } catch (e) {
        console.error('[ads_lab] job cancel failed', e);
        showRunError(e.status === 409 ? 'The job had already finished, so it was not cancelled.' : e.message);
        pollJob(job.job_id); // re-sync with the server's state
      } finally {
        btn.disabled = false;
        btn.querySelector('span').textContent = 'Cancel Job';
      }
    }

    function renderJob(job) {
      state.job = job;
      $('jobCard').classList.remove('hidden');
      const tag = $('jobStatusTag');
      const labels = { queued: 'Queued', running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
      tag.textContent = labels[job.status] || job.status;
      tag.classList.remove('hidden');
      tag.classList.toggle('sim-badge', job.status === 'succeeded');
      $('cancelJobBtn').classList.toggle('hidden', !isJobActive(job));
      $('jobCustomers').textContent = fmtNumber(job.total_customers);
      $('jobImages').textContent = fmtNumber(job.total_images);
      $('jobImagesSub').textContent = job.skipped_images ? `${job.skipped_images} skipped (upload failed)` : 'SKUs to rank';
      $('jobGarments').textContent = fmtNumber(job.total_garments);
      $('jobComparisons').textContent = fmtNumber(job.comparisons);
      const cancelled = job.status === 'cancelled';
      const done = !isJobActive(job);
      renderJobStages(job);
      $('jobHourglass').classList.toggle('hidden', done);
      startEtaCountdown(done ? null : job.eta_seconds, !done ? 'Estimating…' : job.status === 'failed' ? 'Failed' : cancelled ? 'Cancelled' : 'Done');
      $('jobEtaSub').textContent = done
        ? (job.finished_at ? 'Finished ' + String(job.finished_at).replace('T', ' ').slice(0, 16) : '')
        : 'Initial estimate ' + fmtDuration(job.est_seconds);
      const pct = Math.max(0, Math.min(100, Number(job.progress_pct) || 0));
      $('jobProgressBar').style.width = (job.status === 'failed' ? Math.max(pct, 100) : pct) + '%';
      $('jobProgressBar').className = 'job-bar h-full transition-all ' + (job.status === 'succeeded' ? 'succeeded' : job.status === 'failed' ? 'failed' : cancelled ? 'cancelled' : 'running');
      $('jobProgressPct').textContent = Math.round(pct) + '%';
      $('jobProgressLabel').textContent = job.stage === 'personalising'
        ? `All images ranked · saving Style Assistant picks for ${fmtNumber(job.total_customers)} customer(s)`
        : `${job.processed_images || 0} of ${job.total_images} image(s) processed`
          + (job.failed_images ? ` · ${job.failed_images} failed` : '');
      $('jobNote').textContent = cancelled
        ? 'Job cancelled. Nothing was saved; run Extract & Rank again when you are ready.'
        : done
          ? 'Job finished.'
          : 'Your job is running. You can leave this page; it keeps running and progress resumes here when you return. Use Cancel Job to stop it.';
      const err = $('jobError');
      err.textContent = job.status === 'failed' ? (job.error || 'The job did not complete.') : '';
      err.classList.toggle('hidden', job.status !== 'failed');
      document.body.classList.toggle('job-running', isJobActive(job)); // compact status + carousel fit one screen
      if (isJobActive(job)) {
        showPendingDeck(job);
        $('rankCount').textContent = state.assets.length
          ? `${state.assets.length} creative${state.assets.length === 1 ? '' : 's'} · ${job.processed_images || 0} of ${job.total_images} processed`
          : $('rankCount').textContent;
      } else if (job.status !== 'succeeded' && pendingDeckJob) { pendingDeckJob = null; renderCreatives(); } // failed / cancelled: back to the demo
      updateWizard();
      publishAdsContext();
    }

    const DEMO_COPY = { badge: $('demoBadge').textContent, title: $('demoTitle').innerHTML, sub: $('demoSub').innerHTML };
    function setDemoRanking(on, total) {
      $('emptyState').classList.toggle('ranking', on);
      $('demoBadge').textContent = on ? 'Ranking in progress' : DEMO_COPY.badge;
      $('demoTitle').innerHTML = on ? '<i class="fa-solid fa-circle-notch spin"></i>Ranking your SKUs…' : DEMO_COPY.title;
      $('demoSub').innerHTML = on
        ? `Comparing ${total || 'your'} SKU image${total === 1 ? '' : 's'} with what this audience wears. Your ranked cards will appear here.`
        : DEMO_COPY.sub;
    }

    function renderJobStages(job) {
      const total = Number(job.total_images) || 0, processed = Number(job.processed_images) || 0;
      // 0 upload/queued → 1 extracting + comparing images → 2 final ranking → 3 all done
      const stage = job.status === 'succeeded' ? 3 : job.status === 'queued' ? 0 : (total && processed >= total ? 2 : 1);
      const failed = job.status === 'failed', cancelled = job.status === 'cancelled';
      const stopped = failed || cancelled;
      const failAt = stopped ? Math.min(2, total && processed >= total ? 2 : 1) : -1;
      const stopCls = cancelled ? 'stopped' : 'fail';
      document.querySelectorAll('#jobStages li[data-stage]').forEach(li => {
        const k = Number(li.dataset.stage);
        li.className = stopped ? (k < failAt ? 'done' : k === failAt ? stopCls : '') : (k < stage ? 'done' : k === stage ? 'active' : '');
      });
      document.querySelectorAll('#jobStages .js-line').forEach((line, i) => {
        const cur = stopped ? failAt : stage;
        line.className = 'js-line ' + (i < cur ? 'done' : i === cur && !stopped ? 'active' : '');
      });
      const live = $('jobLive');
      live.className = 'job-live' + (failed ? ' bad' : cancelled ? ' stopped' : stage === 3 ? ' ok' : '');
      live.innerHTML = failed ? '<i class="fa-solid fa-circle-xmark"></i> The job stopped — see the error below.'
        : cancelled ? `<i class="fa-solid fa-circle-stop"></i> Job cancelled after ${processed} of ${total} image(s). Nothing was saved.`
        : stage === 3 ? '<i class="fa-solid fa-circle-check"></i> Ranking ready.'
        : stage === 0 ? '<span class="dots">Uploading your SKUs and queueing the job</span>'
        : stage === 1 ? `<span class="dots">Extracting attributes and comparing image ${Math.min(processed + 1, total)} of ${total} against the audience</span>`
        : '<span class="dots">Ranking SKUs for this audience</span>';
      $('jobStatusTag').classList.toggle('live', !(stopped || stage === 3));
      $('thumbs').classList.toggle('scanning', !(stopped || stage === 3));
      setDemoRanking(!(stopped || stage === 3), total);
    }

    // Remaining time ticks every second between polls (each poll re-syncs it to the server's ETA).
    let etaTimer = null;
    function startEtaCountdown(seconds, doneLabel) {
      clearInterval(etaTimer);
      if (seconds == null) { $('jobEta').textContent = doneLabel; return; }
      const end = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
      const tick = () => {
        const left = Math.round((end - Date.now()) / 1000);
        const m = Math.floor(left / 60), sec = String(left % 60).padStart(2, '0');
        $('jobEta').textContent = left > 0 ? (m ? `${m}m ${sec}s` : `${left}s`) + ' left' : 'Finishing…';
      };
      tick();
      etaTimer = setInterval(tick, 1000);
    }

    let pollSeq = 0; // bumped by every new poll/schedule; an in-flight response with an old seq is ignored
    function scheduleJobPoll(jobId, delay = JOB_POLL_MS) {
      clearTimeout(jobTimer); pollSeq++;
      jobTimer = setTimeout(() => pollJob(jobId), delay);
    }

    async function pollJob(jobId) {
      if (!jobId) return;
      clearTimeout(jobTimer);
      const seq = ++pollSeq;
      try {
        const res = await fetch(endpoint('/v1/ads-lab/campaign-jobs/' + encodeURIComponent(jobId)), {
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
        const data = await res.json().catch(() => ({}));
        if (seq !== pollSeq) return;
        if (res.status === 404 || res.status === 401 || res.status === 403) {
          rememberJob(''); clearInterval(etaTimer);
          if (state.job) { $('jobEta').textContent = '—'; $('jobHourglass').classList.add('hidden'); }
          return;
        }
        if (!res.ok) throw new Error(apiError(data, 'HTTP ' + res.status));
        const job = data.job;
        renderJob(job);
        if (job.status === 'succeeded') {
          rememberJob('');
          const quiet = quietJobs().indexOf(job.job_id) >= 0;
          markQuietJob(job.job_id, false);
          await loadCampaignById(job.campaign_id);
          if (!quiet) showCreatedModal(job);
          notifyParent({ type: 'cc-campaign-created', campaign_id: job.campaign_id, job_id: job.job_id });
          return;
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          jobEnded(job);
          return;
        }
        scheduleJobPoll(jobId);
      } catch (e) {
        console.error('[ads_lab] job poll failed', e);
        if (seq === pollSeq) scheduleJobPoll(jobId, JOB_POLL_MS * 2);
      }
    }

    async function resumeJob() {
      let jobId = rememberedJob();
      if (!jobId) {
        try {
          const res = await fetch(endpoint('/v1/ads-lab/campaign-jobs?active=true&limit=1'), {
            headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && Array.isArray(data.jobs) && data.jobs.length) jobId = data.jobs[0].job_id;
        } catch (_) { /* ignore */ }
      }
      if (jobId) { closeRunModal({ restoreFocus: false }); pollJob(jobId); }
    }

    function notifyParent(msg) {
      if (!window.parent || window.parent === window) return;
      try { window.parent.postMessage(msg, '*'); } catch (_) { /* ignore */ }
    }

    function showCreatedModal(job) {
      const c = state.campaign || {};
      const okCount = Math.max(0, (job.processed_images || 0) - (job.failed_images || 0));
      $('createdSummary').textContent = `${okCount} of ${job.total_images} SKU(s) ranked for ${fmtNumber(job.total_customers)} customers`
        + `${c.filters ? ' in ' + filtersLabel({ ...currentFilters(), ...c.filters }) : ''}. Choose how to run it.`;
      const m = $('createdModal');
      if (m.classList.contains('hidden')) modalReturnFocus = document.activeElement;
      m.classList.remove('hidden');
      m.classList.add('flex');
      $('created1pBtn').focus();
    }
    let modalReturnFocus = null;
    function hideCreatedModal() {
      const m = $('createdModal');
      if (m.classList.contains('hidden')) return;
      m.classList.add('hidden');
      m.classList.remove('flex');
      if (modalReturnFocus && modalReturnFocus.isConnected) modalReturnFocus.focus();
      modalReturnFocus = null;
    }

    function scrollToStep(id) {
      const el = $(id);
      if (el) el.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
    }

    function campaignReady() {
      const c = state.campaign;
      return !!(c && c.campaign_id && ['ranked', 'configured', 'exported'].includes(c.status));
    }

    function stepStatus() {
      return {
        opportunity: selectedPinCodes().length > 0 && state.assets.length >= MIN_SKUS && !!(lockedBrand || ($('filterBrand').value || '').trim()),
        job: !!(state.job && state.job.status === 'succeeded') || campaignReady(),
        runmode: !!(state.campaign && ['configured', 'exported', 'launched'].includes(state.campaign.status)),
      };
    }
    function updateWizard() {
      const s = stepStatus();
      const order = ['opportunity', 'job', 'runmode'];
      const current = order.find(k => !s[k]) || 'runmode';
      document.querySelectorAll('.wiz-step').forEach((btn) => {
        const k = btn.dataset.step;
        btn.classList.toggle('done', !!s[k]);
        btn.classList.toggle('current', k === current);
        const num = btn.querySelector('.wiz-num');
        if (num) num.innerHTML = s[k] ? '<i class="fa-solid fa-check text-[9px]"></i>' : String(order.indexOf(k) + 1);
      });
      const ready = campaignReady();
      $('run1pBtn').disabled = !(ready || (state.campaign && state.campaign.status === 'launched'));
      // The same action, right under the ranked carousel so it is seen as soon as ranking finishes
      const canRun = !$('run1pBtn').disabled;
      $('rankActions').classList.toggle('hidden', !canRun);
      const nRanked = state.campaignItems.filter(r => r.ok).length;
      $('rankActionsNote').textContent = state.campaign && state.campaign.status === 'launched'
        ? 'This campaign is already running on SuffAI.'
        : `Ranking ready: ${nRanked} creative${nRanked === 1 ? '' : 's'} ranked for ${$('audienceCustomers').textContent} customers. Next: budget, channels and launch.`;
      const c = state.campaign;
      $('runModeNote').textContent = !c
        ? 'Available once the ranking job completes.'
        : c.status === 'launched'
          ? 'This campaign is already running on SuffAI (simulated). Track it on the Campaigns tab.'
          : c.status === 'exported'
            ? 'Exported for 3P. You can still choose to run it on SuffAI.'
            : `Ranking ready: ${state.campaignItems.filter(r => r.ok).length} ranked SKU(s). Set up and confirm the 1P campaign on the Campaigns tab.`;
    }

    function applyCampaignDraft(ctx) {
      if (!ctx || typeof ctx !== 'object') return;
      if (!state.metrics) { state.pendingDraft = ctx; renderGeoContext(ctx); return; }
      state.sourceContext = ctx;
      const filters = {};
      if (Array.isArray(ctx.pins)) filters.pin_codes = ctx.pins.map(String);
      filters.age_group = ctx.age_group || null;
      filters.gender = ctx.gender || null;
      filters.rfm_segment = ctx.rfm_segment || null;
      applyAgentAdsFilters(filters);
      renderGeoContext(ctx);
      scrollToStep('stepOpportunity');
      updateWizard();
    }
    function renderGeoContext(ctx) {
      const card = $('geoContextCard');
      if (!ctx) { card.classList.add('hidden'); return; }
      const pins = ctx.pins || [];
      const chips = [
        pins.length ? (pins.length <= 3 ? 'PIN ' + pins.join(', ') : pins.length + ' PINs') : null,
        ctx.age_group ? 'Age ' + ctx.age_group : 'All ages',
        displayGender(ctx.gender),
        ctx.rfm_segment || 'All RFM',
        ctx.summary && ctx.summary.customers != null ? Number(ctx.summary.customers).toLocaleString() + ' customers' : null,
      ].filter(Boolean);
      $('geoContextChips').innerHTML = chips.map(c => `<span class="tag">${esc(c)}</span>`).join('');
      $('geoContextInsight').textContent = ctx.insight || 'Geography and audience carried over from Geo.';
      card.classList.remove('hidden');
    }
    function clearGeoContext() {
      state.sourceContext = null;
      try { sessionStorage.removeItem(CAMPAIGN_DRAFT_KEY); } catch (_) { /* ignore */ }
      renderGeoContext(null);
    }

    function openCampaigns(campaignId) {
      if (!campaignId) return;
      hideCreatedModal();
      const msg = { type: 'cc-open-campaigns', campaign_id: campaignId, source_context: state.sourceContext || null };
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(msg, '*');
      } else {
        try { if (state.sourceContext) sessionStorage.setItem('suffai_campaign_source_' + campaignId, JSON.stringify(state.sourceContext)); } catch (_) { /* ignore */ }
        location.href = './campaigns.html?campaign_id=' + encodeURIComponent(campaignId);
      }
    }
    async function run1p() {
      const id = state.campaign && state.campaign.campaign_id;
      if (!id) return;
      await stashCampaignThumbs();
      openCampaigns(id);
    }

    function csvDownload(rows, filename) {
      const csv = rows.map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8;'}));
      const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
    }

    async function run3p() {
      const id = state.campaign && state.campaign.campaign_id;
      if (!id) { downloadCSV(); return; }
      hideCreatedModal();
      setLoading(true, 'Preparing 3P export…');
      try {
        const res = await fetch(endpoint('/v1/ads-lab/campaigns/' + encodeURIComponent(id) + '/export'), {
          method: 'POST',
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(apiError(data, 'Export failed (HTTP ' + res.status + ')'));
        const c = data.campaign || {};
        const aud = data.audience || {};
        const rows = [['rank', 'brand', 'geo_pins', 'age_bucket', 'gender', 'rfm_segment', 'filename', 'garment', 'color', 'pattern', 'material', 'size', 'rank_score', 'pin_fit']];
        (data.items || []).forEach(r => rows.push([
          r.rank, c.brand_name, (aud.pin_codes || []).join('|'), aud.age_group || 'All ages', displayGender(aud.gender),
          aud.rfm_segment || 'All RFM', r.filename, r.name, r.color, r.pattern, r.material, r.size,
          r.rank_score == null ? '' : Number(r.rank_score).toFixed(1), r.pin_fit == null ? '' : r.pin_fit,
        ]));
        csvDownload(rows, `suffai_ranking_${(c.brand_name || 'brand').replace(/\W+/g, '_').toLowerCase()}.csv`);
        if (state.campaign) state.campaign.status = c.status || 'exported';
        $('uploadSummary').textContent = 'Ranking exported for 3P platforms.';
        updateWizard();
        notifyParent({ type: 'cc-campaign-created', campaign_id: id });
      } catch (e) {
        alert(e.message || String(e));
      } finally { setLoading(false); }
    }

    function downloadCSV() {
      const list = makeRankedAssets(); const f = currentFilters();
      const rows = [['rank','brand','geo_pins','age_bucket','gender','rfm_segment','filename','color','pattern','commodity','material','size','sku_brand','rank_score']];
      list.forEach(r => rows.push([r.rank, f.brand_name, (f.pin_codes || []).join('|'), f.age_group || 'All ages', displayGender(f.gender), f.rfm_segment || 'All RFM', r.asset.file.name, r.attrs.color, r.attrs.pattern, r.attrs.commodity, r.attrs.material, r.attrs.size, r.attrs.brand, r.fit.score ?? '']));
      csvDownload(rows, 'ads_lab_segment_ranking.csv');
    }

    document.querySelectorAll('.wiz-step').forEach(btn => btn.addEventListener('click', () => {
      if (btn.dataset.step === 'opportunity') openRunModal(btn); else scrollToStep(btn.dataset.target);
    }));
    $('openRunModal').addEventListener('click', (e) => openRunModal(e.currentTarget));
    $('runClose').addEventListener('click', () => closeRunModal());
    $('runModal').addEventListener('click', (e) => { if (e.target.closest('[data-run-close]')) closeRunModal(); });
    document.addEventListener('keydown', (e) => {
      if (!runModalOpen || !$('createdModal').classList.contains('hidden') && $('createdModal').offsetParent) return;
      if (e.key === 'Escape') { e.preventDefault(); closeRunModal(); return; }
      if (e.key !== 'Tab') return; // keep keyboard focus inside the window
      const f = Array.from($('runGlass').querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')).filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === $('runGlass'))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    $('clearGeoContextBtn').addEventListener('click', clearGeoContext);
    $('run1pBtn').addEventListener('click', run1p);
    $('createRunBtn').addEventListener('click', run1p);
    $('created3pBtn').addEventListener('click', run3p);
    $('created1pBtn').addEventListener('click', run1p);
    $('createdCloseBtn').addEventListener('click', () => { hideCreatedModal(); scrollToStep('stepRunMode'); });
    $('createdModal').addEventListener('click', (e) => { if (e.target === $('createdModal')) hideCreatedModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCreatedModal(); });
    try {
      const raw = sessionStorage.getItem(CAMPAIGN_DRAFT_KEY);
      if (raw) applyCampaignDraft(JSON.parse(raw));
    } catch (e) {
      console.error('[ads_lab] draft restore failed', e);
    }
    $('downloadButton').addEventListener('click', run3p);
    updateWizard();
    if (!rememberedJob()) openRunModal();
    loadMetrics();
    resumeJob();
  

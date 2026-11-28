    let DATA = null;
    let map, markersLayer, circleLayers = [];
    let markerByPin = {}, openPopupPin = null, rebuildingMap = false, lastFitKey = '', lastMapKey = '', legendEl = null, lastHubs = [];
    // Chart.js loads the first time the Taste panel opens. Until then the render code writes to these stand-ins,
    // and adoptChart() copies the latest numbers into the real chart once it exists.
    const standIn = () => ({ data: { labels: [], datasets: [{}] }, options: { scales: { y: {} } }, update() {}, resize() {}, $stub: true });
    let sizeChart = standIn(), rfmChart = standIn(), patternChart = standIn(), sleeveChart = standIn();
    let chartsLoading = false;
    function adoptChart(stand, real) {
      Object.assign(real.data.datasets[0], stand.data.datasets[0]);
      if (stand.data.labels.length) real.data.labels = stand.data.labels;
      if (stand.options.scales.y.suggestedMax != null) real.options.scales.y.suggestedMax = stand.options.scales.y.suggestedMax;
      if (stand.$total != null) real.$total = stand.$total;
      real.update();
      return real;
    }
    function loadTasteCharts() {
      if (chartsLoading || !sizeChart.$stub) return;
      chartsLoading = true;
      loadLib('chartjs').then(() => {
        sizeChart = adoptChart(sizeChart, makeSizeChart());
        patternChart = adoptChart(patternChart, makePatternChart());
        sleeveChart = adoptChart(sleeveChart, makeSleeveChart());
        rfmChart = adoptChart(rfmChart, makeRfmChart());
      }).catch((e) => { console.error('[geo] charts unavailable', e); }).finally(() => { chartsLoading = false; });
    }
    const selection = { pin: [], age: [], gender: [], rfm: [], brand: [] };
    let focusPin = null; // marker click or single PIN filter
    let lastStoreState = null;
    let briefTimer = null, briefTick = null;
    const briefCache = new Map(); // payload JSON → Gemini reply (fallbacks are not cached, so they retry)
    function endBriefLoading() { clearInterval(briefTick); $('briefBody').closest('.market-brief').classList.remove('loading'); }
    // Server/Gemini decisions per PIN, per demographic filter set. Without this, a clicked area's
    // server decision was lost (reverting to the local estimate) as soon as another area was clicked.
    const decisionCache = {};
    let aiPendingPin = null, aiAvailable = true; // aiAvailable flips off after a rule-based fallback reply
    const decisionCtx = (f) => JSON.stringify([f.age, f.gender, f.rfm, f.brand].map(a => (a || []).slice().sort()));
    let briefSeq = 0;
    let lastBriefKey = '';

    const CHART = {
      grid: '#EAD9E0',
      tick: '#8A7480'
    };

    // Relative store score thresholds (percentile of visible PIN scores)
    const STORE_W = { demand: 0.45, garment: 0.25, catchment: 0.20, revenue: 0.10 };
    // Mirrors command_center/geo_proximity.py + geo_analysis.py; the server re-checks and has the final say.
    const PROXIMITY_KM = 4;
    const HV_RFM = new Set(['champions', 'loyal']);
    const HV_DEMAND_W = 0.6;
    const SERVICE_LABEL = 'Service via Existing Store';
    const UNVERIFIED_LABEL = 'Store proximity unverified';
    const WHITESPACE_LABEL = { Yes: 'Open new store', Consider: 'Evaluate whitespace', No: 'Whitespace, not viable' };
    const ZONE_TEXT = { service: 'Within 4 km', whitespace: 'Whitespace', unverified: 'Unverified' };
    let geoStores = { status: 'idle', brand: undefined, stores: [], sources: [] };
    let storesSeq = 0, storeLayer = null;
    const serverLogic = {};   // pin|brand → decision_logic from /v1/geo/brief
    const routeCache = {}, marketCache = {};

    function haversineKm(lat1, lon1, lat2, lon2) {
      const R = 6371.0088, rad = (d) => (d * Math.PI) / 180;
      const dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
      const a = Math.sin(dp / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2;
      return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    }

    /** 4 km guardrail: within PROXIMITY_KM of an existing store → No / Service via Existing Store. */
    function applyProximity(r) {
      const status = geoStores.status;
      let best = null, bestKm = null;
      for (const s of geoStores.stores || []) {
        const km = haversineKm(r.centroid_lat, r.centroid_lon, s.lat, s.lon);
        if (bestKm == null || km < bestKm) { best = s; bestKm = km; }
      }
      r.nearest_store = best;
      r.nearest_store_km = bestKm == null ? null : Math.round(bestKm * 100) / 100;
      if (status !== 'ok' && status !== 'empty') r.proximity_zone = 'unverified';
      else r.proximity_zone = bestKm != null && Math.round(bestKm * 1000) / 1000 <= PROXIMITY_KM ? 'service' : 'whitespace';
      if (r.proximity_zone === 'service') {
        r.decision = 'No'; r.decision_label = SERVICE_LABEL; r.mode = 'optimize';
      } else if (r.proximity_zone === 'unverified') {
        r.decision = r.expansion_decision === 'Yes' ? 'Consider' : r.expansion_decision;
        r.decision_label = status === 'loading' ? 'Checking store proximity…' : UNVERIFIED_LABEL; r.mode = 'expansion';
      } else {
        r.decision = r.expansion_decision; r.decision_label = WHITESPACE_LABEL[r.decision] || r.decision; r.mode = 'expansion';
      }
    }

    const COLOR_HEX = {
      black: '#1a1a1a', white: '#f3efe6', 'off white': '#f4efe4', ivory: '#f6f1e1', cream: '#e8dcc8', beige: '#d6c6a8',
      navy: '#1e2a44', 'navy blue': '#1e2a44', blue: '#3b6ea5', 'sky blue': '#87b8e0', 'light blue': '#a9c8e8', 'dark blue': '#1f3a68',
      teal: '#2f7f7f', grey: '#8a8f96', gray: '#8a8f96', charcoal: '#36454f', silver: '#b8bcc2',
      green: '#3f6b4a', 'olive green': '#6b7a3a', olive: '#6b7a3a', 'dark green': '#2e4a33', mint: '#a8d5ba',
      red: '#b33a3a', maroon: '#6d1a2a', burgundy: '#7a1f3d', wine: '#722f37', pink: '#d48aa8', coral: '#ef7d63', peach: '#f2c1a0',
      brown: '#6b4a32', tan: '#c8a27a', camel: '#c19a6b', khaki: '#c3b091', rust: '#b7472a',
      purple: '#6a4c8c', lavender: '#b9a3d6', yellow: '#d4b83a', mustard: '#d4a017', gold: '#c9a227', orange: '#d4783a',
      multicolor: 'conic-gradient(#d4783a, #d4b83a, #3f6b4a, #3b6ea5, #6a4c8c, #d4783a)',
    };
    const SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '28', '30', '32', '34', '36'];
    const $ = (id) => document.getElementById(id);

    function areaLabel(pin) {
      const g = DATA.pin_geo[pin];
      if (!g) return pin;
      return g.area_label && g.area_label !== pin ? g.area_label : pin;
    }

    function pinOptionLabel(pin) {
      const g = DATA.pin_geo[pin];
      if (g && g.area_label) return `${g.area_label} (${pin})`;
      return pin;
    }

    function matchDemo(cell, pins, ages, genders, rfms) {
      return (!pins.length || pins.includes(cell.pin_code))
        && (!ages.length || ages.includes(cell.age_group))
        && (!genders.length || genders.includes(cell.gender))
        && (!rfms.length || rfms.includes(cell.rfm_segment));
    }

    function mergePairs(cells, field) {
      const m = {};
      for (const c of cells) {
        for (const row of (c[field] || [])) {
          const k = String(row.value || 'unknown');
          if (k === 'unknown' || k === 'na') continue;
          m[k] = (m[k] || 0) + row.count;
        }
      }
      return Object.entries(m).map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
    }

    function withShare(rows) {
      const total = rows.reduce((s, r) => s + r.count, 0) || 1;
      return rows.map(r => ({ ...r, pct: Math.round((r.count / total) * 100) }));
    }

    function colorHex(name) {
      const k = String(name || '').toLowerCase().trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
      if (COLOR_HEX[k]) return COLOR_HEX[k];
      const words = k.split(' '); // "dusty rose pink" → pink
      for (let i = words.length - 1; i >= 0; i--) if (COLOR_HEX[words[i]]) return COLOR_HEX[words[i]];
      return '#B9AEB4';
    }

    function sortSizes(rows) {
      return [...rows].sort((a, b) => {
        const ia = SIZE_ORDER.indexOf(String(a.value).toUpperCase());
        const ib = SIZE_ORDER.indexOf(String(b.value).toUpperCase());
        if (ia === -1 && ib === -1) return String(a.value).localeCompare(String(b.value));
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
    }

    function renderColorStory(rows) {
      const ranked = withShare(rows);
      const el = $('colorStory');
      if (!ranked.length) { el.innerHTML = '<div class="empty-note">No colour signals</div>'; $('colorSum').innerHTML = ''; return; }
      const shown = ranked.slice(0, 10);
      const rest = ranked.slice(10).reduce((t, r) => t + r.pct, 0);
      const NEUTRAL = /black|white|grey|gray|beige|cream|ivory|navy|charcoal|khaki|tan|camel|silver|off white/i;
      const neutralPct = ranked.filter(r => NEUTRAL.test(r.value)).reduce((t, r) => t + r.pct, 0);
      $('colorSum').innerHTML = `<div><span>Colours Seen</span><b>${ranked.length}</b></div>`
        + `<div><span>Top 3 Share</span><b>${ranked.slice(0, 3).reduce((t, r) => t + r.pct, 0)}%</b></div>`
        + `<div><span>Neutrals</span><b>${neutralPct}%</b></div>`;
      el.innerHTML = `<div class="palette" role="img" aria-label="Colour share">`
        + shown.map(r => `<i style="flex:${Math.max(r.pct, 0.5)};background:${colorHex(r.value)}" title="${esc(r.value)} · ${r.pct}%"></i>`).join('')
        + (rest ? `<i style="flex:${rest};background:#E9DFE3" title="Other · ${rest}%"></i>` : '')
        + `</div><div class="palette-legend">`
        + shown.map(r => `<div class="pl"><i style="background:${colorHex(r.value)}"></i><span title="${esc(r.value)}">${esc(r.value)}</span><b>${r.pct}%</b></div>`).join('')
        + (rest ? `<div class="pl"><i style="background:#E9DFE3"></i><span>Other</span><b>${rest}%</b></div>` : '')
        + `</div>`;
    }

    // An empty selection means "no filter" and is shown as every option ticked.
    // dropNone[key] marks the user explicitly unticking Select all (still no filter, but boxes stay clear).
    const dropNone = {};
    function updateDropSummary(key, allLabel) {
      const drop = document.getElementById('drop-' + key);
      const summary = drop.querySelector('.summary');
      const vals = selection[key];
      const boxes = [...drop.querySelectorAll('input[data-key]')];
      const total = boxes.length;
      if (vals.length) dropNone[key] = false;
      const allOn = !vals.length && !dropNone[key];
      const wanted = new Set(vals.map(String));
      boxes.forEach(i => { i.checked = allOn || wanted.has(String(i.value)); });
      const allBox = drop.querySelector('input[data-all]');
      if (allBox) {
        allBox.checked = allOn || (total > 0 && vals.length >= total);
        allBox.indeterminate = vals.length > 0 && vals.length < total;
      }
      drop.classList.toggle('active', vals.length > 0 && vals.length < total);
      if (allOn || (total > 0 && vals.length >= total)) {
        summary.classList.remove('empty');
        summary.textContent = total > 1 ? `All selected (${total})` : allLabel;
        return;
      }
      if (!vals.length) {
        summary.textContent = 'None selected · showing all';
        summary.classList.add('empty');
        return;
      }
      summary.classList.remove('empty');
      if (key === 'pin') {
        summary.textContent = vals.map(p => areaLabel(p)).join(', ');
      } else {
        summary.textContent = vals.join(', ');
      }
    }

    function buildDropdown(key, values, allLabel, labelFn) {
      const panel = $('opts-' + key);
      const allRow = values.length > 1
        ? `<label class="drop-item drop-all"><input type="checkbox" data-all="${key}" /><span>Select All</span></label>`
        : '';
      panel.innerHTML = allRow + values.map(v => {
        const label = labelFn ? labelFn(v) : v;
        return `
          <label class="drop-item">
            <input type="checkbox" data-key="${key}" value="${esc(v)}" />
            <span>${esc(label)}</span>
          </label>`;
      }).join('');

      const commit = (next) => {
        const changed = next.join('\u0001') !== selection[key].join('\u0001');
        selection[key] = next;
        updateDropSummary(key, allLabel);
        if (changed) applyFilters();
      };
      panel.querySelectorAll('input[data-key]').forEach(input => {
        input.addEventListener('change', () => {
          const boxes = [...panel.querySelectorAll('input[data-key]')];
          const picked = boxes.filter(i => i.checked).map(i => i.value);
          dropNone[key] = !picked.length;
          commit(picked.length === boxes.length ? [] : picked);
        });
      });
      const allBox = panel.querySelector('input[data-all]');
      if (allBox) {
        allBox.addEventListener('change', () => {
          dropNone[key] = !allBox.checked;
          commit([]);
        });
      }
      updateDropSummary(key, allLabel);
    }

    function norm01(vals) {
      const nums = vals.filter(v => Number.isFinite(v));
      if (!nums.length) return () => 0;
      const lo = Math.min(...nums);
      const hi = Math.max(...nums);
      if (hi <= lo) return () => (hi > 0 ? 1 : 0);
      return (v) => (Number(v) - lo) / (hi - lo);
    }

    /**
     * Store decision — a line-for-line mirror of the server rule
     * (command_center/main.py · _heuristic_store_decision_from_focus) so a dot's colour never
     * disagrees with the brief. If you change one, change the other.
     */
    function decisionFromScore(score, demand, estFootfall, brandShare, brandGarments) {
      const foot = Number(estFootfall) || 0;
      if (!(demand > 0) || !(brandGarments > 0)) return 'No';
      if (brandShare == null || Number.isNaN(Number(brandShare))) return foot >= 40 ? 'Consider' : 'No';
      const share = Math.round(Number(brandShare) * 1000) / 1000; // server receives the share rounded to 3 dp
      if (share >= 0.35 && foot >= 60) return 'Yes';
      if (share >= 0.22 || (brandGarments >= 3 && foot >= 40)) return 'Consider';
      return 'No';
    }

    const DECISION = {
      Yes: { cls: 'yes', color: '#2E8B57' },
      Consider: { cls: 'consider', color: '#5FA85B' },
      No: { cls: 'no', color: '#C0392B' },
    };
    const decisionOf = (d) => DECISION[d] || DECISION.Consider;

    function isOwnBrand(cellBrand, analysisBrand) {
      if (!analysisBrand) return false;
      const a = String(analysisBrand).trim().toLowerCase();
      const b = String(cellBrand || '').trim().toLowerCase();
      return !!a && a === b;
    }

    /** Brand to score vs Competitors: session brand, else single brand filter, else top wardrobe brand. */
    function resolveAnalysisBrand(garmDemo) {
      const sess = (window.SuffaiSession && SuffaiSession.getSession()) || {};
      if (sess.role === 'brand' && sess.brand_name) return String(sess.brand_name);
      const selected = (selection.brand || []).filter(b => b && b !== 'Competitors');
      if (selected.length === 1) return selected[0];
      const counts = {};
      for (const g of garmDemo || []) {
        const b = String(g.brand || '').trim();
        if (!b || b === 'Competitors') continue;
        counts[b] = (counts[b] || 0) + (Number(g.garments) || 0);
      }
      const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      return ranked.length ? ranked[0][0] : null;
    }

    /**
     * PIN hub centroid FIXED from pin_geo.
     * Demo filters change demand/footfall.
     * Brand vs competitor garment share + brand commodities drive open-store heuristic
     * (Gemini may override with explanation).
     */
    function computeStoreScores(cust, garmDemo, pinFilter, analysisBrand) {
      const pinSet = pinFilter.length ? new Set(pinFilter) : null;
      const byPin = {};

      for (const c of cust) {
        const pin = String(c.pin_code || '');
        if (!pin) continue;
        if (pinSet && !pinSet.has(pin)) continue;
        const row = byPin[pin] || (byPin[pin] = {
          pin, demand: 0, orders: 0, revenue: 0,
          brand_garments: 0, competitor_garments: 0, commodityCounts: {},
        });
        row.demand += Number(c.customers) || 0;
        row.orders += Number(c.orders) || 0;
        row.revenue += Number(c.revenue) || 0;
      }

      for (const g of garmDemo) {
        const pin = String(g.pin_code || '');
        if (!pin || (pinSet && !pinSet.has(pin))) continue;
        if (!byPin[pin]) {
          byPin[pin] = {
            pin, demand: 0, orders: 0, revenue: 0,
            brand_garments: 0, competitor_garments: 0, commodityCounts: {},
          };
        }
        const n = Number(g.garments) || 0;
        const own = isOwnBrand(g.brand, analysisBrand);
        if (own) {
          byPin[pin].brand_garments += n;
          const names = Array.isArray(g.names) ? g.names : [];
          for (const item of names) {
            const name = (item && (item.value || item.name)) || null;
            if (!name) continue;
            const cnt = Number(item.count != null ? item.count : 1) || 0;
            byPin[pin].commodityCounts[name] = (byPin[pin].commodityCounts[name] || 0) + cnt;
          }
        } else {
          byPin[pin].competitor_garments += n;
        }
      }

      // Champions + Loyal demand ignores the RFM filter so narrowing the view never hides it
      const hvByPin = {};
      for (const c of DATA.customer_cells || []) {
        const pin = String(c.pin_code || '');
        if (!pin || (pinSet && !pinSet.has(pin)) || !HV_RFM.has(String(c.rfm_segment || '').trim().toLowerCase())) continue;
        if (!matchDemo(c, [], selection.age, selection.gender, [])) continue;
        hvByPin[pin] = (hvByPin[pin] || 0) + (Number(c.customers) || 0);
      }

      const pinsToScore = pinSet ? [...pinSet] : Object.keys(DATA.pin_geo || {});
      const rows = [];
      for (const pin of pinsToScore) {
        const geo = DATA.pin_geo[pin] || {};
        const lat = geo.centroid_lat != null ? Number(geo.centroid_lat) : null;
        const lon = geo.centroid_lon != null ? Number(geo.centroid_lon) : null;
        if (lat == null || lon == null) continue;

        const agg = byPin[pin] || {
          pin, demand: 0, orders: 0, revenue: 0,
          brand_garments: 0, competitor_garments: 0, commodityCounts: {},
        };
        const catchment = Number(geo.pop_buffer_2km || geo.population_pin || 0) || 0;
        const revInt = agg.demand > 0 ? agg.revenue / agg.demand : 0;
        const est_footfall = Math.round(agg.demand * 18 + (agg.demand > 0 ? catchment * 0.012 : 0));
        const wardrobeTotal = agg.brand_garments + agg.competitor_garments;
        const brand_share = wardrobeTotal > 0 ? agg.brand_garments / wardrobeTotal : null;
        const commodities = Object.entries(agg.commodityCounts)
          .map(([name, count]) => ({ commodity: name, name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 8);

        rows.push({
          pin,
          area_label: geo.area_label || pin,
          demand: agg.demand,
          hv_demand: hvByPin[pin] || 0,
          orders: agg.orders,
          revenue: agg.revenue,
          garment_pull: agg.brand_garments + agg.competitor_garments,
          brand_garments: agg.brand_garments,
          competitor_garments: agg.competitor_garments,
          brand_share,
          commodities,
          catchment_pop: catchment,
          revenue_intensity: revInt,
          est_footfall,
          centroid_lat: lat,
          centroid_lon: lon,
          analysis_brand: analysisBrand,
        });
      }

      const nd = norm01(rows.map(r => r.demand));
      const nh = norm01(rows.map(r => r.hv_demand));
      const ng = norm01(rows.map(r => r.brand_garments));
      const nc = norm01(rows.map(r => r.catchment_pop));
      const nr = norm01(rows.map(r => r.revenue_intensity));
      const ns = norm01(rows.map(r => (r.brand_share == null ? 0 : r.brand_share)));
      for (const r of rows) {
        const catchPart = r.demand > 0 ? STORE_W.catchment * nc(r.catchment_pop) : 0;
        const demandTerm = HV_DEMAND_W * nh(r.hv_demand) + (1 - HV_DEMAND_W) * nd(r.demand);
        r.score = STORE_W.demand * demandTerm
          + STORE_W.garment * ng(r.brand_garments)
          + catchPart
          + STORE_W.revenue * nr(r.revenue_intensity)
          + 0.15 * ns(r.brand_share == null ? 0 : r.brand_share);
        r.heuristic_decision = decisionFromScore(
          r.score, r.demand, r.est_footfall, r.brand_share, r.brand_garments
        );
        r.expansion_decision = r.heuristic_decision === 'Yes' && !(r.hv_demand > 0) ? 'Consider' : r.heuristic_decision;
        applyProximity(r); // map colour; Gemini's view is kept separately in ai_decision
      }
      rows.sort((a, b) => b.score - a.score || b.hv_demand - a.hv_demand || b.demand - a.demand || (b.brand_share || 0) - (a.brand_share || 0));
      return rows;
    }

    function resolveFocusPin(scored) {
      if (focusPin && scored.some(r => r.pin === focusPin)) return focusPin;
      if (selection.pin.length === 1) return selection.pin[0];
      return scored[0] ? scored[0].pin : null;
    }

    function templateBrief(payload) {
      const f = payload.focus_pin;
      const brand = payload.analysis_brand || 'brand';
      const trends = payload.trends || {};
      const kpis = payload.kpis || {};
      const top = (payload.top_pins || []).slice(0, 3)
        .map(p => `${p.area_label} (${p.pin}) — ${p.decision}`)
        .join('; ');
      const taste = [
        trends.top_commodity && `commodity ${trends.top_commodity}`,
        trends.top_color && `colour ${trends.top_color}`,
        trends.top_brand && `brand ${trends.top_brand}`,
      ].filter(Boolean).join(', ');
      const audience = [
        (payload.filters.pins || []).length ? `PIN ${(payload.filters.pins || []).join(', ')}` : 'all hubs',
        (payload.filters.age || []).length ? `age ${(payload.filters.age || []).join('/')}` : null,
        (payload.filters.gender || []).length ? `gender ${(payload.filters.gender || []).join('/')}` : null,
        (payload.filters.rfm || []).length ? `RFM ${(payload.filters.rfm || []).join('/')}` : null,
      ].filter(Boolean).join(' · ');
      if (!f) {
        return `No PIN hubs available for this filter set.\n\nAudience: ${audience}. Customers ${kpis.customers || 0}.`;
      }
      const sharePct = f.brand_share == null ? 'n/a' : (Math.round(f.brand_share * 1000) / 10) + '%';
      const commodities = (f.commodities || []).slice(0, 3)
        .map(c => `${c.commodity || c.name} (${c.count})`).join(', ');
      const row = (lastStoreState && lastStoreState.scored || []).find(r => r.pin === f.pin) || f;
      const action = row.proximity_zone === 'service'
        ? `No new store for ${brand} in ${f.area_label} (PIN ${f.pin}): an existing store is ${row.nearest_store_km} km away (within ${PROXIMITY_KM} km). ${SERVICE_LABEL} and route stock there.`
        : f.decision === 'Yes'
          ? `Recommend opening a store for ${brand} in ${f.area_label} (PIN ${f.pin}).`
          : f.decision === 'Consider'
            ? `Consider a store for ${brand} in ${f.area_label} (PIN ${f.pin}) — mixed signals${row.proximity_zone === 'unverified' ? '; store proximity not verified yet' : ''}.`
            : `Do not open a store for ${brand} in ${f.area_label} (PIN ${f.pin}) under this demographic slice.`;
      return [
        `Audience: ${audience}. Aggregates only (no individual customer data).`,
        `Estimated footfall ~${Math.round(f.est_footfall || 0)} (simulated) · demand ${Math.round(f.demand || 0)} · Champions & Loyalists ${Math.round(f.hv_demand || 0)}.`,
        `${brand} vs competitors in this PIN: share ${sharePct} (${Math.round(f.brand_garments || 0)} vs ${Math.round(f.competitor_garments || 0)} garments).`,
        commodities ? `Brand commodities: ${commodities}.` : 'No brand commodity counts in this slice.',
        taste ? `Trending taste: ${taste}.` : '',
        action,
        top ? `Other hubs: ${top}.` : '',
      ].filter(Boolean).join('\n\n');
    }

    function buildBriefPayload(scored, focus, kpis, trends, analysisBrand) {
      const sess = (window.SuffaiSession && SuffaiSession.getSession()) || {};
      const toPin = (r) => ({
        pin: r.pin,
        area_label: r.area_label,
        decision: r.decision,
        heuristic_decision: r.heuristic_decision || r.decision,
        score: Math.round(r.score * 1000) / 1000,
        est_footfall: r.est_footfall,
        demand: r.demand,
        hv_demand: r.hv_demand,
        catchment_pop: r.catchment_pop,
        garment_pull: r.garment_pull,
        brand_garments: r.brand_garments,
        competitor_garments: r.competitor_garments,
        brand_share: r.brand_share == null ? null : Math.round(r.brand_share * 1000) / 1000,
        commodities: (r.commodities || []).slice(0, 8),
        revenue: Math.round(r.revenue),
      });
      return {
        filters: {
          pins: selection.pin.slice(),
          age: selection.age.slice(),
          gender: selection.gender.slice(),
          rfm: selection.rfm.slice(),
          brand: selection.brand.slice(),
        },
        kpis: {
          customers: kpis.customers,
          high_value_customers: scored.reduce((t, r) => t + (r.hv_demand || 0), 0),
          orders: kpis.orders,
          revenue: Math.round(kpis.revenue),
          garments: kpis.garments,
        },
        analysis_brand: analysisBrand,
        focus_pin: focus ? toPin(focus) : null,
        top_pins: scored.slice(0, 5).map(toPin),
        trends: {
          top_commodity: trends.top_commodity || null,
          top_color: trends.top_color || null,
          top_brand: trends.top_brand || null,
          top_pattern: trends.top_pattern || null,
          top_size: trends.top_size || null,
        },
        role: sess.role || 'admin',
      };
    }

    function renderStoreStrip(scored, focus, analysisBrand) {
      const badge = $('storeDecision');
      if (!focus) {
        $('storeFocusLabel').textContent = 'No hub';
        $('briefSummary').textContent = DATA ? 'No candidate areas for this filter set' : 'Loading areas for your filters…';
        badge.textContent = '—';
        badge.className = 'decision-badge consider';
        $('storeDecisionDetail').textContent = 'No PIN hubs with coordinates for this filter set.';
        $('storeScore').textContent = '—';
        $('storeFootfall').textContent = '—';
        $('storeTopPins').textContent = '—';
        $('storeCardPills').innerHTML = '<div class="empty-note">No areas for this filter set — try widening the filters.</div>';
        renderIntel(null);
        return;
      }
      const brandLabel = analysisBrand || focus.analysis_brand || 'brand';
      const sharePct = focus.brand_share == null ? 'n/a' : (Math.round(focus.brand_share * 1000) / 10) + '%';
      $('storeFocusLabel').textContent = focus.area_label && focus.area_label !== focus.pin
        ? `${focus.area_label} · ${focus.pin}` : `PIN ${focus.pin}`;
      $('briefSummary').textContent = `${$('storeFocusLabel').textContent} · ${focus.decision_label || focus.decision} · score ${focus.score.toFixed(2)}`;
      badge.textContent = focus.decision;
      badge.className = 'decision-badge ' + (
        focus.decision === 'Yes' ? 'yes' : focus.decision === 'No' ? 'no' : 'consider'
      );
      const near = focus.nearest_store_km != null ? ` · nearest store ${focus.nearest_store_km} km` : '';
      $('storeDecisionDetail').textContent =
        `${focus.decision_label || focus.decision}${near} · ${brandLabel} share ${sharePct} (${Math.round(focus.brand_garments || 0)} vs ${Math.round(focus.competitor_garments || 0)} garments) · demand ${focus.demand.toLocaleString()} (${Math.round(focus.hv_demand || 0)} Champions & Loyalists)`
        + (focus.ai_decision ? (focus.ai_decision === focus.decision ? ' · AI agrees' : ' · AI suggests ' + focus.ai_decision) : '');
      $('storeScore').textContent = focus.score.toFixed(2);
      $('storeScoreDetail').textContent = 'Champions & Loyalists-weighted demand, brand garments, share, catchment';
      $('storeFootfall').innerHTML = '~' + esc(focus.est_footfall.toLocaleString()) + '<span class="sim-tag">simulated</span>';
      const topLine = scored.slice(0, 3).map(r => `${r.area_label} (${r.decision})`).join(' · ');
      $('storeTopPins').textContent = 'Top: ' + (topLine || '—');
      renderTopAreas(scored, focus, brandLabel);
      $('storeCardCopy').textContent =
        'Ranked on Champions & Loyalists demand, footfall and how often ' + brandLabel + ' appears in local wardrobes versus competitors. Areas within '
        + PROXIMITY_KM + ' km of an existing ' + brandLabel + ' store are served by that store, not a new one.';
      renderIntel(focus, brandLabel);
    }

    function renderTopAreas(scored, focus, brandLabel) {
      const rows = scored.slice(0, 6);
      if (!rows.length) { $('storeCardPills').innerHTML = '<div class="empty-note">No areas for this filter set.</div>'; return; }
      const max = Math.max(0.0001, ...rows.map(r => r.score));
      const name = (r) => (r.area_label && r.area_label !== r.pin ? r.area_label : 'PIN ' + r.pin);
      const items = (focus && focus.commodities || []).slice(0, 5);
      $('storeCardPills').innerHTML = `<table class="areas">
        <thead><tr><th>#</th><th>Area</th><th>Decision</th><th>Store Zone</th><th>Opportunity</th><th class="num hide-sm">${esc(brandLabel)} Share</th><th class="num hide-sm">Footfall</th></tr></thead>
        <tbody>${rows.map((r, i) => {
          const d = decisionOf(r.decision);
          return `<tr data-pin="${esc(r.pin)}" tabindex="0" class="${focus && focus.pin === r.pin ? 'is-focus' : ''}" aria-label="Focus ${esc(name(r))} on the map">
            <td class="num" style="text-align:left;color:var(--muted)">${i + 1}</td>
            <td class="nm"><b>${esc(name(r))}</b><small>${esc(r.pin)}</small></td>
            <td><span class="dpill ${d.cls}" title="${esc(r.decision_label || '')}">${esc(r.decision)}</span></td>
            <td><span class="zpill ${esc(r.proximity_zone || '')}" title="${esc(r.decision_label || '')}">${esc(ZONE_TEXT[r.proximity_zone] || '—')}${r.nearest_store_km != null ? ' · ' + r.nearest_store_km + ' km' : ''}</span></td>
            <td><div class="sbar"><span><i style="width:${Math.max(4, Math.round((r.score / max) * 100))}%;background:${d.color}"></i></span><span class="num" style="flex:none;height:auto;background:none">${r.score.toFixed(2)}</span></div></td>
            <td class="num hide-sm">${r.brand_share == null ? '—' : Math.round(r.brand_share * 100) + '%'}</td>
            <td class="num hide-sm">~${fmtInt(r.est_footfall)}</td>
          </tr>`;
        }).join('')}</tbody></table>`
        + (items.length ? `<div class="focus-items"><div class="card-title">Top ${esc(brandLabel)} items in ${esc(name(focus))}</div>
            <div class="ap-chips">${items.map(c => `<span class="ap-chip">${esc(c.commodity || c.name)} <b style="font-family:'IBM Plex Mono';color:var(--accent)">${esc(c.count)}</b></span>`).join('')}</div></div>` : '');
    }

    /* ================= 4 km guardrail: stores, decision steps, routing guide, external market ================= */
    const apiUrl = (path) => ((window.DASHBOARD_API || '').replace(/\/$/, '') || '') + path;
    const isAdmin = () => ((window.SuffaiSession && SuffaiSession.getSession()) || {}).role === 'admin';
    const logicKey = (pin, brand) => pin + '|' + (brand || '') + '|' + decisionCtx(selection);

    async function geoApi(path, opts = {}) {
      const res = await fetch(apiUrl(path), {
        ...opts,
        headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...SuffaiSession.authHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(SuffaiSession.formatApiDetail(data.detail, 'HTTP ' + res.status));
        err.status = res.status;
        throw err;
      }
      return data;
    }

    /** Load existing stores of the analysed brand once per brand; re-score when they arrive. */
    async function ensureStores(brand, refresh) {
      if (!refresh && geoStores.brand === brand && geoStores.status !== 'idle') return;
      const seq = ++storesSeq;
      geoStores = { status: brand ? 'loading' : 'unavailable', brand, stores: [], sources: [] };
      renderStoresNote();
      if (!brand) return;
      try {
        const data = await geoApi('/v1/geo/stores?brand=' + encodeURIComponent(brand) + (refresh ? '&refresh=true' : ''));
        if (seq !== storesSeq) return;
        geoStores = { ...data, brand, stores: (data.stores || []).filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon)) };
      } catch (err) {
        if (seq !== storesSeq) return;
        console.warn('[geo] store lookup failed', err);
        geoStores = { status: 'unavailable', brand, stores: [], sources: [], detail: 'Store lookup is unavailable right now.' };
      }
      renderStoresNote();
      lastMapKey = '';
      applyFilters();
    }

    function renderStoresNote() {
      const el = $('storesNote');
      if (!el) return;
      const s = geoStores, brand = esc(s.brand || 'brand');
      const srcs = (s.sources || []).slice(0, 5).map((x, i) => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">[${i + 1}]</a>`).join(' ');
      const refresh = isAdmin() && s.brand && s.status !== 'loading' ? '<button type="button" id="storesRefresh">Refresh Stores</button>' : '';
      if (s.status === 'loading') el.innerHTML = `<span class="ai-dot"></span>Locating existing ${brand} stores with Google Search…`;
      else if (s.status === 'ok') {
        const low = (s.stores || []).filter(x => x.confidence === 'low').length;
        el.innerHTML = `<b>${s.stores.length} existing ${brand} store${s.stores.length === 1 ? '' : 's'}</b> located via Gemini + Google Search · ${PROXIMITY_KM} km rings mark served areas`
          + (low ? ` · ${low} approximate (grey)` : '') + (srcs ? ` · sources ${srcs}` : '') + (s.cached ? ' · cached' : '') + refresh;
      } else if (s.status === 'empty') el.innerHTML = `No existing ${brand} stores found in ${esc(s.city || 'the city')} — every area is whitespace.${srcs ? ' Sources ' + srcs : ''}${refresh}`;
      else el.innerHTML = s.brand
        ? `Store locations could not be verified right now, so Yes is capped at Consider.${refresh}`
        : 'Pick a single brand to check existing store proximity.';
      const btn = $('storesRefresh');
      if (btn) btn.onclick = () => ensureStores(geoStores.brand, true);
    }

    function clientLogic(f, brandLabel) {
      const steps = [{
        status: f.hv_demand > 0 ? 'pass' : 'fail', step: 'High-value demand (Champions & Loyalists)',
        detail: `${Math.round(f.hv_demand || 0)} Champions/Loyal customers in PIN ${f.pin}.` + (f.hv_demand > 0 ? '' : ' A new store needs high-value demand, so Yes is capped at Consider.'),
      }];
      if (f.proximity_zone === 'service') steps.push({ status: 'fail', step: `${PROXIMITY_KM} km proximity rule`, detail: `Nearest ${brandLabel} store ${f.nearest_store ? f.nearest_store.name : ''} is ${f.nearest_store_km} km away (≤ ${PROXIMITY_KM} km): a new store would cannibalise it.` });
      else if (f.proximity_zone === 'whitespace') steps.push({ status: 'pass', step: `${PROXIMITY_KM} km proximity rule`, detail: (f.nearest_store_km != null ? `Nearest store is ${f.nearest_store_km} km away (> ${PROXIMITY_KM} km).` : `No existing ${brandLabel} store found.`) + ' Whitespace candidate.' });
      else steps.push({ status: 'warn', step: `${PROXIMITY_KM} km proximity rule`, detail: geoStores.status === 'loading' ? 'Checking existing store locations…' : 'Store locations could not be verified, so Yes is capped at Consider.' });
      steps.push({ status: 'info', step: 'Demand density & brand fit', detail: `Score ${f.score.toFixed(2)}, est. footfall ~${fmtInt(f.est_footfall)} (simulated), ${brandLabel} share ${f.brand_share == null ? 'n/a' : Math.round(f.brand_share * 100) + '%'}: expansion signal ${f.expansion_decision}.` });
      if (f.proximity_zone !== 'service') steps.push({ status: 'info', step: 'External market (Google Search)', detail: 'Run the external check to test footfall, rents and competition. It can only lower the decision.' });
      steps.push({ status: 'info', step: 'Decision', detail: `${f.decision}: ${f.decision_label}.` });
      return steps;
    }

    function renderIntel(f, brandLabel) {
      if (!f) {
        $('logicList').innerHTML = '<li><i>…</i><span>No area selected.</span></li>';
        $('routeCard').hidden = true; $('marketCard').hidden = true;
        return;
      }
      const brand = lastStoreState && lastStoreState.analysisBrand;
      const steps = serverLogic[logicKey(f.pin, brand)] || clientLogic(f, brandLabel || brand || 'brand');
      const ico = { pass: '✓', fail: '✕', warn: '!', info: 'i' };
      $('logicList').innerHTML = steps.map(s => `<li class="${esc(s.status)}"><i>${ico[s.status] || 'i'}</i><span><b>${esc(s.step)}</b>${esc(s.detail)}</span></li>`).join('');
      const service = f.proximity_zone === 'service';
      $('routeCard').hidden = !service;
      $('marketCard').hidden = service;
      if (service) loadRouting(f, brand);
      else renderMarket(f, brand);
    }

    const mixRows = (rows, key = 'value') => (rows || []).map(m => `<div class="mix-row"><span title="${esc(m[key])}">${esc(m[key])}</span><span class="bar"><i style="width:${Math.round(m.share * 100)}%"></i></span><b>${Math.round(m.share * 100)}%</b></div>`).join('') || '<div class="empty-note">No signal</div>';

    async function loadRouting(f, brand) {
      const key = f.pin + '|' + (brand || '');
      const name = f.area_label && f.area_label !== f.pin ? f.area_label : 'PIN ' + f.pin;
      $('routeMeta').textContent = `Optimisation mode · ${name} is served by an existing store`;
      if (routeCache[key] && routeCache[key].data) { renderRouting(routeCache[key].data); return; }
      $('routeOut').innerHTML = '<div class="empty-note">Building the routing guide…</div>'; // also replaces another area's guide while this one is in flight
      if (routeCache[key] && routeCache[key].busy) return;
      routeCache[key] = { busy: true };
      try {
        const data = await geoApi('/v1/geo/routing-guide', { method: 'POST', body: JSON.stringify({ pin: f.pin, analysis_brand: brand }) });
        routeCache[key] = { data };
        const cur = lastStoreState && lastStoreState.focus;
        if (cur && cur.pin === f.pin) renderRouting(data);
      } catch (err) {
        delete routeCache[key];
        const cur = lastStoreState && lastStoreState.focus;
        if (cur && cur.pin === f.pin) $('routeOut').innerHTML = `<div class="logi-err">${esc(err.message || String(err))}</div>`;
      }
    }

    function renderRouting(g) {
      const st = g.store || {};
      const a = g.assortment || {}, demo = g.demographics || {};
      const gLabel = { F: 'Women', M: 'Men', U: 'Unknown' };
      const curve = (a.size_curve || []).map(s => ({ value: s.size, share: s.share }));
      $('routeOut').innerHTML = `
        <p class="text-[12.5px] m-0">Route stock to <b>${esc(st.name || 'the nearest store')}</b>${st.distance_km != null ? ` (${esc(st.distance_km)} km away)` : ''}. Its ${esc(g.threshold_km)} km catchment covers
          ${(g.pins || []).map(p => `<span class="zpill service">${esc(p.area_label !== p.pin ? p.area_label : 'PIN ' + p.pin)}${p.distance_km != null ? ' · ' + esc(p.distance_km) + ' km' : ''}</span>`).join(' ')}.</p>
        ${(g.actions || []).length ? `<ul class="bul" style="margin:.5rem 0 0">${g.actions.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        <div class="intel-sub">Customer Personas (Groups of ${esc(g.persona_min_customers)}+ Customers)</div>
        ${(g.personas || []).length ? `<table class="persona-tbl"><thead><tr><th>Persona</th><th>Customers</th><th>Avg Order</th><th>Wears</th></tr></thead><tbody>
          ${g.personas.map(p => `<tr class="${p.high_value ? 'hv' : ''}"><td>${esc(p.persona)}${p.merged_groups ? ` <small>(${esc(p.merged_groups)} small groups)</small>` : ''}</td><td>${fmtInt(p.customers)}</td><td>${fmtRs(p.avg_order_value)}</td>
            <td>${esc([...(p.top_commodities || []), ...(p.top_colors || []), ...(p.top_sizes || []).map(s => 'size ' + s)].slice(0, 6).join(', ') || '—')}</td></tr>`).join('')}</tbody></table>`
          : '<div class="empty-note">Not enough customers to show personas without identifying anyone.</div>'}
        ${g.suppressed_customers ? `<p class="text-[11.5px] text-muted m-0 mt-1">${esc(g.suppressed_customers)} customer(s) in very small groups are hidden for privacy.</p>` : ''}
        <div class="intel-sub">Demographics</div>
        <div class="ap-chips">${(demo.age || []).map(x => `<span class="ap-chip">${esc(x.value)} <b>${Math.round(x.share * 100)}%</b></span>`).join('')}
          ${(demo.gender || []).map(x => `<span class="ap-chip">${esc(gLabel[x.value] || x.value)} <b>${Math.round(x.share * 100)}%</b></span>`).join('')}</div>
        <div class="grid-2" style="gap:.8rem">
          <div><div class="intel-sub">Commodity</div>${mixRows(a.commodity)}</div>
          <div><div class="intel-sub">Colour</div>${mixRows(a.color)}</div>
          <div><div class="intel-sub">Pattern</div>${mixRows(a.pattern)}</div>
          <div><div class="intel-sub">Size Curve</div>${mixRows(curve)}</div>
        </div>
        <p class="text-[11.5px] text-muted m-0 mt-2">${esc(g.weighting || '')} ${esc(g.notes || '')}</p>`;
    }

    function renderMarket(f, brand) {
      const key = f.pin + '|' + (brand || '');
      const name = f.area_label && f.area_label !== f.pin ? f.area_label : 'PIN ' + f.pin;
      $('marketIntro').textContent = `Footfall, retail rents and competition around ${name}${f.nearest_store_km != null ? ` (nearest store ${f.nearest_store_km} km)` : ''}. External signals can only lower the decision.`;
      const c = marketCache[key];
      const btn = $('marketRun');
      btn.disabled = !!(c && c.busy) || !brand;
      btn.textContent = c && c.data ? (isAdmin() ? 'Refresh Check' : 'Checked') : c && c.busy ? 'Searching…' : 'Run External Check';
      if (c && c.data && !isAdmin()) btn.disabled = true;
      btn.onclick = () => runMarket(f, brand, !!(c && c.data));
      if (c && c.data) $('marketOut').innerHTML = marketHtml(c.data);
      else if (c && c.error) $('marketOut').innerHTML = `<div class="logi-err">${esc(c.error)}</div>`;
      else if (!(c && c.busy)) $('marketOut').innerHTML = '';
    }

    async function runMarket(f, brand, refresh) {
      const key = f.pin + '|' + (brand || '');
      marketCache[key] = { busy: true };
      renderMarket(f, brand);
      $('marketOut').innerHTML = '<div class="empty-note">Searching Google for footfall, rents and competition…</div>';
      try {
        const data = await geoApi('/v1/geo/market-enrichment', { method: 'POST', body: JSON.stringify({
          pin: f.pin, analysis_brand: brand, expansion_decision: f.expansion_decision, refresh: !!refresh && isAdmin(),
        }) });
        marketCache[key] = { data };
      } catch (err) {
        marketCache[key] = { error: err.message || String(err) };
      }
      const cur = lastStoreState && lastStoreState.focus;
      if (cur && cur.pin === f.pin) renderMarket(cur, brand);
    }

    function marketHtml(d) {
      if (d.status !== 'ok') return `<div class="logi-err">${esc(d.detail || 'External market check is unavailable right now.')}</div>`;
      const m = d.market || {}, ff = m.footfall || {}, rent = m.rent || {}, comp = m.competition || {};
      const vCls = { supportive: 'yes', neutral: 'consider', unfavourable: 'no' }[m.viability] || 'consider';
      const rentTxt = rent.inr_per_sqft_month_low != null || rent.inr_per_sqft_month_high != null
        ? `₹${fmtInt(rent.inr_per_sqft_month_low)}–${fmtInt(rent.inr_per_sqft_month_high)} / sq ft / month` : 'Not published';
      const competitors = comp.competitors && comp.competitors.length ? comp.competitors.join(', ')
        : comp.competitor_count != null ? `${comp.competitor_count} competitor brand(s) nearby` : '';
      return `
        <div style="margin-top:.6rem"><span class="dpill ${vCls}">Viability: ${esc(m.viability || 'neutral')}</span>
          ${d.decision_after ? ` <span class="text-[12px]">Decision ${esc(d.decision_before)} → <b>${esc(d.decision_after)}</b></span>` : ''}</div>
        ${m.summary ? `<p class="text-[12.5px] m-0 mt-2">${esc(m.summary)}</p>` : ''}
        ${d.adjustment_note ? `<p class="text-[12px] m-0 mt-1" style="color:#A3301F">${esc(d.adjustment_note)}</p>` : ''}
        <div class="ap-kv"><span>Footfall</span><b>${esc(ff.level || 'unknown')}</b></div>
        ${(ff.drivers || []).length ? `<div class="text-[11.5px] text-muted">${esc(ff.drivers.join(' · '))}</div>` : ''}
        <div class="ap-kv"><span>Retail Rent</span><b>${esc(rentTxt)}</b></div>
        ${rent.rental_yield_pct != null ? `<div class="ap-kv"><span>Rental Yield</span><b>${esc(rent.rental_yield_pct)}%</b></div>` : ''}
        <div class="ap-kv"><span>Apparel Competition</span><b>${esc(comp.level || 'unknown')}${comp.apparel_store_count_estimate != null ? ' · ~' + fmtInt(comp.apparel_store_count_estimate) + ' stores' : ''}</b></div>
        ${competitors ? `<div class="text-[11.5px] text-muted">${esc(competitors)}</div>` : ''}
        ${(comp.malls_nearby || []).length ? `<div class="text-[11.5px] text-muted">Malls: ${esc(comp.malls_nearby.join(', '))}</div>` : ''}
        <div class="intel-sub">Sources${d.cached ? ' · cached' : ''}</div>
        ${(d.sources || []).length ? `<ol class="src-list">${d.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a></li>`).join('')}</ol>` : '<div class="empty-note">No sources returned</div>'}
        ${d.search_entry_html ? `<iframe class="search-chip" sandbox="allow-popups allow-popups-to-escape-sandbox" title="Google Search suggestions" srcdoc="${esc(d.search_entry_html)}"></iframe>` : ''}
        <p class="text-[11px] text-muted m-0 mt-1">${esc(d.label || '')}</p>`;
    }

    function refreshOpenPopup(pin) {
      const m = pin && markerByPin[pin];
      const row = m && lastStoreState && (lastStoreState.scored || []).find(r => r.pin === pin);
      if (m && row && m.isPopupOpen()) m.getPopup().setContent(areaPopupHtml(row));
    }

    function scheduleMarketBrief(payload) {
      const key = JSON.stringify(payload);
      if (key === lastBriefKey && $('briefBody').dataset.source === 'gemini') return;
      briefSeq++; // invalidate any in-flight reply for older filters before the debounce fires
      $('briefBody').textContent = templateBrief(payload);
      $('briefBody').classList.add('muted');
      $('briefBody').dataset.source = 'template';
      const pin = payload.focus_pin && payload.focus_pin.pin;
      const known = pin && (decisionCache[decisionCtx(payload.filters)] || {})[pin];
      aiPendingPin = aiAvailable && pin && !known ? pin : null;
      refreshOpenPopup(pin);
      clearTimeout(briefTimer);
      clearInterval(briefTick);
      $('briefErr').hidden = true;
      if (briefCache.has(key)) { fetchMarketBrief(payload, key); return; } // instant: same filters as before
      const box = $('briefBody').closest('.market-brief'), t0 = Date.now();
      box.classList.add('loading');
      const meta = () => { const s = Math.round((Date.now() - t0) / 1000); $('briefMeta').innerHTML = `<span class="ai-dot"></span>Gemini is writing the brief…${s >= 3 ? ' ' + s + 's' : ''}`; };
      meta(); briefTick = setInterval(meta, 1000);
      briefTimer = setTimeout(() => fetchMarketBrief(payload, key), 500);
    }

    /** One Gemini call per payload: shared by the focused brief and the background prefetch. */
    const briefInflight = new Map();
    function requestBrief(payload, key) {
      if (briefCache.has(key)) return Promise.resolve({ res: { ok: true, status: 200 }, data: briefCache.get(key) });
      if (!briefInflight.has(key)) {
        const apiBase = (window.DASHBOARD_API || '').replace(/\/$/, '');
        const p = fetch((apiBase || '') + '/v1/geo/brief', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(window.SuffaiSession ? SuffaiSession.authHeaders() : {}),
          },
          body: JSON.stringify(payload),
        }).then(async (r) => {
          const data = await r.json().catch(() => ({}));
          if (r.ok && data.decision && !data.fallback) {
            briefCache.set(key, data);
            if (briefCache.size > 150) briefCache.delete(briefCache.keys().next().value); // keep the newest 150
          }
          return { res: { ok: r.ok, status: r.status }, data };
        }).finally(() => briefInflight.delete(key));
        briefInflight.set(key, p);
      }
      return briefInflight.get(key);
    }

    /** Store Gemini's verdict for a PIN and refresh the strip / open popup if it is on screen. */
    function applyAiDecision(payload, data) {
      const briefPin = payload.focus_pin && payload.focus_pin.pin;
      if (data.fallback) aiAvailable = false; else if (data.decision) aiAvailable = true;
      if (briefPin && Array.isArray(data.decision_logic) && decisionCtx(selection) === decisionCtx(payload.filters)) {
        serverLogic[logicKey(briefPin, payload.analysis_brand)] = data.decision_logic;
        const cur = lastStoreState && lastStoreState.focus;
        if (cur && cur.pin === briefPin) renderIntel(cur, payload.analysis_brand);
      }
      if (!data.decision || !briefPin || data.fallback) return;
      const ctx = decisionCtx(payload.filters);
      (decisionCache[ctx] = decisionCache[ctx] || {})[briefPin] = { decision: data.decision, explanation: data.explanation || '', factors: Array.isArray(data.key_factors) ? data.key_factors : [], confidence: data.confidence || '' };
      if (!lastStoreState || decisionCtx(selection) !== ctx) return;
      const row = (lastStoreState.scored || []).find(r => r.pin === briefPin);
      if (!row) return;
      const k = decisionCache[ctx][briefPin];
      row.ai_decision = k.decision; row.ai_explanation = k.explanation; row.ai_factors = k.factors; row.ai_confidence = k.confidence;
      renderStoreStrip(lastStoreState.scored, lastStoreState.focus, payload.analysis_brand);
      const m = markerByPin[briefPin];
      if (m && m.isPopupOpen()) m.getPopup().setContent(areaPopupHtml(row));
    }

    /* Pre-compute "Why …?" for every hub in the background, so clicking a map point is instant.
       Same payload as a click would build → same cache key. Two at a time, newest filters win. */
    let prefetchGen = 0, prefetchTimer = null;
    const PREFETCH_MAX_PINS = 12;
    function prefetchBriefs(scored, kpis, trends, analysisBrand) {
      const gen = ++prefetchGen;
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(async () => {
        const queue = scored.slice(0, PREFETCH_MAX_PINS)
          .map(r => buildBriefPayload(scored, r, kpis, trends, analysisBrand))
          .filter(p => !((decisionCache[decisionCtx(p.filters)] || {})[p.focus_pin.pin]));
        const worker = async () => {
          while (queue.length && gen === prefetchGen && aiAvailable) {
            const p = queue.shift();
            try { const { data } = await requestBrief(p, JSON.stringify(p)); if (gen === prefetchGen) applyAiDecision(p, data); }
            catch (_) { /* a click will retry this PIN */ }
          }
        };
        await Promise.all([worker(), worker()]);
      }, 1200); // wait for filter clicks to settle
    }

    async function fetchMarketBrief(payload, key) {
      const seq = ++briefSeq;
      const fallback = templateBrief(payload);
      try {
        const { res, data } = await requestBrief(payload, key);
        if (seq !== briefSeq) return;
        endBriefLoading();

        const decision = data.decision;
        const explanation = data.explanation || '';
        const briefText = data.brief || fallback;
        const factors = Array.isArray(data.key_factors) ? data.key_factors : [];
        const briefPin = payload.focus_pin && payload.focus_pin.pin;
        aiPendingPin = null; // every outcome below ends the popup's "Asking Gemini…" state

        if (!res.ok && !data.brief && !data.decision) {
          refreshOpenPopup(briefPin);
          const detail = SuffaiSession.formatApiDetail(data.detail, 'HTTP ' + res.status);
          console.warn('[geo] brief hard fail request_id=%s detail=%s', data.request_id || '—', detail);
          $('briefBody').textContent = fallback;
          $('briefBody').classList.remove('muted');
          $('briefBody').dataset.source = 'template';
          $('briefMeta').textContent = 'Rule-based summary';
          $('briefErr').hidden = false;
          $('briefErr').textContent = 'The AI brief is unavailable right now, so this is a rule-based summary.';
          lastBriefKey = key;
          return;
        }

        // Gemini's verdict is shown as an opinion (popup + strip); the dot keeps the shared rule colour.
        // Rule-based fallback replies equal the dot's decision already, so there is nothing to apply.
        applyAiDecision(payload, data);

        refreshOpenPopup(briefPin);
        // The fallback "explanation" is server debug text (raw field values); only show Gemini's reasoning.
        // Gemini writes light markdown: escape everything, then allow **bold** only.
        const md = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*/g, '');
        $('briefBody').innerHTML = md(briefText)
          + (!data.fallback && factors.length ? `<span class="brief-factors">${factors.map(f => `<span>${esc(f)}</span>`).join('')}</span>` : '')
          + (!data.fallback && explanation ? `<details class="brief-expl"><summary>Why This Decision</summary>${md(explanation)}</details>` : '');
        $('briefBody').classList.remove('muted');
        $('briefBody').dataset.source = data.fallback ? 'heuristic' : 'gemini';
        $('briefMeta').innerHTML = data.fallback ? 'Rule-based summary'
          : '<span class="ai-dot"></span>' + esc('AI brief · ' + (data.model || 'Gemini') + (data.confidence ? ' · ' + data.confidence + ' confidence' : ''));
        if (data.fallback && data.detail) {
          console.warn('[geo] brief fallback', data.request_id, data.detail);
          $('briefErr').hidden = false;
          $('briefErr').textContent = 'The AI brief is unavailable right now, so this is a rule-based summary.';
        } else {
          $('briefErr').hidden = true;
        }
        lastBriefKey = key;
        console.info('[geo] brief ok request_id=%s decision=%s fallback=%s', data.request_id, decision, !!data.fallback);
      } catch (err) {
        if (seq !== briefSeq) return;
        endBriefLoading();
        aiPendingPin = null;
        refreshOpenPopup(payload.focus_pin && payload.focus_pin.pin);
        console.error('[geo] brief network error', err);
        $('briefBody').textContent = fallback;
        $('briefBody').classList.remove('muted');
        $('briefBody').dataset.source = 'template';
        $('briefMeta').textContent = 'Rule-based summary';
        $('briefErr').hidden = false;
        $('briefErr').textContent = 'Could not reach the AI brief service, so this is a rule-based summary.';
        lastBriefKey = key;
      }
    }

    function applyFilters() {
      updateFilterBadge();
      const pins = selection.pin;
      const ages = selection.age;
      const genders = selection.gender;
      const rfms = selection.rfm;
      const brands = selection.brand;

      if (pins.length === 1) focusPin = pins[0];
      else if (focusPin && pins.length && !pins.includes(focusPin)) focusPin = null;

      const cust = DATA.customer_cells.filter(c => matchDemo(c, pins, ages, genders, rfms));
      // Demo-filtered garments for competition (do not brand-filter — need Competitors)
      const garmDemo = DATA.garment_cells.filter(c => matchDemo(c, pins, ages, genders, rfms));
      const garm = garmDemo.filter(c => !brands.length || brands.includes(c.brand));
      const analysisBrand = resolveAnalysisBrand(garmDemo);
      ensureStores(analysisBrand);

      const customers = cust.reduce((s, c) => s + c.customers, 0);
      const orders = cust.reduce((s, c) => s + c.orders, 0);
      const revenue = cust.reduce((s, c) => s + c.revenue, 0);
      const garments = garm.reduce((s, c) => s + c.garments, 0);

      const sizes = sortSizes(mergePairs(garm, 'sizes'));
      const colors = mergePairs(garm, 'colors');
      const patterns = mergePairs(garm, 'patterns');
      const sleeves = mergePairs(garm, 'sleeve_types');
      const collars = mergePairs(garm, 'collar_types');
      const materials = mergePairs(garm, 'materials');
      const commodities = mergePairs(garm, 'commodities').length
        ? mergePairs(garm, 'commodities')
        : mergePairs(garm, 'names');

      const brandMix = {};
      for (const g of garm) brandMix[g.brand] = (brandMix[g.brand] || 0) + g.garments;
      const brandsArr = Object.entries(brandMix).map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);

      const rfmMix = {};
      for (const c of cust) {
        const m = rfmMix[c.rfm_segment] || (rfmMix[c.rfm_segment] = { count: 0, orders: 0, revenue: 0 });
        m.count += c.customers; m.orders += c.orders; m.revenue += c.revenue;
      }
      const rfmArr = Object.entries(rfmMix).map(([value, m]) => ({ value, ...m }));

      const topColor = colors[0];
      const topPattern = patterns[0];
      const topSleeve = sleeves[0];
      const topCollar = collars[0];
      const topSize = withShare(sizes).sort((a, b) => b.count - a.count)[0];
      const topCommodity = commodities[0];

      const ICON = {
        pattern: '<path d="M4 4h6v6H4zM14 14h6v6h-6zM14 4h6v6h-6zM4 14h6v6H4z"/>',
        sleeve: '<path d="M8 3l-5 4 3 4 2-1v11h8V10l2 1 3-4-5-4c-1 2-2.5 3-4 3S9 5 8 3z"/>',
        collar: '<path d="M7 4l5 6 5-6M7 4L4 9l4 3M17 4l3 5-4 3M12 10v10"/>',
        size: '<path d="M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2"/>',
        fabric: '<path d="M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"/>',
        item: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01"/>',
      };
      const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
      const lead = (list) => withShare(list).slice().sort((a, b) => b.count - a.count)[0];
      const tile = (label, row, ico, sw) => row ? `
        <div class="dna"><div class="dna-ico${sw ? ' sw' : ''}" ${sw ? `style="background:${sw}"` : ''}>${sw ? '' : svg(ico)}</div>
          <div class="dna-txt"><span>${label}</span><b title="${esc(row.value)}">${esc(row.value)}</b><em>${row.pct}% share</em></div></div>` : '';

      if (!garments) {
        $('tasteHeadline').textContent = 'No garment observations for this filter set.';
        $('tasteSummary').textContent = 'No garment observations for this filter set.';
        $('tastePills').innerHTML = '';
      } else {
        const parts = [];
        if (topColor) parts.push(topColor.value);
        if (topPattern) parts.push(topPattern.value + ' patterns');
        if (topSleeve) parts.push(topSleeve.value + ' sleeves');
        $('tasteHeadline').textContent = parts.length
          ? `Audience leans ${parts.join(' · ')}.`
          : 'Assortment signals available below.';
        $('tasteSummary').textContent = $('tasteHeadline').textContent;
        const c = lead(colors);
        $('tastePills').innerHTML = [
          tile('Colour', c, null, c && colorHex(c.value)),
          tile('Pattern', lead(patterns), ICON.pattern),
          tile('Sleeve', lead(sleeves), ICON.sleeve),
          tile('Collar', lead(collars), ICON.collar),
          tile('Core Size', lead(sizes), ICON.size),
          tile('Fabric', lead(materials), ICON.fabric),
          tile('Top Item', lead(commodities), ICON.item),
        ].join('');
      }

      // Context: which audience these numbers describe
      const ctx = [
        ['pin', 'All areas', v => areaLabel(v)], ['age', 'All ages'], ['gender', 'All genders'],
        ['rfm', 'All segments'], ['brand', 'All brands'],
      ];
      $('tasteContext').innerHTML = ctx.map(([k, all, fmt]) => selection[k].length
        ? `<span class="ctx-chip on">${esc(selection[k].map(fmt || (x => x)).join(', '))}</span>`
        : `<span class="ctx-chip">${all}</span>`).join('');

      renderColorStory(colors);

      // Pattern → doughnut with legend
      const pats = withShare(patterns).slice(0, 6);
      patternChart.data.labels = pats.map(x => x.value);
      patternChart.data.datasets[0].data = pats.map(x => x.pct);
      patternChart.data.datasets[0].backgroundColor = pats.map((_, i) => MULTI[i % MULTI.length]);
      patternChart.update();
      $('patternTop').textContent = pats[0] ? pats[0].value : '—';
      $('patternLegend').innerHTML = pats.map((x, i) => `<div><i style="background:${MULTI[i % MULTI.length]}"></i><span title="${esc(x.value)}">${esc(x.value)}</span><b>${x.pct}%</b></div>`).join('') || '<div class="empty-note">No pattern signals</div>';

      // Sleeve → polar area
      const slv = withShare(sleeves).slice(0, 6);
      sleeveChart.data.labels = slv.map(x => x.value);
      sleeveChart.data.datasets[0].data = slv.map(x => x.pct);
      sleeveChart.data.datasets[0].backgroundColor = slv.map((_, i) => hexA(MULTI[(i + 1) % MULTI.length], 0.78));
      sleeveChart.update();
      $('sleeveLegend').innerHTML = slv.map((x, i) => `<span><i style="background:${MULTI[(i + 1) % MULTI.length]}"></i>${esc(x.value)} <b>${x.pct}%</b></span>`).join('');

      // Collar → 10×10 waffle (1 square = 1%)
      const col = withShare(collars);
      const colTop = col.slice(0, 5), colOther = Math.max(0, 100 - colTop.reduce((t, x) => t + x.pct, 0));
      const cells = [];
      colTop.forEach((x, i) => { for (let k = 0; k < x.pct && cells.length < 100; k++) cells.push([MULTI[(i + 2) % MULTI.length], x.value + ' · ' + x.pct + '%']); });
      while (cells.length < 100 && col.length) cells.push(['#E9DFE3', 'Other · ' + colOther + '%']);
      $('collarMix').innerHTML = col.length ? cells.map(([c, t]) => `<i style="background:${c}" title="${esc(t)}"></i>`).join('') : '';
      $('collarLegend').innerHTML = col.length
        ? colTop.map((x, i) => `<span><i style="background:${MULTI[(i + 2) % MULTI.length]}"></i>${esc(x.value)} <b>${x.pct}%</b></span>`).join('') + (colOther ? `<span><i style="background:#E9DFE3"></i>Other <b>${colOther}%</b></span>` : '')
        : '<span class="empty-note">No collar data</span>';

      // Fabric → bubble cloud (area ∝ share)
      const fab = withShare(materials).slice(0, 8);
      const fabMax = Math.max(1, ...fab.map(x => x.pct));
      $('materialMix').innerHTML = fab.length ? fab.map((x, i) => {
        const d = Math.round(58 + 62 * Math.sqrt(x.pct / fabMax));
        const sw = fabricSwatch(x.value, MULTI[(i + 3) % MULTI.length]);
        const n = parseInt(sw.base.slice(1), 16);
        const light = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 160; // readable text on pale fabrics
        return `<div class="bub fabric${light ? ' light' : ''}" style="width:${d}px;height:${d}px;background-color:${sw.base};background-image:${sw.tex};background-size:${sw.size || 'auto'}" title="${esc(x.value)} · ${x.pct}%"><b>${x.pct}%</b><span>${esc(x.value)}</span></div>`;
      }).join('') : '<div class="empty-note">No fabric signals</div>';

      // Size → smooth area curve, leading size marked
      const sizeShares = withShare(sizes);
      const sizeMax = Math.max(0, ...sizeShares.map(x => x.pct));
      const uniqueLead = sizeShares.filter(x => x.pct === sizeMax).length === 1;
      sizeChart.data.labels = sizeShares.map(x => x.value);
      sizeChart.data.datasets[0].data = sizeShares.map(x => x.pct);
      sizeChart.data.datasets[0].pointRadius = sizeShares.map(x => (uniqueLead && x.pct === sizeMax ? 7 : 4));
      sizeChart.data.datasets[0].pointBackgroundColor = sizeShares.map(x => (uniqueLead && x.pct === sizeMax ? '#6B3A55' : '#fff'));
      sizeChart.options.scales.y.suggestedMax = Math.ceil((sizeMax + 3) / 5) * 5;
      sizeChart.update();
      const core = sizeShares.slice().sort((a, b) => b.count - a.count).slice(0, 2);
      $('sizeMeta').textContent = core.length === 2 && !(sizeMax - Math.min(...sizeShares.map(x => x.pct)) <= 2)
        ? `Core ${core[0].value} + ${core[1].value} = ${core[0].pct + core[1].pct}%` : 'Even demand across sizes';

      // Brands → lollipop, analysis brand highlighted
      const brandTotal = brandsArr.reduce((t, b) => t + b.count, 0) || 1;
      const bShares = brandsArr.map(b => ({ ...b, pct: Math.round((b.count / brandTotal) * 1000) / 10 }));
      const bMax = Math.max(1, ...bShares.map(b => b.pct));
      $('brandLolli').innerHTML = bShares.length ? bShares.map(b => {
        const own = isOwnBrand(b.value, analysisBrand), c = own ? '#6B3A55' : '#C59FB0', w = (b.pct / bMax) * 100;
        return `<div class="lol${own ? ' own' : ''}" style="--c:${c}"><span class="n" title="${esc(b.value)}">${esc(b.value)}</span><span class="tr"><span class="st" style="width:${w}%"></span><span class="dt" style="left:${w}%"></span></span><span class="p">${b.pct}%</span></div>`;
      }).join('') : '<div class="empty-note">No brand data</div>';
      $('brandMeta').textContent = analysisBrand ? `${analysisBrand} highlighted · share of garments` : 'Share of garments';

      // Key insights — generated from the same aggregates
      renderInsights({ colors, sizes, materials, patterns, brandsArr: bShares, analysisBrand, rfmArr });

      // RFM doughnut + legend
      const rfmSorted = rfmArr.slice().sort((a, b) => b.count - a.count);
      const rfmTotal = rfmSorted.reduce((t, r) => t + r.count, 0);
      rfmChart.data.labels = rfmSorted.map(x => x.value);
      rfmChart.data.datasets[0].data = rfmSorted.map(x => x.count);
      rfmChart.data.datasets[0].backgroundColor = rfmSorted.map((_, i) => RFM_COLORS[i % RFM_COLORS.length]);
      rfmChart.$total = rfmTotal;
      rfmChart.update();
      $('rfmTotal').textContent = rfmTotal.toLocaleString('en-IN');
      $('rfmLegend').innerHTML = rfmSorted.length
        ? rfmSorted.map((r, i) => `<div class="seg">
            <div class="seg-h"><i style="background:${RFM_COLORS[i % RFM_COLORS.length]}"></i><span title="${esc(r.value)}">${esc(r.value)}</span><b>${r.count.toLocaleString('en-IN')} · ${Math.round((r.count / (rfmTotal || 1)) * 100)}%</b></div>
            <div class="seg-s"><span>Orders / customer <b>${r.count ? (r.orders / r.count).toFixed(1) : '—'}</b></span><span>Revenue / customer <b>${r.count ? fmtRs(r.revenue / r.count) : '—'}</b></span></div>
          </div>`).join('')
        : '<div class="empty-note">No customers for this filter set</div>';

      const scored = computeStoreScores(cust, garmDemo, pins, analysisBrand);
      const known = decisionCache[decisionCtx(selection)] || {};
      scored.forEach(r => {
        const k = known[r.pin];
        if (k) { r.ai_decision = k.decision; r.ai_explanation = k.explanation; r.ai_factors = k.factors; r.ai_confidence = k.confidence; }
      });
      const focusId = resolveFocusPin(scored);
      const focus = scored.find(r => r.pin === focusId) || scored[0] || null;
      lastStoreState = { scored, focus, analysisBrand };
      renderStoreStrip(scored, focus, analysisBrand);
      updateMap(scored, focus);
      updateCatchment(focus ? [focus.pin] : pins);
      renderLogiPicker();

      const trends = {
        top_commodity: topCommodity ? topCommodity.value : null,
        top_color: topColor ? topColor.value : null,
        top_brand: brandsArr[0] ? brandsArr[0].value : null,
        top_pattern: topPattern ? topPattern.value : null,
        top_size: topSize ? topSize.value : null,
      };
      const briefPayload = buildBriefPayload(
        scored, focus, { customers, orders, revenue, garments }, trends, analysisBrand
      );
      scheduleMarketBrief(briefPayload);
      prefetchBriefs(scored, { customers, orders, revenue, garments }, trends, analysisBrand);

      publishGeoContext({
        customers, orders, revenue, garments,
        extraction_jobs_count: DATA.extraction_jobs_count ?? null,
        top_color: topColor ? topColor.value : null,
        top_pattern: topPattern ? topPattern.value : null,
        top_size: topSize ? topSize.value : null,
        top_brand: brandsArr[0] ? brandsArr[0].value : null,
        top_rfm: (rfmArr.slice().sort((a, b) => b.count - a.count)[0] || {}).value || null,
        store_focus_pin: focus ? focus.pin : null,
        store_decision: focus ? focus.decision : null,
        store_score: focus ? focus.score : null,
      });
    }

    let lastGeoSummary = {};

    function singleOrNull(arr) {
      return Array.isArray(arr) && arr.length === 1 ? arr[0] : null;
    }

    function buildCampaignContext() {
      const s = lastGeoSummary || {};
      const focus = s.store_focus_pin || null;
      const pins = selection.pin.length ? selection.pin.slice() : (focus ? [focus] : []);
      const bits = [];
      if (s.store_decision && focus) bits.push(`PIN ${focus}: ${s.store_decision} (score ${s.store_score ?? '—'})`);
      if (s.top_color || s.top_pattern) bits.push(`Audience leans ${[s.top_color, s.top_pattern].filter(Boolean).join(' · ')}`);
      if (s.top_rfm) bits.push(`Top RFM segment: ${s.top_rfm}`);
      return {
        source: 'geo',
        pins,
        age_group: singleOrNull(selection.age),
        gender: singleOrNull(selection.gender),
        rfm_segment: singleOrNull(selection.rfm),
        insight: bits.join('. '),
        summary: {
          customers: s.customers ?? null,
          revenue: s.revenue ?? null,
          top_brand: s.top_brand ?? null,
          top_rfm: s.top_rfm ?? null,
          top_color: s.top_color ?? null,
          top_pattern: s.top_pattern ?? null,
          store_focus_pin: focus,
          store_decision: s.store_decision ?? null,
        },
        created_at: new Date().toISOString(),
      };
    }

    function openCampaignFromGeo() {
      const ctx = buildCampaignContext();
      if (!ctx.pins.length) {
        $('campaignCtxHint').textContent = 'Select at least one PIN (or focus a store) first.';
        return;
      }
      $('campaignCtxHint').textContent = '';
      try {
        window.parent.postMessage({ type: 'cc-open-campaign', context: ctx }, '*');
      } catch (e) {
        console.error('[geo] cc-open-campaign failed', e);
      }
    }

    function publishGeoContext(summary) {
      lastGeoSummary = summary || {};
      if (!window.parent || window.parent === window) return;
      try {
        window.parent.postMessage({
          type: 'cc-context',
          source: 'geo',
          filters: {
            pin: selection.pin.slice(),
            age: selection.age.slice(),
            gender: selection.gender.slice(),
            rfm: selection.rfm.slice(),
            brand: selection.brand.slice()
          },
          summary: summary || {}
        }, '*');
      } catch (e) {
        console.error('[geo] postMessage failed', e);
      }
    }

    const GEO_DROP_ALL = {
      pin: 'All areas',
      age: 'All ages',
      gender: 'All genders',
      rfm: 'All segments',
      brand: 'All brands',
    };

    function syncGeoDropdownChecks(key) {
      dropNone[key] = false; // an agent-cleared filter means "all", not "none ticked"
      updateDropSummary(key, GEO_DROP_ALL[key]); // also syncs the checkboxes
    }

    function applyAgentGeoFilters(filters) {
      if (!DATA || !filters || typeof filters !== 'object') return;
      const keys = ['pin', 'age', 'gender', 'rfm', 'brand'];
      for (const key of keys) {
        if (!(key in filters)) continue;
        let vals = filters[key];
        if (!Array.isArray(vals)) vals = vals == null || vals === '' ? [] : [vals];
        selection[key] = vals.map(String).filter(Boolean);
        // Brand role: only own brand + Competitors
        if (key === 'brand') {
          const sess = SuffaiSession.getSession();
          if (sess && sess.role === 'brand' && sess.brand_name) {
            const own = String(sess.brand_name).toLowerCase();
            selection.brand = selection.brand.filter(
              (b) => b.toLowerCase() === own || b.toLowerCase() === 'competitors'
            );
          }
        }
        syncGeoDropdownChecks(key);
      }
      applyFilters();
    }

    function resetFilters() {
      focusPin = null;
      lastBriefKey = '';
      Object.keys(selection).forEach((k) => { selection[k] = []; dropNone[k] = false; });
      Object.keys(GEO_DROP_ALL).forEach((k) => updateDropSummary(k, GEO_DROP_ALL[k]));
      applyFilters();
    }

    function focusAgentPin(pin) {
      const p = String(pin || '').trim();
      if (!p || !DATA) return;
      focusPin = p;
      if (!selection.pin.includes(p)) {
        selection.pin = [p];
        syncGeoDropdownChecks('pin');
      }
      lastBriefKey = '';
      applyFilters();
      try {
        const g = DATA.pin_geo && DATA.pin_geo[p];
        const lat = g && g.centroid_lat != null ? Number(g.centroid_lat) : null;
        const lon = g && g.centroid_lon != null ? Number(g.centroid_lon) : null;
        if (map && Number.isFinite(lat) && Number.isFinite(lon)) {
          map.setView([lat, lon], Math.max(map.getZoom(), 12));
        }
      } catch (_) { /* ignore map pan errors */ }
    }

    function runAgentBrief() {
      lastBriefKey = '';
      if (DATA) applyFilters();
    }

    function handleAgentCommand(cmd) {
      if (!cmd || typeof cmd !== 'object') return;
      const t = String(cmd.type || '');
      if (t === 'set_filters') {
        applyAgentGeoFilters(cmd.filters || {});
      } else if (t === 'reset_filters') {
        if (DATA) resetFilters();
      } else if (t === 'focus_pin') {
        focusAgentPin(cmd.pin);
      } else if (t === 'run_brief') {
        runAgentBrief();
      } else if (t === 'create_campaign_from_geo') {
        openCampaignFromGeo();
      } else {
        return;
      }
      try {
        window.parent.postMessage({
          type: 'cc-agent-ack',
          source: 'geo',
          command: t,
          ok: true,
        }, '*');
      } catch (_) { /* ignore */ }
    }

    $('btnCreateCampaign').addEventListener('click', openCampaignFromGeo);

    window.addEventListener('message', (ev) => {
      const data = ev.data;
      if (ev.source !== window.parent || !data || typeof data !== 'object') return; // only the shell may drive this page
      if (data.type === 'cc-context-request') {
        if (DATA && lastStoreState) publishGeoContext(lastGeoSummary); // re-send only; a full re-render reset the open brief
        return;
      }
      if (data.type === 'cc-agent-command') {
        handleAgentCommand(data.command || data);
      }
    });

    function updateCatchment(pins) {
      const keys = pins.length ? pins : Object.keys(DATA.pin_geo);
      let popPin = 0, p1 = 0, p2 = 0, p4 = 0;
      const labels = [];
      for (const pin of keys) {
        const g = DATA.pin_geo[pin];
        if (!g) continue;
        labels.push(g.area_label || pin);
        popPin += g.population_pin || 0;
        p1 += g.pop_buffer_1km || 0;
        p2 += g.pop_buffer_2km || 0;
        p4 += g.pop_buffer_4km || 0;
      }
      $('hubLabel').textContent = !pins.length
        ? 'All hubs'
        : (labels.length <= 2 ? labels.join(', ') : labels.length + ' hubs');
      $('popPin').textContent = popPin ? popPin.toLocaleString() : '—';
      $('pop1').textContent = p1 ? p1.toLocaleString() : '—';
      $('pop2').textContent = p2 ? p2.toLocaleString() : '—';
      $('pop4').textContent = p4 ? p4.toLocaleString() : '—';
    }

    const smoothScroll = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
    const fmtInt = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : Math.round(Number(n)).toLocaleString('en-IN'));
    const fmtRs = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : '₹' + fmtInt(n));

    /** Plain-language reasons from the shared store rule (used when Gemini is off or still thinking). */
    function ruleReasons(r) {
      const brand = r.analysis_brand || 'The brand';
      const share = r.brand_share == null ? null : Math.round(r.brand_share * 100);
      const foot = Math.round(r.est_footfall || 0);
      if (r.proximity_zone === 'service') return [`Existing ${brand} store ${r.nearest_store_km} km away (within ${PROXIMITY_KM} km)`, SERVICE_LABEL + ': route stock there'];
      if (!(r.demand > 0)) return ['No customers from this audience live here'];
      if (!(r.brand_garments > 0)) return [`${brand} isn’t in any local wardrobe yet`, 'No proven demand to build on'];
      if (share == null) return [foot >= 40 ? `Healthy footfall (~${fmtInt(foot)})` : `Footfall too low (~${fmtInt(foot)})`];
      if (r.decision === 'Yes') return [`Strong wardrobe share (${share}%)`, `Good footfall (~${fmtInt(foot)})`];
      if (r.decision === 'Consider') return share >= 22
        ? [`Solid wardrobe share (${share}%)`, foot >= 60 ? `Footfall ~${fmtInt(foot)}` : `Footfall still modest (~${fmtInt(foot)})`]
        : [`${brand} already owned locally`, `Footfall ~${fmtInt(foot)} meets the bar`, `Share only ${share}% — competitors lead`];
      return [`Wardrobe share only ${share}%`, foot < 40 ? `Footfall too low (~${fmtInt(foot)})` : 'Competitors dominate local wardrobes'];
    }

    function whyBlock(r) {
      const d = r.ai_decision || r.decision;
      if (r.ai_factors && r.ai_factors.length) {
        const head = r.ai_decision === r.decision ? `Why ${esc(d)}?` : `Gemini suggests <b class="${decisionOf(d).cls}">${esc(d)}</b>`;
        return `<div class="ap-why">
          <div class="ap-why-h"><span>${head}</span><em>Gemini${r.ai_confidence ? ' · ' + esc(r.ai_confidence) : ''}</em></div>
          <ul>${r.ai_factors.slice(0, 3).map(f => `<li>${esc(f)}</li>`).join('')}</ul>
          <button type="button" class="ap-more" data-scroll-brief="1">Full Reasoning ↑</button></div>`;
      }
      if (aiPendingPin === r.pin) {
        return `<div class="ap-why"><div class="ap-why-h"><span>Why ${esc(d)}?</span><em class="ap-think">Asking Gemini…</em></div>
          <ul class="ap-skel"><li></li><li></li></ul></div>`;
      }
      return `<div class="ap-why"><div class="ap-why-h"><span>Why ${esc(d)}?</span><em>Rule-based</em></div>
        <ul>${ruleReasons(r).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    }

    function areaPopupHtml(r) {
      const d = decisionOf(r.decision);
      const g = DATA.pin_geo[r.pin] || {};
      const total = (r.brand_garments || 0) + (r.competitor_garments || 0);
      const ownPct = total ? Math.round((r.brand_garments / total) * 100) : null;
      const brand = r.analysis_brand || 'Brand';
      const named = r.area_label && r.area_label !== r.pin;
      const onlyThis = selection.pin.length === 1 && selection.pin[0] === r.pin;
      return `
        <div class="ap-head">
          <div class="ap-title"><div class="ap-name">${esc(named ? r.area_label : 'PIN ' + r.pin)}</div>
            <div class="ap-pin">${named ? 'PIN ' + esc(r.pin) : 'Unnamed area'}</div></div>
          <span class="ap-badge ${d.cls}">${esc(r.decision)}</span>
        </div>
        <div class="ap-body">
          <div class="ap-kv"><span>Store Zone</span><b>${esc(r.decision_label || ZONE_TEXT[r.proximity_zone] || '—')}${r.nearest_store_km != null ? ' · ' + r.nearest_store_km + ' km' : ''}</b></div>
          <div class="ap-kv"><span>Champions &amp; Loyalists</span><b>${fmtInt(r.hv_demand)}</b></div>
          <div class="ap-kv"><span>Footfall <span class="sim-tag">sim</span></span><b>~${fmtInt(r.est_footfall)}</b></div>
          <div class="ap-kv"><span>Pop. 2 km</span><b>${fmtInt(g.pop_buffer_2km || g.population_pin)}</b></div>
          ${total ? `<div class="ap-kv"><span>${esc(brand)} Share</span><b>${ownPct}%</b></div>
            <div class="ap-share"><i style="width:${ownPct}%;background:${d.color}"></i></div>` : ''}
          ${whyBlock(r)}
        </div>
        <button type="button" class="ap-btn" data-pin-filter="${esc(r.pin)}" ${onlyThis ? 'disabled' : ''}>${onlyThis ? 'Showing This Area' : 'Filter to This Area →'}</button>`;
    }

    function renderLegend(hubs) {
      const cnt = (k) => hubs.filter(h => h.decision === k).length;
      if ($('mapSummary')) $('mapSummary').textContent = hubs.length
        ? `${hubs.length} areas · ${cnt('Yes')} Yes · ${cnt('Consider')} Consider · ${cnt('No')} No — opens on the densest ${CLUSTER_KM} km cluster`
        : (DATA ? 'No candidate areas for this filter set' : 'Loading areas for your filters…');
      if (!legendEl) return;
      const n = (k) => hubs.filter(h => h.decision === k).length;
      legendEl.innerHTML = `<div class="t">Store Decision</div>`
        + ['Yes', 'Consider', 'No'].map(k => `<div class="r"><i style="background:${DECISION[k].color}"></i>${k}<b>${n(k)}</b></div>`).join('')
        + ((geoStores.stores || []).length ? `<div class="r" title="Existing store with its ${PROXIMITY_KM} km service ring"><i style="background:#2F4F77;border-radius:3px"></i>Stores · ${PROXIMITY_KM} km<b>${geoStores.stores.length}</b></div>` : '')
        + (hubs.some(h => h.proximity_zone === 'service') ? `<div class="hint">${hubs.filter(h => h.proximity_zone === 'service').length} served by a store</div>` : '');
      legendEl.title = 'Click an area on the map for details';
    }

    /** Greedy label placement: dots are obstacles; higher-priority labels win, colliding ones hide. */
    function declutterLabels() {
      const hubsEl = Object.values(markerByPin).map(m => m.getElement() && m.getElement().querySelector('.hub')).filter(Boolean);
      const taken = hubsEl.map(h => h.querySelector('.hub-dot').getBoundingClientRect());
      const overlaps = (a, b) => !(a.right + 3 < b.left || a.left - 3 > b.right || a.bottom + 2 < b.top || a.top - 2 > b.bottom);
      hubsEl.sort((a, b) => Number(b.dataset.prio) - Number(a.dataset.prio)).forEach(h => {
        h.classList.remove('label-hidden');
        const r = h.querySelector('.hub-label').getBoundingClientRect();
        if (taken.some(t => overlaps(r, t))) h.classList.add('label-hidden');
        else taken.push(r);
      });
    }

    /** Densest cluster: the hub with the most other hubs within 10 km becomes the centre; the rest are "outside". */
    const CLUSTER_KM = 10;
    function cluster10km(hubs) {
      if (hubs.length < 3) return { core: hubs, outliers: [] };
      let core = [];
      for (const c of hubs) {
        const ll = L.latLng(c.centroid_lat, c.centroid_lon);
        const near = hubs.filter(h => ll.distanceTo([h.centroid_lat, h.centroid_lon]) <= CLUSTER_KM * 1000);
        if (near.length > core.length) core = near;
      }
      return core.length >= 2 ? { core, outliers: hubs.filter(h => !core.includes(h)) } : { core: hubs, outliers: [] };
    }

    function fitEverything(animate) {
      if (!lastHubs.length) return;
      map.invalidateSize({ pan: false });
      map.fitBounds(L.latLngBounds(lastHubs.map(h => [h.centroid_lat, h.centroid_lon])).pad(0.2), { animate: !!animate, maxZoom: 14 });
    }

    function fitAll(hubs, animate) {
      if (!hubs.length) return;
      ({ core: hubs } = cluster10km(hubs));
      map.invalidateSize({ pan: false }); // measure the real container before fitting
      if (hubs.length === 1) { map.setView([hubs[0].centroid_lat, hubs[0].centroid_lon], 13, { animate: !!animate }); return; }
      map.fitBounds(L.latLngBounds(hubs.map(h => [h.centroid_lat, h.centroid_lon])).pad(0.25), { animate: !!animate, maxZoom: 14 });
    }

    function updateMap(scored, focus) {
      // Skip identical redraws (brief replies, shell context pings): rebuilding mid-click swallows the click
      const mapKey = JSON.stringify([focus && focus.pin, selection, geoStores.brand, geoStores.status, (geoStores.stores || []).length,
        (scored || []).map(r => [r.pin, r.decision, Math.round(r.score * 1000), r.est_footfall, r.demand])]);
      if (mapKey === lastMapKey) return;
      lastMapKey = mapKey;
      rebuildingMap = true; // popupclose fired by clearLayers must not forget the open popup
      const reopen = openPopupPin;
      markersLayer.clearLayers();
      circleLayers.forEach(c => map.removeLayer(c));
      circleLayers = [];
      markerByPin = {};

      const hubs = (scored || []).filter(r => r.centroid_lat != null && r.centroid_lon != null);
      const maxFoot = Math.max(1, ...hubs.map(r => r.est_footfall || 0));

      for (const r of hubs) {
        const d = decisionOf(r.decision);
        const name = r.area_label || r.pin;
        const isFocus = !!(focus && r.pin === focus.pin);
        const footShare = (r.est_footfall || 0) / maxFoot;

        // Soft catchment halo around the fixed PIN centroid; size/opacity follow filtered footfall
        circleLayers.push(L.circle([r.centroid_lat, r.centroid_lon], {
          radius: 700 + Math.round(footShare * 1500),
          color: d.color,
          weight: isFocus ? 1.6 : 0.9,
          opacity: isFocus ? 0.9 : 0.6,
          dashArray: isFocus ? null : '3 6',
          fillColor: d.color,
          fillOpacity: r.demand > 0 ? 0.08 + footShare * 0.16 : 0.04,
          interactive: false,
        }).addTo(map));

        const marker = L.marker([r.centroid_lat, r.centroid_lon], {
          icon: L.divIcon({
            className: '',
            iconSize: [0, 0],
            html: `<div class="hub hub-${d.cls}${isFocus ? ' is-focus' : ''}" data-prio="${(isFocus ? 10 : 0) + ({ yes: 3, consider: 2, no: 1 }[d.cls]) + r.score}">`
              + `<span class="hub-pulse"></span><span class="hub-dot"></span>`
              + `<span class="hub-label">${esc(name === r.pin ? 'PIN ' + r.pin : name)} <b>${esc(r.decision)}</b></span></div>`,
          }),
          title: `${name} — ${r.decision}`,
          riseOnHover: true,
          zIndexOffset: isFocus ? 1000 : r.decision === 'No' ? 0 : 400,
        });
        marker.bindPopup(() => areaPopupHtml(r), { className: 'area-pop', maxWidth: 250, autoPanPadding: [24, 24], offset: [0, -6] });
        marker.on('popupopen', () => { openPopupPin = r.pin; });
        marker.on('popupclose', () => { if (!rebuildingMap && openPopupPin === r.pin) openPopupPin = null; });
        marker.on('click', () => {
          openPopupPin = r.pin;
          if (focusPin !== r.pin) { focusPin = r.pin; applyFilters(); } // refresh strip/brief; popup reopens below
        });
        markersLayer.addLayer(marker);
        markerByPin[r.pin] = marker;
      }

      // Catchment rings around the focused area (1 / 2 / 4 km) with population from pin_geo
      if (focus && focus.centroid_lat != null) {
        const g = DATA.pin_geo[focus.pin] || {};
        const popFmt = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
        [[1, g.pop_buffer_1km], [2, g.pop_buffer_2km], [4, g.pop_buffer_4km]].forEach(([km, pop]) => {
          circleLayers.push(L.circle([focus.centroid_lat, focus.centroid_lon], {
            radius: km * 1000, color: '#C59FB0', weight: 1.2, opacity: 0.85, dashArray: '2 6', fill: false, interactive: false,
          }).addTo(map));
          const north = [focus.centroid_lat + (km * 1000) / 111320, focus.centroid_lon];
          circleLayers.push(L.marker(north, {
            interactive: false, keyboard: false,
            icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="ring-lbl">${km} km${pop ? ' · ' + popFmt.format(pop) : ''}</div>` }),
          }).addTo(map));
        });
      }

      // Existing stores of the analysed brand with their 4 km service rings
      if (storeLayer) storeLayer.clearLayers(); else storeLayer = L.layerGroup().addTo(map);
      for (const s of geoStores.stores || []) {
        storeLayer.addLayer(L.circle([s.lat, s.lon], {
          radius: PROXIMITY_KM * 1000, color: '#2F4F77', weight: 1.3, opacity: 0.8, dashArray: '6 6',
          fillColor: '#2F4F77', fillOpacity: 0.05, interactive: false,
        }));
        const m = L.marker([s.lat, s.lon], {
          icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="store-pin ${s.confidence === 'low' ? 'low' : ''}" title="${esc(s.name)}">S</div>` }),
          title: `${s.name} — existing store`, zIndexOffset: 1200,
        });
        m.bindPopup(`<div class="ap-head"><div class="ap-title"><div class="ap-name">${esc(s.name)}</div><div class="ap-pin">Existing store${s.pin_code ? ' · PIN ' + esc(s.pin_code) : ''}</div></div></div>
          <div class="ap-body">${s.address ? `<div class="text-[12px]">${esc(s.address)}</div>` : ''}
          <div class="ap-kv"><span>Served Radius</span><b>${PROXIMITY_KM} km</b></div>
          <div class="ap-kv"><span>Location</span><b>${s.confidence === 'low' ? 'Approximate' : s.confidence === 'high' ? 'Verified vs PIN' : 'From search'}</b></div>
          ${(s.catchment_pins || []).length ? `<div class="text-[11.5px] text-muted">Serves ${s.catchment_pins.map(p => esc(areaLabel(p.pin))).join(', ')}</div>` : ''}
          ${s.source_url ? `<a class="text-[11.5px]" href="${esc(s.source_url)}" target="_blank" rel="noopener noreferrer">Source</a>` : ''}</div>`,
          { className: 'area-pop', maxWidth: 250 });
        storeLayer.addLayer(m);
      }

      // Only re-fit when the set of visible hubs changes — keeps the user's pan/zoom otherwise
      const fitKey = hubs.map(h => h.pin).sort().join(',');
      lastHubs = hubs;
      if (fitKey !== lastFitKey) { lastFitKey = fitKey; fitAll(hubs); }
      renderLegend(hubs);
      setTimeout(declutterLabels, 0);
      rebuildingMap = false;
      if (reopen && markerByPin[reopen]) markerByPin[reopen].openPopup();
      else openPopupPin = null;
    }

    /* ================= Logistics & warehouse =================
     * Gemini (via the existing /v1/chat endpoint) supplies INDEPENDENT external estimates only.
     * All validation, blending and extrapolation is done here, deterministically, from:
     *   internal: our garment/customer aggregates for the PIN + current audience filter
     *   external: Gemini's market knowledge (population, brand stores, walk-ins, conversion, bill, demand mix)
     * Nothing raw from our data is displayed — only shares (%) and projections.
     */
    const logiCache = {};      // key: pin|filterCtx → { internal, external, result, ctx }
    let logiPin = null, logiBusy = false, logiShownKey = '';

    const LOGI_PROMPT = `TASK (the analyst explicitly authorises your general public knowledge for this task): give INDEPENDENT external market estimates for the pincode in geo.summary.logistics_input. Do NOT copy or derive from any internal numbers; we validate yours against ours afterwards. Be conservative, use ranges, lower confidence when unsure.
Estimate: residential population of the pincode; income profile; retail/mall density; for each brand in brands_to_locate the physical stores inside the pincode and within 3 km plus nearest distance; daily walk-ins of a ~4,000 sq ft mid-premium apparel store in this locality; walk-in to purchase conversion %; average apparel bill in INR; and the local apparel demand mix % for size, color, gender, category using EXACTLY the keys in mix_keys (each group sums to 100). Add 3 short insights and 2 risks for opening the brand's store here.
Reply ONLY minified JSON, no markdown:
{"population":{"low":0,"base":0,"high":0},"income":"low|mid|upper-mid|high","retail_density":"low|medium|high","brands":[{"brand":"","in_pin":0,"within_3km":0,"nearest_km":0}],"store_daily_walkins":{"low":0,"base":0,"high":0},"conversion_pct":{"low":0,"base":0,"high":0},"avg_bill_inr":{"low":0,"base":0,"high":0},"market_mix_pct":{"size":{},"color":{},"gender":{},"category":{}},"insights":[""],"risks":[""],"confidence":"low|medium|high"}`;

    const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
    const rangeOf = (o, lo, hi) => ({ low: clampN(o && o.low, lo, hi), base: clampN(o && o.base, lo, hi), high: clampN(o && o.high, lo, hi) });
    const inr = (n) => (n >= 1e7 ? '₹' + (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? '₹' + (n / 1e5).toFixed(1) + ' L' : '₹' + fmtInt(n));

    /** Normalise a {key: share} map to integer %s summing to exactly 100 (largest remainder). */
    function to100(map) {
      const entries = Object.entries(map).filter(([, v]) => Number(v) > 0);
      const total = entries.reduce((t, [, v]) => t + Number(v), 0);
      if (!total) return {};
      const raw = entries.map(([k, v]) => [k, (Number(v) / total) * 100]);
      const out = Object.fromEntries(raw.map(([k, v]) => [k, Math.floor(v)]));
      let left = 100 - Object.values(out).reduce((t, v) => t + v, 0);
      raw.sort((a, b) => (b[1] % 1) - (a[1] % 1)).forEach(([k]) => { if (left > 0) { out[k]++; left--; } });
      return out;
    }
    /** Top-N shares with the remainder folded into "Other" so each group sums to 100. */
    function topShares(rows, n) {
      const total = rows.reduce((t, r) => t + r.count, 0);
      if (!total) return {};
      const top = rows.slice(0, n), rest = total - top.reduce((t, r) => t + r.count, 0);
      const m = Object.fromEntries(top.map(r => [r.value, r.count]));
      if (rest > 0) m.Other = rest;
      return to100(m);
    }

    function logiInternal(pin) {
      const r = (lastStoreState && lastStoreState.scored || []).find(x => x.pin === pin);
      const inFilter = (c) => matchDemo(c, [], selection.age, selection.gender, selection.rfm);
      const garm = DATA.garment_cells.filter(c => String(c.pin_code) === pin && inFilter(c)
        && (!selection.brand.length || selection.brand.includes(c.brand)));
      // Customer gender "Other"/unknown isn't a stock category: split Women/Men on known customers only
      const GENDER = { female: 'Women', f: 'Women', male: 'Men', m: 'Men' };
      let knownG = 0, allG = 0;
      const genderMap = garm.reduce((m, c) => {
        const n = c.garments || 0, k = GENDER[String(c.gender || '').toLowerCase()];
        allG += n;
        if (k) { m[k] = (m[k] || 0) + n; knownG += n; }
        return m;
      }, {});
      const sizes = mergePairs(garm, 'sizes').sort((a, b) => b.count - a.count);
      const items = mergePairs(garm, 'commodities').length ? mergePairs(garm, 'commodities') : mergePairs(garm, 'names');
      const mix = {
        size: topShares(sizes, 9), color: topShares(mergePairs(garm, 'colors'), 7),
        gender: to100(genderMap), category: topShares(items, 6),
      };
      const allCust = DATA.customer_cells.filter(c => String(c.pin_code) === pin).reduce((t, c) => t + (c.customers || 0), 0);
      const segCust = DATA.customer_cells.filter(c => String(c.pin_code) === pin && inFilter(c)).reduce((t, c) => t + (c.customers || 0), 0);
      const brandCount = (DATA.filters.brands || []).filter(b => b !== 'Competitors').length || 8;
      const g = DATA.pin_geo[pin] || {};
      return {
        row: r, mix,
        audienceShare: allCust ? segCust / allCust : 0,                       // share of local audience matching the filter
        affinity: r && r.brand_share != null ? clampN(r.brand_share * brandCount, 0.6, 1.4) : 1, // vs an even split across brands
        population: g.population_pin || null,
        genderKnown: allG ? knownG / allG : 0,
        brands: (DATA.filters.brands || []).filter(b => b !== 'Competitors'),
      };
    }

    function parseModelJson(text) {
      const a = String(text || '').indexOf('{'), b = String(text || '').lastIndexOf('}');
      if (a < 0 || b <= a) throw new Error('Gemini did not return structured data.');
      return JSON.parse(text.slice(a, b + 1));
    }

    /** Validate external vs internal, blend the stock mix, extrapolate footfall + revenue for the filter. */
    function logiCompute(int, ext) {
      const pop = rangeOf(ext.population, 0, 5e6);
      const walk = rangeOf(ext.store_daily_walkins, 5, 5000);
      const conv = rangeOf(ext.conversion_pct, 1, 45);
      const bill = rangeOf(ext.avg_bill_inr, 200, 20000);
      const agreePct = (a, b) => (a > 0 && b > 0 ? Math.round(100 - (Math.abs(a - b) / Math.max(a, b)) * 100) : null);
      const popAgree = int.population ? agreePct(int.population, pop.base) : null;
      const popInRange = int.population ? int.population >= pop.low * 0.9 && int.population <= pop.high * 1.1 : null;
      const mix = {}, mixAgree = {};
      for (const grp of ['size', 'color', 'gender', 'category']) {
        const a = int.mix[grp] || {}, e = to100(((ext.market_mix_pct || {})[grp]) || {});
        const keys = [...new Set([...Object.keys(a), ...Object.keys(e)])];
        // 70/30 where both sides have the key; otherwise take whichever side knows it (e.g. Unisex = market only)
        mix[grp] = to100(Object.fromEntries(keys.map(k => [k, k in a && k in e ? 0.7 * a[k] + 0.3 * e[k] : (a[k] ?? e[k] ?? 0)])));
        const shared = keys.filter(k => k in a && k in e);
        if (shared.length >= 2) {
          const a2 = to100(Object.fromEntries(shared.map(k => [k, a[k]]))), e2 = to100(Object.fromEntries(shared.map(k => [k, e[k]])));
          mixAgree[grp] = Math.round(100 - 0.5 * shared.reduce((t, k) => t + Math.abs((a2[k] || 0) - (e2[k] || 0)), 0));
        } else mixAgree[grp] = null;
        mix[grp + 'Ext'] = e;
      }
      const seg = int.audienceShare || 0;
      const filtered = Object.values(selection).some(v => v.length);
      const segFactor = filtered ? seg : 1;
      const proj = {};
      for (const t of ['low', 'base', 'high']) {
        const w = walk[t] * int.affinity * segFactor;
        proj[t] = { walkins: w, revenue: w * 30 * (conv[t] / 100) * bill[t] };
      }
      return { pop, walk, conv, bill, popAgree, popInRange, mix, mixAgree, seg, segFactor, filtered, proj };
    }

    function renderLogiPicker() {
      const box = $('logiSelect');
      if (!box || !lastStoreState) return;
      // Areas within 4 km of an existing store are served by it, so they never get a new-store plan
      const cands = (lastStoreState.scored || []).filter(r => r.decision !== 'No' && r.proximity_zone !== 'service');
      const focus = lastStoreState.focus;
      if (!cands.some(r => r.pin === logiPin)) logiPin = (focus && cands.includes(focus) ? focus.pin : cands[0] && cands[0].pin) || null;
      const name = (r) => (r.area_label && r.area_label !== r.pin ? r.area_label : 'PIN ' + r.pin);
      const groups = {};
      cands.forEach(r => { (groups[r.decision] = groups[r.decision] || []).push(r); });
      box.innerHTML = Object.entries(groups).map(([d, rs]) => `<optgroup label="${esc(d)}">${rs.map(r =>
        `<option value="${esc(r.pin)}"${r.pin === logiPin ? ' selected' : ''}>${esc(name(r))}${name(r) === 'PIN ' + r.pin ? '' : ' · ' + esc(r.pin)}</option>`).join('')}</optgroup>`).join('');
      box.hidden = !cands.length;
      box.disabled = logiBusy;
      $('logiEmpty').hidden = !!cands.length;
      $('logiEmpty').textContent = `No Yes/Consider whitespace areas (more than ${PROXIMITY_KM} km from an existing store) for this filter set.`;
      $('logiRun').disabled = !logiPin || logiBusy;
      const sel = cands.find(r => r.pin === logiPin);
      $('logiSummary').textContent = sel
        ? `Store plan for ${name(sel)} · stock mix, footfall & revenue`
        : 'Store plan · stock mix, footfall & expected revenue';
      $('logiStale').hidden = !logiShownKey || logiShownKey === logiKey(logiPin);
    }
    const logiKey = (pin) => pin + '|' + decisionCtx(selection);

    async function runLogistics(force) {
      if (!logiPin || logiBusy) return;
      const key = logiKey(logiPin);
      if (!force && logiCache[key]) { renderLogiResult(logiCache[key]); return; }
      const int = logiInternal(logiPin);
      const r = int.row;
      logiBusy = true; $('logiRun').disabled = true; $('logiSelect').disabled = true; $('logiStale').hidden = true;
      const steps = ['Estimating population & income profile', 'Locating brand stores in and around the PIN', 'Benchmarking walk-ins, conversion and bill size', 'Validating against our wardrobe data'];
      $('logiOut').innerHTML = `<div class="logi-load"><div class="card-title">Analysing ${esc(r && r.area_label && r.area_label !== r.pin ? r.area_label : 'PIN ' + logiPin)}</div>
        <ul class="logi-steps" id="logiSteps">${steps.map((t, i) => `<li class="${i === 0 ? 'on' : ''}">${t}</li>`).join('')}</ul></div>`;
      let step = 0;
      const tick = setInterval(() => {
        const lis = document.querySelectorAll('#logiSteps li');
        if (!lis.length || step >= lis.length - 2) return;
        lis[step].className = 'done'; step++; lis[step].className = 'on';
      }, 4000);
      try {
        const res = await fetch(SuffaiSession.apiBase() + '/v1/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...SuffaiSession.authHeaders() },
          body: JSON.stringify({
            message: LOGI_PROMPT,
            context: { active_tab: 'geo', geo: { filters: {}, summary: { logistics_input: {
              pin: logiPin, area: r && r.area_label !== logiPin ? r.area_label : null, city: 'Bengaluru',
              brand: (r && r.analysis_brand) || 'the brand',
              audience: ['age', 'gender', 'rfm'].map(k => selection[k].length ? selection[k].join('/') : 'all ' + k).join(' · '),
              brands_to_locate: int.brands,
              mix_keys: Object.fromEntries(Object.entries(int.mix).map(([g, m]) => [g, g === 'gender' ? ['Women', 'Men', 'Unisex'] : Object.keys(m)])),
            } } } },
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const d = SuffaiSession.formatApiDetail(data.detail, 'HTTP ' + res.status);
          throw new Error(/ENABLE_VERTEX/.test(d) ? 'Gemini is switched off on the server. Restart it with ENABLE_VERTEX=true to run this analysis.' : 'Gemini request failed: ' + d);
        }
        const ext = parseModelJson(data.answer);
        const entry = { int, ext, out: logiCompute(int, ext), ctx: decisionCtx(selection), pin: logiPin };
        logiCache[key] = entry;
        renderLogiResult(entry);
      } catch (err) {
        console.error('[geo] logistics', err);
        $('logiOut').innerHTML = `<div class="logi-err">${esc(err.message || String(err))} <button type="button" class="ap-more" id="logiRetry">Try Again</button></div>`;
        const b = document.getElementById('logiRetry'); if (b) b.onclick = () => runLogistics(true);
      } finally {
        clearInterval(tick);
        logiBusy = false; renderLogiPicker();
      }
    }

    function renderLogiResult(e) {
      const { int, ext, out } = e;
      logiShownKey = e.pin + '|' + e.ctx;
      const r = int.row || {};
      const brand = r.analysis_brand || 'Brand';
      const pct = (v) => (v == null ? '—' : v + '%');
      const agreeColor = (v) => (v == null ? '#DCC3CE' : v >= 75 ? '#2E8B57' : v >= 50 ? '#D9A441' : '#C0392B');
      const agreeRow = (label, v, note) => `<div class="agree-row"><span class="l">${label}${note ? ` <small>${note}</small>` : ''}</span><span class="p">${pct(v)}</span><span class="t"><i style="width:${v || 0}%;background:${agreeColor(v)}"></i></span></div>`;
      const mixCard = (title, grp) => {
        const m = out.mix[grp] || {}, ext2 = out.mix[grp + 'Ext'] || {};
        const rows = Object.entries(m).sort((a, b) => b[1] - a[1]);
        const max = rows.length ? rows[0][1] : 1;
        return `<div class="card"><div class="card-head"><div class="card-title">${title}</div><span class="card-meta">Opening stock %</span></div>
          ${rows.length ? rows.map(([k, v]) => `<div class="mixrow"><span class="l" title="Ours ${int.mix[grp][k] || 0}% · market ${ext2[k] || 0}%">${esc(k)}<small>${k in (int.mix[grp] || {}) ? `ours ${int.mix[grp][k]}% · mkt ${ext2[k] || 0}%` : `market only · ${ext2[k] || 0}%`}</small></span><span class="p">${v}%</span><span class="t"><i style="width:${Math.max(3, Math.round(v / max * 100))}%"></i></span></div>`).join('') : '<div class="empty-note">Not enough data</div>'}</div>`;
      };
      const brandsSorted = (ext.brands || []).slice().sort((a, b) => (Number(a.nearest_km) || 99) - (Number(b.nearest_km) || 99));
      const presence = (b) => Number(b.in_pin) > 0 ? ['in', 'In this PIN'] : Number(b.within_3km) > 0 ? ['near', 'Within 3 km'] : ['far', (b.nearest_km ? '~' + b.nearest_km + ' km away' : 'None nearby')];
      const competitorsNear = brandsSorted.filter(b => !isOwnBrand(b.brand, brand) && (Number(b.in_pin) > 0 || Number(b.within_3km) > 0)).length;
      const totalComp = brandsSorted.filter(b => !isOwnBrand(b.brand, brand)).length || 1;
      $('logiOut').innerHTML = `
        <div class="kpi4 mb-4">
          <div class="kpi-t hero"><span>Expected Monthly Revenue</span><b>${inr(out.proj.base.revenue)}</b><small>Range ${inr(out.proj.low.revenue)} – ${inr(out.proj.high.revenue)}</small></div>
          <div class="kpi-t"><span>Daily Walk-ins${out.filtered ? ' · Your Audience' : ''}</span><b>~${fmtInt(out.proj.base.walkins)}</b><small>${fmtInt(out.proj.low.walkins)} – ${fmtInt(out.proj.high.walkins)} a day</small></div>
          <div class="kpi-t"><span>Conversion</span><b>${out.conv.base}%</b><small>${out.conv.low}–${out.conv.high}% of walk-ins buy</small></div>
          <div class="kpi-t"><span>Average Bill</span><b>${inr(out.bill.base)}</b><small>${inr(out.bill.low)} – ${inr(out.bill.high)}</small></div>
        </div>
        <div class="grid-2 mb-4">
          <div class="card"><div class="card-head"><div class="card-title">Validation · Our Data vs External</div><span class="card-meta">Gemini confidence: ${esc(ext.confidence || '—')}</span></div>
            <div class="agree">
              ${agreeRow('Population', out.popAgree, out.popInRange == null ? '' : out.popInRange ? 'ours is within the external range' : 'ours is outside the external range — our population reference may need updating')}
              ${agreeRow('Size Demand', out.mixAgree.size)}
              ${agreeRow('Colour Demand', out.mixAgree.color)}
              ${agreeRow('Gender Split', out.mixAgree.gender, Math.round(int.genderKnown * 100) + '% of our garments have a known gender')}
              ${agreeRow('Category Demand', out.mixAgree.category)}
            </div>
            <div class="basis">
              <span>Stock mix = 70% our wardrobe data + 30% market</span>
              <span>Brand affinity ${Math.round(int.affinity * 100)}% of an even split</span>
              ${out.filtered ? `<span>Your filter = ${Math.round(out.seg * 100)}% of local audience</span>` : '<span>All audiences</span>'}
              <span>Income: ${esc(ext.income || '—')}</span><span>Retail density: ${esc(ext.retail_density || '—')}</span>
            </div>
          </div>
          <div class="card"><div class="card-head"><div class="card-title">Brand Stores Nearby</div><span class="card-meta">${Math.round((competitorsNear / totalComp) * 100)}% of competitors within 3 km</span></div>
            <div class="comp">${brandsSorted.map(b => { const [cls, txt] = presence(b); return `<div class="${isOwnBrand(b.brand, brand) ? 'own' : ''}"><span>${esc(b.brand)}${isOwnBrand(b.brand, brand) ? ' (you)' : ''}</span><em class="${cls}">${esc(txt)}</em></div>`; }).join('') || '<div class="empty-note">No brand data</div>'}</div>
          </div>
        </div>
        <div class="grid-2-eq mb-4">${mixCard('Size', 'size')}${mixCard('Colour', 'color')}</div>
        <div class="grid-2-eq mb-4">${mixCard('Gender', 'gender')}${mixCard('Category', 'category')}</div>
        <div class="grid-2-eq">
          <div class="card"><div class="card-head"><div class="card-title">Why This Location</div><span class="card-meta">Gemini</span></div><ul class="bul">${(ext.insights || []).slice(0, 4).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
          <div class="card"><div class="card-head"><div class="card-title">Risks to Plan For</div><span class="card-meta">Gemini</span></div><ul class="bul risk">${(ext.risks || []).slice(0, 3).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
        </div>`;
      renderLogiPicker();
    }

    const RFM_COLORS = ['#6B3A55', '#C59FB0', '#9CB09D', '#D9B48F', '#8A7480', '#E4C9D3'];
    const TOOLTIP = {
      backgroundColor: '#3B2733', titleColor: '#fff', bodyColor: '#F6EEF0', padding: 10, cornerRadius: 8,
      displayColors: false, titleFont: { family: 'Outfit', weight: '600' }, bodyFont: { family: 'Outfit' },
    };

    const MULTI = ['#6B3A55', '#3F5E7A', '#9CB09D', '#D9B48F', '#C59FB0', '#B5654A', '#5E7A60', '#8A7480', '#7A8FB0', '#E4C9D3'];

    /* Fabric swatches: a true-to-life base colour plus a CSS weave/finish so each bubble reads as the cloth. */
    const SHEEN = 'linear-gradient(125deg, rgba(255,255,255,0) 30%, rgba(255,255,255,.55) 46%, rgba(255,255,255,0) 60%)';
    const FABRICS = [
      [/denim|jean|chambray/, { base: '#3E5F8A', tex: 'repeating-linear-gradient(45deg, rgba(255,255,255,.16) 0 1.5px, transparent 1.5px 5px), repeating-linear-gradient(-45deg, rgba(0,0,0,.12) 0 1px, transparent 1px 7px)' }],
      [/linen|flax|jute/, { base: '#D8C7A3', tex: 'repeating-linear-gradient(0deg, rgba(120,95,55,.18) 0 1px, transparent 1px 4px, rgba(120,95,55,.1) 4px 6px, transparent 6px 9px), repeating-linear-gradient(90deg, rgba(120,95,55,.14) 0 1px, transparent 1px 5px, rgba(255,255,255,.25) 5px 6px, transparent 6px 8px)' }],
      [/cotton|poplin|jersey|twill/, { base: '#EFE9DE', tex: 'repeating-linear-gradient(0deg, rgba(110,90,70,.1) 0 1px, transparent 1px 3px), repeating-linear-gradient(90deg, rgba(110,90,70,.1) 0 1px, transparent 1px 3px)' }],
      [/satin|sateen|charmeuse/, { base: '#D9BFCC', tex: SHEEN + ', linear-gradient(160deg, rgba(255,255,255,.25), rgba(0,0,0,.08))' }],
      [/silk/, { base: '#E9D6BE', tex: SHEEN + ', repeating-linear-gradient(100deg, rgba(255,255,255,.12) 0 2px, transparent 2px 9px)' }],
      [/wool|cashmere|merino|tweed|knit/, { base: '#9C8166', tex: 'repeating-linear-gradient(60deg, rgba(255,255,255,.14) 0 2px, transparent 2px 6px), repeating-linear-gradient(-60deg, rgba(0,0,0,.12) 0 2px, transparent 2px 6px)' }],
      [/nylon|ripstop/, { base: '#8E9BAA', tex: 'linear-gradient(rgba(255,255,255,.22) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.22) 1px, transparent 1px), ' + SHEEN, size: '7px 7px, 7px 7px, 100% 100%' }],
      [/poly|spandex|elastane|lycra/, { base: '#6F93BD', tex: 'radial-gradient(rgba(255,255,255,.18) 0.8px, transparent 1px), ' + SHEEN, size: '4px 4px, 100% 100%' }],
      [/leather|suede/, { base: '#6E4528', tex: 'radial-gradient(rgba(0,0,0,.18) 1px, transparent 1.4px), radial-gradient(rgba(255,255,255,.08) 1px, transparent 1.4px), ' + SHEEN, size: '5px 5px, 7px 7px, 100% 100%' }],
      [/velvet|velour|corduroy/, { base: '#6B1F3A', tex: 'radial-gradient(circle at 35% 30%, rgba(255,255,255,.28), transparent 55%), repeating-linear-gradient(90deg, rgba(0,0,0,.1) 0 2px, transparent 2px 5px)' }],
      [/rayon|viscose|modal|lyocell|tencel/, { base: '#C6A1B3', tex: 'repeating-radial-gradient(circle at 0 100%, rgba(255,255,255,.18) 0 2px, transparent 2px 7px), ' + SHEEN }],
      [/chiffon|georgette|organza|tulle|net/, { base: '#F2DFE6', tex: 'linear-gradient(rgba(150,100,120,.12) 1px, transparent 1px), linear-gradient(90deg, rgba(150,100,120,.12) 1px, transparent 1px)', size: '4px 4px' }],
    ];
    function fabricSwatch(name, fallback) {
      const hit = FABRICS.find(([re]) => re.test(String(name || '').toLowerCase()));
      return hit ? hit[1] : { base: fallback, tex: 'repeating-linear-gradient(45deg, rgba(255,255,255,.1) 0 1px, transparent 1px 5px)' };
    }
    const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

    function makeSizeChart() {
      return new Chart($('sizeChart'), {
        type: 'line',
        data: { labels: [], datasets: [{
          data: [], tension: 0.42, fill: true, borderColor: '#6B3A55', borderWidth: 2.5,
          pointBorderColor: '#6B3A55', pointBorderWidth: 2, pointHoverRadius: 7,
          backgroundColor: (ctx) => {
            const a = ctx.chart.chartArea;
            if (!a) return 'rgba(197,159,176,0.3)';
            const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
            g.addColorStop(0, 'rgba(197,159,176,0.55)'); g.addColorStop(1, 'rgba(197,159,176,0.02)');
            return g;
          },
        }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { ...TOOLTIP, callbacks: { label: (c) => ` ${c.parsed.y}% of garments` } } },
          scales: {
            x: { ticks: { color: CHART.tick, font: { size: 11, family: 'Outfit', weight: '500' } }, grid: { display: false }, border: { color: CHART.grid } },
            y: { beginAtZero: true, ticks: { color: CHART.tick, font: { size: 10, family: 'IBM Plex Mono' }, callback: (v) => v + '%', maxTicksLimit: 5 }, grid: { color: CHART.grid }, border: { display: false } },
          },
        },
      });
    }

    function makePatternChart() {
      return new Chart($('patternChart'), {
        type: 'doughnut',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderColor: '#fff', borderWidth: 2, hoverOffset: 5 }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { display: false }, tooltip: { ...TOOLTIP, callbacks: { label: (c) => ` ${c.label}: ${c.parsed}%` } } } },
      });
    }

    function makeSleeveChart() {
      return new Chart($('sleeveChart'), {
        type: 'polarArea',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderColor: '#fff', borderWidth: 2 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { ...TOOLTIP, callbacks: { label: (c) => ` ${c.label}: ${c.parsed.r}%` } } },
          scales: { r: { ticks: { display: false }, grid: { color: CHART.grid }, angleLines: { color: CHART.grid }, beginAtZero: true } },
        },
      });
    }

    /** Plain-language takeaways from the aggregates (max 4 cards, colour-coded). */
    function renderInsights({ colors, sizes, materials, patterns, brandsArr, analysisBrand, rfmArr }) {
      const ic = (d) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
      const out = [];
      const cs = withShare(colors);
      if (cs.length >= 2) {
        const p = cs[0].pct + cs[1].pct;
        out.push({ ic: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18"/>', st: p + '%', h: `${cs[0].value} & ${cs[1].value} lead`, p: `of garments are in these two colours — anchor the core range on them.` });
      }
      const sz = withShare(sizes);
      if (sz.length >= 3) {
        const spread = Math.max(...sz.map(x => x.pct)) - Math.min(...sz.map(x => x.pct));
        const top3 = sz.slice().sort((a, b) => b.count - a.count).slice(0, 3);
        out.push(spread <= 2
          ? { ic: '<path d="M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2"/>', st: sz.length, h: 'Even size demand', p: `No size dominates — stock all ${sz.length} sizes in equal depth.` }
          : { ic: '<path d="M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2"/>', st: top3.reduce((t, x) => t + x.pct, 0) + '%', h: `${top3.map(x => x.value).join(', ')} carry the range`, p: 'Weight size packs toward these three.' });
      }
      const own = analysisBrand && brandsArr.findIndex(b => isOwnBrand(b.value, analysisBrand));
      if (own != null && own >= 0) {
        const b = brandsArr[own], lead = brandsArr[0];
        out.push({ ic: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.7V17c0 .6-.5 1-1 1.2-1.2.5-2 2-2 3.8M14 14.7V17c0 .6.5 1 1 1.2 1.2.5 2 2 2 3.8M18 2H6v7a6 6 0 0 0 12 0z"/>', st: '#' + (own + 1),
          h: `${b.value} ranks #${own + 1} of ${brandsArr.length}`, p: own === 0 ? `${b.pct}% of local wardrobes — ahead of every competitor.` : `${b.pct}% of wardrobes · ${Math.round((lead.pct - b.pct) * 10) / 10} pts behind ${lead.value}.` });
      }
      const seg = rfmArr.filter(r => r.count > 0).map(r => ({ ...r, rpc: r.revenue / r.count })).sort((a, b) => b.rpc - a.rpc);
      if (seg.length >= 2 && seg[1].rpc > 0) {
        out.push({ ic: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>', st: (seg[0].rpc / seg[1].rpc).toFixed(1) + '×', h: `${seg[0].value} spend more`, p: `Revenue per customer versus ${seg[1].value}.` });
      } else {
        const m = withShare(materials)[0];
        if (m) out.push({ ic: '<path d="M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"/>', st: m.pct + '%', h: `${m.value} is the top fabric`, p: 'Lead the fabric story with it.' });
      }
      $('tasteInsights').innerHTML = out.slice(0, 4).map((x, i) => `<div class="ins t${i}"><div class="top"><span class="ic">${ic(x.ic)}</span><span class="st">${esc(x.st)}</span></div><h4>${esc(x.h)}</h4><p>${esc(x.p)}</p></div>`).join('');
    }

    function makeRfmChart() {
      return new Chart($('rfmChart'), {
        type: 'doughnut',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderColor: '#fff', borderWidth: 3, hoverOffset: 6 }] },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '70%',
          plugins: {
            legend: { display: false },
            tooltip: { ...TOOLTIP, callbacks: { label: (c) => ` ${c.parsed.toLocaleString('en-IN')} customers · ${Math.round((c.parsed / (c.chart.$total || 1)) * 100)}%` } },
          },
        },
      });
    }

    // Dropdown open/close
    function closeDrops() {
      document.querySelectorAll('.drop').forEach(d => {
        d.classList.remove('open');
        d.querySelector('.drop-btn').setAttribute('aria-expanded', 'false');
      });
    }
    document.querySelectorAll('.drop-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const drop = btn.closest('.drop');
        const wasOpen = drop.classList.contains('open');
        closeDrops();
        if (!wasOpen) {
          drop.classList.add('open');
          btn.setAttribute('aria-expanded', 'true');
          const first = drop.querySelector('.drop-panel input');
          if (first && e.detail === 0) first.focus(); // keyboard open → move into the list
        }
      });
    });
    document.addEventListener('click', closeDrops);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const open = document.querySelector('.drop.open');
      if (!open) return;
      closeDrops();
      open.querySelector('.drop-btn').focus();
    });
    document.querySelectorAll('.drop-panel').forEach(p => {
      p.addEventListener('click', e => e.stopPropagation());
    });

    const FILTER_NAME = { pin: 'Area', age: 'Age', gender: 'Gender', rfm: 'RFM', brand: 'Brand' };
    const xIco = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
    function updateFilterBadge() {
      const active = Object.keys(FILTER_NAME).filter(k => selection[k].length);
      const n = active.length;
      $('btnToggle').title = (n ? n + ' filter' + (n === 1 ? '' : 's') + ' active · ' : '')
        + ($('sidebar').classList.contains('collapsed') ? 'Show filters' : 'Hide filters');
      $('filterCount').hidden = !n;
      $('filterCount').textContent = n;
      $('activeFilters').innerHTML = active.map(k => {
        const v = selection[k].map(x => (k === 'pin' && DATA ? areaLabel(x) : x)).join(', ');
        return `<button type="button" class="af-chip" data-clear="${k}" title="Remove ${esc(FILTER_NAME[k])} filter: ${esc(v)}"><em>${FILTER_NAME[k]}</em><span>${esc(v)}</span>${xIco}</button>`;
      }).join('') + (n > 1 ? '<button type="button" class="af-clear" data-clear="*">Clear All</button>' : '');
    }
    $('activeFilters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-clear]');
      if (!b) return;
      if (b.dataset.clear === '*') { $('btnClear').click(); return; }
      const k = b.dataset.clear;
      selection[k] = []; dropNone[k] = false;
      if (k === 'pin') focusPin = null;
      updateDropSummary(k, GEO_DROP_ALL[k]);
      applyFilters();
    });
    $('btnSidebarClose').addEventListener('click', () => { $('btnToggle').click(); $('btnToggle').focus(); });

    $('btnToggle').addEventListener('click', () => {
      const collapsed = $('sidebar').classList.toggle('collapsed');
      $('btnToggle').setAttribute('aria-expanded', String(!collapsed));
      $('btnToggle').setAttribute('aria-label', collapsed ? 'Show filters' : 'Hide filters');
      updateFilterBadge();
      setTimeout(() => map && map.invalidateSize(), 300);
    });

    $('btnClear').addEventListener('click', () => { if (DATA) resetFilters(); });

    async function boot() {
      await loadLib('leaflet');
      map = L.map('map', { center: [12.97, 77.59], zoom: 11, zoomControl: false });
      // Basemaps: Dark (default, street-level detail), Streets, Satellite. Choice is remembered per viewer.
      // Esri World Street Map: detailed (local roads, places), no API key. "Dark" is the same tiles inverted.
      const esriStreets = (className) => L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, className, attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
      });
      const BASEMAPS = {
        dark: { label: 'Dark', layer: esriStreets('tiles-dark'), dark: true },
        streets: { label: 'Streets', layer: esriStreets(''), dark: false },
        satellite: {
          label: 'Satellite', dark: true,
          layer: L.layerGroup([
            L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery &copy; Esri' }),
            L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
          ]),
        },
      };
      let basemapKey = 'dark';
      try { const saved = localStorage.getItem('suffai_geo_basemap'); if (BASEMAPS[saved]) basemapKey = saved; } catch (_) {}
      function setBasemap(key) {
        Object.values(BASEMAPS).forEach(b => map.removeLayer(b.layer));
        BASEMAPS[key].layer.addTo(map);
        basemapKey = key;
        map.getContainer().classList.toggle('is-dark', BASEMAPS[key].dark);
        map.getContainer().classList.toggle('is-light', !BASEMAPS[key].dark);
        document.querySelectorAll('.basemap-seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.base === key)));
        try { localStorage.setItem('suffai_geo_basemap', key); } catch (_) {}
      }
      setBasemap(basemapKey);
      L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 120 }).addTo(map);
      L.control.zoom({ position: 'bottomright' }).addTo(map);
      markersLayer = L.layerGroup().addTo(map);
      map.on('zoomend', () => setTimeout(declutterLabels, 0));
      // Leaflet focuses the map on mousedown (for arrow-key panning). Inside our scroll area that
      // focus scrolls the page, the map jumps under the cursor and the marker click is lost.
      const mapEl = map.getContainer(), nativeFocus = mapEl.focus.bind(mapEl);
      mapEl.focus = (opts) => nativeFocus({ ...opts, preventScroll: true });

      const Legend = L.Control.extend({ onAdd() { legendEl = L.DomUtil.create('div', 'map-legend'); return legendEl; } });
      new Legend({ position: 'topleft' }).addTo(map);
      const Tools = L.Control.extend({
        onAdd() {
          const wrap = L.DomUtil.create('div', 'map-tools');
          L.DomEvent.disableClickPropagation(wrap);
          const fit = L.DomUtil.create('button', 'map-fit', wrap);
          fit.type = 'button';
          fit.textContent = 'Fit All Areas';
          fit.addEventListener('click', () => fitEverything(true));
          const seg = L.DomUtil.create('div', 'basemap-seg', wrap);
          seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Map style');
          Object.entries(BASEMAPS).forEach(([key, b]) => {
            const btn = L.DomUtil.create('button', '', seg);
            btn.type = 'button'; btn.dataset.base = key; btn.textContent = b.label;
            btn.setAttribute('aria-pressed', String(key === basemapKey));
            btn.addEventListener('click', () => setBasemap(key));
          });
          return wrap;
        },
      });
      new Tools({ position: 'topright' }).addTo(map);

      // "Full Reasoning ↑": jump to the Market Brief, opened, with the decision explanation expanded
      function openBrief() {
        const p = $('briefPanel');
        map.closePopup();
        p.open = true;
        const expl = p.querySelector('.brief-expl');
        if (expl) expl.open = true;
        requestAnimationFrame(() => p.scrollIntoView({ behavior: smoothScroll(), block: 'start' }));
        p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash');
        p.querySelector('summary').focus({ preventScroll: true });
      }

      // "Filter to This Area" inside the popup
      map.on('popupopen', (e) => {
        const el = e.popup.getElement();
        if (!el || el.dataset.wired) return; // the container is reused on every open; content is re-rendered
        el.dataset.wired = '1';
        el.addEventListener('click', (ev) => {
          if (ev.target.closest('[data-scroll-brief]')) { openBrief(); return; }
          const btn = ev.target.closest('[data-pin-filter]');
          if (!btn || btn.disabled) return;
          const pin = btn.dataset.pinFilter;
          selection.pin = [pin];
          focusPin = pin;
          openPopupPin = pin;
          updateDropSummary('pin', GEO_DROP_ALL.pin); // also ticks the checkboxes
          applyFilters();
        });
      });

      $('mapPanel').addEventListener('toggle', () => {
        if (!$('mapPanel').open) return;
        requestAnimationFrame(() => { map.invalidateSize({ pan: false }); fitAll(lastHubs, false); renderLegend(lastHubs); setTimeout(declutterLabels, 60); });
      });
      $('logiPanel').addEventListener('toggle', () => {
        if ($('logiPanel').open && logiPin && !logiCache[logiKey(logiPin)] && !logiBusy) runLogistics(false);
      });
      $('logiSelect').addEventListener('change', (e) => {
        if (logiBusy || !e.target.value) return;
        logiPin = e.target.value; renderLogiPicker();
        if (logiCache[logiKey(logiPin)]) renderLogiResult(logiCache[logiKey(logiPin)]); else runLogistics(false);
      });
      $('logiRun').addEventListener('click', () => runLogistics(!!logiCache[logiKey(logiPin)]));
      $('logiRerun').addEventListener('click', () => runLogistics(false));
      $('tastePanel').addEventListener('toggle', () => {
        if ($('tastePanel').open) loadTasteCharts();
        if ($('tastePanel').open) requestAnimationFrame(() => [sizeChart, rfmChart, patternChart, sleeveChart].forEach(c => c && c.resize()));
      });
      if ($('tastePanel').open) loadTasteCharts();

      // Top-areas table → focus that area on the map
      const focusArea = (pin) => {
        focusPin = pin; openPopupPin = pin;
        applyFilters();
        if (markerByPin[pin] && !markerByPin[pin].isPopupOpen()) markerByPin[pin].openPopup();
        if (!$('mapPanel').open) $('mapPanel').open = true;
        document.querySelector('.map-hero').scrollIntoView({ behavior: smoothScroll(), block: 'center' });
      };
      $('storeCardPills').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-pin]'); if (tr) focusArea(tr.dataset.pin); });
      $('storeCardPills').addEventListener('keydown', (e) => {
        const tr = e.target.closest('tr[data-pin]');
        if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); focusArea(tr.dataset.pin); }
      });

      const apiBase = (window.DASHBOARD_API || '').replace(/\/$/, '');
      const metricsUrl = apiBase ? (apiBase + '/v1/metrics') : '/v1/metrics';
      let res;
      try {
        res = await fetch(metricsUrl, {
          cache: 'no-store',
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
        });
      } catch (e) {
        console.error('[geo] metrics fetch failed', e);
        throw new Error('Could not reach the server. Check your connection and try again.');
      }
      if (!res.ok) {
        let detail = '';
        try {
          const body = await res.json();
          detail = SuffaiSession.formatApiDetail(
            body.detail != null ? body.detail : body.message,
            JSON.stringify(body)
          );
        } catch (_) {
          detail = await res.text().catch(() => '');
        }
        console.error('[geo] metrics HTTP', res.status, detail);
        throw new Error('Audience data is unavailable right now (HTTP ' + res.status + ').' + (detail ? ' ' + detail : ''));
      }
      DATA = await res.json();

      // Brand role: UI only offers own brand + Competitors (server also masks metrics)
      const sess = SuffaiSession.getSession();
      let brandOpts = DATA.filters.brands || [];
      if (sess && sess.role === 'brand' && sess.brand_name) {
        brandOpts = [sess.brand_name, 'Competitors'];
        if (DATA.filters) DATA.filters.brands = brandOpts.slice();
      }

      buildDropdown('pin', DATA.filters.pin_codes, GEO_DROP_ALL.pin, pinOptionLabel);
      buildDropdown('age', DATA.filters.age_groups, GEO_DROP_ALL.age);
      buildDropdown('gender', DATA.filters.genders, GEO_DROP_ALL.gender);
      buildDropdown('rfm', DATA.filters.rfm_segments, GEO_DROP_ALL.rfm);
      buildDropdown('brand', brandOpts, GEO_DROP_ALL.brand);

      applyFilters();
      setTimeout(() => map.invalidateSize(), 150);
    }

    /* On first load, bring `target` to the top of the scroll `container`. Content above it may still grow
       (late data), so keep it aligned until the user scrolls/clicks/types, or 25 s pass. */
    function autoScrollTo(container, target, offset = 12) {
      if (!container || !target) return;
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const userEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
      let active = true, first = true;
      const go = (smooth) => {
        if (!active || !target.offsetParent) return;
        const top = container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
        container.scrollTo({ top: Math.max(0, top), behavior: smooth && !reduce ? 'smooth' : 'auto' });
      };
      const ro = new ResizeObserver(() => { if (first) { first = false; return; } go(false); });
      const stop = () => { active = false; ro.disconnect(); userEvents.forEach(ev => window.removeEventListener(ev, stop, true)); };
      userEvents.forEach(ev => window.addEventListener(ev, stop, { capture: true, passive: true }));
      Array.from(container.children).forEach(c => ro.observe(c));
      setTimeout(stop, 30000);
      go(false);
    }

    autoScrollTo(document.querySelector('.scroll'), $('mapPanel')); // now, not after the data fetch
    boot().catch(err => {
      console.error('[geo] boot failed', err);
      document.body.innerHTML =
        `<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:Outfit,sans-serif;background:#FAF6EE">
          <div role="alert" style="max-width:440px;width:100%;background:#fff;border:1px solid #EAD9E0;border-radius:18px;padding:2rem;box-shadow:0 20px 50px rgba(107,58,85,.12)">
            <h1 style="margin:0 0 .5rem;font-family:Outfit, system-ui, sans-serif;font-size:1.8rem;color:#6B3A55">Geo Insights Couldn't Load</h1>
            <p style="margin:0 0 1.25rem;color:#8A7480;font-size:14px;line-height:1.5">${esc(err.message)}</p>
            <button type="button" onclick="location.reload()" style="border:0;border-radius:12px;background:#6B3A55;color:#fff;font:600 14px Outfit,sans-serif;padding:.75rem 1.25rem;cursor:pointer">Try Again</button>
          </div>
        </div>`;
    });
  

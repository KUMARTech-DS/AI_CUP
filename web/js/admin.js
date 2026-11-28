    // ---------------- shared helpers ----------------
    const apiBase = () => (window.DASHBOARD_API || '').replace(/\/$/, '');
    const fmt = (n) => (n == null || n === '' ? '—' : Number.isFinite(Number(n)) ? Number(n).toLocaleString() : esc(n));
    const money = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '—' : '₹' + Math.round(Number(v)).toLocaleString());
    const compact = (v) => Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
    const nd = (v) => (v == null || v === '' ? '<span class="muted">No data</span>' : esc(v));
    const NO_DATA = '<div class="empty"><i class="fa-regular fa-folder-open" aria-hidden="true"></i>No data for these filters</div>';
    const PALETTE = ['#6b3a55', '#c59fb0', '#a8577e', '#e3b7a0', '#7d8fb3', '#9bb59a', '#d9a441', '#5c7a8a', '#b07a9a', '#8a7480'];
    const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase() || '?';

    async function api(path, params, opts) {
      const q = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null && v !== false)).toString() : '';
      const res = await fetch(apiBase() + path + (q ? '?' + q : ''), {
        signal: opts && opts.signal,
        headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
      });
      const data = await res.json().catch(() => ({}));
      if (opts && opts.signal) opts.signal.throwIfAborted(); // body read aborted: don't hand back {}
      if (!res.ok) {
        const detail = data.detail ? SuffaiSession.formatApiDetail(data.detail) : '';
        throw new Error(detail || ('Request failed (HTTP ' + res.status + ')'));
      }
      return data;
    }

    function setStatus(tab, text) { const el = document.querySelector('[data-status="' + tab + '"]'); if (el) el.textContent = text; }
    function setError(tab, msg) {
      const el = document.querySelector('[data-error="' + tab + '"]');
      if (!el) return;
      el.textContent = msg || '';
      el.classList.toggle('hidden', !msg);
      if (msg) console.error('[admin]', tab, msg);
    }
    // One load per tab at a time: a newer Apply / page / Reset aborts the older request so a slow
    // stale response can never overwrite fresher results. fn(signal) must pass signal to api().
    const inflight = {};
    async function run(tab, fn) {
      const sec = document.getElementById('tab-' + tab);
      const btn = sec && sec.querySelector('form.filters button[type=submit]');
      if (inflight[tab]) inflight[tab].abort();
      const ctl = inflight[tab] = new AbortController();
      setStatus(tab, 'Loading…');
      setError(tab, '');
      if (sec) sec.dataset.loading = '1';
      if (btn) btn.disabled = true;
      try { await fn(ctl.signal); if (!ctl.signal.aborted) setStatus(tab, 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); }
      catch (e) {
        if (ctl.signal.aborted) return; // superseded by a newer load
        setError(tab, e.message || String(e)); setStatus(tab, '');
        if (sec) sec.querySelectorAll('.chart:empty, .cards:empty').forEach(el => { el.innerHTML = '<div class="empty"><i class="fa-solid fa-plug-circle-xmark" aria-hidden="true"></i>Couldn\'t load this. Try Apply again.</div>'; });
      }
      finally {
        if (inflight[tab] === ctl) {
          delete inflight[tab];
          if (sec) delete sec.dataset.loading;
          if (btn) btn.disabled = false;
        }
      }
    }

    const charts = {};
    function chart(id, option) {
      const el = document.getElementById(id);
      if (!el) return;
      if (!window.echarts) {
        // Loaded on first use; the chart is drawn as soon as the library arrives.
        loadLib('echarts').then(() => chart(id, option))
          .catch(() => { el.innerHTML = '<div class="muted">Charts unavailable (ECharts did not load).</div>'; });
        return;
      }
      if (!option) {
        if (charts[id]) { charts[id].dispose(); delete charts[id]; }
        el.innerHTML = NO_DATA;
        return;
      }
      // Re-init when the element was replaced (e.g. a customer detail panel closed and reopened)
      if (charts[id] && (charts[id].isDisposed() || charts[id].getDom() !== el)) { charts[id].dispose(); delete charts[id]; }
      if (!charts[id]) { el.innerHTML = ''; charts[id] = echarts.init(el); }
      charts[id].setOption(themed(option), true);
    }
    // One look for every chart: dark tooltip, quiet axes, rounded bars, separated pie slices.
    function themed(option) {
      const axis = (a) => ({
        ...a,
        axisLine: { lineStyle: { color: '#ead9e0' } }, axisTick: { show: false },
        splitLine: { lineStyle: { color: '#f3e9ed', type: 'dashed' } }, nameTextStyle: { color: '#8a7480' },
        axisLabel: { color: '#8a7480', fontSize: 11, ...(a.axisLabel || {}) },
      });
      const axes = (a) => (a == null ? a : Array.isArray(a) ? a.map(axis) : axis(a));
      const horizontal = option.yAxis && !Array.isArray(option.yAxis) && option.yAxis.type === 'category';
      const series = (option.series || []).map(s => {
        if (s.type === 'bar' && !s.stack) return { barMaxWidth: 34, ...s, itemStyle: { borderRadius: horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0], ...(s.itemStyle || {}) } };
        if (s.type === 'bar') return { barMaxWidth: 34, ...s };
        if (s.type === 'pie') return { ...s, itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 6, ...(s.itemStyle || {}) }, label: { color: '#3b2733', ...(s.label || {}) } };
        if (s.type === 'line') return { symbolSize: 6, ...s, lineStyle: { width: 2.5, ...(s.lineStyle || {}) } };
        return s;
      });
      return {
        color: PALETTE,
        textStyle: { fontFamily: 'Outfit, system-ui, sans-serif', color: '#3b2733' },
        ...option,
        tooltip: option.tooltip && {
          backgroundColor: 'rgba(42, 15, 31, .94)', borderWidth: 0, padding: [8, 12],
          textStyle: { color: '#fff', fontSize: 12 }, extraCssText: 'border-radius:10px;box-shadow:0 10px 24px rgba(42,15,31,.25);',
          ...option.tooltip,
        },
        legend: option.legend && { icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 14, textStyle: { color: '#3b2733', fontSize: 11.5 }, ...option.legend },
        xAxis: axes(option.xAxis), yAxis: axes(option.yAxis),
        series,
      };
    }
    // Dispose charts whose element left the DOM (closed detail rows, re-rendered tables).
    function pruneCharts() {
      for (const [id, c] of Object.entries(charts)) if (c.isDisposed() || !c.getDom().isConnected) { c.dispose(); delete charts[id]; }
    }
    const resizeCharts = () => { pruneCharts(); Object.values(charts).forEach(c => c.resize()); };
    window.addEventListener('resize', resizeCharts);

    // Multi-select built on <details>; keeps selections across option refreshes.
    function msRender(id, label, options) {
      const el = document.getElementById(id);
      const keep = new Set(msValues(id));
      options = options || [];
      el.dataset.label = label;
      el.innerHTML = '<summary></summary><div class="ms-pop">' + (options.length
        ? (options.length > 1 ? '<label class="opt all"><input type="checkbox" data-all="1" /> Select All</label>' : '')
          + options.map(o => '<label class="opt"><input type="checkbox" value="' + esc(o) + '"' + (keep.has(o) ? ' checked' : '') + ' /> ' + esc(o) + '</label>').join('')
        : '<div class="muted p-2">No data</div>') + '</div>';
      el.querySelectorAll('input:not([data-all])').forEach(i => i.addEventListener('change', () => msSummary(el)));
      const all = el.querySelector('input[data-all]');
      if (all) all.addEventListener('change', () => {
        el.querySelectorAll('input:not([data-all])').forEach(i => { i.checked = all.checked; });
        msSummary(el);
      });
      msSummary(el);
    }
    function msSummary(el) {
      const vals = msValues(el.id);
      const total = el.querySelectorAll('input:not([data-all])').length;
      const all = el.querySelector('input[data-all]');
      if (all) {
        all.checked = total > 0 && vals.length === total;
        all.indeterminate = vals.length > 0 && vals.length < total;
      }
      el.querySelector('summary').textContent = !vals.length ? 'All ' + el.dataset.label
        : (total > 1 && vals.length === total) ? 'All selected (' + total + ')'
        : (vals.length <= 2 ? vals.join(', ') : vals.length + ' selected');
    }
    function msValues(id) { return [...document.querySelectorAll('#' + id + ' input:not([data-all]):checked')].map(i => i.value); }
    const msCsv = (id) => msValues(id).join(',');
    document.addEventListener('click', (e) => {
      document.querySelectorAll('details.ms[open]').forEach(d => { if (!d.contains(e.target)) d.removeAttribute('open'); });
    });
    // Escape closes an open multi-select and returns focus to its toggle
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const d = e.target.closest && e.target.closest('details.ms[open]');
      if (d) { d.removeAttribute('open'); d.querySelector('summary').focus(); }
    });

    function pager(elId, total, page, size, onPage) {
      const el = document.getElementById(elId);
      const pages = Math.max(1, Math.ceil((Number(total) || 0) / (size || PAGE_SIZE)));
      if (pages <= 1) { el.innerHTML = ''; return; }
      el.innerHTML = '<span class="muted">Page ' + page + ' of ' + pages + '</span>'
        + '<button type="button" class="ghost" data-p="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '><i class="fa-solid fa-chevron-left" aria-hidden="true"></i> Previous</button>'
        + '<button type="button" class="ghost" data-p="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Next <i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>';
      el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => onPage(Number(b.dataset.p))));
    }
    const PAGE_SIZE = 10;
    // Pages an in-memory list; draw(chunk) renders the visible rows.
    function clientPage(pagerId, items, draw, page) {
      const p = page || 1;
      draw(items.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE));
      const el = document.getElementById(pagerId);
      if (!el) return;
      if (items.length > PAGE_SIZE) pager(pagerId, items.length, p, PAGE_SIZE, (pg) => clientPage(pagerId, items, draw, pg));
      else el.innerHTML = '';
    }

    const RFM_COLORS = {
      champions: ['#e8f3e6', '#2f6b2a'], loyal: ['#e6eef8', '#2b5a8f'], potential: ['#eef0fb', '#4a4f9a'],
      new: ['#e9f6f6', '#2a6f6f'], promising: ['#eef7ea', '#4c7a2e'], 'at risk': ['#fbeee4', '#a0522d'],
      hibernating: ['#f1eef0', '#6f6070'], lost: ['#fbe9ea', '#a03a3a'], 'need attention': ['#fdf4dc', '#8a6a12'],
    };
    function rfmBadge(seg) {
      const k = String(seg || '').toLowerCase();
      const hit = Object.keys(RFM_COLORS).find(key => k.includes(key));
      const [bg, fg] = hit ? RFM_COLORS[hit] : ['#f6eef0', '#6b3a55'];
      return '<span class="badge" style="background:' + bg + ';color:' + fg + '">' + esc(seg || 'Unknown') + '</span>';
    }
    const STATUS_COLORS = { Active: ['#e8f3e6', '#2f6b2a'], Scheduled: ['#e6eef8', '#2b5a8f'], Completed: ['#f1eef0', '#6f6070'], Draft: ['#fdf4dc', '#8a6a12'], Discarded: ['#fbe9ea', '#a03a3a'] };
    function statusBadge(s) { const [bg, fg] = STATUS_COLORS[s] || ['#f6eef0', '#6b3a55']; return '<span class="badge" style="background:' + bg + ';color:' + fg + '">' + esc(s) + '</span>'; }
    const shareList = (arr) => (arr && arr.length ? arr.map(x => esc(x.value) + ' <span class="muted">' + esc(x.share) + '%</span>').join('<br>') : '<span class="muted">No data</span>');

    // ---------------- tabs ----------------
    const loaders = {};
    const loaded = new Set();
    const tabBtns = [...document.querySelectorAll('.tabbar button[data-tab]')];
    const tabInk = document.querySelector('.tab-ink');
    const hero = document.querySelector('.hero');
    let currentTab = null;
    function moveInk() {
      const b = tabBtns.find(x => x.getAttribute('aria-selected') === 'true');
      if (!b) return;
      tabInk.style.width = b.offsetWidth + 'px';
      tabInk.style.transform = 'translateX(' + b.offsetLeft + 'px)';
    }
    function showTab(name) {
      if (!document.getElementById('tab-' + name)) name = 'customers';
      if (name === currentTab) return;
      currentTab = name;
      tabBtns.forEach(b => {
        const on = b.dataset.tab === name;
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
        if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
      moveInk();
      // Land at the top of the new section instead of mid-page where the last one was scrolled
      if (window.scrollY > hero.offsetHeight) window.scrollTo({ top: hero.offsetHeight, behavior: 'auto' });
      document.querySelectorAll('section[role=tabpanel]').forEach(s => {
        const on = s.id === 'tab-' + name;
        s.hidden = !on;
        s.classList.remove('enter');
        if (on) { void s.offsetWidth; s.classList.add('enter'); }
      });
      if (!loaded.has(name)) { loaded.add(name); loaders[name](); }
      else requestAnimationFrame(resizeCharts);
      history.replaceState(null, '', '#' + name);
    }
    tabBtns.forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
    // Arrow keys / Home / End move between tabs (WAI-ARIA tabs pattern)
    document.querySelector('.tabbar').addEventListener('keydown', (e) => {
      const i = tabBtns.indexOf(document.activeElement);
      if (i < 0) return;
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabBtns.length - 1 }[e.key];
      if (to == null) return;
      e.preventDefault();
      const b = tabBtns[(to + tabBtns.length) % tabBtns.length];
      b.focus();
      showTab(b.dataset.tab);
    });
    window.addEventListener('resize', moveInk);
    window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));
    document.fonts && document.fonts.ready.then(moveInk);

    // ---------------- Tab 1: customers ----------------
    function custParams() {
      return { q: document.getElementById('custQ').value.trim(), rfm: msCsv('custRfm'), pin: msCsv('custPin'), brand: msCsv('custBrand') };
    }
    async function loadCustomerOverview(signal) {
      const p = custParams();
      const o = await api('/v1/admin/intel/customers-overview', { rfm: p.rfm, pin: p.pin, brand: p.brand }, { signal });
      msRender('custBrand', 'brands', o.options.brands);
      msRender('custRfm', 'tiers', o.options.rfm_segments);
      msRender('custPin', 'PINs', o.options.pin_codes);
      document.getElementById('kCustTotal').textContent = fmt(o.total_customers);
      document.getElementById('kCustQual').textContent = fmt(o.qualified_users);
      document.getElementById('kQualLabel').title = o.qualified_rule || '';
      document.getElementById('kCohort').textContent = fmt(o.cohort_size);
      document.getElementById('kCohortSpend').textContent = money(o.cohort_spend);
      document.getElementById('kAvgOrders').textContent = fmt(o.avg_orders);
      chart('chRfm', o.rfm_breakdown.length ? {
        tooltip: { trigger: 'item' }, legend: { bottom: 0, type: 'scroll' },
        series: [{ type: 'pie', radius: ['45%', '70%'], data: o.rfm_breakdown.map(r => ({ name: r.value, value: r.count })) }],
      } : null);
      const ag = o.age_gender;
      const genders = Object.keys(ag.series || {});
      chart('chAgeGender', ag.ages.length ? {
        tooltip: { trigger: 'axis' }, legend: { bottom: 0 }, grid: { left: 40, right: 16, top: 16, bottom: 48 },
        xAxis: { type: 'category', data: ag.ages }, yAxis: { type: 'value' },
        series: genders.map(g => ({ name: g, type: 'bar', stack: 'g', data: ag.series[g] })),
      } : null);
    }
    async function loadCustomerPage(page, signal) {
      const p = custParams();
      const data = await api('/v1/admin/intel/customers', { ...p, qualified: document.getElementById('custQualified').checked ? 'true' : '', page: page || 1, size: PAGE_SIZE }, { signal });
      document.getElementById('custCount').textContent = fmt(data.total) + (data.total === 1 ? ' customer' : ' customers');
      const body = document.getElementById('custBody');
      body.innerHTML = data.items.length ? data.items.map(c => `<tr data-cid="${esc(c.customer_id)}">
          <td><div class="who"><span class="av" aria-hidden="true">${esc(initials(c.name))}</span><div><div class="font-semibold">${esc(c.name)}</div><div class="mono">${esc(c.short_id)}</div></div></div></td>
          <td data-label="PIN">${nd(c.pin_code)}</td>
          <td data-label="RFM">${rfmBadge(c.rfm_segment)}</td>
          <td data-label="Tag" class="muted">${esc(c.tag)}</td>
          <td data-label="Orders" class="num">${fmt(c.orders)}</td>
          <td data-label="Spend" class="num">${money(c.spend)}</td>
          <td data-label="Last Order">${nd(c.last_order)}</td>
          <td><button type="button" class="ghost" data-expand aria-expanded="false">Details</button></td>
        </tr>`).join('') : '<tr><td colspan="8">' + NO_DATA + '</td></tr>';
      pruneCharts(); // detail-row charts that were just replaced
      pager('custPager', data.total, data.page, data.size, (pg) => run('customers', (sig) => loadCustomerPage(pg, sig)));
    }
    document.getElementById('custBody').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr[data-cid]');
      if (!tr) return;
      const cid = tr.dataset.cid;
      if (e.target.matches('[data-expand]')) {
        const btn = e.target;
        const next = tr.nextElementSibling;
        if (next && next.classList.contains('detail-row')) {
          next.remove(); pruneCharts(); btn.setAttribute('aria-expanded', 'false'); btn.textContent = 'Details';
          return;
        }
        btn.setAttribute('aria-expanded', 'true'); btn.textContent = 'Hide';
        const row = document.createElement('tr');
        row.className = 'detail-row';
        row.innerHTML = '<td colspan="8"><div class="empty"><i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>Loading profile…</div></td>';
        tr.after(row);
        try {
          const d = (await api('/v1/admin/intel/customers/' + encodeURIComponent(cid))).customer;
          if (row.isConnected) renderCustomerDetail(row.firstElementChild, d); // closed / re-paged meanwhile
        } catch (err) { row.firstElementChild.innerHTML = '<div class="err">' + esc(err.message) + '</div>'; }
      }
    });
    let detailSeq = 0;
    function renderCustomerDetail(td, d) {
      const uid = 'cd' + (++detailSeq); // unique per open, so reopened panels never collide with old ids
      const dm = d.demographics;
      const bars = (arr) => (arr.length ? arr.map(c => `<div class="mb-2"><div class="flex justify-between text-xs"><span>${esc(c.value)}</span><span class="muted">${esc(c.share)}%</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Number(c.share) || 0)}%"></div></div></div>`).join('') : NO_DATA);
      const topSize = d.sizes.reduce((a, s) => (!a || s.share > a.share ? s : a), null);
      td.innerHTML = `<div class="detail">
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="item-card dcard"><div class="kpi-label mb-2"><i class="fa-solid fa-id-card"></i>Profile</div>
          <dl class="kv">
            <dt>Customer</dt><dd class="mono">${esc(dm.short_id)}</dd>
            <dt>PIN</dt><dd>${nd(dm.pin_code)}</dd>
            <dt>Age Group</dt><dd>${nd(dm.age_group)}</dd>
            <dt>Gender</dt><dd>${nd(dm.gender)}</dd>
            <dt>RFM</dt><dd>${rfmBadge(d.rfm_segment)}</dd>
            <dt>Tag</dt><dd>${nd(d.tag)}</dd>
            <dt>Menus</dt><dd>${dm.menus.length ? esc(dm.menus.join(', ')) : '<span class="muted">No data</span>'}</dd>
            <dt>LTV</dt><dd>${money(dm.ltv)}</dd>
            <dt>AOV</dt><dd>${money(dm.aov)}</dd>
            <dt>Orders / Month</dt><dd>${fmt(dm.orders_per_month)}</dd>
            <dt>First Order</dt><dd>${nd(dm.first_order)}</dd>
            <dt>Last Order</dt><dd>${nd(dm.last_order)}</dd>
          </dl></div>
        <div class="item-card dcard"><div class="kpi-label mb-2"><i class="fa-solid fa-star"></i>Top Commodities</div>
          ${d.top_commodities.length ? '<div class="grid grid-cols-2 gap-2 mb-3">' + d.top_commodities.map(c => `<div class="stat"><div class="mono">${esc(c.share)}%</div><div class="text-xs">${esc(c.value)}</div></div>`).join('') + '</div>' : NO_DATA}
          <div class="kpi-label mb-2 mt-2"><i class="fa-solid fa-palette"></i>Colour Preference</div>${bars(d.colors)}</div>
        <div class="item-card dcard"><div class="kpi-label mb-2"><i class="fa-solid fa-ruler"></i>Size / Fit</div>
          ${topSize ? `<div class="stat mb-3"><div class="mono">${esc(topSize.value)}</div><div class="text-xs">Most owned size · ${esc(topSize.share)}%</div></div>` : ''}
          ${d.sizes.length ? '<table class="compact"><thead><tr><th>Size</th><th class="num">Items</th><th class="num">Share</th></tr></thead><tbody>' + d.sizes.map(s => `<tr><td>${esc(s.value)}</td><td class="num">${fmt(s.count)}</td><td class="num">${esc(s.share)}%</td></tr>`).join('') + '</tbody></table>' : NO_DATA}</div>
        <div class="item-card dcard"><div class="kpi-label mb-2"><i class="fa-solid fa-jug-detergent"></i>Service Split</div><div class="chart svc" id="${uid}svc"></div></div>
      </div>
      <div class="grid grid-cols-1 xl:grid-cols-5 gap-4 mt-4">
        <div class="item-card dcard xl:col-span-3"><div class="kpi-label mb-2"><i class="fa-solid fa-shirt"></i>Garment Attributes (${fmt(d.garment_count)} items${d.garment_count > d.garments.length ? ', showing ' + d.garments.length : ''})</div>
          <div class="overflow-x-auto">${d.garments.length ? '<table class="compact"><thead><tr><th>Garment</th><th>Commodity</th><th>Brand</th><th>Colour</th><th>Pattern</th><th>Size</th><th>Fabric</th></tr></thead><tbody id="' + uid + 'gb"></tbody></table>' : NO_DATA}</div>
          <div class="pager" id="${uid}gp"></div></div>
        <div class="item-card dcard xl:col-span-2"><div class="kpi-label mb-2"><i class="fa-solid fa-chart-line"></i>Spending Momentum</div><div class="chart mom" id="${uid}mom"></div></div>
      </div></div>`;
      if (d.garments.length) {
        clientPage(uid + 'gp', d.garments, (chunk) => {
          document.getElementById(uid + 'gb').innerHTML = chunk.map(g => `<tr><td class="mono">${esc((g.garment_id || '').slice(0, 8)) || '—'}</td><td>${nd(g.commodity)}</td><td>${nd(g.brand)}</td><td>${nd(g.color)}</td><td>${nd(g.pattern)}</td><td>${nd(g.size)}</td><td>${nd(g.material)}</td></tr>`).join('');
        });
      }
      chart(uid + 'svc', d.service_split.length ? {
        tooltip: { trigger: 'item', formatter: (p) => esc(p.name) + ': ' + fmt(p.value) + (p.value === 1 ? ' order' : ' orders') + ' (' + p.percent + '%)' },
        legend: { bottom: 0, type: 'scroll', formatter: (n) => (n.length > 16 ? n.slice(0, 15) + '…' : n) },
        series: [{ type: 'pie', radius: ['42%', '70%'], center: ['50%', '44%'], label: { show: false }, labelLine: { show: false },
          emphasis: { label: { show: true, fontSize: 12, fontWeight: 600, formatter: '{d}%' } },
          data: d.service_split.map(s => ({ name: s.value, value: s.count })) }],
      } : null);
      chart(uid + 'mom', d.momentum.length ? {
        tooltip: { trigger: 'axis' }, legend: { bottom: 0, type: 'scroll' }, grid: { left: 52, right: 44, top: 28, bottom: 52 },
        xAxis: { type: 'category', data: d.momentum.map(m => m.month) },
        yAxis: [{ type: 'value', name: '₹', axisLabel: { formatter: compact } }, { type: 'value', name: 'Orders', minInterval: 1, splitLine: { show: false } }],
        series: [
          { name: 'Monthly Spend', type: 'bar', data: d.momentum.map(m => m.spend), tooltip: { valueFormatter: money } },
          { name: 'Cumulative Spend', type: 'line', smooth: true, areaStyle: { opacity: 0.15 }, data: d.momentum.map(m => m.cumulative_spend), tooltip: { valueFormatter: money } },
          { name: 'Orders', type: 'line', yAxisIndex: 1, data: d.momentum.map(m => m.orders), tooltip: { valueFormatter: fmt } },
        ],
      } : null);
      // The panel sits in a table cell whose width settles after first paint; re-measure then.
      requestAnimationFrame(() => [uid + 'svc', uid + 'mom'].forEach(id => charts[id] && !charts[id].isDisposed() && charts[id].resize()));
    }
    loaders.customers = () => run('customers', async (sig) => { await loadCustomerOverview(sig); await loadCustomerPage(1, sig); });
    document.getElementById('custFilters').addEventListener('submit', (e) => { e.preventDefault(); loaders.customers(); });

    // ---------------- Tab 2: garments ----------------
    async function loadGarments(page, signal) {
      const data = await api('/v1/admin/intel/garments', {
        commodity: msCsv('garCommodity'), brand: msCsv('garBrand'), pin: msCsv('garPin'), fabric: msCsv('garFabric'),
        pattern: msCsv('garPattern'), garment_size: msCsv('garSize'), page: page || 1, size: PAGE_SIZE,
      }, { signal });
      const o = data.options;
      msRender('garBrand', 'brands', o.brand);
      msRender('garPin', 'PINs', o.pin_codes);
      msRender('garCommodity', 'commodities', o.commodity);
      msRender('garFabric', 'fabrics', o.material);
      msRender('garPattern', 'patterns', o.pattern);
      msRender('garSize', 'sizes', o.size);
      document.getElementById('kGarTotal').textContent = fmt(data.total);
      document.getElementById('kGarTracked').textContent = fmt(data.total_tracked);
      document.getElementById('kGarFabrics').innerHTML = shareList(data.top_fabrics.slice(0, 3));
      document.getElementById('kGarPatterns').innerHTML = shareList(data.patterns.slice(0, 3));
      const cf = data.commodity_fabric;
      const fabrics = Object.keys(cf.series || {});
      chart('chComFab', cf.commodities.length && fabrics.length ? {
        tooltip: { trigger: 'axis' }, legend: { bottom: 0, type: 'scroll' }, grid: { left: 48, right: 16, top: 16, bottom: 84 },
        xAxis: { type: 'category', data: cf.commodities, axisLabel: { interval: 0, rotate: 20 } }, yAxis: { type: 'value' },
        series: fabrics.map(f => ({ name: f, type: 'bar', stack: 'f', data: cf.series[f] })),
      } : null);
      chart('chPattern', data.patterns.length ? {
        tooltip: { trigger: 'item' }, legend: { bottom: 0, type: 'scroll' },
        series: [{ type: 'pie', radius: '65%', data: data.patterns.map(p => ({ name: p.value, value: p.count })) }],
      } : null);
      chart('chSize', data.size_curve.length ? {
        tooltip: { trigger: 'axis' }, grid: { left: 48, right: 16, top: 16, bottom: 32 },
        xAxis: { type: 'category', data: data.size_curve.map(s => s.value) }, yAxis: { type: 'value' },
        series: [{ type: 'bar', name: 'Items', data: data.size_curve.map(s => s.count) },
                 { type: 'line', name: 'Curve', smooth: true, data: data.size_curve.map(s => s.count) }],
      } : null);
      document.getElementById('garCount').textContent = fmt(data.total) + (data.total === 1 ? ' garment' : ' garments');
      document.getElementById('garCards').innerHTML = data.items.length ? data.items.map(g => `<div class="item-card">
          <div class="flex justify-between items-start mb-2"><div class="font-semibold">${nd(g.commodity)}</div><span class="mono">${esc((g.garment_id || '').slice(0, 8)) || '—'}</span></div>
          <dl class="kv">
            <dt>Owner</dt><dd>${g.owner_name ? esc(g.owner_name) + ' <span class="mono">' + esc(g.owner_id) + '</span>' : nd(g.owner_id)}</dd>
            <dt>Brand</dt><dd>${nd(g.brand)}</dd><dt>Colour</dt><dd>${nd(g.color)}</dd>
            <dt>Pattern</dt><dd>${nd(g.pattern)}</dd><dt>Size</dt><dd>${nd(g.size)}</dd><dt>Fabric</dt><dd>${nd(g.material)}</dd>
          </dl></div>`).join('') : NO_DATA;
      pager('garPager', data.total, data.page, data.size, (pg) => run('garments', (sig) => loadGarments(pg, sig)));
    }
    loaders.garments = () => run('garments', (sig) => loadGarments(1, sig));
    document.getElementById('garFilters').addEventListener('submit', (e) => { e.preventDefault(); loaders.garments(); });

    function fillSelect(id, values, allLabel) {
      const sel = document.getElementById(id);
      const keep = sel.value;
      const opts = [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
      sel.innerHTML = '<option value="">' + esc(allLabel) + '</option>'
        + opts.map(v => '<option value="' + esc(v) + '"' + (String(v) === keep ? ' selected' : '') + '>' + esc(v) + '</option>').join('');
    }
    function rows(tbody, data, cols) {
      if (!data.length) {
        tbody.innerHTML = '<tr><td colspan="' + cols.length + '">' + NO_DATA + '</td></tr>';
        return;
      }
      tbody.innerHTML = data.map(r => '<tr>' + cols.map(([fn, kind]) => {
        const v = fn(r);
        if (kind === 'num') return '<td class="num">' + fmt(v) + '</td>';
        if (kind === 'mono') return '<td><span class="mono" title="' + esc(v.full) + '">' + esc(v.text) + '</span></td>';
        return '<td>' + esc(v ?? '—') + '</td>';
      }).join('') + '</tr>').join('');
    }
    let uniqSeq = 0;
    async function loadUnique() {
      const seq = ++uniqSeq;
      const status = document.getElementById('uniqStatus');
      const err = document.getElementById('uniqErr');
      status.textContent = 'Loading…';
      err.classList.add('hidden');
      const pin = document.getElementById('uniqPin').value;
      const brand = document.getElementById('uniqBrand').value;
      try {
        const [summary, list] = await Promise.all([
          api('/v1/admin/unique-summary', { pin, brand }),
          api('/v1/admin/unique-garments', { pin, brand, limit: 200 }).catch(() => null),
        ]);
        if (seq !== uniqSeq) return; // a newer Apply is in flight
        const k = summary.kpis || {};
        document.getElementById('kpiUnique').textContent = fmt(k.unique_garments);
        document.getElementById('kpiObs').textContent = fmt(k.total_observations);
        document.getElementById('kpiUsers').textContent = fmt(k.unique_users);
        if (!pin && !brand) {
          fillSelect('uniqPin', (summary.by_pin || []).map(r => r.pin_code), 'All PINs');
          fillSelect('uniqBrand', (summary.by_brand || []).map(r => r.brand), 'All brands');
        }
        const pinCols = [[r => r.pin_code], [r => r.unique_garments, 'num'], [r => r.observations, 'num']];
        const brandCols = [[r => r.brand], [r => r.unique_garments, 'num'], [r => r.observations, 'num']];
        clientPage('byPinPager', summary.by_pin || [], (chunk) => rows(document.getElementById('byPin'), chunk, pinCols));
        clientPage('byBrandPager', summary.by_brand || [], (chunk) => rows(document.getElementById('byBrand'), chunk, brandCols));
        if (list) {
          const listCols = [
            [r => ({ text: (r.garment_id || '').slice(0, 8) + '…', full: r.garment_id || '' }), 'mono'],
            [r => r.brand_name || '—'],
            [r => ({ text: r.gcs_object_key || '—', full: r.gcs_object_key || '' }), 'mono'],
            [r => r.observation_count_total, 'num'],
            [r => (r.created_at || '—').toString().slice(0, 19).replace('T', ' ')],
          ];
          clientPage('listPager', list.items || [], (chunk) => rows(document.getElementById('listBody'), chunk, listCols));
        } else {
          document.getElementById('listBody').innerHTML = '<tr><td colspan="5" class="muted">Recent garments are unavailable right now.</td></tr>';
          document.getElementById('listPager').innerHTML = '';
        }
        status.textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch (e) {
        if (seq !== uniqSeq) return;
        err.textContent = 'Could not load garment stats: ' + (e.message || e) + '. The similarity service may be unavailable.';
        err.classList.remove('hidden');
        status.textContent = '';
      }
    }
    let uniqueLoaded = false;
    document.getElementById('uniqueSection').addEventListener('toggle', (e) => {
      if (e.target.open && !uniqueLoaded) { uniqueLoaded = true; loadUnique(); }
    });
    document.getElementById('uniqFilters').addEventListener('submit', (e) => { e.preventDefault(); loadUnique(); });

    // ---------------- Tab 3: brands ----------------
    async function loadBrands(signal) {
      const d = await api('/v1/admin/intel/brands', {
        brands: msCsv('brBrands'), pin: msCsv('brPin'), rfm: msCsv('brRfm'), commodity: msCsv('brCommodity'), menu: msCsv('brMenu'),
      }, { signal });
      const o = d.options;
      msRender('brBrands', 'brands', o.brands);
      msRender('brPin', 'hubs', o.pin_codes);
      msRender('brRfm', 'tiers', o.rfm_segments);
      msRender('brCommodity', 'commodities', o.commodities);
      msRender('brMenu', 'menus', o.menus);
      document.getElementById('brMenuNote').textContent = d.menu_note || '';
      document.getElementById('kBrItems').textContent = fmt(d.total_items);
      document.getElementById('kBrCount').textContent = fmt(d.brand_count);
      document.getElementById('kBrLeader').innerHTML = d.ranking.length ? esc(d.ranking[0].brand) + ' <span class="muted">' + esc(d.ranking[0].share) + '%</span>' : '<span class="muted">No data</span>';
      const rank = d.ranking.slice(0, 15).reverse();
      chart('chShare', rank.length ? {
        tooltip: { trigger: 'axis', formatter: (p) => esc(p[0].name) + ': ' + p[0].value + '% share' }, grid: { left: 110, right: 24, top: 8, bottom: 24 },
        xAxis: { type: 'value', axisLabel: { formatter: '{value}%' } }, yAxis: { type: 'category', data: rank.map(r => r.brand) },
        series: [{ type: 'bar', data: rank.map(r => r.share) }],
      } : null);
      chart('chTreemap', d.treemap.length ? {
        tooltip: {}, series: [{ type: 'treemap', roam: false, breadcrumb: { show: false }, data: d.treemap,
          levels: [{ itemStyle: { borderColor: '#fff', borderWidth: 3, gapWidth: 3 } }, { itemStyle: { borderColor: '#fff', borderWidth: 1, gapWidth: 1 }, colorSaturation: [0.35, 0.6] }],
          label: { show: true, formatter: '{b}' }, upperLabel: { show: true, height: 22, color: '#fff' } }],
      } : null);
      const ov = d.overlap;
      const heat = [];
      ov.matrix.forEach((row, i) => row.forEach((v, j) => heat.push([j, i, v])));
      const ovMax = Math.max(1, ...heat.map(h => h[2]));
      chart('chOverlap', ov.brands.length ? {
        tooltip: { formatter: (p) => esc(ov.brands[p.value[1]]) + ' × ' + esc(ov.brands[p.value[0]]) + ': ' + p.value[2] + ' customers' },
        grid: { left: 110, right: 24, top: 8, bottom: 90 },
        xAxis: { type: 'category', data: ov.brands, axisLabel: { rotate: 40, interval: 0 } }, yAxis: { type: 'category', data: ov.brands },
        visualMap: { min: 0, max: ovMax, orient: 'horizontal', left: 'center', bottom: 0, inRange: { color: ['#faf6ee', '#c59fb0', '#6b3a55'] } },
        series: [{ type: 'heatmap', data: heat, label: { show: ov.brands.length <= 8 } }],
      } : null);
      chart('chSunburst', d.sunburst.length ? {
        tooltip: {}, series: [{ type: 'sunburst', data: d.sunburst, radius: ['12%', '92%'], label: { rotate: 'radial', fontSize: 10, minAngle: 9 } }],
      } : null);
      const sm = d.size_matrix;
      const smRows = Object.keys(sm.series || {});
      const smHeat = [];
      smRows.forEach((c, i) => sm.series[c].forEach((v, j) => smHeat.push([j, i, v])));
      chart('chSizeMatrix', sm.sizes.length && smRows.length ? {
        tooltip: { formatter: (p) => esc(smRows[p.value[1]]) + ' · ' + esc(sm.sizes[p.value[0]]) + ': ' + p.value[2] },
        grid: { left: 136, right: 24, top: 8, bottom: 64 },
        xAxis: { type: 'category', data: sm.sizes }, yAxis: { type: 'category', data: smRows, axisLabel: { width: 126, overflow: 'truncate' } },
        visualMap: { min: 0, max: Math.max(1, ...smHeat.map(h => h[2])), orient: 'horizontal', left: 'center', bottom: 0, inRange: { color: ['#faf6ee', '#c59fb0', '#6b3a55'] } },
        series: [{ type: 'heatmap', data: smHeat, label: { show: true } }],
      } : null);
      const rg = d.regional;
      const rgBrands = Object.keys(rg.series || {});
      chart('chRegional', rg.pins.length && rgBrands.length ? {
        tooltip: { trigger: 'axis' }, legend: { bottom: 0, type: 'scroll' }, grid: { left: 48, right: 16, top: 16, bottom: 64 },
        xAxis: { type: 'category', data: rg.pins, axisLabel: { rotate: 30, interval: 0 } }, yAxis: { type: 'value' },
        series: rgBrands.map(b => ({ name: b, type: 'bar', stack: 'r', data: rg.series[b] })),
      } : null);
      clientPage('brPager', d.brands, (chunk) => { document.getElementById('brCards').innerHTML = chunk.length ? chunk.map(b => `<div class="item-card">
          <div class="flex justify-between items-start mb-2"><div class="font-semibold">${esc(b.brand)}</div><span class="badge" style="background:#f6eef0;color:#6b3a55">${esc(b.share)}% share</span></div>
          <dl class="kv mb-2">
            <dt>Wardrobe Items</dt><dd>${fmt(b.items_in_wardrobes)}</dd>
            <dt>Unique Customers</dt><dd>${fmt(b.unique_customers)}</dd>
            <dt>Catalogue Size</dt><dd>${fmt(b.catalog_size)} commodity types</dd>
            <dt>Top Commodities</dt><dd>${b.top_commodities.length ? esc(b.top_commodities.join(', ')) : '<span class="muted">No data</span>'}</dd>
            <dt>Top Colours</dt><dd>${b.top_colors.length ? esc(b.top_colors.join(', ')) : '<span class="muted">No data</span>'}</dd>
          </dl>
          ${b.catalog.length ? '<details><summary class="muted" style="cursor:pointer">Catalogue Breakdown</summary><table class="mt-1"><tbody>' + b.catalog.slice(0, PAGE_SIZE).map(c => `<tr><td>${esc(c.commodity)}</td><td class="num">${fmt(c.count)}</td></tr>`).join('') + '</tbody></table>' + (b.catalog.length > PAGE_SIZE ? '<div class="muted">+' + (b.catalog.length - PAGE_SIZE) + ' more</div>' : '') + '</details>' : ''}
        </div>`).join('') : NO_DATA; });
    }
    loaders.brands = () => run('brands', loadBrands);
    document.getElementById('brFilters').addEventListener('submit', (e) => { e.preventDefault(); run('brands', loadBrands); });

    // ---------------- Tab 4: campaigns ----------------
    const fixed1 = (v, unit) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(1) + unit);
    function campaignTableRow(c) {
      const pins = c.pin_codes || [];
      const aud = [
        pins.length ? (pins.length <= 2 ? pins.join(', ') : pins.length + ' PINs') : 'No PIN',
        c.age_group || 'All ages', c.gender || 'All genders', c.rfm_segment || 'All RFM',
      ].join(' × ');
      const i = c.impact || {};
      return `<tr>
        <td class="mono">${esc((c.created_at || '').replace('T', ' ').slice(0, 16))}</td>
        <td>${esc(c.brand_name)}</td>
        <td style="white-space:normal;max-width:180px">${esc(c.campaign_name || '—')}</td>
        <td>${esc(c.status)}</td>
        <td>${esc(c.run_mode === '1p' ? 'SuffAI (1P)' : c.run_mode === '3p' ? 'External (3P)' : '—')}</td>
        <td>${esc((c.channels || []).map(ch => ({ in_app: 'In-app', whatsapp: 'WhatsApp', sms: 'SMS' }[ch] || ch)).join(', ') || '—')}</td>
        <td>${esc(c.objective || '—')}</td>
        <td class="mono">${esc(money(c.budget_inr))}</td>
        <td class="mono">${esc((c.launched_at || '').replace('T', ' ').slice(0, 16) || '—')}</td>
        <td style="white-space:normal;max-width:220px">${esc(aud)}</td>
        <td>${esc(c.sku_count ?? '—')}</td>
        <td>${esc(c.eligible_users ?? 0)}</td>
        <td>${esc(c.recommendations_computed ?? 0)}</td>
        <td>${esc(c.style_feed_serves ?? 0)}</td>
        <td title="Simulated">${fmt(i.reach)}</td>
        <td title="Simulated">${fmt(i.impressions)}</td>
        <td title="Simulated">${fixed1(i.ctr, '%')}</td>
        <td title="Simulated">${fmt(i.conversions)}</td>
        <td title="Simulated">${esc(money(i.revenue))}</td>
        <td title="Simulated">${fixed1(i.lift, '%')}</td>
        <td title="Simulated">${fixed1(i.roas, 'x')}</td>
        <td class="mono">${c.status === 'launched' ? `<a href="./index.html?tab=campaigns&amp;campaign_id=${encodeURIComponent(c.campaign_id)}" target="_top">${esc(c.campaign_id)}</a>` : esc(c.campaign_id || '')}</td>
      </tr>`;
    }
    async function loadCampaigns(signal) {
      const d = await api('/v1/admin/intel/campaigns', { brand: msCsv('cmpBrand'), status: msCsv('cmpStatus'), pin: msCsv('cmpPin'), rfm: msCsv('cmpRfm') }, { signal });
      const o = d.options;
      msRender('cmpBrand', 'brands', o.brands);
      msRender('cmpStatus', 'statuses', o.statuses);
      msRender('cmpPin', 'PINs', o.pin_codes);
      msRender('cmpRfm', 'segments', o.rfm_segments);
      const s = d.summary;
      document.getElementById('kCmpTotal').textContent = fmt(d.total);
      document.getElementById('kCmpActive').textContent = fmt(s.active);
      document.getElementById('kCmpConv').textContent = s.avg_conversion_rate == null ? '—' : Number(s.avg_conversion_rate).toFixed(2) + '%';
      document.getElementById('kCmpRed').textContent = fmt(s.total_redemptions);
      document.getElementById('cmpNote').textContent = d.note || '';
      const brands = Object.keys(s.by_brand || {});
      const red = brands.map(b => [b, s.by_brand[b].redemptions]).sort((a, b) => b[1] - a[1]);
      chart('chRedemptions', red.length ? {
        tooltip: { trigger: 'axis' }, grid: { left: 48, right: 16, top: 16, bottom: 56 },
        xAxis: { type: 'category', data: red.map(r => r[0]), axisLabel: { rotate: 20, interval: 0 } }, yAxis: { type: 'value' },
        series: [{ type: 'bar', name: 'Redemptions (Simulated)', data: red.map(r => r[1]) }],
      } : null);
      chart('chStatus', brands.length ? {
        tooltip: { trigger: 'axis' }, legend: { bottom: 0 }, grid: { left: 48, right: 16, top: 16, bottom: 64 },
        xAxis: { type: 'category', data: brands, axisLabel: { rotate: 20, interval: 0 } }, yAxis: { type: 'value', minInterval: 1 },
        series: o.statuses.map(st => ({ name: st, type: 'bar', stack: 's', itemStyle: { color: (STATUS_COLORS[st] || [])[1] }, data: brands.map(b => s.by_brand[b].status[st] || 0) })),
      } : null);
      clientPage('cmpPager', d.items, (chunk) => {
      document.getElementById('cmpCards').innerHTML = chunk.length ? chunk.map(c => `<div class="item-card">
          <div class="flex justify-between items-start gap-2 mb-2"><div><div class="font-semibold">${esc(c.title)}</div><div class="muted">${esc(c.brand)}</div></div>${statusBadge(c.status)}</div>
          <dl class="kv">
            <dt>Campaign</dt><dd class="mono" title="${esc(c.campaign_id)}">${esc((c.campaign_id || '').slice(0, 8))}</dd>
            <dt>Target PINs</dt><dd>${c.target_pins.length ? esc(c.target_pins.length <= 3 ? c.target_pins.join(', ') : c.target_pins.slice(0, 3).join(', ') + ' +' + (c.target_pins.length - 3)) : '<span class="muted">No data</span>'}</dd>
            <dt>Target RFM</dt><dd>${esc(c.target_rfm)}</dd>
            <dt>Commodities</dt><dd>${c.featured_commodities.length ? esc(c.featured_commodities.join(', ')) : '<span class="muted">No data</span>'}</dd>
            <dt>Conversion</dt><dd>${c.conversion_rate == null ? '<span class="muted">No data</span>' : Number(c.conversion_rate).toFixed(2) + '% <span class="sim">Simulated</span>'}</dd>
            <dt>Redemptions</dt><dd>${c.redemptions == null ? '<span class="muted">No data</span>' : fmt(c.redemptions) + ' <span class="sim">Simulated</span>'}</dd>
          </dl></div>`).join('') : NO_DATA;
      document.getElementById('campaignBody').innerHTML = chunk.length ? chunk.map(c => campaignTableRow(c.raw)).join('') : '<tr><td colspan="22" class="muted">No campaigns for these filters</td></tr>';
      });
    }
    loaders.campaigns = () => run('campaigns', loadCampaigns);
    document.getElementById('cmpFilters').addEventListener('submit', (e) => { e.preventDefault(); run('campaigns', loadCampaigns); });
    document.getElementById('btnAllCols').addEventListener('click', (e) => {
      const wrap = document.getElementById('cmpTableWrap');
      wrap.hidden = !wrap.hidden;
      e.target.setAttribute('aria-expanded', String(!wrap.hidden));
      e.target.textContent = wrap.hidden ? 'All Columns' : 'Hide Table';
    });

    // Filters render "All" until their options arrive (and stay usable if the load fails).
    document.querySelectorAll('details.ms:empty').forEach(d => { d.innerHTML = '<summary>All</summary><div class="ms-pop"><div class="muted p-2">No options yet</div></div>'; });

    // Reset clears a tab's filters and reloads it.
    document.querySelectorAll('form.filters [data-reset]').forEach(b => b.addEventListener('click', () => {
      const form = b.closest('form');
      form.querySelectorAll('input[type=checkbox]').forEach(i => { i.checked = false; i.indeterminate = false; });
      form.querySelectorAll('input[type=text]').forEach(i => { i.value = ''; });
      form.querySelectorAll('details.ms').forEach(d => { d.removeAttribute('open'); if (d.dataset.label) msSummary(d); });
      form.requestSubmit();
    }));

    showTab((location.hash || '#customers').slice(1));
  

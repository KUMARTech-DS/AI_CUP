    const $ = (id) => document.getElementById(id);
    const endpoint = (path) => SuffaiSession.apiBase() + path;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    const state = { loading: false, result: null };
    const session = SuffaiSession.getSession() || {};
    const EMPTY_PICKS = 'No picks yet. They appear after a brand ranks products for your area.';

    function setError(msg) {
      const el = $('errorBox');
      if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
      el.innerHTML = '<i class="fa-solid fa-circle-exclamation err-ic" aria-hidden="true"></i><span class="err-msg"></span>'
        + '<button type="button" class="retry"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Retry</button>';
      el.querySelector('.err-msg').textContent = msg;
      el.querySelector('.retry').addEventListener('click', (e) => { e.currentTarget.disabled = true; loadFeed(); });
      el.classList.remove('hidden');
    }

    function showToast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => t.classList.remove('show'), 2800);
    }

    function setLoading(on) {
      state.loading = on;
      const ov = $('loadingOverlay');
      ov.classList.toggle('hidden', !on);
      ov.classList.toggle('flex', on);
    }

    // Only http(s) links may open; images may also be same-origin paths or inline data images.
    const httpUrl = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');
    const imgUrl = (u) => { const v = String(u || '').trim(); return /^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(v) ? v : ''; };

    function imgOrPh(url, label) {
      url = imgUrl(url);
      if (url) return `<img class="look-img" src="${escapeHtml(url)}" alt="${escapeHtml(label || '')}" loading="lazy" />`;
      return `<div class="img-ph">${escapeHtml(label || 'No image')}</div>`;
    }


    function buyButton(buy, source) {
      if (!buy || !buy.sku_uuid) return '';
      const label = escapeHtml(buy.label || 'item');
      const brand = escapeHtml(buy.brand_name || '');
      const url = escapeHtml(httpUrl(buy.buy_url));
      return `<button type="button" class="btn-buy" data-buy="1"
        data-sku="${escapeHtml(buy.sku_uuid)}"
        data-label="${label}"
        data-brand="${brand}"
        data-url="${url}"
        data-source="${escapeHtml(source || '')}">
        <i class="fa-solid fa-bag-shopping" aria-hidden="true"></i> Buy This Item
      </button>`;
    }

    // In-app hero ad from the best-fit launched campaign (same banner as the Campaigns in-app preview)
    function renderAd(ad) {
      const box = $('appAd');
      if (!ad || !ad.headline) {
        box.innerHTML = '<div class="ad-banner empty"><div><i class="fa-solid fa-tags" aria-hidden="true"></i><p>Offers from your brands will show here.</p></div></div>';
        return;
      }
      const brand = escapeHtml(ad.brand_name || '');
      const cta = escapeHtml(ad.cta || 'Shop Now');
      const landing = httpUrl(ad.landing_url), adImg = imgUrl(ad.image_url);
      const ctaEl = landing
        ? `<a class="ad-cta" href="${escapeHtml(landing)}" target="_blank" rel="noopener noreferrer">${cta}</a>`
        : `<span class="ad-cta">${cta}</span>`;
      const img = adImg
        ? `<img class="ad-img" src="${escapeHtml(adImg)}" alt="${escapeHtml(ad.label || ad.brand_name || '')}" loading="lazy" />`
        : '<div class="ad-img"><i class="fa-solid fa-shirt" aria-hidden="true"></i></div>';
      box.innerHTML = `<div class="ad-banner"><span class="ad-tag">Ad</span><div>
          <span class="ad-brand">${brand}</span><h4>${escapeHtml(ad.headline)}</h4><p>${brand ? `Styles picked for you by ${brand}.` : 'Styles picked for you.'}</p>
          ${ad.offer_code ? `<span class="code">${escapeHtml(ad.offer_code)}</span><br>` : ''}${ctaEl}</div>${img}</div>`;
    }

    function renderWardrobe(items) {
      const rail = $('wardrobeRail');
      if (!items || !items.length) { rail.innerHTML = '<p class="muted">No wardrobe items yet.</p>'; return; }
      rail.innerHTML = items.map((w, i) => `
        <article class="cl" style="animation-delay:${i * 40}ms">
          ${imgOrPh(w.image_url, w.label)}
          <b>${escapeHtml(w.label || 'Piece')}</b>
          <small>${escapeHtml(w.brand_name || '')}</small>
          <em>${escapeHtml(w.category_bucket || '')}</em>
        </article>`).join('');
    }

    function pairCard(look, i, leftLabel, left, sign, rightLabel, source) {
      const buy = look.buy || {};
      return `
        <article class="pc ${look.rank === 1 ? 'top' : ''}" style="animation-delay:${i * 60}ms">
          <div class="pc-pair">
            <div><span class="lbl">${leftLabel}</span>${left}</div>
            <span class="pc-plus">${sign}</span>
            <div><span class="lbl">${rightLabel}</span>${imgOrPh(buy.image_url, buy.label)}</div>
            <span class="pc-rank">#${escapeHtml(look.rank)} · ${escapeHtml(look.score ?? '—')}</span>
          </div>
          <div class="pc-bd">
            <b>${escapeHtml(look.title || '')}</b>
            <p>${escapeHtml(look.why_it_works || look.description || '')}</p>
            <span class="br">${escapeHtml(buy.brand_name || '')}${buy.category_bucket ? ' · ' + escapeHtml(buy.category_bucket) : ''}</span>
            ${buyButton(buy, source)}
          </div>
        </article>`;
    }

    function renderCompleteLooks(looks) {
      const rail = $('completeRail');
      if (!looks || !looks.length) { rail.innerHTML = `<p class="muted">${EMPTY_PICKS}</p>`; return; }
      rail.innerHTML = looks.map((look, i) => {
        const own = (look.own || [])[0] || {}, own2 = (look.own || [])[1];
        const left = own2 ? `<div class="grid2">${imgOrPh(own.image_url, own.label)}${imgOrPh(own2.image_url, own2.label)}</div>` : imgOrPh(own.image_url, own.label);
        return pairCard({ ...look, title: look.title || 'Complete Your Outfit' }, i, 'You Have', left, '+', 'Add This', 'complete_outfit');
      }).join('');
    }

    function renderRecommended(picks) {
      const rail = $('recommendedRail');
      if (!picks || !picks.length) { rail.innerHTML = `<p class="muted">${EMPTY_PICKS}</p>`; return; }
      rail.innerHTML = picks.map((pick, i) => {
        const liked = pick.liked || {};
        return pairCard({ ...pick, title: pick.title || 'You May Like' }, i, 'You Have', imgOrPh(liked.image_url, liked.label), '→', 'You May Like', 'recommended');
      }).join('');
    }

    document.body.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-buy="1"]');
      if (!btn) return;
      const sku = btn.dataset.sku || '';
      const label = btn.dataset.label || 'item';
      const brand = btn.dataset.brand || '';
      const url = httpUrl(btn.dataset.url);
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
        showToast(`Opening buy page for ${label}`);
      } else {
        showToast(`Saved ${label}${brand ? ' · ' + brand : ''} to your picks`);
      }
      btn.classList.add('bought');
      btn.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i> Added';
      console.info('[style_assistant] buy', { sku, label, brand, url, source: btn.dataset.source });
    });

    function fillBrandFilter(brands, selected) {
      const sel = $('brandSelect');
      sel.innerHTML = '<option value="">All Brands</option>'
        + brands.map((b) => `<option value="${escapeHtml(b)}" ${b === selected ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('');
      sel.disabled = !brands.length;
    }

    let feedSeq = 0; // only the newest request may paint (brand switches can overlap)
    async function loadFeed() {
      const seq = ++feedSeq;
      const brand = $('brandSelect').value;
      const qs = new URLSearchParams();
      if (brand) qs.set('brand', brand);
      setError('');
      setLoading(true);
      try {
        const res = await fetch(endpoint('/v1/style-assistant/feed' + (qs.toString() ? '?' + qs : '')), {
          headers: { Accept: 'application/json', ...SuffaiSession.authHeaders() },
          signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined, // never leave the overlay spinning forever
        });
        const data = await res.json().catch(() => ({}));
        if (seq !== feedSeq) return;
        if (res.status === 401) {
          // stale/expired token: drop it and send the whole shell (we live in its iframe) back to sign-in
          SuffaiSession.clearSession();
          try { window.top.location.replace('./login.html'); } catch (_) { location.replace('./login.html'); }
          return;
        }
        if (!res.ok) throw new Error(SuffaiSession.formatApiDetail(data.detail || data.message, 'Could not load your picks.'));
        state.result = data;
        const complete = data.complete_outfit || [];
        const recommended = data.recommended || [];
        const wardrobe = data.wardrobe || [];
        fillBrandFilter((data.brands || []).filter(Boolean), data.brand || '');
        $('completeMeta').textContent = complete.length ? `${plural(complete.length, 'look')}${data.brand ? ' · ' + data.brand : ''}` : '';
        $('recommendedMeta').textContent = recommended.length ? plural(recommended.length, 'pick') : '';
        $('wardrobeMeta').textContent = wardrobe.length ? plural(wardrobe.length, 'piece') : '';
        renderCompleteLooks(complete);
        renderRecommended(recommended);
        renderWardrobe(wardrobe);
        renderAd(data.ad);
        $('runHint').textContent = complete.length || recommended.length
          ? `${plural(complete.length + recommended.length, 'pick')}${data.brand ? ' from ' + data.brand : ''}.`
          : EMPTY_PICKS;
        $('apiStatus').textContent = (data.brands || []).length ? plural(data.brands.length, 'brand') : 'No picks yet';
        paintAppUser();
        armAutoTap();
      } catch (e) {
        if (seq !== feedSeq) return;
        console.error('[style_assistant] feed', e);
        setError(e && e.name === 'TimeoutError'
          ? 'The server is taking too long to respond. Try again in a moment.'
          : (e.message || String(e)));
        if (!state.result) renderAd(null); // keep the ad that matches the picks still on screen
        $('runHint').textContent = 'Could not load picks.';
        $('apiStatus').textContent = 'Unavailable';
        // keep the filter in step with what is still on screen
        if (state.result) $('brandSelect').value = state.result.brand || '';
      } finally {
        if (seq === feedSeq) setLoading(false);
      }
    }

    /* ---------- Phones: SuffAI app → Style Yourself ---------- */
    const AUTO_TAP_SEC = 10;
    let autoTimer = null, autoLeft = 0;
    function phoneTime() {
      const t = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?[ap]m/i, '');
      document.querySelectorAll('.ph-time').forEach(el => { el.textContent = t; });
    }
    function customerLabel() {
      return session.display_name || session.username || 'You';
    }
    function paintAppUser() {
      const name = customerLabel();
      const ini = name.split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'SU';
      $('appName').textContent = name;
      $('appAv').textContent = ini;
      $('syWho').textContent = 'For ' + name;
    }
    const styleReady = () => !!state.result;
    function stopAutoTap() { clearInterval(autoTimer); autoTimer = null; $('autoNote').hidden = true; }
    function armAutoTap() {
      stopAutoTap();
      if ($('styleCta').getAttribute('aria-pressed') === 'true' || !styleReady()) return;
      autoLeft = AUTO_TAP_SEC;
      const note = () => { $('autoNote').hidden = false; $('autoNote').innerHTML = `<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Opening your looks in ${autoLeft}s…`; };
      note();
      autoTimer = setInterval(() => { autoLeft -= 1; if (autoLeft <= 0) { stopAutoTap(); openStyle(true); } else note(); }, 1000);
    }
    function ripple(btn, x, y) {
      const r = btn.getBoundingClientRect(), dot = document.createElement('span');
      dot.className = 'ripple';
      dot.style.left = (x == null ? r.width - 34 : x - r.left) + 'px';
      dot.style.top = (y == null ? r.height / 2 : y - r.top) + 'px';
      btn.appendChild(dot);
      setTimeout(() => dot.remove(), 650);
    }
    async function openStyle(auto, ev) {
      const btn = $('styleCta');
      if (btn.classList.contains('busy')) return;
      stopAutoTap();
      ripple(btn, ev && ev.clientX, ev && ev.clientY);
      if (!state.result) {
        if (state.loading) {
          showToast('Still loading your picks — try again in a moment.');
          return;
        }
        btn.classList.add('busy');
        $('phone2Empty').hidden = true;
        $('phone2Wrap').hidden = false;
        $('syLoad').hidden = false;
        await loadFeed();
        btn.classList.remove('busy');
        $('syLoad').hidden = true;
        if (!state.result) { $('phone2Wrap').hidden = true; $('phone2Empty').hidden = false; return; }
      }
      btn.setAttribute('aria-pressed', 'true');
      paintAppUser();
      $('phone2Empty').hidden = true;
      const wrap = $('phone2Wrap');
      wrap.hidden = false;
      wrap.classList.remove('reveal'); void wrap.offsetWidth; wrap.classList.add('reveal');
      wrap.querySelector('.iph-scroll').scrollTop = 0; // always open at the top of Style Yourself
      const stage = document.querySelector('.phones').parentElement;
      if (stage.scrollTop) stage.scrollTo({ top: 0, behavior: 'smooth' });
      if (auto) showToast('Opened Style Yourself for you');
    }
    function closeStyle(ev) {
      $('styleCta').setAttribute('aria-pressed', 'false');
      if (ev && ev.currentTarget === $('styleBack')) $('styleCta').focus(); // focus was on a now-hidden button
      $('phone2Wrap').hidden = true;
      $('phone2Empty').hidden = false;
      armAutoTap();
    }
    $('styleCta').addEventListener('click', (e) => {
      if ($('styleCta').getAttribute('aria-pressed') === 'true') closeStyle(e); else openStyle(false, e);
    });
    $('styleBack').addEventListener('click', closeStyle);
    phoneTime(); setInterval(phoneTime, 30000);
    paintAppUser();

    $('brandSelect').addEventListener('change', async () => {
      // MAIN: re-query the feed for the chosen brand; keep the phone open if it already is
      const open = $('styleCta').getAttribute('aria-pressed') === 'true';
      if (open) $('syLoad').hidden = false;
      await loadFeed();
      if (!state.loading) $('syLoad').hidden = true; // a newer brand request may still be running
    });
    if (window.STYLE_OK) loadFeed();
  

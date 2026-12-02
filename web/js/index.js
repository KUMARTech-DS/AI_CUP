    const tabs = {
      geo: document.getElementById('frame-geo'),
      ads: document.getElementById('frame-ads'),
      campaigns: document.getElementById('frame-campaigns'),
      style: document.getElementById('frame-style'),
      admin: document.getElementById('frame-admin')
    };

    const chatFab = document.getElementById('chatFab');
    let allowed = [];
    let session = null;

    window.__CC_CONTEXT__ = {
      active_tab: null,
      geo: null,
      ads: null,
      campaigns: null
    };

    const SHELL_LOADED = Date.now();
    // A frame is "ready" once its real page (not the initial about:blank) has loaded.
    Object.values(tabs).forEach((frame) => frame.addEventListener('load', () => {
      if (!frame.src || frame.src.endsWith('about:blank')) return;
      frame.dataset.ready = '1';
      if (tabs[window.__CC_CONTEXT__.active_tab] === frame) document.getElementById('bootMsg').hidden = true;
    }));
    function ensureFrameSrc(frame) {
      const src = frame.getAttribute('data-src');
      if (src && (!frame.src || frame.src.endsWith('about:blank'))) {
        frame.src = src + (src.includes('?') ? '&' : '?') + 'v=' + SHELL_LOADED; // never show a stale cached tab
      }
    }

    function setChatVisible(show) {
      chatFab.style.display = show ? '' : 'none';
      if (!show) {
        document.body.classList.remove('chat-open');
        chatFab.classList.remove('open');
        chatFab.setAttribute('aria-expanded', 'false');
        chatFab.setAttribute('aria-label', 'Open AURA agent');
      }
    }

    const TAB_NAMES = { geo: 'Geo', ads: 'Ads Lab', campaigns: 'Campaigns', style: 'Style Assistant', admin: 'Admin' };
    function updateHint() {
      const c = window.__CC_CONTEXT__;
      const ready = c[c.active_tab] || null;
      document.getElementById('chatCtxHint').textContent =
        (ready ? 'Using your ' : 'Reading your ') + (TAB_NAMES[c.active_tab] || '') + ' context' + (ready ? '' : '…');
    }

    function requestContext(frame) {
      try {
        if (!frame || !frame.contentWindow) return;
        if (frame.src && !frame.src.endsWith('about:blank')) {
          frame.contentWindow.postMessage({ type: 'cc-context-request' }, '*');
        }
      } catch (e) {
        console.error('[chat] postMessage failed', e);
      }
    }

    function refreshAllContext() {
      requestContext(tabs.geo);
      requestContext(tabs.ads);
      requestContext(tabs.campaigns);
      updateHint();
    }

    function sendAgentCommand(tab, command) {
      const frame = tabs[tab];
      if (!frame) return;
      ensureFrameSrc(frame);
      const fire = () => {
        try {
          frame.contentWindow.postMessage({
            type: 'cc-agent-command',
            command: command,
          }, '*');
        } catch (e) {
          console.error('[aura] command failed', tab, command, e);
        }
      };
      // A just-activated frame is still on about:blank: wait for its page, then give its scripts a beat
      if (frame.dataset.ready === '1') setTimeout(fire, 50);
      else frame.addEventListener('load', () => setTimeout(fire, 300), { once: true });
    }

    const AURA_JOBS_KEY = 'suffai_aura_jobs';
    function auraJobs() {
      try { const v = JSON.parse(sessionStorage.getItem(AURA_JOBS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    }
    function rememberAuraJob(jobId, on) {
      const ids = auraJobs().filter(id => id !== jobId);
      if (on) ids.push(jobId);
      try { sessionStorage.setItem(AURA_JOBS_KEY, JSON.stringify(ids.slice(-10))); } catch (_) { /* ignore */ }
    }
    // Only jobs AURA started get a follow-up in chat; Ads Lab Run-button jobs keep the popup.
    function auraJobFinished(jobId, event) {
      if (!jobId || auraJobs().indexOf(jobId) < 0) return;
      rememberAuraJob(jobId, false);
      sendAuraRequest({ event, job_id: jobId }, null);
    }

    function applyUiCommands(commands) {
      const list = Array.isArray(commands) ? commands : [];
      list.forEach((cmd) => {
        if (!cmd || typeof cmd !== 'object') return;
        const t = String(cmd.type || '');
        if (t === 'switch_tab') {
          activateTab(cmd.tab);
          return;
        }
        if (t === 'prefill_campaign') {
          if (cmd.context) {
            openCampaignWizard(cmd.context);
          } else {
            if (window.__CC_CONTEXT__.active_tab !== 'geo') activateTab('geo');
            sendAgentCommand('geo', { type: 'create_campaign_from_geo' });
          }
          return;
        }
        if (t === 'open_monitor') {
          openCampaignMonitor(cmd.campaign_id);
          return;
        }
        if (t === 'load_campaign') {
          openCampaignsTab(cmd.campaign_id, null, false, cmd.focus || null);
          return;
        }
        if (t === 'refresh_campaigns') {
          if (allowed.indexOf('campaigns') >= 0) sendAgentCommand('campaigns', { type: 'refresh_campaigns' });
          return;
        }
        if (t === 'track_job' || t === 'export_campaign') {
          if (allowed.indexOf('ads') < 0) return;
          if (t === 'track_job' && cmd.job_id) rememberAuraJob(String(cmd.job_id), true);
          if (window.__CC_CONTEXT__.active_tab !== 'ads') activateTab('ads');
          sendAgentCommand('ads', cmd);
          return;
        }
        if (t === 'request_upload') {
          appendBubble('assistant', 'Attach SKU images with the paperclip button below (JPG or PNG, at least 3).');
          return;
        }
        const tab = cmd.tab || (t === 'focus_pin' || t === 'run_brief' ? 'geo'
          : (t === 'run_campaign' || t === 'export_csv' || t === 'open_file_picker' ? 'ads'
            : (window.__CC_CONTEXT__.active_tab || 'geo')));
        if (t === 'set_filters' || t === 'reset_filters') {
          const target = cmd.tab || tab;
          if (target === 'geo' || target === 'ads') {
            if (window.__CC_CONTEXT__.active_tab !== target) activateTab(target);
            sendAgentCommand(target, cmd);
          }
          return;
        }
        if (t === 'focus_pin' || t === 'run_brief') {
          if (window.__CC_CONTEXT__.active_tab !== 'geo') activateTab('geo');
          sendAgentCommand('geo', cmd);
          return;
        }
        if (t === 'run_campaign' || t === 'export_csv' || t === 'open_file_picker') {
          if (window.__CC_CONTEXT__.active_tab !== 'ads') activateTab('ads');
          sendAgentCommand('ads', cmd);
          return;
        }
        // Fallback: send to active geo/ads tab
        if (tab === 'geo' || tab === 'ads') sendAgentCommand(tab, cmd);
      });
      setTimeout(refreshAllContext, 600);
    }

    function buildFilterContext() {
      const c = window.__CC_CONTEXT__ || {};
      const geoF = (c.geo && c.geo.filters) || {};
      const adsF = (c.ads && c.ads.filters) || {};
      const adsPins = adsF.pin_codes || adsF.pins || null;
      const geoPins = Array.isArray(geoF.pin) ? geoF.pin : (geoF.pin ? [geoF.pin] : null);
      return {
        active_tab: c.active_tab || null,
        pin_code: (geoPins && geoPins[0]) || (adsPins && adsPins[0]) || null,
        pin_codes: adsPins || geoPins,
        age_group: (Array.isArray(geoF.age) ? geoF.age[0] : geoF.age) || adsF.age_group || null,
        gender: (Array.isArray(geoF.gender) ? geoF.gender[0] : geoF.gender) || adsF.gender || null,
        rfm_segment: (Array.isArray(geoF.rfm) ? geoF.rfm[0] : geoF.rfm) || adsF.rfm_segment || null,
        brand: adsF.brand_name || (Array.isArray(geoF.brand) ? geoF.brand[0] : geoF.brand) || null,
        brand_name: adsF.brand_name || (session && session.brand_name) || null
      };
    }

    // Campaign / ranking job each tab has open. Sent as ui_focus, never inside `context` (which reaches the model).
    const uiRefs = {};
    function noteUiRef(tab, campaignId, jobId) {
      const ref = { campaign_id: campaignId ? String(campaignId) : null, job_id: jobId ? String(jobId) : null };
      const prev = uiRefs[tab];
      if (prev && prev.campaign_id === ref.campaign_id && prev.job_id === ref.job_id) return;
      uiRefs[tab] = { ...ref, at: Date.now() };
    }
    function buildUiFocus() {
      const has = (r) => !!(r && (r.campaign_id || r.job_id));
      const active = uiRefs[window.__CC_CONTEXT__.active_tab];
      const pick = has(active) ? active : Object.values(uiRefs).filter(has).sort((a, b) => b.at - a.at)[0];
      return pick ? { campaign_id: pick.campaign_id, job_id: pick.job_id } : null;
    }

    const AURA_GENERIC_ERROR = 'Something went wrong. Please try again.';

    function maskedErrorText(data) {
      const msg = data && data.error && typeof data.error.message === 'string' ? data.error.message : '';
      return msg || AURA_GENERIC_ERROR;
    }

    function appendConfirmBar(action) {
      if (!action || !action.token) return;
      const log = document.getElementById('chatLog');
      log.querySelectorAll('.chat-confirm-box').forEach((b) => b.remove()); // only the latest token is actionable
      const box = document.createElement('div');
      box.className = 'chat-confirm-box';
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = action.label || 'Confirm Action';
      const summary = document.createElement('div');
      summary.textContent = action.summary || '';
      const wrap = document.createElement('div');
      wrap.className = 'chat-confirm';
      const yes = document.createElement('button');
      yes.type = 'button';
      yes.textContent = 'Confirm';
      const no = document.createElement('button');
      no.type = 'button';
      no.className = 'secondary';
      no.textContent = 'Cancel';
      yes.addEventListener('click', () => {
        box.remove();
        sendAuraRequest({ message: '', confirm_token: action.token }, 'Confirmed: ' + (action.label || 'action'));
      });
      no.addEventListener('click', () => {
        box.remove();
        appendBubble('assistant', 'Cancelled. Nothing was changed.');
      });
      wrap.appendChild(yes);
      wrap.appendChild(no);
      box.appendChild(label);
      box.appendChild(summary);
      box.appendChild(wrap);
      log.appendChild(box);
      log.scrollTop = log.scrollHeight;
    }

    let activeFormCard = null;

    function appendFormCard(form) {
      if (!form || !form.form_id || !Array.isArray(form.fields)) return;
      if (activeFormCard) activeFormCard.remove();
      const log = document.getElementById('chatLog');
      const card = document.createElement('div');
      card.className = 'chat-form-card';
      activeFormCard = card;
      if (form.title) {
        const t = document.createElement('div');
        t.className = 'cf-title';
        t.textContent = form.title;
        card.appendChild(t);
      }
      const getters = {};
      const rows = {};
      const optLabel = {};
      const fieldErrs = {};
      const markRequired = form.fields.length > 1; // a lone question needs no asterisk
      const reqMark = () => {
        const s = document.createElement('span');
        s.className = 'cf-req';
        s.setAttribute('aria-hidden', 'true');
        s.textContent = '*';
        return s;
      };

      form.fields.forEach((f, i) => {
        const row = document.createElement('div');
        row.className = 'cf-field';
        const inputId = 'cf_' + form.form_id.slice(0, 8) + '_' + i;
        const fe = document.createElement('div');
        fe.className = 'cf-ferr';
        fe.id = inputId + '_err';
        const opts = Array.isArray(f.options) ? f.options : [];
        optLabel[f.id] = {};
        opts.forEach((o) => { optLabel[f.id][String(o.value)] = String(o.label); });
        if (f.type === 'multiselect') {
          const cap = document.createElement('span');
          cap.className = 'cf-label';
          cap.textContent = f.label;
          if (markRequired && f.required) cap.appendChild(reqMark());
          row.appendChild(cap);
          const det = document.createElement('details');
          det.className = 'cf-multi';
          const sum = document.createElement('summary');
          const list = document.createElement('div');
          list.className = 'cf-opts';
          const chosen = new Set((Array.isArray(f.default) ? f.default : []).map(String));
          const boxes = [];
          let allBox = null;
          if (opts.length > 1) {
            const allLab = document.createElement('label');
            allLab.className = 'cf-all';
            allBox = document.createElement('input');
            allBox.type = 'checkbox';
            allLab.appendChild(allBox);
            allLab.appendChild(document.createTextNode('Select All'));
            list.appendChild(allLab);
          }
          opts.forEach((o) => {
            const lab = document.createElement('label');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = String(o.value);
            cb.checked = chosen.has(cb.value);
            lab.appendChild(cb);
            lab.appendChild(document.createTextNode(String(o.label)));
            list.appendChild(lab);
            boxes.push(cb);
          });
          const refreshSummary = () => {
            const picked = boxes.filter((b) => b.checked).map((b) => optLabel[f.id][b.value]);
            if (allBox) {
              allBox.checked = picked.length === boxes.length;
              allBox.indeterminate = picked.length > 0 && picked.length < boxes.length;
            }
            sum.textContent = !picked.length ? 'Select…'
              : (boxes.length > 1 && picked.length === boxes.length) ? 'All selected (' + boxes.length + ')'
              : (picked.length <= 2 ? picked.join(', ') : picked.length + ' selected');
          };
          if (allBox) allBox.addEventListener('change', () => { boxes.forEach((b) => { b.checked = allBox.checked; }); });
          list.addEventListener('change', () => { refreshSummary(); updateVisibility(); });
          refreshSummary();
          det.appendChild(sum);
          det.appendChild(list);
          row.appendChild(det);
          getters[f.id] = () => boxes.filter((b) => b.checked).map((b) => b.value);
        } else {
          const lab = document.createElement('label');
          lab.htmlFor = inputId;
          lab.textContent = f.label;
          if (markRequired && f.required) lab.appendChild(reqMark());
          row.appendChild(lab);
          let el;
          if (f.type === 'select') {
            el = document.createElement('select');
            opts.forEach((o) => {
              const op = document.createElement('option');
              op.value = String(o.value);
              op.textContent = String(o.label);
              el.appendChild(op);
            });
            if (f.default != null) el.value = String(f.default);
            el.addEventListener('change', updateVisibility);
          } else {
            el = document.createElement('input');
            el.type = f.type === 'number' ? 'number' : 'text';
            if (f.type === 'number') {
              if (f.min != null) el.min = String(f.min);
              if (f.max != null) el.max = String(f.max);
              el.step = 'any';
            } else if (f.max_length) {
              el.maxLength = f.max_length;
            }
            if (f.default != null) el.value = String(f.default);
          }
          el.id = inputId;
          if (f.required) el.setAttribute('aria-required', 'true');
          el.setAttribute('aria-describedby', fe.id);
          row.appendChild(el);
          getters[f.id] = () => el.value;
        }
        row.appendChild(fe);
        fieldErrs[f.id] = fe;
        const clearRow = () => {
          if (!row.classList.contains('cf-invalid')) return;
          row.classList.remove('cf-invalid');
          fe.textContent = '';
          if (!card.querySelector('.cf-invalid')) err.hidden = true;
        };
        row.addEventListener('input', clearRow);
        row.addEventListener('change', clearRow);
        rows[f.id] = row;
        card.appendChild(row);
      });

      function isShown(f) {
        const c = f.show_if;
        if (!c || !getters[c.field]) return true;
        const v = getters[c.field]();
        if ('equals' in c) return v === c.equals;
        if ('includes' in c) return Array.isArray(v) && v.includes(c.includes);
        return true;
      }

      function updateVisibility() {
        form.fields.forEach((f) => { rows[f.id].hidden = !isShown(f); });
      }
      updateVisibility();

      if (form.note) {
        const n = document.createElement('div');
        n.className = 'cf-note';
        n.textContent = form.note;
        card.appendChild(n);
      }
      const err = document.createElement('div');
      err.className = 'cf-error';
      err.hidden = true;
      card.appendChild(err);

      const actions = document.createElement('div');
      actions.className = 'cf-actions';
      const submit = document.createElement('button');
      submit.type = 'button';
      submit.textContent = form.submit_label || 'Continue';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = 'Cancel';
      actions.appendChild(submit);
      actions.appendChild(cancel);
      card.appendChild(actions);

      submit.addEventListener('click', () => {
        const values = {};
        const echo = [];
        const missing = [];
        form.fields.forEach((f) => {
          rows[f.id].classList.remove('cf-invalid');
          fieldErrs[f.id].textContent = '';
          if (!isShown(f)) return;
          const v = getters[f.id]();
          const empty = Array.isArray(v) ? v.length === 0 : String(v).trim() === '';
          if (f.required && empty) {
            rows[f.id].classList.add('cf-invalid');
            fieldErrs[f.id].textContent = f.type === 'multiselect' ? 'Choose at least one option.' : f.label + ' is required.';
            missing.push(f.label);
          }
          if (f.type === 'number') {
            values[f.id] = String(v).trim() === '' ? null : Number(v);
          } else {
            values[f.id] = Array.isArray(v) ? v : String(v).trim();
          }
          if (empty) return;
          const shown = Array.isArray(v)
            ? (v.length <= 3 ? v.map((x) => optLabel[f.id][x] || x).join(', ') : v.length + ' selected')
            : (optLabel[f.id][v] || String(v).trim());
          echo.push(f.label + ': ' + (shown.length > 60 ? shown.slice(0, 57) + '…' : shown));
        });
        if (missing.length) {
          err.textContent = 'Please fill in the required fields: ' + missing.join(', ') + '.';
          err.hidden = false;
          card.querySelector('.cf-invalid input, .cf-invalid select, .cf-invalid summary')?.focus();
          return;
        }
        card.remove();
        if (activeFormCard === card) activeFormCard = null;
        sendAuraRequest({ message: '', form_response: { form_id: form.form_id, values } }, echo.join(' · ') || 'Submitted');
      });
      cancel.addEventListener('click', () => {
        card.remove();
        if (activeFormCard === card) activeFormCard = null;
        appendBubble('assistant', 'Cancelled. Nothing was changed.');
      });

      log.appendChild(card);
      log.scrollTop = log.scrollHeight;
    }

    let auraBusy = 0; // requests in flight (user + background job events)
    let chatEpoch = 0; // bumped by "New chat": replies still on their way belong to the old chat and are dropped
    async function sendAuraRequest(payload, userEcho) {
      const input = document.getElementById('chatInput');
      const sendBtn = document.getElementById('chatSend');
      const epoch = chatEpoch;
      refreshAllContext();
      if (userEcho) appendBubble('user', userEcho);
      auraBusy++;
      sendBtn.disabled = true;
      const pending = appendBubble('assistant pending', '');
      pending.innerHTML = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span><span class="sr-only">AURA is thinking…</span>';
      try {
        const res = await fetch('/v1/agent/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(window.SuffaiSession ? SuffaiSession.authHeaders() : {}),
          },
          body: JSON.stringify({
            context: window.__CC_CONTEXT__,
            filter_context: buildFilterContext(),
            ui_focus: buildUiFocus(),
            ...payload,
          }),
        });
        const data = await res.json().catch(() => ({}));
        pending.remove();
        if (epoch !== chatEpoch) return; // the chat was reset while this request was running
        if (!res.ok || data.ok === false) {
          if (data.request_id) console.info('[aura] failed request_id=', data.request_id);
          appendBubble('assistant', maskedErrorText(data), true);
          if (res.status === 401 && window.SuffaiSession) setTimeout(() => SuffaiSession.logout(), 1500);
          return;
        }
        applyUiCommands(data.ui_commands || []);
        appendBubble('assistant', data.answer || 'Done.');
        if (data.pending_action) appendConfirmBar(data.pending_action);
        else if (data.input_form) appendFormCard(data.input_form);
        if (data.attached_images === 0 && stagedFiles.length) {
          stagedFiles = [];
          renderStagedChips();
        }
      } catch (_) {
        pending.remove();
        if (epoch === chatEpoch) appendBubble('assistant', 'Connection problem. Please check your network and try again.', true);
      } finally {
        if (epoch === chatEpoch && --auraBusy === 0) sendBtn.disabled = false;
        // Background job follow-ups must not pull focus out of the page the user is working in
        if (userEcho && document.body.classList.contains('chat-open')) input.focus();
      }
    }

    let stagedFiles = [];

    function renderStagedChips() {
      const box = document.getElementById('chatChips');
      box.innerHTML = '';
      if (!stagedFiles.length) return;
      stagedFiles.forEach((name) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.title = name;
        chip.textContent = name;
        box.appendChild(chip);
      });
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'chip clear';
      clear.textContent = 'Clear';
      clear.addEventListener('click', clearStagedImages);
      box.appendChild(clear);
    }

    async function clearStagedImages() {
      try {
        await fetch('/v1/agent/uploads', {
          method: 'DELETE',
          headers: { Accept: 'application/json', ...(window.SuffaiSession ? SuffaiSession.authHeaders() : {}) },
        });
      } catch (_) { /* ignore */ }
      stagedFiles = [];
      renderStagedChips();
    }

    async function uploadChatImages(fileList) {
      // JPG and PNG only: iPhone HEIC photos (and WebP) are refused here, with a clear reason, before any upload.
      const all = Array.from(fileList || []);
      const isHeic = (f) => /\.(heic|heif)$/i.test(f.name || '') || /^image\/hei[cf]/i.test(f.type || '');
      const allowed = (f) => /^image\/(jpeg|png)$/i.test(f.type || '') || (!f.type && /\.(jpe?g|png)$/i.test(f.name || ''));
      const files = all.filter(allowed);
      const rejected = all.filter(f => !allowed(f));
      if (rejected.length) {
        const heic = rejected.filter(isHeic);
        const shown = (list) => list.slice(0, 3).map(f => f.name).join(', ') + (list.length > 3 ? ' and ' + (list.length - 3) + ' more' : '');
        appendBubble('assistant', heic.length
          ? 'iPhone HEIC photos are not supported (' + shown(heic) + '). Please export them as JPG or PNG and attach them again.'
          : 'Only JPG and PNG images can be attached (' + shown(rejected) + ' skipped).', true);
      }
      if (!files.length) return;
      const fd = new FormData();
      const sent = files.slice(0, 10);
      sent.forEach(f => fd.append('files', f, f.name));
      const attach = document.getElementById('chatAttach');
      attach.disabled = true;
      appendBubble('user', 'Attached ' + sent.length + ' image' + (sent.length === 1 ? '' : 's')
        + (files.length > sent.length ? ' (first 10 of ' + files.length + ')' : ''));
      let staged = false;
      try {
        const res = await fetch('/v1/agent/uploads', {
          method: 'POST',
          headers: { Accept: 'application/json', ...(window.SuffaiSession ? SuffaiSession.authHeaders() : {}) },
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          appendBubble('assistant', maskedErrorText(data), true);
          return;
        }
        stagedFiles = Array.isArray(data.files) ? data.files : [];
        renderStagedChips();
        staged = true;
      } catch (_) {
        appendBubble('assistant', 'Connection problem. Please check your network and try again.', true);
      } finally {
        attach.disabled = false;
      }
      if (staged) await sendAuraRequest({ event: 'uploads_ready' }, null);
    }

    document.getElementById('chatAttach').addEventListener('click', () => document.getElementById('chatFile').click());
    document.getElementById('chatFile').addEventListener('change', (e) => {
      uploadChatImages(e.target.files);
      e.target.value = '';
    });

    /* Clean URLs (/geo, /ads-lab, …) when the Command Center server serves the app; #tab when opened as index.html. */
    const TAB_PATHS = { geo: 'geo', ads: 'ads-lab', campaigns: 'campaigns', style: 'style-assistant', admin: 'admin' };
    const CLEAN_URLS = !/\.html$/i.test(location.pathname);
    const tabFromPath = () => {
      const seg = location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
      return Object.keys(TAB_PATHS).find(k => TAB_PATHS[k] === seg) || '';
    };
    function writeTabUrl(id, push) {
      if (!history.replaceState) return;
      if (!CLEAN_URLS) { history.replaceState(null, '', '#' + id); return; }
      const path = '/' + TAB_PATHS[id];
      if (location.pathname === path && !location.hash) return;
      history[push ? 'pushState' : 'replaceState']({ tab: id }, '', path); // drops one-shot ?campaign_id / #hash
    }
    window.addEventListener('popstate', () => { // browser Back / Forward between tabs
      const id = CLEAN_URLS ? tabFromPath() : (location.hash || '').slice(1);
      if (id && allowed.indexOf(id) >= 0) activateTab(id, { fromHistory: true });
    });

    function activateTab(id, opts) {
      if (allowed.indexOf(id) < 0) return;
      const fromHistory = !!(opts && opts.fromHistory);
      const changed = window.__CC_CONTEXT__.active_tab && window.__CC_CONTEXT__.active_tab !== id;
      window.__CC_CONTEXT__.active_tab = id;
      document.querySelectorAll('.tab').forEach(b => {
        const on = b.dataset.tab === id;
        b.classList.toggle('active', on);
        if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      });
      const boot = document.getElementById('bootMsg');
      boot.hidden = tabs[id].dataset.ready === '1';
      document.getElementById('bootText').textContent = 'Loading ' + (TAB_NAMES[id] || '') + '…';
      if (!fromHistory) writeTabUrl(id, changed);
      document.title = (TAB_NAMES[id] ? TAB_NAMES[id] + ' · ' : '') + 'SuffAI Command Center';
      Object.entries(tabs).forEach(([key, frame]) => {
        const show = key === id;
        frame.classList.toggle('hidden', !show);
        if (show) ensureFrameSrc(frame);
      });
      const chatTab = id === 'geo' || id === 'ads' || id === 'campaigns';
      setChatVisible(chatTab);
      if (chatTab) refreshAllContext();
    }

    const CAMPAIGN_DRAFT_KEY = 'suffai_campaign_draft';

    function openCampaignWizard(context) {
      if (allowed.indexOf('ads') < 0) return;
      const ctx = context && typeof context === 'object' ? context : {};
      try {
        sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify(ctx));
      } catch (e) {
        console.error('[shell] draft save failed', e);
      }
      activateTab('ads');
      sendAgentCommand('ads', { type: 'prefill_campaign', context: ctx });
    }

    function openCampaignsTab(campaignId, sourceContext, background, focus) {
      if (allowed.indexOf('campaigns') < 0) return;
      if (!background) activateTab('campaigns');
      if (campaignId) {
        sendAgentCommand('campaigns', { type: 'load_campaign', campaign_id: campaignId, source_context: sourceContext || null, focus: focus || null });
      }
    }

    function openCampaignMonitor(campaignId) {
      if (!campaignId) return;
      openCampaignsTab(campaignId, null, false, 'analysis');
    }

    const isOwnFrame = (src) => Object.values(tabs).some((f) => f.contentWindow === src);
    window.addEventListener('message', (ev) => {
      const data = ev.data;
      if (!data || typeof data !== 'object') return;
      // Only our own tab iframes may drive the shell / feed AURA context (blocks openers & foreign frames)
      if (!isOwnFrame(ev.source)) return;
      if (data.type === 'cc-open-campaign') {
        openCampaignWizard(data.context);
        return;
      }
      if (data.type === 'cc-open-monitor') {
        openCampaignMonitor(data.campaign_id);
        return;
      }
      if (data.type === 'cc-open-campaigns') {
        openCampaignsTab(data.campaign_id, data.source_context);
        return;
      }
      if (data.type === 'cc-campaign-created') {
        if (allowed.indexOf('campaigns') >= 0 && tabs.campaigns.src && !tabs.campaigns.src.endsWith('about:blank')) {
          sendAgentCommand('campaigns', { type: 'refresh_campaigns' });
        }
        auraJobFinished(String(data.job_id || ''), 'ranking_done');
        return;
      }
      if (data.type === 'cc-campaign-job-failed') {
        auraJobFinished(String(data.job_id || ''), 'ranking_failed');
        return;
      }
      if (data.type === 'open-tab' && ev.origin === location.origin && TAB_NAMES[data.tab]) {
        activateTab(data.tab);
        return;
      }
      if (data.type !== 'cc-context') return;
      if (data.source === 'geo') {
        window.__CC_CONTEXT__.geo = {
          filters: data.filters || {},
          summary: data.summary || {}
        };
      } else if (data.source === 'ads') {
        window.__CC_CONTEXT__.ads = {
          filters: data.filters || {},
          filters_label: data.filters_label || '',
          ranked: data.ranked || []
        };
        noteUiRef('ads', data.campaign_id, data.job && data.job.job_id);
      } else if (data.source === 'campaigns') {
        window.__CC_CONTEXT__.campaigns = {
          campaign_name: data.campaign_name || null,
          status: data.status || null
        };
        noteUiRef('campaigns', data.campaign_id, null);
      }
      updateHint();
    });

    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });

    /* ---------- Profile (local, per user; no profile API exists) ---------- */
    const ROLE_NAMES = { admin: 'Administrator', brand: 'Brand Partner', customer: 'Customer' };
    const $id = (id) => document.getElementById(id);
    const profileKey = () => 'suffai_profile:' + ((session && session.username) || '');
    function loadProfile() {
      try { return JSON.parse(localStorage.getItem(profileKey())) || {}; } catch (_) { return {}; }
    }
    function saveProfile(p) {
      try { localStorage.setItem(profileKey(), JSON.stringify(p)); return true; } catch (_) { return false; }
    }
    function displayName() {
      return loadProfile().display_name || session.display_name || session.username || 'User';
    }
    function initials(name) {
      const parts = String(name).trim().split(/[\s._-]+/).filter(Boolean);
      return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    }
    function paintAvatar(el, photo, name) {
      el.textContent = '';
      if (photo) {
        const img = document.createElement('img');
        img.src = photo; img.alt = '';
        el.appendChild(img);
      } else {
        el.textContent = initials(name);
      }
    }
    function renderProfile() {
      const p = loadProfile(), name = displayName();
      ['avBtn', 'avMenu'].forEach(id => paintAvatar($id(id), p.photo, name));
      $id('pmName').textContent = name;
      $id('pmSub').textContent = p.email || session.username;
      const rows = [['Role', ROLE_NAMES[session.role] || session.role]];
      if (p.title) rows.push(['Job Title', p.title]);
      if (session.brand_name) rows.push(['Brand', session.brand_name]);
      if (session.customer_id) rows.push(['Customer ID', session.customer_id]);
      rows.push(['Access', allowed.map(t => TAB_NAMES[t] || t).join(' · ')]);
      $id('pmInfo').innerHTML = '';
      rows.forEach(([k, v]) => {
        const r = document.createElement('div');
        r.className = 'pm-row';
        r.innerHTML = '<div class="k"></div><div class="v"></div>';
        r.firstChild.textContent = k; r.lastChild.textContent = v;
        $id('pmInfo').appendChild(r);
      });
      $id('profileBtn').setAttribute('aria-label', 'Account menu for ' + name);
    }
    function setMenu(open) {
      if (open) $id('profileMenu').style.top = ($id('profileBtn').getBoundingClientRect().bottom + 10) + 'px';
      $id('profileMenu').hidden = !open;
      $id('profileBtn').setAttribute('aria-expanded', String(open));
      if (open) $id('pmSettings').focus();
    }
    $id('profileBtn').addEventListener('click', (e) => { e.stopPropagation(); setMenu($id('profileMenu').hidden); });
    $id('profileMenu').addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => setMenu(false));
    window.addEventListener('blur', () => setMenu(false)); // clicks inside an iframe
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$id('profileMenu').hidden) { e.preventDefault(); setMenu(false); $id('profileBtn').focus(); }
    });
    $id('profileMenu').addEventListener('focusout', (e) => {
      if (e.relatedTarget && !$id('profileMenu').contains(e.relatedTarget) && e.relatedTarget !== $id('profileBtn')) setMenu(false);
    });
    $id('pmLogout').addEventListener('click', () => SuffaiSession.logout());

    let draftPhoto = null;
    function openSettings() {
      setMenu(false);
      const p = loadProfile();
      draftPhoto = p.photo || null;
      $id('pfName').value = displayName();
      $id('pfEmail').value = p.email || '';
      $id('pfPhone').value = phoneDigits(p.phone || '');
      ['pfName', 'pfEmail', 'pfPhone'].forEach(id => setFieldError(id, ''));
      $id('pfTitle').value = p.title || '';
      $id('pfTabList').innerHTML = '';
      allowed.forEach(t => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option'); li.tabIndex = -1; li.dataset.value = t;
        li.innerHTML = '<span></span><svg class="tick" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>';
        li.firstChild.textContent = TAB_NAMES[t] || t;
        $id('pfTabList').appendChild(li);
      });
      setTabChoice(allowed.indexOf(p.default_tab) >= 0 ? p.default_tab : allowed[0]);
      openTabList(false);
      $id('pfUser').value = session.username || '';
      $id('pfRole').value = ROLE_NAMES[session.role] || session.role || '';
      const org = session.brand_name ? ['Brand', session.brand_name] : session.customer_id ? ['Customer ID', session.customer_id] : null;
      $id('pfOrgWrap').hidden = !org;
      if (org) { $id('pfOrgLbl').textContent = org[0]; $id('pfOrg').value = org[1]; }
      $id('dlgErr').textContent = '';
      paintAvatar($id('avDlg'), draftPhoto, displayName());
      $id('profileDlg').showModal();
    }
    $id('pmSettings').addEventListener('click', openSettings);

    /* "Open on Sign-In" listbox: click, ↑/↓, Home/End, Enter/Space, Esc, Tab */
    function setTabChoice(v) {
      $id('pfTab').value = v;
      $id('pfTabText').textContent = TAB_NAMES[v] || v;
      [...$id('pfTabList').children].forEach(li => li.setAttribute('aria-selected', String(li.dataset.value === v)));
    }
    function openTabList(open) {
      const list = $id('pfTabList'), btn = $id('pfTabBtn');
      list.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (!open) return;
      // Flip upward if the dialog doesn't have room below the button
      list.classList.remove('up');
      const room = $id('profileDlg').getBoundingClientRect().bottom - btn.getBoundingClientRect().bottom;
      if (room < list.offsetHeight + 16) list.classList.add('up');
      (list.querySelector('[aria-selected="true"]') || list.firstElementChild).focus();
    }
    $id('pfTabBtn').addEventListener('click', () => openTabList($id('pfTabList').hidden));
    $id('pfTabBtn').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openTabList(true); }
    });
    $id('pfTabList').addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (!li) return;
      setTabChoice(li.dataset.value); openTabList(false); $id('pfTabBtn').focus();
    });
    $id('pfTabList').addEventListener('keydown', (e) => {
      const items = [...$id('pfTabList').children], i = items.indexOf(document.activeElement);
      const go = (n) => { e.preventDefault(); items[(n + items.length) % items.length].focus(); };
      if (e.key === 'ArrowDown') go(i + 1);
      else if (e.key === 'ArrowUp') go(i - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(items.length - 1);
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (items[i]) { setTabChoice(items[i].dataset.value); openTabList(false); $id('pfTabBtn').focus(); } }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openTabList(false); $id('pfTabBtn').focus(); } // don't close the dialog
      else if (e.key === 'Tab') openTabList(false);
    });
    $id('profileDlg').addEventListener('click', (e) => { if (!e.target.closest('.csel')) openTabList(false); });
    $id('dlgClose').addEventListener('click', () => $id('profileDlg').close());
    $id('dlgCancel').addEventListener('click', () => $id('profileDlg').close());
    $id('profileDlg').addEventListener('close', () => $id('profileBtn').focus());
    $id('pfName').addEventListener('input', () => {
      if (!draftPhoto) paintAvatar($id('avDlg'), null, $id('pfName').value || '?');
      if ($id('pfName').value.trim()) setFieldError('pfName', '');
    });
    $id('profileForm').addEventListener('input', () => { $id('dlgErr').textContent = ''; });

    /* ---- Email + Indian mobile validation (fields optional; if filled they must be valid) ---- */
    const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;
    const DOMAIN_TYPOS = {
      'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmaill.com': 'gmail.com',
      'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com',
      'gmail.cm': 'gmail.com', 'gmail.in': 'gmail.com', 'yaho.com': 'yahoo.com', 'yahoo.co': 'yahoo.com',
      'hotmial.com': 'hotmail.com', 'outlok.com': 'outlook.com',
    };
    function setFieldError(id, msg) {
      const el = $id(id), err = $id(id + 'Err');
      err.innerHTML = msg || '';
      if (msg) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
    }
    /** Returns '' when valid/empty, else an error message (HTML allowed for the fix-it link). */
    function emailError(v) {
      if (!v) return '';
      if (/\s/.test(v)) return 'Email can’t contain spaces.';
      if ((v.match(/@/g) || []).length !== 1) return 'Enter an email like name@gmail.com.';
      if (!EMAIL_RE.test(v) || /\.\./.test(v)) return 'That doesn’t look like a valid email address.';
      const [local, domain] = v.split('@');
      const fix = DOMAIN_TYPOS[domain.toLowerCase()];
      if (fix) return `Did you mean <button type="button" data-fix-email="${local}@${fix}">${local}@${fix}</button>?`;
      return '';
    }
    /** Keep digits only; accept pasted +91 / 0 prefixes. */
    function phoneDigits(v) {
      let d = String(v).replace(/\D/g, '');
      if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
      else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
      return d.slice(0, 10);
    }
    function phoneError(d) {
      if (!d) return '';
      if (d.length !== 10) return `Enter a 10-digit mobile number (${d.length}/10).`;
      if (!/^[6-9]/.test(d)) return 'Indian mobile numbers start with 6, 7, 8 or 9.';
      return '';
    }
    $id('pfPhone').addEventListener('input', (e) => {
      const d = phoneDigits(e.target.value);
      if (e.target.value !== d) e.target.value = d;
      if ($id('pfPhone').hasAttribute('aria-invalid') || d.length === 10) setFieldError('pfPhone', phoneError(d));
    });
    $id('pfPhone').addEventListener('blur', () => setFieldError('pfPhone', phoneError($id('pfPhone').value)));
    $id('pfEmail').addEventListener('input', () => {
      if ($id('pfEmail').hasAttribute('aria-invalid')) setFieldError('pfEmail', emailError($id('pfEmail').value.trim()));
    });
    $id('pfEmail').addEventListener('blur', () => setFieldError('pfEmail', emailError($id('pfEmail').value.trim())));
    $id('pfEmailErr').addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
    $id('pfEmailErr').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fix-email]');
      if (!b) return;
      $id('pfEmail').value = b.dataset.fixEmail;
      setFieldError('pfEmail', '');
      $id('pfEmail').focus();
    });
    $id('photoUpload').addEventListener('click', () => $id('photoInput').click());
    $id('photoRemove').addEventListener('click', () => { draftPhoto = null; paintAvatar($id('avDlg'), null, $id('pfName').value || displayName()); });

    // Center-crop to a 256px WebP so the stored data URL stays small
    function cropToSquare(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          const side = Math.min(img.width, img.height), c = document.createElement('canvas');
          c.width = c.height = 256;
          const g = c.getContext('2d');
          g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
          URL.revokeObjectURL(url);
          resolve(c.toDataURL('image/webp', 0.88)); // keeps transparency (PNG fallback where WEBP encode is unsupported)
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as an image.')); };
        img.src = url;
      });
    }
    $id('photoInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      $id('dlgErr').textContent = '';
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { $id('dlgErr').textContent = 'Please choose a PNG, JPG or WebP image.'; return; }
      if (file.size > 5 * 1024 * 1024) { $id('dlgErr').textContent = 'That image is over 5 MB. Please choose a smaller one.'; return; }
      try {
        draftPhoto = await cropToSquare(file);
        paintAvatar($id('avDlg'), draftPhoto, '');
      } catch (err) { $id('dlgErr').textContent = err.message; }
    });

    function showToast(msg) {
      const t = $id('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(showToast.timer);
      showToast.timer = setTimeout(() => t.classList.remove('show'), 2400);
    }
    $id('profileForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $id('pfName').value.trim();
      const email = $id('pfEmail').value.trim(), phone = phoneDigits($id('pfPhone').value);
      const nErr = name ? '' : 'Display name is required.', eErr = emailError(email), pErr = phoneError(phone);
      setFieldError('pfName', nErr); setFieldError('pfEmail', eErr); setFieldError('pfPhone', pErr);
      if (nErr || eErr || pErr) { $id(nErr ? 'pfName' : eErr ? 'pfEmail' : 'pfPhone').focus(); return; }
      const ok = saveProfile({
        display_name: name,
        email,
        phone: phone ? `+91 ${phone.slice(0, 5)} ${phone.slice(5)}` : '',
        title: $id('pfTitle').value.trim(),
        default_tab: $id('pfTab').value,
        photo: draftPhoto,
      });
      if (!ok) { $id('dlgErr').textContent = 'Could not save. Your browser storage may be full or disabled.'; return; }
      renderProfile();
      $id('profileDlg').close();
      showToast('Profile updated');
    });

    (async function bootShell() {
      const local = SuffaiSession.getSession();
      if (!local || !local.token) {
        location.replace(CLEAN_URLS ? '/login' : './login.html');
        return;
      }
      try {
        session = await SuffaiSession.fetchMe();
      } catch (_) { // network / server down: say so instead of spinning forever
        const boot = $id('bootMsg');
        boot.classList.add('err');
        $id('bootText').textContent = 'Couldn’t reach the Command Center server. Check your connection and try again.';
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'btn primary'; retry.textContent = 'Retry';
        retry.addEventListener('click', () => location.reload());
        boot.appendChild(retry);
        return;
      }
      if (!session) {
        location.replace(CLEAN_URLS ? '/login' : './login.html');
        return;
      }
      allowed = session.allowed_tabs || [];
      if (!allowed.length) {
        SuffaiSession.clearSession();
        location.replace(CLEAN_URLS ? '/login' : './login.html');
        return;
      }

      renderProfile();
      $id('profileBtn').hidden = false;

      document.querySelectorAll('.tab').forEach(btn => {
        const ok = allowed.indexOf(btn.dataset.tab) >= 0;
        btn.hidden = !ok;
      });

      const params = new URLSearchParams(location.search);
      const hashTab = (location.hash || '').replace(/^#/, '');
      // Path (/geo) first, then old #geo links, then ?tab=, then the saved default, else the first allowed tab. activateTab rewrites the URL, so a stale ?tab= never wins on reload
      const want = tabFromPath() || hashTab || params.get('tab') || loadProfile().default_tab || allowed[0];
      const start = allowed.indexOf(want) >= 0 ? want : allowed[0];
      document.getElementById('shellTop').style.visibility = 'visible';
      if (start === 'campaigns' && params.get('campaign_id')) {
        openCampaignsTab(params.get('campaign_id'), null, false, params.get('focus'));
      } else {
        activateTab(start);
      }
    })();

    /* AURA window: drag by the header, expand / shrink; remembered per browser. */
    const chatPopup = document.getElementById('chatPopup');
    const AURA_UI_KEY = 'suffai_aura_ui';
    const auraUi = (() => { try { return JSON.parse(localStorage.getItem(AURA_UI_KEY)) || {}; } catch (_) { return {}; } })();
    const saveAuraUi = () => { try { localStorage.setItem(AURA_UI_KEY, JSON.stringify(auraUi)); } catch (_) { /* ignore */ } };
    function placeChat(left, top) {
      const w = chatPopup.offsetWidth, h = chatPopup.offsetHeight;
      left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
      top = Math.max(8, Math.min(window.innerHeight - h - 8, top));
      Object.assign(chatPopup.style, { left: left + 'px', top: top + 'px', right: 'auto', bottom: 'auto' });
      chatPopup.classList.add('placed');
      return { left, top };
    }
    function restoreChatPlace() {
      if (auraUi.pos) placeChat(auraUi.pos.left, auraUi.pos.top);
      else { // docked bottom-right above the launcher
        Object.assign(chatPopup.style, { left: '', top: '', right: '', bottom: '' });
        chatPopup.classList.remove('placed');
      }
    }
    // Expand/shrink animates width/height; keep a moved window fully on screen once it settles
    chatPopup.addEventListener('transitionend', (e) => {
      if (e.target === chatPopup && (e.propertyName === 'height' || e.propertyName === 'width') && auraUi.pos) {
        auraUi.pos = placeChat(auraUi.pos.left, auraUi.pos.top); saveAuraUi();
      }
    });
    function setChatBig(big) {
      chatPopup.classList.toggle('big', big);
      const b = document.getElementById('chatSize');
      b.setAttribute('aria-pressed', String(big));
      b.setAttribute('aria-label', big ? 'Shrink AURA' : 'Expand AURA');
      b.title = big ? 'Shrink' : 'Expand';
      auraUi.big = big; saveAuraUi();
      if (auraUi.pos && document.body.classList.contains('chat-open')) auraUi.pos = placeChat(auraUi.pos.left, auraUi.pos.top); // keep it on screen
    }
    document.getElementById('chatClose').addEventListener('click', () => { chatFab.click(); chatFab.focus(); });
    document.getElementById('chatSize').addEventListener('click', () => setChatBig(!chatPopup.classList.contains('big')));
    let chatDrag = null;
    document.getElementById('chatHead').addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button') || window.innerWidth <= 640) return;
      const r = chatPopup.getBoundingClientRect();
      chatDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      chatPopup.classList.add('dragging');
      e.currentTarget.setPointerCapture(e.pointerId);
    });
    document.getElementById('chatHead').addEventListener('pointermove', (e) => {
      if (chatDrag) auraUi.pos = placeChat(e.clientX - chatDrag.dx, e.clientY - chatDrag.dy);
    });
    const endChatDrag = () => { if (!chatDrag) return; chatDrag = null; chatPopup.classList.remove('dragging'); saveAuraUi(); };
    document.getElementById('chatHead').addEventListener('pointerup', endChatDrag);
    document.getElementById('chatHead').addEventListener('pointercancel', endChatDrag);
    document.getElementById('chatHead').addEventListener('dblclick', (e) => { // double-click header: back to the corner
      if (e.target.closest('button')) return;
      delete auraUi.pos; saveAuraUi(); restoreChatPlace();
    });
    window.addEventListener('resize', () => { if (auraUi.pos && document.body.classList.contains('chat-open')) auraUi.pos = placeChat(auraUi.pos.left, auraUi.pos.top); });
    if (auraUi.big) setChatBig(true);

    chatFab.addEventListener('click', () => {
      const open = document.body.classList.toggle('chat-open');
      chatFab.classList.toggle('open', open);
      chatFab.setAttribute('aria-expanded', open ? 'true' : 'false');
      chatFab.setAttribute('aria-label', open ? 'Close AURA agent' : 'Open AURA agent');
      if (open) chatFab.classList.remove('has-new');
      if (open) {
        restoreChatPlace();
        refreshAllContext();
        document.getElementById('chatInput').focus();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !document.body.classList.contains('chat-open')) return;
      if ($id('profileDlg').open) return; // Esc belongs to the modal
      chatFab.click(); chatFab.focus();
    });
    function wireChatSuggestions() {
      document.querySelectorAll('.chat-suggest button').forEach(b => b.addEventListener('click', () => {
        document.getElementById('chatInput').value = b.dataset.q;
        document.getElementById('chatForm').requestSubmit();
      }));
    }
    wireChatSuggestions();

    /* New chat: forget the conversation here and on the server (history, open forms, attached images, pending
       confirmations), then show the welcome screen again. A running ranking job keeps running. */
    const chatWelcomeHTML = document.getElementById('chatLog').innerHTML;
    async function newChat() {
      const btn = document.getElementById('chatNew');
      btn.disabled = true;
      chatEpoch++;
      auraBusy = 0;
      try {
        await fetch('/v1/agent/reset', {
          method: 'POST',
          headers: { Accept: 'application/json', ...(window.SuffaiSession ? SuffaiSession.authHeaders() : {}) },
        });
      } catch (_) { /* offline: the screen is still cleared; the server forgets it after its idle timeout */ }
      stagedFiles = [];
      renderStagedChips();
      document.getElementById('chatLog').innerHTML = chatWelcomeHTML;
      wireChatSuggestions();
      const input = document.getElementById('chatInput');
      input.value = '';
      document.getElementById('chatSend').disabled = false;
      chatFab.classList.remove('has-new');
      btn.disabled = false;
      input.focus();
    }
    document.getElementById('chatNew').addEventListener('click', newChat);

    function appendBubble(role, text, isError) {
      const empty = document.getElementById('chatEmpty');
      if (empty) empty.remove();
      const el = document.createElement('div');
      el.className = 'chat-bubble ' + role + (isError ? ' error' : '');
      el.textContent = text;
      if (role === 'assistant' && !document.body.classList.contains('chat-open') && chatFab.style.display !== 'none') {
        chatFab.classList.add('has-new');
        chatFab.setAttribute('aria-label', 'Open AURA agent (new reply)');
      }
      const log = document.getElementById('chatLog');
      log.appendChild(el);
      log.scrollTop = log.scrollHeight;
      return el;
    }

    document.getElementById('chatForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('chatInput');
      const message = (input.value || '').trim();
      if (!message || document.getElementById('chatSend').disabled) return; // one turn at a time; text is kept

      input.value = '';
      await sendAuraRequest({ message }, message);
    });

    setTimeout(refreshAllContext, 1200);
  

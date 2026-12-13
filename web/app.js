/* Football Twin — application controller (vanilla ES6, zero libraries).
 * Security: safe DOM APIs only (textContent / createElement / template cloning);
 * zero innerHTML, zero external requests, CSV formula-injection sanitized. */
(function () {
  'use strict';

  const DATA_URL = 'data/players_scouting.json';
  const STORE_KEY = 'football-twin:shortlist:v1';
  const THEME_KEY = 'football-twin:theme:v1';
  const EASE_BROADCAST = 'cubic-bezier(0.16, 1, 0.3, 1)';
  const VIEWS = ['report', 'radar', 'pitch', 'umap'];
  const DEFAULT_PRIORITY = ['Lionel Messi', 'Kylian Mbappe', 'Rodri', 'Harry Kane', 'Luka Modric', 'Jude Bellingham'];
  const SMALL_SAMPLE_MINUTES = 360;
  const NOTE_MAX = 400;
  const TRADEOFF_EXCLUDE = new Set(['avg_x', 'avg_y']);
  const PADJ_KEYS = new Set(['pressures_p90', 'tackles_interceptions_p90']);
  const PILLAR_BY_CATEGORY = {
    'Possession & Progression': 'possession_index',
    'Attacking & Creation': 'attacking_index',
    'Defending & Spatial': 'defending_index',
  };
  const WEIGHT_BY_CATEGORY = {
    'Possession & Progression': 'possession',
    'Attacking & Creation': 'attacking',
    'Defending & Spatial': 'defending',
  };

  const reducedMotionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  const prefersReduced = () => reducedMotionMQ.matches;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const dom = {
    dashboard: $('dashboard'),
    dossier: $('dossier'),
    loadError: $('load-error'),
    searchWrap: $('search-wrap'),
    searchInput: $('search-input'),
    searchDropdown: $('search-dropdown'),
    presetsBar: $('presets-bar'),
    presetChips: $('preset-chips'),
    searchResults: $('search-results'),
    filtersAnchor: $('filters-anchor'),
    filtersBtn: $('filters-btn'),
    filtersBtnLabel: $('filters-btn-label'),
    filtersPopover: $('filters-popover'),
    filtersReset: $('filters-reset'),
    weightsAnchor: $('weights-anchor'),
    weightsBtn: $('weights-btn'),
    weightsDot: $('weights-dot'),
    weightsPopover: $('weights-popover'),
    labReset: $('lab-reset'),
    positionPills: $('position-pills'),
    minutesPills: $('minutes-pills'),
    competitionFilter: $('competition-filter'),
    archetypeFilter: $('archetype-filter'),
    scopeToggle: $('scope-toggle'),
    padjToggle: $('padj-toggle'),
    themeToggle: $('theme-toggle'),
    exportBtn: $('export-csv'),
    openShortlist: $('open-shortlist'),
    shortlistCount: $('shortlist-count'),
    openMethod: $('open-method'),
    targetPos: $('target-pos'),
    targetArchetype: $('target-archetype'),
    targetSmall: $('target-small'),
    bookmarkBtn: $('bookmark-btn'),
    targetName: $('target-name'),
    targetTeam: $('target-team'),
    targetMinutes: $('target-minutes'),
    targetMatches: $('target-matches'),
    targetRole: $('target-role'),
    targetNpxgps: $('target-npxgps'),
    targetComps: $('target-comps'),
    pillars: $('pillars'),
    pillarDefLabel: $('pillar-def-label'),
    scopeLabel: $('scope-label'),
    twinList: $('twin-list'),
    twinsEmpty: $('twins-empty'),
    twinTemplate: $('twin-template'),
    viewTabs: $('view-tabs'),
    stageBody: $('stage-body'),
    legendTarget: $('legend-target'),
    legendTwin: $('legend-twin'),
    compareScore: $('compare-score'),
    reportBody: $('report-body'),
    reportNote: $('report-note'),
    thTarget: $('th-target'),
    thTwin: $('th-twin'),
    radarContainer: $('radar-container'),
    pitchContainer: $('pitch-container'),
    pitchModes: $('pitch-modes'),
    zrName: $('zr-name'),
    zrTarget: $('zr-target'),
    zrTwin: $('zr-twin'),
    zrDelta: $('zr-delta'),
    umapContainer: $('umap-container'),
    umapCanvas: $('umap-canvas'),
    drawer: $('drawer'),
    drawerBackdrop: $('drawer-backdrop'),
    drawerClose: $('drawer-close'),
    shortlistList: $('shortlist-list'),
    shortlistEmpty: $('shortlist-empty'),
    shortlistExport: $('shortlist-export'),
    shortlistTemplate: $('shortlist-template'),
    methodDialog: $('method-dialog'),
    methodClose: $('method-close'),
  };

  const state = {
    meta: null,
    players: [],
    byId: new Map(),
    defaultMinMinutes: 270,
    posFilter: 'ALL',
    minMinutes: 270,
    competition: 'ALL',
    archetype: 'ALL',
    scope: 'pos',
    padj: false,
    hasPadj: false,
    theme: 'booth',
    weights: { possession: 1, attacking: 1, defending: 1 },
    view: 'report',
    targetId: null,
    twins: [],
    lockedTwinId: null,
    comparedTwinId: null,
    zone: -1,
    searchMatches: [],
    searchIdx: -1,
    shortlist: {},
  };

  let radar = null, pitch = null, umap = null;
  let compareAnimId = 0;
  let activeVT = null;
  let dossierWipeAnim = null;
  const activeCounterNodes = new Set();
  let reportRows = [];
  let groupRows = [];
  const twinNodes = new Map();
  let drawerOpener = null;

  /* ---------- Utilities & Interruptible Motion Helpers ---------- */
  const SURNAME_PARTICLES = new Set([
    'de', 'del', 'della', 'di', 'da', 'dos', 'das', 'du',
    'van', 'von', 'der', 'den', 'ten', 'ter',
    'el', 'al', 'le', 'la', 'mac', 'mc', 'st', 'st.', 'saint',
  ]);

  function compactHeaderName(fullName, fallback) {
    const raw = String(fullName || '').trim();
    if (!raw) return fallback;
    const parts = raw.split(/\s+/);
    if (parts.length === 1) return parts[0];
    if (parts.length === 2 && SURNAME_PARTICLES.has(parts[0].toLowerCase())) return raw;
    let surname = parts[parts.length - 1];
    const prev = parts[parts.length - 2];
    if (parts.length >= 3 && SURNAME_PARTICLES.has(prev.toLowerCase())) {
      const joined = prev + ' ' + surname;
      if (joined.length <= 15) surname = joined;
    }
    if (surname.length <= 9 && parts[0]) {
      return parts[0].charAt(0) + '. ' + surname;
    }
    return surname;
  }

  function setTableHeaderPlayer(spanNode, player, fallback) {
    if (!spanNode) return;
    if (!player) {
      spanNode.textContent = fallback;
      spanNode.removeAttribute('title');
      if (spanNode.parentElement) spanNode.parentElement.removeAttribute('title');
      return;
    }
    spanNode.textContent = compactHeaderName(player.name, fallback);
    spanNode.title = player.name;
    if (spanNode.parentElement) spanNode.parentElement.title = player.name;
  }

  function foldText(str) {
    return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function withViewTransition(fn) {
    if (activeVT) {
      try { activeVT.skipTransition(); } catch (_) { /* already settled */ }
      activeVT = null;
    }
    if (typeof document.startViewTransition === 'function' && !prefersReduced()) {
      const vt = document.startViewTransition(fn);
      activeVT = vt;
      if (vt && vt.finished && typeof vt.finished.finally === 'function') {
        vt.finished.finally(() => { if (activeVT === vt) activeVT = null; });
      }
    } else {
      fn();
    }
  }

  function pulseDossierWipe() {
    if (dossierWipeAnim) {
      try { dossierWipeAnim.cancel(); } catch (_) { /* noop */ }
      dossierWipeAnim = null;
    }
    if (prefersReduced() || !dom.dossier || typeof dom.dossier.animate !== 'function') return;
    dossierWipeAnim = dom.dossier.animate(
      [
        { opacity: 0.76, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 185, easing: EASE_BROADCAST }
    );
  }

  function cancelCounter(node) {
    if (node && node._raf) {
      cancelAnimationFrame(node._raf);
      node._raf = 0;
    }
    activeCounterNodes.delete(node);
  }

  function cancelAllCounters() {
    activeCounterNodes.forEach((node) => {
      if (node._raf) {
        cancelAnimationFrame(node._raf);
        node._raf = 0;
      }
    });
    activeCounterNodes.clear();
    if (compareAnimId) {
      cancelAnimationFrame(compareAnimId);
      compareAnimId = 0;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function isSmallSample(p) {
    return typeof p.small_sample === 'boolean' ? p.small_sample : p.minutes < SMALL_SAMPLE_MINUTES;
  }
  const archetypeOf = (p) => p.archetype || p.primary_position || '—';
  const matchesOf = (p) => (p.matches_played !== undefined ? p.matches_played : p.matches);

  /* ---------- Theme (Booth / Paper) ---------- */
  function loadTheme() {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      return saved === 'paper' ? 'paper' : 'booth';
    } catch (_) {
      return 'booth';
    }
  }

  function applyTheme(nextTheme, persist) {
    const theme = nextTheme === 'paper' ? 'paper' : 'booth';
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    if (dom.themeToggle) {
      dom.themeToggle.querySelectorAll('.seg-btn').forEach((btn) => {
        const active = btn.dataset.themeVal === theme;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    if (persist) {
      try { window.localStorage.setItem(THEME_KEY, theme); } catch (_) { /* storage unavailable */ }
    }
    if (radar && typeof radar.setTheme === 'function') radar.setTheme();
    if (pitch && typeof pitch.setTheme === 'function') pitch.setTheme();
    if (umap && typeof umap.setTheme === 'function') umap.setTheme();
  }

  /* ---------- Raw / PAdj accessors ---------- */
  function pctOf(p, key) {
    if (state.padj && PADJ_KEYS.has(key) && p.padj_percentiles && typeof p.padj_percentiles[key] === 'number') {
      return p.padj_percentiles[key];
    }
    return p.percentiles[key];
  }
  function valOf(p, key) {
    if (state.padj && PADJ_KEYS.has(key) && p.padj_metrics && typeof p.padj_metrics[key] === 'number') {
      return p.padj_metrics[key];
    }
    return Number(p.stats[key]);
  }
  function pillarOf(p, key) {
    if (state.padj && key === 'defending_index' && typeof p.padj_defending_index === 'number') return p.padj_defending_index;
    return typeof p[key] === 'number' ? p[key] : null;
  }

  function animateNumber(node, from, to, suffix, durationMs) {
    cancelCounter(node);
    if (prefersReduced() || Math.abs(to - from) < 0.05) {
      node.textContent = to.toFixed(1) + suffix;
      return;
    }
    const start = performance.now();
    activeCounterNodes.add(node);
    function step(now) {
      const t = Math.min(1, (now - start) / durationMs);
      node.textContent = (from + (to - from) * (1 - Math.pow(1 - t, 3))).toFixed(1) + suffix;
      if (t < 1) {
        node._raf = requestAnimationFrame(step);
      } else {
        node._raf = 0;
        activeCounterNodes.delete(node);
      }
    }
    node._raf = requestAnimationFrame(step);
  }

  function animateCompareScore(targetVal) {
    if (compareAnimId) {
      cancelAnimationFrame(compareAnimId);
      compareAnimId = 0;
    }
    if (targetVal === null || targetVal === undefined) { dom.compareScore.textContent = '—'; return; }
    if (prefersReduced()) { dom.compareScore.textContent = targetVal.toFixed(1) + '%'; return; }
    const prev = parseFloat(dom.compareScore.textContent);
    const from = Number.isFinite(prev) ? prev : targetVal;
    if (Math.abs(targetVal - from) < 0.05) { dom.compareScore.textContent = targetVal.toFixed(1) + '%'; return; }
    const start = performance.now();
    function step(now) {
      const t = Math.min(1, (now - start) / 195);
      dom.compareScore.textContent = (from + (targetVal - from) * (1 - Math.pow(1 - t, 3))).toFixed(1) + '%';
      compareAnimId = t < 1 ? requestAnimationFrame(step) : 0;
    }
    compareAnimId = requestAnimationFrame(step);
  }

  /* ---------- Filters & Popover State ---------- */
  function passesFilters(p) {
    if (p.minutes < state.minMinutes) return false;
    if (state.posFilter !== 'ALL' && p.pos_group !== state.posFilter) return false;
    if (state.competition !== 'ALL' && !(p.competitions || []).includes(state.competition)) return false;
    if (state.archetype !== 'ALL' && p.archetype !== state.archetype) return false;
    return true;
  }

  function eligibleTwin(cand, target) {
    if (cand.id === target.id || cand.minutes < state.minMinutes) return false;
    if (state.scope === 'pos' && cand.pos_group !== target.pos_group) return false;
    if (state.competition !== 'ALL' && !(cand.competitions || []).includes(state.competition)) return false;
    if (state.archetype !== 'ALL' && cand.archetype !== state.archetype) return false;
    return true;
  }

  function activeFilterCount() {
    let count = 0;
    if (state.posFilter !== 'ALL') count++;
    if (state.minMinutes !== state.defaultMinMinutes) count++;
    if (state.competition !== 'ALL') count++;
    if (state.archetype !== 'ALL') count++;
    if (state.scope !== 'pos') count++;
    return count;
  }

  function updateFiltersUI() {
    const count = activeFilterCount();
    if (dom.filtersBtnLabel) {
      dom.filtersBtnLabel.textContent = count > 0 ? 'Filters · ' + count : 'Filters';
    }
    if (dom.filtersBtn) {
      dom.filtersBtn.classList.toggle('has-active', count > 0);
    }
    if (dom.filtersReset) {
      dom.filtersReset.disabled = count === 0;
    }
  }

  function resetAllFilters() {
    state.posFilter = 'ALL';
    state.minMinutes = state.defaultMinMinutes;
    state.competition = 'ALL';
    state.archetype = 'ALL';
    state.scope = 'pos';

    dom.positionPills.querySelectorAll('.pill').forEach((b) => {
      const active = b.dataset.pos === 'ALL';
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    dom.minutesPills.querySelectorAll('.pill').forEach((b) => {
      const active = Number(b.dataset.min) === state.defaultMinMinutes;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    dom.scopeToggle.querySelectorAll('.scope-btn').forEach((b) => {
      const active = b.dataset.scope === 'pos';
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-checked', String(active));
    });
    dom.competitionFilter.value = 'ALL';
    dom.archetypeFilter.value = 'ALL';

    updateFiltersUI();
    refreshForFilterChange();
  }

  function isFiltersOpen() { return Boolean(dom.filtersPopover && !dom.filtersPopover.hidden); }
  function isWeightsOpen() { return Boolean(dom.weightsPopover && !dom.weightsPopover.hidden); }

  function closePopovers(returnFocus) {
    if (isFiltersOpen()) {
      dom.filtersPopover.hidden = true;
      dom.filtersBtn.setAttribute('aria-expanded', 'false');
      if (returnFocus) dom.filtersBtn.focus();
    }
    if (isWeightsOpen()) {
      dom.weightsPopover.hidden = true;
      dom.weightsBtn.setAttribute('aria-expanded', 'false');
      if (returnFocus) dom.weightsBtn.focus();
    }
  }

  function togglePopover(which) {
    closeSearch();
    if (which === 'filters') {
      const nextOpen = !isFiltersOpen();
      closePopovers(false);
      dom.filtersPopover.hidden = !nextOpen;
      dom.filtersBtn.setAttribute('aria-expanded', String(nextOpen));
    } else if (which === 'weights') {
      const nextOpen = !isWeightsOpen();
      closePopovers(false);
      dom.weightsPopover.hidden = !nextOpen;
      dom.weightsBtn.setAttribute('aria-expanded', String(nextOpen));
    }
  }

  /* ---------- Live weighted-cosine twin engine ---------- */
  function weightVector() {
    return state.meta.metrics.map((m) => state.weights[WEIGHT_BY_CATEGORY[m.category]] || 1);
  }

  function computeTradeoffs(target, cand) {
    const diffs = state.meta.metrics
      .filter((m) => !TRADEOFF_EXCLUDE.has(m.key))
      .map((m) => ({ m, d: pctOf(cand, m.key) - pctOf(target, m.key) }));
    const avgGap = diffs.length ? Math.round((diffs.reduce((s, x) => s + x.d, 0) / diffs.length) * 10) / 10 : 0;
    const pick = (sign) => {
      let list = diffs.filter((x) => sign * x.d >= 5);
      if (list.length < 2) list = diffs.filter((x) => sign * x.d >= 3);
      list.sort((a, b) => sign * (b.d - a.d));
      return list.slice(0, 2).map((x) => ({ key: x.m.key, metric: x.m.short_label, delta_pct: x.d }));
    };
    return { upgrades: pick(1), risks: pick(-1), avgGap };
  }

  function computeTwins(target) {
    const metrics = state.meta.metrics;
    const n = metrics.length;
    const w = weightVector();
    const tz = new Array(n);
    let nt = 0;
    for (let k = 0; k < n; k++) { tz[k] = target.z[k] * w[k]; nt += tz[k] * tz[k]; }
    nt = Math.sqrt(nt) || 1e-9;

    const scored = [];
    for (const cand of state.players) {
      if (!eligibleTwin(cand, target)) continue;
      let dot = 0, nc = 0;
      for (let k = 0; k < n; k++) {
        const cz = cand.z[k] * w[k];
        dot += tz[k] * cz;
        nc += cz * cz;
      }
      nc = Math.sqrt(nc) || 1e-9;
      scored.push({ cand, nc, score: Math.round(clamp(dot / (nt * nc), 0, 1) * 1000) / 10 });
    }
    scored.sort((a, b) => b.score - a.score || b.cand.minutes - a.cand.minutes);

    return scored.slice(0, 5).map(({ cand, nc, score }) => {
      const ranked = metrics.map((m, k) => {
        const cz = cand.z[k] * w[k];
        return {
          label: m.short_label,
          key: m.key,
          bothZero: Number(target.stats[m.key]) === 0 && Number(cand.stats[m.key]) === 0 ? 1 : 0,
          uDelta: Math.abs(tz[k] / nt - cz / nc),
          zDelta: Math.abs(target.z[k] - cand.z[k]),
        };
      });
      ranked.sort((a, b) => a.bothZero - b.bothZero || a.uDelta - b.uDelta || a.zDelta - b.zDelta);
      const drivers = ranked.slice(0, 3).map((d) => ({ key: d.key, label: d.label, delta: Math.round(d.zDelta * 1000) / 1000 }));
      const trade = computeTradeoffs(target, cand);
      return {
        id: cand.id,
        name: cand.name,
        team: cand.team,
        pos_group: cand.pos_group,
        primary_position: cand.primary_position,
        archetype: archetypeOf(cand),
        minutes: cand.minutes,
        small_sample: isSmallSample(cand),
        similarity_score: score,
        key_drivers: drivers,
        upgrades: trade.upgrades,
        risks: trade.risks,
        avg_percentile_gap: trade.avgGap,
      };
    });
  }

  /* ---------- Dossier & pillars ---------- */
  function renderDossier(player) {
    if (!player) {
      dom.targetPos.textContent = '—';
      dom.targetArchetype.textContent = 'Tactical archetype';
      dom.targetSmall.hidden = true;
      dom.targetName.textContent = 'Select a player';
      dom.targetTeam.textContent = 'Press / to search';
      dom.targetMinutes.textContent = '—';
      dom.targetMatches.textContent = '—';
      dom.targetRole.textContent = '—';
      dom.targetNpxgps.textContent = '—';
      dom.targetComps.textContent = '';
      dom.legendTarget.textContent = 'Target';
      setTableHeaderPlayer(dom.thTarget, null, 'Target');
      updatePillars(null, null);
      updateBookmarkUI();
      return;
    }
    dom.targetPos.textContent = player.pos_group;
    dom.targetArchetype.textContent = archetypeOf(player);
    dom.targetSmall.hidden = !isSmallSample(player);
    dom.targetName.textContent = player.name;
    dom.targetTeam.textContent = player.team;
    dom.targetMinutes.textContent = String(Math.round(player.minutes));
    dom.targetMatches.textContent = String(matchesOf(player));
    dom.targetRole.textContent = player.primary_position;
    dom.targetNpxgps.textContent = typeof player.npxg_per_shot === 'number' ? player.npxg_per_shot.toFixed(3) : '—';
    const comps = (player.competitions || []).join(' · ');
    dom.targetComps.textContent = player.primary_competition && (player.competitions || []).length > 1
      ? comps + ' (primary: ' + player.primary_competition + ')'
      : comps;
    dom.legendTarget.textContent = player.name;
    setTableHeaderPlayer(dom.thTarget, player, 'Target');
    updatePillars(player, null);
    updateBookmarkUI();
  }

  function updatePillars(target, twin) {
    dom.pillars.querySelectorAll('.pillar').forEach((node) => {
      const key = node.dataset.key;
      const val = node.querySelector('.pillar-val');
      const tw = node.querySelector('.pillar-twin');
      const fills = node.querySelectorAll('.pillar-fill');
      const tv = target ? pillarOf(target, key) : null;
      const wv = twin ? pillarOf(twin, key) : null;
      val.textContent = tv === null ? '—' : String(tv);
      tw.textContent = wv === null ? '' : String(wv);
      fills[0].style.setProperty('--v', tv === null ? '0' : String(tv / 99));
      fills[1].style.setProperty('--v', wv === null ? '0' : String(wv / 99));
      fills[1].classList.toggle('is-on', wv !== null);
    });
  }

  /* ---------- Head-to-head report ---------- */
  function buildReport() {
    dom.reportBody.textContent = '';
    reportRows = [];
    groupRows = [];
    let lastCat = null;
    state.meta.metrics.forEach((m, index) => {
      if (m.category !== lastCat) {
        lastCat = m.category;
        const tr = el('tr', 'group-row');
        const th = el('th', null, m.category);
        th.colSpan = 5;
        th.scope = 'colgroup';
        const idx = el('span', 'g-idx');
        const gt = el('span', 'gi-t', '');
        const gw = el('span', 'gi-w', '');
        idx.append(gt, gw);
        th.appendChild(idx);
        tr.appendChild(th);
        dom.reportBody.appendChild(tr);
        groupRows.push({ key: PILLAR_BY_CATEGORY[m.category], gt, gw });
      }

      const tr = el('tr');
      const name = el('th', null, m.label);
      name.scope = 'row';
      const tVal = el('td', 'val', '—');
      const bars = el('td', 'col-bars');
      const barT = el('div', 'bar');
      const trackT = el('span', 'bar-track');
      const fillT = el('span', 'bar-fill t');
      trackT.appendChild(fillT);
      const numT = el('span', 'bar-num t', '');
      barT.append(trackT, numT);
      const barW = el('div', 'bar');
      const trackW = el('span', 'bar-track');
      const fillW = el('span', 'bar-fill w');
      trackW.appendChild(fillW);
      const numW = el('span', 'bar-num w', '');
      barW.append(trackW, numW);
      bars.append(barT, barW);
      const wVal = el('td', 'val', '—');
      const delta = el('td', 'delta num', '—');
      tr.append(name, tVal, bars, wVal, delta);

      tr.addEventListener('pointerenter', () => { if (radar) radar.highlightAxis(index); tr.classList.add('is-hl'); });
      tr.addEventListener('pointerleave', () => { if (radar) radar.highlightAxis(-1); tr.classList.remove('is-hl'); });

      dom.reportBody.appendChild(tr);
      reportRows.push({ m, tr, name, tVal, fillT, numT, barW, fillW, numW, wVal, delta });
    });
    void dom.reportBody.offsetWidth;
  }

  function fmtVal(m, v) { return Number(v).toFixed(m.decimals) + (m.unit === '%' ? '%' : ''); }

  function updateReport(target, twin) {
    reportRows.forEach((r) => {
      const m = r.m;
      r.name.textContent = state.padj && PADJ_KEYS.has(m.key) ? m.label + ' · PAdj' : m.label;
      if (!target) {
        r.tVal.textContent = '—'; r.numT.textContent = '';
        r.fillT.style.setProperty('--p', '0');
      } else {
        const tp = pctOf(target, m.key);
        r.tVal.textContent = fmtVal(m, valOf(target, m.key));
        r.numT.textContent = String(tp);
        r.fillT.style.setProperty('--p', String(tp / 99));
      }
      if (!twin) {
        r.wVal.textContent = '—'; r.numW.textContent = '';
        r.fillW.style.setProperty('--p', '0');
        r.barW.classList.add('is-empty');
        r.delta.textContent = '—';
        r.delta.className = 'delta num';
        r.delta.removeAttribute('title');
      } else {
        const wp = pctOf(twin, m.key);
        r.barW.classList.remove('is-empty');
        r.wVal.textContent = fmtVal(m, valOf(twin, m.key));
        r.numW.textContent = String(wp);
        r.fillW.style.setProperty('--p', String(wp / 99));
        if (target) {
          const d = valOf(twin, m.key) - valOf(target, m.key);
          const pd = wp - pctOf(target, m.key);
          const zero = Math.abs(d) < Math.pow(10, -m.decimals) / 2;
          r.delta.textContent = (zero ? '' : d > 0 ? '+' : '-') + Math.abs(d).toFixed(m.decimals);
          r.delta.className = 'delta num' + (pd >= 3 ? ' is-up' : pd <= -3 ? ' is-down' : '');
          r.delta.title = 'Percentile difference: ' + (pd > 0 ? '+' : '') + pd;
        }
      }
    });
    groupRows.forEach((g) => {
      const tv = target ? pillarOf(target, g.key) : null;
      const wv = twin ? pillarOf(twin, g.key) : null;
      g.gt.textContent = tv === null ? '' : String(tv);
      g.gw.textContent = wv === null ? '' : String(wv);
    });
  }

  /* ---------- Pitch zone inspector readout ---------- */
  function updateZoneReadout() {
    const i = state.zone;
    const target = state.targetId !== null ? state.byId.get(state.targetId) : null;
    const twin = state.comparedTwinId !== null ? state.byId.get(state.comparedTwinId) : null;
    dom.zrDelta.className = 'num';
    if (i < 0) {
      dom.zrName.textContent = 'Hover or click a zone';
      dom.zrTarget.textContent = '—'; dom.zrTwin.textContent = '—'; dom.zrDelta.textContent = '—';
      return;
    }
    dom.zrName.textContent = window.FootballTwinViz.zoneName(i);
    const tv = target && Array.isArray(target.pitch_zones) ? target.pitch_zones[i] * 100 : null;
    const wv = twin && Array.isArray(twin.pitch_zones) ? twin.pitch_zones[i] * 100 : null;
    dom.zrTarget.textContent = tv === null ? '—' : tv.toFixed(1) + '%';
    dom.zrTwin.textContent = wv === null ? '—' : wv.toFixed(1) + '%';
    if (tv !== null && wv !== null) {
      const d = wv - tv;
      dom.zrDelta.textContent = (d > 0 ? '+' : d < 0 ? '-' : '') + Math.abs(d).toFixed(1) + ' pp';
      dom.zrDelta.className = 'num' + (d >= 0.5 ? ' is-up' : d <= -0.5 ? ' is-down' : '');
    } else {
      dom.zrDelta.textContent = '—';
    }
  }

  /* ---------- Twin comparison sync ---------- */
  function setComparedTwin(twinId) {
    const target = state.targetId !== null ? state.byId.get(state.targetId) || null : null;
    const entry = state.twins.find((t) => t.id === twinId) || null;
    const twinPlayer = entry ? state.byId.get(entry.id) || null : null;
    state.comparedTwinId = twinPlayer ? twinPlayer.id : null;

    if (radar) radar.setTwin(twinPlayer);
    if (pitch) pitch.setTwin(twinPlayer);
    if (umap) umap.setActiveTwin(twinPlayer ? twinPlayer.id : null);
    updatePillars(target, twinPlayer);
    updateReport(target, twinPlayer);
    updateZoneReadout();

    dom.legendTwin.textContent = twinPlayer ? twinPlayer.name : 'Twin';
    setTableHeaderPlayer(dom.thTwin, twinPlayer, 'Twin');
    animateCompareScore(entry ? entry.similarity_score : null);
  }

  function syncTwinCardState() {
    twinNodes.forEach((ref, id) => {
      const locked = id === state.lockedTwinId;
      ref.btn.setAttribute('aria-pressed', String(locked));
      ref.tradeoff.hidden = !locked;
    });
  }

  function fillTradeoffList(ul, items, positive) {
    ul.textContent = '';
    if (!items.length) {
      ul.appendChild(el('li', 't-none', 'No notable gap'));
      return;
    }
    items.forEach((it) => {
      const li = el('li');
      li.append(el('span', null, it.metric), el('span', 't-delta num', (positive ? '+' : '') + it.delta_pct + ' pctl'));
      ul.appendChild(li);
    });
  }

  function buildTwinNode(id) {
    const node = dom.twinTemplate.content.cloneNode(true);
    const ref = {
      id,
      score: 0,
      _flipAnim: null,
      li: node.querySelector('.twin-item'),
      btn: node.querySelector('.twin-card'),
      swap: node.querySelector('.twin-swap'),
      rank: node.querySelector('.twin-rank'),
      name: node.querySelector('.twin-name'),
      pos: node.querySelector('.twin-pos'),
      arch: node.querySelector('.twin-arch'),
      small: node.querySelector('.twin-small'),
      gap: node.querySelector('.twin-gap'),
      team: node.querySelector('.twin-team'),
      fill: node.querySelector('.score-fill'),
      drivers: node.querySelector('.drivers'),
      scoreEl: node.querySelector('.twin-score'),
      tradeoff: node.querySelector('.tradeoff'),
      lists: node.querySelectorAll('.tradeoff-list'),
    };
    const roleRow = node.querySelector('.twin-role');
    if (roleRow && ref.pos) roleRow.insertBefore(ref.pos, roleRow.firstChild);
    ref.btn.dataset.twinId = String(id);
    ref.btn.addEventListener('pointerenter', () => setComparedTwin(id));
    ref.btn.addEventListener('pointerleave', () => setComparedTwin(state.lockedTwinId));
    ref.btn.addEventListener('focus', () => setComparedTwin(id));
    ref.btn.addEventListener('blur', () => setComparedTwin(state.lockedTwinId));
    ref.btn.addEventListener('click', () => {
      state.lockedTwinId = id;
      syncTwinCardState();
      setComparedTwin(id);
    });
    ref.btn.addEventListener('dblclick', () => promoteToTarget(id));
    ref.swap.addEventListener('click', () => promoteToTarget(id));
    return ref;
  }

  function cancelTwinFlip(ref) {
    if (ref && ref._flipAnim) {
      try { ref._flipAnim.cancel(); } catch (_) { /* noop */ }
      ref._flipAnim = null;
    }
  }

  function fillTwinNode(ref, tw, idx, isNew) {
    const cand = state.byId.get(tw.id);
    ref.li.style.setProperty('--i', String(idx));
    ref.rank.textContent = '#' + (idx + 1);
    ref.name.textContent = tw.name;
    ref.pos.textContent = tw.pos_group;
    ref.arch.textContent = tw.archetype;
    ref.small.hidden = !(typeof tw.small_sample === 'boolean' ? tw.small_sample : (cand ? isSmallSample(cand) : false));
    ref.team.textContent = tw.team + ' · ' + Math.round(tw.minutes) + ' min';
    ref.fill.style.setProperty('--score', String(clamp(tw.similarity_score / 100, 0, 1)));

    // Strict color discipline: calm editorial sage for positive gaps, muted slate for negative/neutral
    const gap = tw.avg_percentile_gap;
    ref.gap.textContent = '· Gap ' + (gap > 0 ? '+' : '') + gap.toFixed(1);
    ref.gap.title = 'Mean signed percentile difference vs target (positive = higher-output profile)';
    ref.gap.className = 'twin-gap num' + (gap > 0.05 ? ' is-up' : '');

    ref.drivers.textContent = '';
    tw.key_drivers.forEach((d) => ref.drivers.appendChild(el('span', 'driver', d.label)));

    fillTradeoffList(ref.lists[0], tw.upgrades, true);
    fillTradeoffList(ref.lists[1], tw.risks, false);

    animateNumber(ref.scoreEl, isNew ? 0 : ref.score, tw.similarity_score, '%', isNew ? 200 + idx * 14 : 185);
    ref.score = tw.similarity_score;
  }

  /** Keyed render with strictly interruptible 200ms WAAPI FLIP reordering. */
  function renderTwins(rebuild) {
    dom.scopeLabel.textContent = state.scope === 'pos' ? 'Same Position' : 'All Outfield';
    if (rebuild) {
      twinNodes.forEach((ref) => { cancelTwinFlip(ref); cancelCounter(ref.scoreEl); });
      dom.twinList.textContent = '';
      twinNodes.clear();
    }

    if (!state.twins.length) {
      twinNodes.forEach((ref) => { cancelTwinFlip(ref); cancelCounter(ref.scoreEl); });
      dom.twinList.textContent = '';
      twinNodes.clear();
      dom.twinsEmpty.hidden = false;
      setComparedTwin(null);
      return;
    }
    dom.twinsEmpty.hidden = true;

    // 1. Capture live visual screen positions (even if a card is mid-FLIP)
    const first = new Map();
    if (!rebuild) {
      twinNodes.forEach((ref, id) => {
        first.set(id, ref.li.getBoundingClientRect().top);
        cancelTwinFlip(ref);
      });
    }

    const keep = new Set(state.twins.map((t) => t.id));
    twinNodes.forEach((ref, id) => {
      if (!keep.has(id)) {
        cancelTwinFlip(ref);
        cancelCounter(ref.scoreEl);
        ref.li.remove();
        twinNodes.delete(id);
      }
    });

    state.twins.forEach((tw, idx) => {
      let ref = twinNodes.get(tw.id);
      const isNew = !ref;
      if (isNew) { ref = buildTwinNode(tw.id); twinNodes.set(tw.id, ref); }
      fillTwinNode(ref, tw, idx, isNew);
      dom.twinList.appendChild(ref.li);
    });

    // 2. Interruptible 200ms broadcast FLIP from live visual offset to new layout slot
    if (!rebuild && !prefersReduced()) {
      state.twins.forEach((tw) => {
        if (!first.has(tw.id)) return;
        const ref = twinNodes.get(tw.id);
        const dy = first.get(tw.id) - ref.li.getBoundingClientRect().top;
        if (Math.abs(dy) < 1 || typeof ref.li.animate !== 'function') return;
        const anim = ref.li.animate(
          [
            { transform: 'translateY(' + dy.toFixed(1) + 'px)' },
            { transform: 'translateY(0)' },
          ],
          { duration: 200, easing: EASE_BROADCAST }
        );
        ref._flipAnim = anim;
        anim.onfinish = () => { if (ref._flipAnim === anim) ref._flipAnim = null; };
      });
    }

    syncTwinCardState();
    setComparedTwin(state.lockedTwinId);
  }

  function recomputeTwins(rebuild) {
    const target = state.targetId !== null ? state.byId.get(state.targetId) : null;
    if (!target) return;
    state.twins = computeTwins(target);
    if (!state.twins.some((t) => t.id === state.lockedTwinId)) {
      state.lockedTwinId = state.twins.length ? state.twins[0].id : null;
    }
    if (umap) umap.setTwins(state.twins);
    renderTwins(!!rebuild);
  }

  let recomputeRaf = 0;
  function queueRecompute() {
    if (recomputeRaf) return;
    recomputeRaf = requestAnimationFrame(() => {
      recomputeRaf = 0;
      recomputeTwins(false);
    });
  }

  function selectPlayer(playerId) {
    const player = state.byId.get(playerId);
    if (!player) return;

    // Immediately interrupt any in-flight counters or queued recomputes
    if (recomputeRaf) { cancelAnimationFrame(recomputeRaf); recomputeRaf = 0; }
    cancelAllCounters();

    state.targetId = player.id;
    state.twins = computeTwins(player);
    state.lockedTwinId = state.twins.length ? state.twins[0].id : null;
    state.comparedTwinId = null;

    renderDossier(player);
    pulseDossierWipe();
    if (radar) radar.setTarget(player);
    if (pitch) {
      pitch.setTarget(player);
      if (state.view === 'pitch') pitch.replayChalk();
    }
    if (umap) umap.setSelection(player.id, state.twins);
    renderTwins(true);
  }

  function promoteToTarget(twinId) {
    withViewTransition(() => selectPlayer(twinId));
  }

  function pickDefaultPlayer() {
    const pool = state.players.filter(passesFilters);
    if (!pool.length) return null;
    for (const name of DEFAULT_PRIORITY) {
      const q = foldText(name);
      const hit = pool.find((p) => p._searchName === q || p._searchFull === q);
      if (hit) return hit;
    }
    return pool[0];
  }

  function refreshForFilterChange() {
    updateFiltersUI();
    if (umap) umap.setFilter(passesFilters);
    const current = state.targetId !== null ? state.byId.get(state.targetId) : null;
    if (!current || !passesFilters(current)) {
      const next = pickDefaultPlayer();
      if (next) selectPlayer(next.id);
      return;
    }
    recomputeTwins(false);
  }

  /* ---------- Quick Scouting Presets (inside search dropdown) ---------- */
  function buildPresets() {
    dom.presetChips.textContent = '';
    const floor = state.defaultMinMinutes;
    const reliable = state.players.filter((p) => p.minutes >= floor);
    const best = (group, scoreFn) => {
      let top = null, topScore = -Infinity;
      reliable.forEach((p) => {
        if (p.pos_group !== group) return;
        const s = scoreFn(p);
        if (s > topScore) { topScore = s; top = p; }
      });
      return top;
    };
    const presets = [
      ['Controller', best('DM/CM', (p) => (p.possession_index || 0) * 1000 + p.percentiles.passes_p90)],
      ['Creator', best('AM/W', (p) => p.percentiles.xa_p90 * 1000 + Number(p.stats.xa_p90))],
      ['Forward', best('ST', (p) => p.percentiles.npxg_p90 * 1000 + Number(p.stats.npxg_p90))],
    ];
    presets.forEach(([label, player]) => {
      if (!player) return;
      const chip = el('button', 'preset-chip');
      chip.type = 'button';
      chip.title = 'Quick preset · ' + label + ': ' + player.name;
      chip.append(document.createTextNode(label + ': '), el('b', null, player.name));
      chip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        commitSearchSelection(player);
      });
      chip.addEventListener('click', () => commitSearchSelection(player));
      dom.presetChips.appendChild(chip);
    });
  }

  /* ---------- Search ---------- */
  function isSearchOpen() {
    return Boolean(dom.searchDropdown && !dom.searchDropdown.hidden);
  }

  function closeSearch() {
    if (dom.searchDropdown) dom.searchDropdown.hidden = true;
    dom.searchInput.setAttribute('aria-expanded', 'false');
    state.searchIdx = -1;
  }

  function updateSearchHighlight() {
    dom.searchResults.querySelectorAll('li').forEach((li, i) => {
      const active = i === state.searchIdx;
      li.setAttribute('aria-selected', String(active));
      if (active) li.scrollIntoView({ block: 'nearest' });
    });
  }

  function renderSearchDropdown(query) {
    closePopovers(false);
    const q = foldText(query);
    if (dom.presetsBar) {
      dom.presetsBar.hidden = Boolean(q) || !dom.presetChips.childElementCount;
    }

    const pool = state.players.filter(passesFilters);
    const matches = !q
      ? pool.slice(0, 10)
      : pool
        .filter((p) => p._searchBlob.includes(q))
        .sort((a, b) => {
          const sa = a._searchName.startsWith(q) ? 0 : 1;
          const sb = b._searchName.startsWith(q) ? 0 : 1;
          return sa - sb || b.minutes - a.minutes;
        })
        .slice(0, 12);

    state.searchMatches = matches;
    state.searchIdx = matches.length ? 0 : -1;
    dom.searchResults.textContent = '';

    if (!matches.length) {
      const empty = el('li', null, 'No matching players in current filter');
      empty.setAttribute('aria-disabled', 'true');
      dom.searchResults.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      matches.forEach((p, idx) => {
        const li = el('li');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(idx === 0));
        li.append(
          el('span', null, p.name),
          el('span', 'sr-team num', p.team + ' · ' + p.pos_group + ' · ' + Math.round(p.minutes) + 'm')
        );
        li.addEventListener('pointerdown', (e) => { e.preventDefault(); commitSearchSelection(p); });
        frag.appendChild(li);
      });
      dom.searchResults.appendChild(frag);
    }
    dom.searchDropdown.hidden = false;
    dom.searchInput.setAttribute('aria-expanded', 'true');
  }

  function commitSearchSelection(player) {
    dom.searchInput.value = '';
    closeSearch();
    dom.searchInput.blur();
    selectPlayer(player.id);
  }

  /* ---------- Shortlist (localStorage) ---------- */
  function loadShortlist() {
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      if (!raw) return {};
      const obj = JSON.parse(raw);
      const out = {};
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach((k) => {
          const id = Number(k);
          const e = obj[k];
          if (Number.isFinite(id) && e && typeof e === 'object') {
            out[id] = {
              note: typeof e.note === 'string' ? e.note.slice(0, NOTE_MAX) : '',
              added: Number.isFinite(Number(e.added)) ? Number(e.added) : 0,
            };
          }
        });
      }
      return out;
    } catch (_) {
      return {};
    }
  }

  function saveShortlist() {
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(state.shortlist)); } catch (_) { /* storage unavailable */ }
  }

  const isSaved = (id) => Object.prototype.hasOwnProperty.call(state.shortlist, id);
  const savedIds = () => Object.keys(state.shortlist).map(Number).filter((id) => state.byId.has(id));

  function updateBookmarkUI() {
    const id = state.targetId;
    const saved = id !== null && isSaved(id);
    dom.bookmarkBtn.setAttribute('aria-pressed', String(saved));
    dom.bookmarkBtn.querySelector('.bm-icon').textContent = saved ? '★' : '☆';
    dom.bookmarkBtn.querySelector('.bm-label').textContent = saved ? 'Saved' : 'Save';
    dom.bookmarkBtn.disabled = id === null;
    dom.shortlistCount.textContent = String(savedIds().length);
  }

  function toggleBookmark(id) {
    if (id === null || id === undefined || !state.byId.has(id)) return;
    if (isSaved(id)) delete state.shortlist[id];
    else state.shortlist[id] = { note: '', added: Date.now() };
    saveShortlist();
    updateBookmarkUI();
    if (isDrawerOpen()) renderShortlist();
  }

  function renderShortlist() {
    dom.shortlistList.textContent = '';
    const ids = savedIds().sort((a, b) => state.shortlist[b].added - state.shortlist[a].added);
    dom.shortlistEmpty.hidden = ids.length > 0;
    ids.forEach((id) => {
      const p = state.byId.get(id);
      const node = dom.shortlistTemplate.content.cloneNode(true);
      node.querySelector('.sl-name').textContent = p.name;
      node.querySelector('.sl-pos').textContent = p.pos_group;
      node.querySelector('.sl-meta').textContent =
        p.team + ' · ' + archetypeOf(p) + ' · ' + Math.round(p.minutes) + ' min' + (isSmallSample(p) ? ' · small sample' : '');
      const ta = node.querySelector('.sl-note');
      ta.value = state.shortlist[id].note;
      ta.addEventListener('input', () => {
        if (!isSaved(id)) return;
        state.shortlist[id].note = ta.value.slice(0, NOTE_MAX);
        saveShortlist();
      });
      node.querySelector('.sl-open').addEventListener('click', () => { closeDrawer(); selectPlayer(id); });
      node.querySelector('.sl-remove').addEventListener('click', () => toggleBookmark(id));
      dom.shortlistList.appendChild(node);
    });
  }

  const isDrawerOpen = () => dom.drawer.classList.contains('is-open');

  function openDrawer() {
    closePopovers(false);
    closeSearch();
    drawerOpener = document.activeElement;
    renderShortlist();
    dom.drawer.inert = false;
    dom.drawer.setAttribute('aria-hidden', 'false');
    dom.drawer.classList.add('is-open');
    dom.drawerBackdrop.classList.add('is-open');
    dom.drawerClose.focus();
  }

  function closeDrawer() {
    if (!isDrawerOpen()) return;
    dom.drawer.classList.remove('is-open');
    dom.drawerBackdrop.classList.remove('is-open');
    dom.drawer.setAttribute('aria-hidden', 'true');
    dom.drawer.inert = true;
    if (drawerOpener && typeof drawerOpener.focus === 'function') drawerOpener.focus();
  }

  /* ---------- CSV export (formula-injection safe) ---------- */
  function sanitizeCsvCell(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    let str = value === null || value === undefined ? '' : String(value);
    if (/^[ \t\r]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) str = "'" + str;
    if (/[",\r\n]/.test(str)) str = '"' + str.replace(/"/g, '""') + '"';
    return str;
  }

  function downloadCsv(filename, rows) {
    const csv = rows.map((r) => r.map(sanitizeCsvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const slugOf = (name) => foldText(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player';

  function exportScoutingBriefCsv() {
    const target = state.targetId !== null ? state.byId.get(state.targetId) : null;
    if (!target || !state.meta) return;
    const metrics = state.meta.metrics;
    const scopeText = state.scope === 'pos' ? 'Same Position' : 'All Outfield';
    const w = state.weights;
    const weightsText = w.possession.toFixed(2) + '/' + w.attacking.toFixed(2) + '/' + w.defending.toFixed(2);

    const headers = [
      'Brief_Role', 'Scope', 'Min_Minutes_Filter', 'Competition_Filter', 'Archetype_Filter',
      'Weights_Poss_Att_Def', 'Defensive_Mode', 'Match_Score_Pct', 'Avg_Percentile_Gap',
      'Key_Similarity_Drivers', 'Upgrades', 'Risks', 'Player', 'Team', 'Position_Group', 'Primary_Position',
      'Archetype', 'Minutes', 'Matches', 'Small_Sample', 'npxG_per_Shot',
      'Possession_Index', 'Attacking_Index', 'Defending_Index', 'Primary_Competition', 'Competitions',
    ].concat(metrics.map((m) => m.label)).concat(metrics.map((m) => m.short_label + ' (Pctl)'));

    const fmtTrade = (arr) => arr.map((t) => t.metric + ' (' + (t.delta_pct > 0 ? '+' : '') + t.delta_pct + ')').join(' | ');

    function makeRow(role, score, gapText, driversText, upText, riskText, p) {
      return [
        role, scopeText, state.minMinutes, state.competition === 'ALL' ? 'All' : state.competition,
        state.archetype === 'ALL' ? 'All' : state.archetype, weightsText, state.padj ? 'PAdj' : 'Raw',
        score, gapText, driversText, upText, riskText,
        p.name, p.team, p.pos_group, p.primary_position, archetypeOf(p),
        Math.round(p.minutes), matchesOf(p), isSmallSample(p) ? 'Yes' : 'No',
        typeof p.npxg_per_shot === 'number' ? p.npxg_per_shot.toFixed(3) : '',
        pillarOf(p, 'possession_index'), pillarOf(p, 'attacking_index'), pillarOf(p, 'defending_index'),
        p.primary_competition || '', (p.competitions || []).join(' | '),
      ]
        .concat(metrics.map((m) => valOf(p, m.key).toFixed(m.decimals)))
        .concat(metrics.map((m) => pctOf(p, m.key)));
    }

    const rows = [headers, makeRow('Target', '100.0', '', '', '', '', target)];
    state.twins.forEach((tw, idx) => {
      const p = state.byId.get(tw.id);
      if (!p) return;
      rows.push(makeRow(
        'Twin #' + (idx + 1), tw.similarity_score.toFixed(1), tw.avg_percentile_gap.toFixed(1),
        tw.key_drivers.map((d) => d.label).join(' | '),
        fmtTrade(tw.upgrades), fmtTrade(tw.risks), p
      ));
    });
    downloadCsv('football-twin-' + slugOf(target.name) + '.csv', rows);
  }

  function exportShortlistCsv() {
    if (!state.meta) return;
    const metrics = state.meta.metrics;
    const headers = [
      'Player', 'Team', 'Position_Group', 'Primary_Position', 'Archetype', 'Competitions', 'Minutes',
      'Small_Sample', 'Possession_Index', 'Attacking_Index', 'Defending_Index', 'Analyst_Note',
    ].concat(metrics.map((m) => m.label));
    const rows = [headers];
    savedIds().sort((a, b) => state.shortlist[b].added - state.shortlist[a].added).forEach((id) => {
      const p = state.byId.get(id);
      rows.push([
        p.name, p.team, p.pos_group, p.primary_position, archetypeOf(p), (p.competitions || []).join(' | '),
        Math.round(p.minutes), isSmallSample(p) ? 'Yes' : 'No',
        pillarOf(p, 'possession_index'), pillarOf(p, 'attacking_index'), pillarOf(p, 'defending_index'),
        state.shortlist[id].note,
      ].concat(metrics.map((m) => valOf(p, m.key).toFixed(m.decimals))));
    });
    downloadCsv('football-twin-shortlist.csv', rows);
  }

  /* ---------- View switching ---------- */
  function setView(nextView) {
    if (nextView === state.view) return;
    const idx = VIEWS.indexOf(nextView);
    if (idx < 0) return;
    withViewTransition(() => {
      state.view = nextView;
      dom.stageBody.dataset.view = nextView;
      dom.viewTabs.style.setProperty('--i', String(idx));
      dom.viewTabs.querySelectorAll('.tab').forEach((t) => {
        const active = t.dataset.view === nextView;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
    });
    if (pitch && nextView === 'pitch') requestAnimationFrame(() => pitch.replayChalk());
    if (umap && nextView === 'umap') requestAnimationFrame(() => umap.redraw());
  }

  /* ---------- Event wiring ---------- */
  function setActiveToggle(group, selector, activeBtn, attr) {
    group.querySelectorAll(selector).forEach((b) => {
      const active = b === activeBtn;
      b.classList.toggle('is-active', active);
      b.setAttribute(attr, String(active));
    });
  }

  function isTextEntry(node) {
    if (!node) return false;
    if (node.tagName === 'TEXTAREA' || node.tagName === 'SELECT') return true;
    return node.tagName === 'INPUT' && node.type !== 'range' && node.type !== 'checkbox';
  }

  function updateLabUI() {
    ['possession', 'attacking', 'defending'].forEach((k) => {
      $('wo-' + k).textContent = state.weights[k].toFixed(2) + '×';
    });
    const custom = Object.keys(state.weights).some((k) => Math.abs(state.weights[k] - 1) > 1e-9);
    dom.labReset.disabled = !custom;
    if (dom.weightsDot) dom.weightsDot.hidden = !custom;
    if (dom.weightsBtn) dom.weightsBtn.classList.toggle('has-active', custom);
  }

  function wireControls() {
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (isFiltersOpen() || isWeightsOpen()) {
          e.preventDefault();
          closePopovers(true);
          return;
        }
        if (isSearchOpen()) {
          e.preventDefault();
          closeSearch();
          if (document.activeElement === dom.searchInput) dom.searchInput.blur();
          return;
        }
        if (isDrawerOpen()) {
          closeDrawer();
          return;
        }
      }
      if (isTextEntry(document.activeElement) || dom.methodDialog.open) return;
      if (e.key === '/') {
        e.preventDefault();
        dom.searchInput.focus();
        dom.searchInput.select();
        renderSearchDropdown(dom.searchInput.value);
      } else if (e.key >= '1' && e.key <= '4') {
        setView(VIEWS[Number(e.key) - 1]);
      } else if (e.key === 's' || e.key === 'S') {
        toggleBookmark(state.targetId);
      }
    });

    // Search input & presets dropdown
    dom.searchInput.addEventListener('focus', () => renderSearchDropdown(dom.searchInput.value));
    dom.searchInput.addEventListener('input', () => renderSearchDropdown(dom.searchInput.value));
    dom.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); dom.searchInput.blur(); return; }
      if (!state.searchMatches.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.searchIdx = (state.searchIdx + 1) % state.searchMatches.length;
        updateSearchHighlight();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.searchIdx = (state.searchIdx - 1 + state.searchMatches.length) % state.searchMatches.length;
        updateSearchHighlight();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = state.searchMatches[Math.max(0, state.searchIdx)];
        if (chosen) commitSearchSelection(chosen);
      }
    });

    // Anchored Popover Triggers & Outside Click Dismissal
    dom.filtersBtn.addEventListener('click', () => togglePopover('filters'));
    dom.weightsBtn.addEventListener('click', () => togglePopover('weights'));
    dom.filtersReset.addEventListener('click', resetAllFilters);

    document.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Node)) return;
      if (isSearchOpen() && !dom.searchWrap.contains(e.target)) closeSearch();
      if (isFiltersOpen() && !dom.filtersAnchor.contains(e.target)) closePopovers(false);
      if (isWeightsOpen() && !dom.weightsAnchor.contains(e.target)) closePopovers(false);
    });

    // Filters inside Filters Popover
    dom.positionPills.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.pill') : null;
      if (!btn || !btn.dataset.pos) return;
      state.posFilter = btn.dataset.pos;
      setActiveToggle(dom.positionPills, '.pill', btn, 'aria-pressed');
      refreshForFilterChange();
    });

    dom.minutesPills.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.pill') : null;
      if (!btn || !btn.dataset.min) return;
      state.minMinutes = Number(btn.dataset.min) || state.defaultMinMinutes;
      setActiveToggle(dom.minutesPills, '.pill', btn, 'aria-pressed');
      refreshForFilterChange();
    });

    dom.competitionFilter.addEventListener('change', () => {
      state.competition = dom.competitionFilter.value;
      refreshForFilterChange();
    });
    dom.archetypeFilter.addEventListener('change', () => {
      state.archetype = dom.archetypeFilter.value;
      refreshForFilterChange();
    });

    dom.scopeToggle.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.scope-btn') : null;
      if (!btn || !btn.dataset.scope || btn.dataset.scope === state.scope) return;
      state.scope = btn.dataset.scope;
      setActiveToggle(dom.scopeToggle, '.scope-btn', btn, 'aria-checked');
      refreshForFilterChange();
    });

    // Scouting Lab Sliders inside Weights Popover
    ['possession', 'attacking', 'defending'].forEach((k) => {
      const input = $('w-' + k);
      input.addEventListener('input', () => {
        state.weights[k] = clamp(Number(input.value) || 1, 0.5, 2);
        updateLabUI();
        queueRecompute();
      });
    });
    dom.labReset.addEventListener('click', () => {
      ['possession', 'attacking', 'defending'].forEach((k) => { state.weights[k] = 1; $('w-' + k).value = '1'; });
      updateLabUI();
      queueRecompute();
    });

    // Raw / PAdj Toggle
    dom.padjToggle.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.seg-btn') : null;
      if (!btn || btn.disabled) return;
      const next = btn.dataset.padj === '1';
      if (next === state.padj) return;
      state.padj = next;
      setActiveToggle(dom.padjToggle, '.seg-btn', btn, 'aria-pressed');
      dom.pillarDefLabel.textContent = next ? 'Defending · PAdj' : 'Defending';
      dom.reportNote.textContent = next
        ? '· defensive metrics are possession-adjusted (PAdj)'
        : '· hover a row to highlight its radar axis';
      if (radar) radar.refresh();
      recomputeTwins(false);
    });

    // Booth / Paper Theme Toggle
    if (dom.themeToggle) {
      dom.themeToggle.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('.seg-btn') : null;
        if (!btn || !btn.dataset.themeVal || btn.dataset.themeVal === state.theme) return;
        applyTheme(btn.dataset.themeVal, true);
      });
    }

    dom.viewTabs.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.tab') : null;
      if (btn && btn.dataset.view) setView(btn.dataset.view);
    });

    dom.pitchModes.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('.seg-btn') : null;
      if (!btn || !btn.dataset.mode || !pitch) return;
      pitch.setMode(btn.dataset.mode);
      setActiveToggle(dom.pitchModes, '.seg-btn', btn, 'aria-pressed');
    });

    dom.bookmarkBtn.addEventListener('click', () => toggleBookmark(state.targetId));
    dom.openShortlist.addEventListener('click', openDrawer);
    dom.drawerClose.addEventListener('click', closeDrawer);
    dom.drawerBackdrop.addEventListener('click', closeDrawer);
    dom.shortlistExport.addEventListener('click', exportShortlistCsv);

    dom.openMethod.addEventListener('click', () => {
      closePopovers(false);
      closeSearch();
      if (typeof dom.methodDialog.showModal === 'function') dom.methodDialog.showModal();
      else dom.methodDialog.setAttribute('open', '');
    });
    dom.methodClose.addEventListener('click', () => dom.methodDialog.close());
    dom.methodDialog.addEventListener('click', (e) => { if (e.target === dom.methodDialog) dom.methodDialog.close(); });

    dom.exportBtn.addEventListener('click', exportScoutingBriefCsv);
  }

  /* ---------- Bootstrap ---------- */
  function showLoadError(message) {
    dom.dashboard.dataset.state = 'error';
    dom.loadError.textContent = message;
    dom.loadError.hidden = false;
  }

  function populateSelect(select, values) {
    values.forEach((v) => {
      const opt = el('option', null, v);
      opt.value = v;
      select.appendChild(opt);
    });
  }

  async function init() {
    dom.drawer.inert = true;
    applyTheme(loadTheme(), false);
    wireControls();

    if (!window.FootballTwinViz) {
      showLoadError('Visualization module (viz.js) failed to load.');
      return;
    }

    let payload;
    try {
      const res = await fetch(DATA_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      payload = await res.json();
    } catch (err) {
      showLoadError(
        'Could not load web/data/players_scouting.json (' + err.message +
        '). Run python pipeline/fetch_data.py, python pipeline/build_profiles.py, and python pipeline/compute_twins.py first.'
      );
      return;
    }

    if (!payload || !Array.isArray(payload.players) || !payload.players.length) {
      showLoadError('Dataset is empty. Re-run pipeline/compute_twins.py to generate player profiles.');
      return;
    }

    state.meta = payload.meta;
    state.defaultMinMinutes = payload.meta.default_min_minutes || 270;
    state.minMinutes = state.defaultMinMinutes;
    dom.minutesPills.querySelectorAll('.pill').forEach((b) => {
      const active = Number(b.dataset.min) === state.minMinutes;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });

    state.players = payload.players.map((p) => {
      const nameFold = foldText(p.name);
      const fullFold = foldText(p.full_name);
      return Object.assign({}, p, {
        _searchName: nameFold,
        _searchFull: fullFold,
        _searchBlob: nameFold + ' ' + fullFold + ' ' + foldText(p.team) + ' ' + foldText(p.primary_position) + ' ' + foldText(p.archetype),
      });
    });
    state.byId = new Map(state.players.map((p) => [p.id, p]));
    state.hasPadj = state.players.every((p) => p.padj_metrics && p.padj_percentiles);
    if (!state.hasPadj) {
      dom.padjToggle.querySelectorAll('.seg-btn').forEach((b) => {
        if (b.dataset.padj === '1') { b.disabled = true; b.title = 'Rebuild the dataset with the latest pipeline to enable PAdj'; }
      });
    }

    const comps = Array.isArray(state.meta.competitions) && state.meta.competitions.length
      ? state.meta.competitions
      : Array.from(new Set(state.players.flatMap((p) => p.competitions || [])));
    populateSelect(dom.competitionFilter, comps);
    populateSelect(dom.archetypeFilter, Array.from(new Set(state.players.map((p) => p.archetype).filter(Boolean))).sort());

    state.shortlist = loadShortlist();
    updateFiltersUI();
    updateLabUI();
    buildReport();
    buildPresets();

    radar = window.FootballTwinViz.createRadar(dom.radarContainer, {
      metrics: state.meta.metrics,
      pct: (p, m) => pctOf(p, m.key),
      val: (p, m) => valOf(p, m.key),
      onAxisHover: (i) => reportRows.forEach((r, j) => r.tr.classList.toggle('is-hl', j === i)),
    });
    pitch = window.FootballTwinViz.createPitch(dom.pitchContainer, {
      onZone: (i) => { state.zone = i; updateZoneReadout(); },
    });
    umap = window.FootballTwinViz.createUmap(dom.umapCanvas, dom.umapContainer, {
      onSelect: (p) => selectPlayer(p.id),
      onHover: () => {},
    });
    umap.setData(state.players);
    umap.setFilter(passesFilters);

    const initial = pickDefaultPlayer() || state.players[0];
    if (initial) selectPlayer(initial.id);
    updateBookmarkUI();

    dom.dashboard.dataset.state = 'ready';
  }

  init();
})();

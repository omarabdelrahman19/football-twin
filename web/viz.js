/* Football Twin — visualizations (vanilla JS, zero libraries).
 *   FootballTwinViz.createRadar(container, opts)                -> SVG percentile radar (cross-highlight capable)
 *   FootballTwinViz.createPitch(container, opts)                -> SVG 18-zone pitch heatmap + 280ms chalk draw
 *   FootballTwinViz.createUmap(canvas, container, opts)         -> Canvas "Style Universe"
 * Matte editorial styling: flat fills, hairlines, zero neon glow. All DOM built with
 * createElementNS / createElement / textContent; zero innerHTML anywhere. */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const FONT = '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif';
  const EASE_BROADCAST = 'cubic-bezier(0.16, 1, 0.3, 1)';

  const PALETTES = Object.freeze({
    booth: Object.freeze({
      target: '#3B82F6',
      targetFill: 'rgba(59, 130, 246, 0.19)',
      twin: '#F43F5E',
      twinFill: 'rgba(244, 63, 94, 0.13)',
      twinPillText: '#FDA4AF',
      text: '#F0F4F8',
      radarLabel: '#9BA7B4',
      muted: '#8B949E',
      dim: '#5E6672',
      bg: '#0A0E14',
      panel: '#161C26',
      line: '#232A36',
      ringOuter: '#353F50',
      pitchLine: '#4A5464',
      pitchDash: '#677284',
      grid: '#161C25',
      gridAxis: '#1F2734',
      hoverRing: '#FFFFFF',
      hoverBorder: '#4A5568',
      centroidVis: 'rgba(139, 148, 158, 0.45)',
      centroidDim: 'rgba(139, 148, 158, 0.26)',
      centroidGhost: 'rgba(139, 148, 158, 0.16)',
      targetCross: 'rgba(59, 130, 246, 0.12)',
      targetTick: 'rgba(59, 130, 246, 0.30)',
      targetLead: 'rgba(59, 130, 246, 0.52)',
      twinLead: 'rgba(244, 63, 94, 0.46)',
    }),
    paper: Object.freeze({
      target: '#1D4ED8',
      targetFill: 'rgba(29, 78, 216, 0.14)',
      twin: '#BE123C',
      twinFill: 'rgba(190, 18, 60, 0.11)',
      twinPillText: '#BE123C',
      text: '#0F172A',
      radarLabel: '#475569',
      muted: '#526071',
      dim: '#7B8794',
      bg: '#F2EFE7',
      panel: '#FFFFFF',
      line: '#D5D0C5',
      ringOuter: '#B5AFA2',
      pitchLine: '#7C8594',
      pitchDash: '#9AA2AE',
      grid: '#E4E0D6',
      gridAxis: '#D3CEC2',
      hoverRing: '#0F172A',
      hoverBorder: '#64748B',
      centroidVis: 'rgba(82, 96, 113, 0.52)',
      centroidDim: 'rgba(82, 96, 113, 0.30)',
      centroidGhost: 'rgba(82, 96, 113, 0.18)',
      targetCross: 'rgba(29, 78, 216, 0.13)',
      targetTick: 'rgba(29, 78, 216, 0.34)',
      targetLead: 'rgba(29, 78, 216, 0.52)',
      twinLead: 'rgba(190, 18, 60, 0.48)',
    }),
  });

  function getPalette() {
    return document.documentElement.dataset.theme === 'paper' ? PALETTES.paper : PALETTES.booth;
  }

  const BUCKET_COLORS = Object.freeze({
    'CB': '#5D7A9E',
    'FB': '#2F9A8A',
    'DM/CM': '#839E3B',
    'AM/W': '#B5679B',
    'ST': '#CF6A42',
  });
  const BUCKET_CENTROID_LABELS = Object.freeze({
    'CB': 'CENTRE-BACKS',
    'FB': 'FULL-BACKS',
    'DM/CM': 'MIDFIELDERS',
    'AM/W': 'WINGERS / #10s',
    'ST': 'STRIKERS',
  });
  const ARCHETYPE_COLORS = Object.freeze({
    // CB
    'Ball-Playing CB': '#4A7EE3',
    'Carrying / Wide CB': '#3898AD',
    'Front-Foot Stopper': '#6D7D91',
    'Deep Cover Defender': '#526275',
    // FB
    'Wing-Back Creator': '#22A3B5',
    'Direct Overlapping FB': '#2F9A8A',
    'Inverted/Attacking FB': '#48A662',
    'Lockdown Defensive FB': '#43707E',
    // DM/CM
    'Deep-Lying Progressor': '#74A339',
    'Advanced Midfield Creator': '#B8A038',
    'Press-Resistant Carrier': '#5A9449',
    'Box-to-Box Presser': '#8FA348',
    'Ball-Winning Anchor': '#6F8048',
    // AM/W
    'Half-Space Creator': '#B86AA6',
    'Direct Dribbler': '#D17A4B',
    'Inside Goal Threat': '#C95B69',
    'High-Pressing Winger': '#966CA8',
    // ST
    'Poacher / Box Striker': '#CF6A42',
    'Link-Up Forward': '#CF9240',
    'Mobile Channel Runner': '#BD524D',
    'Pressing Forward': '#A87548',
  });
  const ARCHETYPE_FALLBACK_PALETTE = [
    '#4A7EE3', '#2F9A8A', '#839E3B', '#B8A038', '#D17A4B',
    '#B5679B', '#3898AD', '#C95B69', '#6D7D91', '#48A662',
  ];
  const FALLBACK_COLOR = '#7A8594';

  function archetypeColor(arch) {
    if (!arch) return FALLBACK_COLOR;
    if (ARCHETYPE_COLORS[arch]) return ARCHETYPE_COLORS[arch];
    let h = 0;
    for (let i = 0; i < arch.length; i++) h = ((h << 5) - h + arch.charCodeAt(i)) | 0;
    return ARCHETYPE_FALLBACK_PALETTE[Math.abs(h) % ARCHETYPE_FALLBACK_PALETTE.length];
  }

  const ZONE_COLS = 6, ZONE_ROWS = 3;
  const ZONE_ROW_NAMES = ['Left channel', 'Central channel', 'Right channel'];
  const ZONE_COL_NAMES = ['Own box', 'Defensive third', 'Defensive midfield', 'Attacking midfield', 'Attacking third', 'Opposition box'];
  function zoneName(i) {
    return ZONE_ROW_NAMES[Math.floor(i / ZONE_COLS)] + ' · ' + ZONE_COL_NAMES[i % ZONE_COLS];
  }

  const reducedMotionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  const prefersReduced = () => reducedMotionMQ.matches;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  /* ---------- Snappy Spring-physics scalar (semi-implicit Euler, sub-stepped) ---------- */
  class Spring {
    constructor(value = 0, stiffness = 260, damping = 28) {
      this.x = value; this.t = value; this.v = 0;
      this.k = stiffness; this.c = damping;
    }
    set(target, snap) {
      this.t = target;
      if (snap) { this.x = target; this.v = 0; }
    }
    step(dt) {
      const n = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        this.v += (this.k * (this.t - this.x) - this.c * this.v) * h;
        this.x += this.v * h;
      }
      if (this.settled) { this.x = this.t; this.v = 0; }
    }
    get settled() {
      return Math.abs(this.t - this.x) < 1e-3 && Math.abs(this.v) < 1e-3;
    }
  }

  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    if (attrs) for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]));
    return el;
  }

  function makeTooltip(container) {
    const tip = document.createElement('div');
    tip.className = 'tooltip';
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');
    const name = document.createElement('strong');
    name.className = 'tt-name';
    const meta = document.createElement('span');
    meta.className = 'tt-meta micro';
    tip.append(name, meta);
    container.appendChild(tip);
    return {
      el: tip,
      show(title, line, x, y) {
        name.textContent = title;
        meta.textContent = line;
        tip.hidden = false;
        const cw = container.clientWidth, ch = container.clientHeight;
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        let tx = x + 14, ty = y + 14;
        if (tx + tw > cw - 4) tx = x - tw - 14;
        if (ty + th > ch - 4) ty = y - th - 14;
        tip.style.transform = 'translate3d(' + Math.max(4, tx) + 'px,' + Math.max(4, ty) + 'px,0)';
      },
      hide() { tip.hidden = true; },
    };
  }

  /* =====================================================================
   *  RADAR
   *  options: { metrics, pct(player, metric), val(player, metric), onAxisHover(index | -1) }
   * ===================================================================== */
  function createRadar(container, options) {
    const metrics = options.metrics;
    const pctOf = options.pct || ((p, m) => p.percentiles[m.key]);
    const valOf = options.val || ((p, m) => Number(p.stats[m.key]));
    const onAxisHover = options.onAxisHover || function () {};
    const n = metrics.length;
    const W = 560, H = 448, CX = 272, CY = 224, R = 152;
    const RINGS = [25, 50, 75, 99];
    const DOT_R = 3.5, DOT_R_HL = 5.8;

    const angle = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const pt = (i, pct) => {
      const rr = (R * clamp(pct, 0, 99)) / 99;
      return [CX + rr * Math.cos(angle(i)), CY + rr * Math.sin(angle(i))];
    };

    container.textContent = '';
    const tooltip = makeTooltip(container);
    let pal = getPalette();

    const svg = svgEl('svg', {
      viewBox: '0 0 ' + W + ' ' + H, role: 'img',
      'aria-label': 'Percentile radar chart comparing the target player and the selected twin',
    });

    const grid = svgEl('g');
    const ringPolys = [], ringLabels = [];
    RINGS.forEach((p) => {
      const points = metrics.map((_, i) => pt(i, p).map((v) => v.toFixed(1)).join(',')).join(' ');
      const poly = svgEl('polygon', {
        points, fill: 'none', stroke: p === 99 ? pal.ringOuter : pal.line, 'stroke-width': 1,
      });
      ringPolys.push({ p, poly });
      grid.appendChild(poly);
      const [lx, ly] = pt(0, p);
      const t = svgEl('text', { x: lx + 5, y: ly + 3, fill: pal.dim, 'font-size': 10.5, 'font-family': FONT });
      t.style.fontVariantNumeric = 'tabular-nums';
      t.textContent = String(p);
      ringLabels.push(t);
      grid.appendChild(t);
    });

    const axisLines = [], axisLabels = [];
    metrics.forEach((m, i) => {
      const [x2, y2] = pt(i, 99);
      const ln = svgEl('line', { x1: CX, y1: CY, x2, y2, stroke: pal.line, 'stroke-width': 1 });
      axisLines.push(ln);
      grid.appendChild(ln);
      const c = Math.cos(angle(i)), s = Math.sin(angle(i));
      const anchor = c > 0.3 ? 'start' : c < -0.3 ? 'end' : 'middle';
      const label = svgEl('text', {
        x: CX + (R + 15) * c,
        y: CY + (R + 15) * s + (s > 0.3 ? 11 : s < -0.3 ? -3 : 4.5),
        'text-anchor': anchor, fill: pal.radarLabel, 'font-size': 15.5, 'font-weight': 500, 'font-family': FONT,
      });
      label.textContent = m.short_label;
      axisLabels.push(label);
      grid.appendChild(label);
    });
    svg.appendChild(grid);

    const twinPoly = svgEl('polygon', {
      fill: pal.twinFill, stroke: pal.twin, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-dasharray': '6 4', opacity: 0,
    });
    const targetPoly = svgEl('polygon', {
      fill: pal.targetFill, stroke: pal.target, 'stroke-width': 2.2,
      'stroke-linejoin': 'round', opacity: 0,
    });
    svg.append(twinPoly, targetPoly);

    const targetDots = [], twinDots = [], hitTargets = [], hitTwins = [];
    const dotLayer = svgEl('g'), hitLayer = svgEl('g');
    metrics.forEach(() => {
      const td = svgEl('circle', { r: DOT_R, fill: pal.panel, stroke: pal.target, 'stroke-width': 2, opacity: 0 });
      const wd = svgEl('circle', { r: DOT_R, fill: pal.panel, stroke: pal.twin, 'stroke-width': 2, opacity: 0 });
      targetDots.push(td); twinDots.push(wd);
      dotLayer.append(wd, td);
    });
    svg.appendChild(dotLayer);

    let target = null, twin = null;
    let hlIndex = -1;

    function highlightAxis(idx) {
      hlIndex = idx;
      axisLines.forEach((ln, j) => {
        ln.setAttribute('stroke', j === idx ? pal.muted : pal.line);
        ln.setAttribute('stroke-width', j === idx ? 2 : 1);
      });
      axisLabels.forEach((t, j) => {
        t.setAttribute('fill', j === idx ? pal.text : pal.radarLabel);
        t.setAttribute('font-weight', j === idx ? 700 : 500);
      });
      targetDots.forEach((d, j) => d.setAttribute('r', j === idx ? DOT_R_HL : DOT_R));
      twinDots.forEach((d, j) => d.setAttribute('r', j === idx ? DOT_R_HL : DOT_R));
    }

    function applyTheme() {
      pal = getPalette();
      ringPolys.forEach(({ p, poly }) => poly.setAttribute('stroke', p === 99 ? pal.ringOuter : pal.line));
      ringLabels.forEach((t) => t.setAttribute('fill', pal.dim));
      twinPoly.setAttribute('fill', pal.twinFill);
      twinPoly.setAttribute('stroke', pal.twin);
      targetPoly.setAttribute('fill', pal.targetFill);
      targetPoly.setAttribute('stroke', pal.target);
      targetDots.forEach((d) => { d.setAttribute('fill', pal.panel); d.setAttribute('stroke', pal.target); });
      twinDots.forEach((d) => { d.setAttribute('fill', pal.panel); d.setAttribute('stroke', pal.twin); });
      highlightAxis(hlIndex);
    }

    metrics.forEach((m, i) => {
      [['target', hitTargets], ['twin', hitTwins]].forEach(([who, arr]) => {
        const h = svgEl('circle', { r: 12, fill: 'transparent', 'pointer-events': 'none', cursor: 'crosshair' });
        h.addEventListener('pointerenter', (e) => { highlightAxis(i); onAxisHover(i); showTip(e, who, i); });
        h.addEventListener('pointermove', (e) => showTip(e, who, i));
        h.addEventListener('pointerleave', () => { highlightAxis(-1); onAxisHover(-1); tooltip.hide(); });
        arr.push(h);
        hitLayer.appendChild(h);
      });
    });
    svg.appendChild(hitLayer);
    container.insertBefore(svg, tooltip.el);

    function showTip(e, who, i) {
      const p = who === 'target' ? target : twin;
      if (!p) return;
      const m = metrics[i];
      const rect = container.getBoundingClientRect();
      tooltip.show(
        p.name + ' · ' + m.label,
        valOf(p, m).toFixed(m.decimals) + ' ' + m.unit + ' · P' + pctOf(p, m) + ' in ' + p.pos_group,
        e.clientX - rect.left, e.clientY - rect.top
      );
    }

    // Snappy, critically-damped analyst springs (~200ms settle, zero floaty bounce)
    const tSprings = metrics.map(() => new Spring(0, 285, 30));
    const wSprings = metrics.map(() => new Spring(0, 285, 30));
    const tAlpha = new Spring(0, 260, 28);
    const wAlpha = new Spring(0, 260, 28);

    let raf = 0, last = 0, destroyed = false;

    function render() {
      const tp = [], wp = [];
      for (let i = 0; i < n; i++) {
        const a = pt(i, tSprings[i].x), b = pt(i, wSprings[i].x);
        tp.push(a[0].toFixed(1) + ',' + a[1].toFixed(1));
        wp.push(b[0].toFixed(1) + ',' + b[1].toFixed(1));
        targetDots[i].setAttribute('cx', a[0].toFixed(1));
        targetDots[i].setAttribute('cy', a[1].toFixed(1));
        twinDots[i].setAttribute('cx', b[0].toFixed(1));
        twinDots[i].setAttribute('cy', b[1].toFixed(1));
        hitTargets[i].setAttribute('cx', a[0].toFixed(1));
        hitTargets[i].setAttribute('cy', a[1].toFixed(1));
        hitTwins[i].setAttribute('cx', b[0].toFixed(1));
        hitTwins[i].setAttribute('cy', b[1].toFixed(1));
      }
      targetPoly.setAttribute('points', tp.join(' '));
      twinPoly.setAttribute('points', wp.join(' '));
      const ta = clamp(tAlpha.x, 0, 1), wa = clamp(wAlpha.x, 0, 1);
      targetPoly.setAttribute('opacity', ta.toFixed(3));
      twinPoly.setAttribute('opacity', wa.toFixed(3));
      for (let i = 0; i < n; i++) {
        targetDots[i].setAttribute('opacity', ta.toFixed(3));
        twinDots[i].setAttribute('opacity', wa.toFixed(3));
      }
    }

    function frame(ts) {
      raf = 0;
      if (destroyed) return;
      const dt = last ? Math.min((ts - last) / 1000, 0.04) : 1 / 60;
      last = ts;
      let moving = false;
      const all = tSprings.concat(wSprings, [tAlpha, wAlpha]);
      for (const s of all) {
        if (!s.settled) { s.step(dt); moving = true; }
      }
      render();
      if (moving) raf = requestAnimationFrame(frame);
      else last = 0;
    }

    // Strictly interruptible kick: cancels any pending frame & resets frame delta immediately
    function interruptAndKick(snap) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      last = 0;
      if (snap) { render(); return; }
      if (!destroyed) raf = requestAnimationFrame(frame);
    }

    function applyHitState() {
      hitTargets.forEach((h) => h.setAttribute('pointer-events', target ? 'all' : 'none'));
      hitTwins.forEach((h) => h.setAttribute('pointer-events', twin ? 'all' : 'none'));
    }

    function applyTarget(snap) {
      metrics.forEach((m, i) => tSprings[i].set(target ? pctOf(target, m) : 0, snap));
      tAlpha.set(target ? 1 : 0, snap);
    }
    function applyTwin(snap, growFromTarget) {
      metrics.forEach((m, i) => {
        if (twin) {
          if (growFromTarget && !snap) wSprings[i].set(tSprings[i].x, true);
          wSprings[i].set(pctOf(twin, m), snap);
        } else {
          wSprings[i].set(wSprings[i].t, snap);
        }
      });
      wAlpha.set(twin ? 1 : 0, snap);
    }

    render();

    return {
      setTarget(player) {
        target = player || null;
        const snap = prefersReduced();
        applyTarget(snap);
        applyHitState();
        tooltip.hide();
        interruptAndKick(snap);
      },
      setTwin(player) {
        const had = !!twin;
        twin = player || null;
        const snap = prefersReduced();
        applyTwin(snap, !had);
        applyHitState();
        tooltip.hide();
        interruptAndKick(snap);
      },
      /** Re-read values through the accessors (e.g. Raw <-> PAdj switch) and morph. */
      refresh() {
        const snap = prefersReduced();
        applyTarget(snap);
        applyTwin(snap, false);
        tooltip.hide();
        interruptAndKick(snap);
      },
      setTheme: applyTheme,
      highlightAxis,
      destroy() {
        destroyed = true;
        if (raf) cancelAnimationFrame(raf);
        container.textContent = '';
      },
    };
  }

  /* =====================================================================
   *  PITCH — 18-zone (6 x 3) action-density heatmap + 280ms chalk draw
   *  options: { onZone(index | -1) }
   * ===================================================================== */
  function createPitch(container, options) {
    const opts = options || {};
    const onZone = opts.onZone || function () {};
    const COLS = ZONE_COLS, ROWS = ZONE_ROWS;
    const ZW = 120 / COLS, ZH = 80 / ROWS;
    container.textContent = '';

    let pal = getPalette();
    let hoverZone = -1, pinnedZone = -1;
    const slotList = [];
    let chalkAnims = [];

    const effectiveZone = () => (hoverZone >= 0 ? hoverZone : pinnedZone);
    function syncHighlights() {
      const z = effectiveZone();
      slotList.forEach((s) => {
        if (z < 0) { s.hl.setAttribute('opacity', '0'); return; }
        s.hl.setAttribute('x', String((z % COLS) * ZW));
        s.hl.setAttribute('y', String(Math.floor(z / COLS) * ZH));
        s.hl.setAttribute('opacity', '1');
      });
      onZone(z);
    }

    function buildSlot(who) {
      const slot = document.createElement('div');
      slot.className = 'pitch-slot';

      const cap = document.createElement('div');
      cap.className = 'pitch-cap';
      const dot = document.createElement('i');
      dot.className = 'dot ' + (who === 'target' ? 'dot-target' : 'dot-twin');
      const tag = document.createElement('span');
      tag.className = 'micro';
      tag.textContent = who === 'target' ? 'Target' : 'Twin';
      const nm = document.createElement('span');
      cap.append(dot, tag, nm);

      const svg = svgEl('svg', {
        viewBox: '-4 -4 128 92', class: 'pitch-svg', role: 'img',
        'aria-label': '18-zone action density heatmap for the ' + who + ' player',
      });

      const fillColor = who === 'target' ? pal.target : pal.twin;
      const zones = [], labels = [];
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const idx = r * COLS + c;
          const g = svgEl('g');
          const rect = svgEl('rect', { x: c * ZW, y: r * ZH, width: ZW, height: ZH, fill: fillColor, class: 'pitch-zone' });
          rect.style.opacity = '0';
          rect.addEventListener('pointerenter', () => { hoverZone = idx; syncHighlights(); });
          rect.addEventListener('pointerleave', () => { hoverZone = -1; syncHighlights(); });
          rect.addEventListener('click', () => { pinnedZone = pinnedZone === idx ? -1 : idx; syncHighlights(); });
          const txt = svgEl('text', {
            x: c * ZW + ZW / 2, y: r * ZH + ZH / 2 + 1.4, 'text-anchor': 'middle',
            fill: pal.text, 'font-size': 4.2, 'font-weight': 700, 'font-family': FONT,
            'pointer-events': 'none',
          });
          txt.style.fontVariantNumeric = 'tabular-nums';
          g.append(rect, txt);
          svg.appendChild(g);
          zones.push(rect); labels.push(txt);
        }
      }

      // Pitch markings (with pathLength="1" for crisp 280ms interruptible chalk-line draw).
      const chalkAttr = {
        fill: 'none', stroke: pal.pitchLine, 'stroke-width': 0.38,
        pathLength: 1, class: 'pitch-chalk', 'pointer-events': 'none',
      };
      const chalkLines = [
        svgEl('rect', Object.assign({ x: 0, y: 0, width: 120, height: 80 }, chalkAttr)),
        svgEl('line', Object.assign({ x1: 60, y1: 0, x2: 60, y2: 80 }, chalkAttr)),
        svgEl('circle', Object.assign({ cx: 60, cy: 40, r: 10 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: 0, y: 18, width: 18, height: 44 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: 102, y: 18, width: 18, height: 44 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: 0, y: 30, width: 6, height: 20 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: 114, y: 30, width: 6, height: 20 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: -2, y: 36, width: 2, height: 8 }, chalkAttr)),
        svgEl('rect', Object.assign({ x: 120, y: 36, width: 2, height: 8 }, chalkAttr)),
        svgEl('path', Object.assign({ d: 'M18 32 A10 10 0 0 1 18 48' }, chalkAttr)),
        svgEl('path', Object.assign({ d: 'M102 48 A10 10 0 0 1 102 32' }, chalkAttr)),
      ];
      const chalkSpots = [
        svgEl('circle', { cx: 60, cy: 40, r: 0.6, fill: pal.pitchLine, 'pointer-events': 'none' }),
        svgEl('circle', { cx: 12, cy: 40, r: 0.6, fill: pal.pitchLine, 'pointer-events': 'none' }),
        svgEl('circle', { cx: 108, cy: 40, r: 0.6, fill: pal.pitchLine, 'pointer-events': 'none' }),
      ];
      const marks = svgEl('g');
      chalkLines.forEach((elNode) => marks.appendChild(elNode));
      chalkSpots.forEach((elNode) => marks.appendChild(elNode));
      svg.appendChild(marks);

      // Zone dividers (dashed hairlines).
      const dashLines = [];
      const dash = { stroke: pal.pitchDash, 'stroke-width': 0.2, 'stroke-dasharray': '1.2 1.6', 'pointer-events': 'none' };
      for (let c = 1; c < COLS; c++) {
        const dl = svgEl('line', Object.assign({ x1: c * ZW, y1: 0, x2: c * ZW, y2: 80 }, dash));
        dashLines.push(dl);
        svg.appendChild(dl);
      }
      for (let r = 1; r < ROWS; r++) {
        const dl = svgEl('line', Object.assign({ x1: 0, y1: r * ZH, x2: 120, y2: r * ZH }, dash));
        dashLines.push(dl);
        svg.appendChild(dl);
      }

      // Zone highlight outline (synced across both pitches).
      const hl = svgEl('rect', {
        x: 0, y: 0, width: ZW, height: ZH, fill: 'none', stroke: pal.text,
        'stroke-width': 0.7, opacity: 0, 'pointer-events': 'none',
      });
      svg.appendChild(hl);

      // Direction-of-play arrow.
      const arrow = svgEl('g', { 'pointer-events': 'none' });
      const arrowLine = svgEl('line', { x1: 40, y1: 85, x2: 78, y2: 85, stroke: pal.muted, 'stroke-width': 0.5 });
      const arrowHead = svgEl('path', { d: 'M78 83.4 L81 85 L78 86.6 Z', fill: pal.muted });
      const arrowTxt = svgEl('text', {
        x: 37, y: 86.3, 'text-anchor': 'end', fill: pal.muted, 'font-size': 3, 'font-weight': 600,
        'font-family': FONT, 'letter-spacing': '0.1',
      });
      arrowTxt.textContent = 'DIRECTION OF PLAY';
      arrow.append(arrowLine, arrowHead, arrowTxt);
      svg.appendChild(arrow);

      const note = document.createElement('p');
      note.className = 'pitch-note';

      slot.append(cap, svg, note);
      const view = {
        who, slot, nm, note, zones, labels, hl,
        chalkLines, chalkSpots, dashLines, arrowLine, arrowHead, arrowTxt,
      };
      slotList.push(view);
      return view;
    }

    const slots = { target: buildSlot('target'), twin: buildSlot('twin') };
    container.append(slots.target.slot, slots.twin.slot);

    const players = { target: null, twin: null };
    let mode = 'both';

    function cancelChalk() {
      if (!chalkAnims.length) return;
      chalkAnims.forEach((a) => { try { a.cancel(); } catch (_) { /* noop */ } });
      chalkAnims = [];
    }

    /** Interruptible 280ms chalk-line pitch draw animation (skipped under prefers-reduced-motion). */
    function replayChalk() {
      cancelChalk();
      if (prefersReduced()) return;
      slotList.forEach((view) => {
        if (view.slot.hidden) return;
        view.chalkLines.forEach((ln) => {
          if (typeof ln.animate !== 'function') return;
          const anim = ln.animate(
            [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }],
            { duration: 280, easing: EASE_BROADCAST }
          );
          chalkAnims.push(anim);
        });
      });
    }

    function applyTheme() {
      pal = getPalette();
      slotList.forEach((view) => {
        const zColor = view.who === 'target' ? pal.target : pal.twin;
        view.zones.forEach((r) => r.setAttribute('fill', zColor));
        view.labels.forEach((t) => t.setAttribute('fill', pal.text));
        view.chalkLines.forEach((ln) => ln.setAttribute('stroke', pal.pitchLine));
        view.chalkSpots.forEach((sp) => sp.setAttribute('fill', pal.pitchLine));
        view.dashLines.forEach((dl) => dl.setAttribute('stroke', pal.pitchDash));
        view.hl.setAttribute('stroke', pal.text);
        view.arrowLine.setAttribute('stroke', pal.muted);
        view.arrowHead.setAttribute('fill', pal.muted);
        view.arrowTxt.setAttribute('fill', pal.muted);
      });
    }

    function shareOf(p) {
      return p && Array.isArray(p.pitch_zones) && p.pitch_zones.length === COLS * ROWS ? p.pitch_zones : null;
    }

    function paint() {
      const sT = shareOf(players.target), sW = shareOf(players.twin);
      let maxShare = 0.0001;
      [sT, sW].forEach((s) => { if (s) s.forEach((v) => { if (v > maxShare) maxShare = v; }); });

      ['target', 'twin'].forEach((who) => {
        const view = slots[who];
        const p = players[who];
        const shares = who === 'target' ? sT : sW;
        view.nm.textContent = p ? p.name : '—';
        view.note.textContent = !p
          ? (who === 'twin' ? 'Select a twin to compare.' : 'Select a player.')
          : (!shares ? 'No zone data in dataset — rebuild with the latest pipeline.' : '');
        for (let i = 0; i < COLS * ROWS; i++) {
          const v = shares ? shares[i] : 0;
          view.zones[i].style.opacity = shares ? (0.06 + 0.82 * (v / maxShare)).toFixed(3) : '0';
          view.labels[i].textContent = shares && v >= 0.01 ? String(Math.round(v * 100)) : '';
        }
      });
    }

    function applyMode() {
      container.dataset.mode = mode;
      slots.target.slot.hidden = mode === 'twin';
      slots.twin.slot.hidden = mode === 'target';
    }
    applyMode();
    paint();

    return {
      setTarget(p) { players.target = p || null; paint(); },
      setTwin(p) { players.twin = p || null; paint(); },
      setMode(m) {
        if (m === 'target' || m === 'twin' || m === 'both') {
          mode = m;
          applyMode();
          replayChalk();
        }
      },
      replayChalk,
      setTheme: applyTheme,
      clearPin() { pinnedZone = -1; syncHighlights(); },
      destroy() { cancelChalk(); container.textContent = ''; },
    };
  }

  /* =====================================================================
   *  UMAP STYLE UNIVERSE — Editorial Tactical Projection Map
   * ===================================================================== */
  function createUmap(canvas, container, options) {
    const opts = options || {};
    const onSelect = opts.onSelect || function () {};
    const onHover = opts.onHover || function () {};
    const ctx = canvas.getContext('2d');

    const tooltipEl = container.querySelector('.tooltip');
    const ttName = tooltipEl ? tooltipEl.querySelector('.tt-name') : null;
    const ttBadge = tooltipEl ? tooltipEl.querySelector('.tt-badge') : null;
    const ttArch = tooltipEl ? tooltipEl.querySelector('.tt-arch') : null;
    const ttMeta = tooltipEl ? tooltipEl.querySelector('.tt-meta') : null;
    const legendEl = container.querySelector('#umap-legend');

    const BUCKET_ORDER = ['CB', 'FB', 'DM/CM', 'AM/W', 'ST'];

    let players = [];
    let byId = new Map();
    let grid = new Map();
    let clusters = [];
    const CELL = 0.08;
    let filterFn = () => true;

    let targetId = null;
    let twinIds = [];
    let twinScoreOverrides = new Map();
    let activeTwinId = null;
    let hoverP = null;

    let colorMode = 'position'; // 'position' | 'archetype'
    let dimField = false;

    let W = 0, H = 0, dpr = 1;

    // Snappy interruptible camera springs (~220ms settle, zero lag on rapid clicks)
    const camX = new Spring(0, 240, 29);
    const camY = new Spring(0, 240, 29);
    const camZ = new Spring(1, 260, 30);
    const MIN_Z = 0.6, MAX_Z = 8.0;
    let zoomAnchor = null; // { sx, sy, wx, wy } keeps cursor world-point sub-pixel pinned during wheel zoom
    let arcStart = 0;
    let raf = 0, destroyed = false, last = 0;

    const baseScale = () => Math.min(W, H) / 2.45;
    const scaleNow = () => baseScale() * camZ.x;
    const toScreen = (wx, wy) => {
      const s = scaleNow();
      return [W / 2 + (wx - camX.x) * s, H / 2 + (wy - camY.x) * s];
    };
    const toWorld = (sx, sy) => {
      const s = scaleNow();
      return [camX.x + (sx - W / 2) / s, camY.x + (sy - H / 2) / s];
    };

    function resize() {
      const r = container.getBoundingClientRect();
      W = Math.max(1, Math.floor(r.width));
      H = Math.max(1, Math.floor(r.height));
      dpr = Math.min(window.devicePixelRatio || 1, 3);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      invalidate();
    }
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    /* ----- Tactical cluster regions (robust padded 1.5-std-dev eigen-ellipses) ----- */
    function computeClusters(list) {
      const out = [];
      BUCKET_ORDER.forEach((bucket) => {
        const pts = list.filter((p) => p.pos_group === bucket && p.umap);
        if (pts.length < 3) return;

        const xs = pts.map((p) => p.umap.x).slice().sort((a, b) => a - b);
        const ys = pts.map((p) => p.umap.y).slice().sort((a, b) => a - b);
        const medX = xs[xs.length >> 1];
        const medY = ys[ys.length >> 1];

        const ranked = pts
          .map((p) => ({
            x: p.umap.x,
            y: p.umap.y,
            d2: (p.umap.x - medX) * (p.umap.x - medX) + (p.umap.y - medY) * (p.umap.y - medY),
          }))
          .sort((a, b) => a.d2 - b.d2);
        const keepCount = Math.max(Math.min(pts.length, 5), Math.round(pts.length * 0.86));
        const core = ranked.slice(0, keepCount);

        let cx = 0, cy = 0;
        for (const q of core) { cx += q.x; cy += q.y; }
        cx /= core.length;
        cy /= core.length;

        let cxx = 0, cyy = 0, cxy = 0;
        for (const q of core) {
          const dx = q.x - cx, dy = q.y - cy;
          cxx += dx * dx;
          cyy += dy * dy;
          cxy += dx * dy;
        }
        cxx /= core.length;
        cyy /= core.length;
        cxy /= core.length;

        const trace = cxx + cyy;
        const diff = cxx - cyy;
        const disc = Math.hypot(diff, 2 * cxy);
        const lam1 = Math.max(1e-4, 0.5 * (trace + disc));
        const lam2 = Math.max(1e-4, 0.5 * (trace - disc));
        const angle = 0.5 * Math.atan2(2 * cxy, diff);

        out.push({
          bucket,
          label: BUCKET_CENTROID_LABELS[bucket] || bucket,
          color: BUCKET_COLORS[bucket] || FALLBACK_COLOR,
          cx,
          cy,
          rx: 1.52 * Math.sqrt(lam1) + 0.045,
          ry: 1.52 * Math.sqrt(lam2) + 0.045,
          angle,
        });
      });
      return out;
    }

    /* ----- Live similarity score helper (synced with Scouting Lab sliders) ----- */
    function readLiveWeights() {
      const readVal = (id) => {
        const node = document.getElementById(id);
        const v = node ? Number(node.value) : 1;
        return Number.isFinite(v) && v > 0 ? v : 1;
      };
      const wp = readVal('w-possession');
      const wa = readVal('w-attacking');
      const wd = readVal('w-defending');
      return [wp, wp, wp, wp, wa, wa, wa, wa, wd, wd, wd, wd];
    }

    function computeSimilarityScore(target, cand) {
      if (!target || !cand) return null;
      if (twinScoreOverrides.has(cand.id)) return twinScoreOverrides.get(cand.id);
      if (!Array.isArray(target.z) || !Array.isArray(cand.z) || target.z.length !== cand.z.length) return null;
      const w = readLiveWeights();
      let dot = 0, na = 0, nb = 0;
      for (let k = 0; k < target.z.length; k++) {
        const wk = w[k] || 1;
        const a = target.z[k] * wk;
        const b = cand.z[k] * wk;
        dot += a * b;
        na += a * a;
        nb += b * b;
      }
      const denom = Math.sqrt(na * nb) || 1e-9;
      return Math.round(clamp(dot / denom, 0, 1) * 1000) / 10;
    }

    function parseTwinList(items) {
      twinScoreOverrides = new Map();
      if (!Array.isArray(items)) return [];
      const ids = [];
      items.forEach((item) => {
        if (item && typeof item === 'object') {
          const id = Number(item.id);
          if (Number.isFinite(id)) {
            ids.push(id);
            const sc = item.similarity_score !== undefined ? item.similarity_score : item.match_score;
            if (typeof sc === 'number' && Number.isFinite(sc)) twinScoreOverrides.set(id, sc);
          }
        } else if (Number.isFinite(Number(item))) {
          ids.push(Number(item));
        }
      });
      return ids;
    }

    /* ----- Dynamic bottom-left HTML legend (safe DOM APIs only) ----- */
    function renderLegendDom() {
      if (!legendEl) return;
      legendEl.textContent = '';
      const frag = document.createDocumentFragment();

      const addSwatch = (label, color) => {
        const item = document.createElement('span');
        item.className = 'umap-leg-item';
        const dot = document.createElement('i');
        dot.className = 'umap-leg-dot';
        dot.style.backgroundColor = color;
        const txt = document.createElement('span');
        txt.textContent = label;
        item.append(dot, txt);
        frag.appendChild(item);
      };

      if (colorMode === 'position') {
        BUCKET_ORDER.forEach((b) => addSwatch(b, BUCKET_COLORS[b] || FALLBACK_COLOR));
      } else {
        const counts = new Map();
        for (const p of players) {
          if (!filterFn(p)) continue;
          const arch = p.archetype || p.primary_position || 'Other';
          counts.set(arch, (counts.get(arch) || 0) + 1);
        }
        if (!counts.size) {
          for (const p of players) {
            const arch = p.archetype || p.primary_position || 'Other';
            counts.set(arch, (counts.get(arch) || 0) + 1);
          }
        }
        const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        const maxItems = 7;
        sorted.slice(0, maxItems).forEach(([arch]) => addSwatch(arch, archetypeColor(arch)));
        if (sorted.length > maxItems) {
          const more = document.createElement('span');
          more.className = 'umap-leg-more';
          more.textContent = '+' + (sorted.length - maxItems) + ' more';
          frag.appendChild(more);
        }
      }
      legendEl.appendChild(frag);
    }

    function cellKey(ix, iy) { return ix * 8192 + iy; }
    function setData(list) {
      players = list || [];
      byId = new Map(players.map((p) => [p.id, p]));
      grid = new Map();
      players.forEach((p, idx) => {
        const k = cellKey(Math.floor((p.umap.x + 2) / CELL), Math.floor((p.umap.y + 2) / CELL));
        const arr = grid.get(k);
        if (arr) arr.push(idx); else grid.set(k, [idx]);
      });
      clusters = computeClusters(players);
      renderLegendDom();
      invalidate();
    }

    function hitTest(sx, sy) {
      const fgIds = targetId !== null ? [targetId].concat(twinIds) : twinIds.slice();
      let fgBest = null, fgBestD = 13 * 13;
      for (const id of fgIds) {
        const p = byId.get(id);
        if (!p) continue;
        const [px, py] = toScreen(p.umap.x, p.umap.y);
        const d = (px - sx) * (px - sx) + (py - sy) * (py - sy);
        if (d < fgBestD) { fgBestD = d; fgBest = p; }
      }
      if (fgBest) return fgBest;

      const s = scaleNow();
      const [wx, wy] = toWorld(sx, sy);
      const rw = 10 / s;
      const x0 = Math.floor((wx - rw + 2) / CELL), x1 = Math.floor((wx + rw + 2) / CELL);
      const y0 = Math.floor((wy - rw + 2) / CELL), y1 = Math.floor((wy + rw + 2) / CELL);
      let best = null, bestD = rw * rw;
      for (let ix = x0; ix <= x1; ix++) {
        for (let iy = y0; iy <= y1; iy++) {
          const arr = grid.get(cellKey(ix, iy));
          if (!arr) continue;
          for (const idx of arr) {
            const p = players[idx];
            if (!filterFn(p) && p.id !== targetId) continue;
            const dx = p.umap.x - wx, dy = p.umap.y - wy;
            const d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; best = p; }
          }
        }
      }
      return best;
    }

    /* ----- Strictly interruptible camera control ----- */
    function interruptInvalidate() {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      last = 0;
      if (!destroyed) raf = requestAnimationFrame(frame);
    }

    function fitTo(ids) {
      const pts = ids.map((id) => byId.get(id)).filter(Boolean);
      if (!pts.length) return;
      zoomAnchor = null;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      pts.forEach((p) => {
        minX = Math.min(minX, p.umap.x); maxX = Math.max(maxX, p.umap.x);
        minY = Math.min(minY, p.umap.y); maxY = Math.max(maxY, p.umap.y);
      });
      const span = Math.max(maxX - minX, maxY - minY, 0.14);
      const z = clamp(Math.min(W, H) / (baseScale() * span * 1.85), 1.35, 5.6);
      const snap = prefersReduced();
      camX.set((minX + maxX) / 2, snap);
      camY.set((minY + maxY) / 2, snap);
      camZ.set(z, snap);
    }

    function focusTargetCluster() {
      if (targetId === null) { resetCamera(); return; }
      if (twinIds.length) fitTo([targetId].concat(twinIds));
      else {
        const p = byId.get(targetId);
        if (!p) return;
        zoomAnchor = null;
        const snap = prefersReduced();
        camX.set(p.umap.x, snap);
        camY.set(p.umap.y, snap);
        camZ.set(2.8, snap);
      }
      interruptInvalidate();
    }

    function resetCamera() {
      zoomAnchor = null;
      const snap = prefersReduced();
      camX.set(0, snap);
      camY.set(0, snap);
      camZ.set(1, snap);
      interruptInvalidate();
    }

    function zoomAt(factor, sx, sy) {
      const sxx = sx === undefined ? W / 2 : sx;
      const syy = sy === undefined ? H / 2 : sy;
      const [wx, wy] = toWorld(sxx, syy);
      const nextZ = clamp(camZ.t * factor, MIN_Z, MAX_Z);
      const snap = prefersReduced();
      camZ.set(nextZ, snap);
      const targetScale = baseScale() * nextZ;
      const nextCamX = wx - (sxx - W / 2) / targetScale;
      const nextCamY = wy - (syy - H / 2) / targetScale;
      if (snap) {
        zoomAnchor = null;
        camX.set(nextCamX, true);
        camY.set(nextCamY, true);
      } else {
        zoomAnchor = { sx: sxx, sy: syy, wx, wy };
        camX.set(nextCamX, false);
        camY.set(nextCamY, false);
      }
      interruptInvalidate();
    }

    /* ----- Rich hover card & pointer events ----- */
    let drag = null;
    const localXY = (e) => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };

    function showTip(p, sx, sy) {
      if (!tooltipEl || !ttName || !ttMeta) return;
      ttName.textContent = p.name;

      if (ttBadge) {
        const twinRank = twinIds.indexOf(p.id);
        if (p.id === targetId) {
          ttBadge.textContent = 'Target';
          ttBadge.className = 'tt-badge num is-target';
        } else if (twinRank >= 0) {
          const target = targetId !== null ? byId.get(targetId) : null;
          const sc = computeSimilarityScore(target, p);
          ttBadge.textContent = 'Twin #' + (twinRank + 1) + (sc !== null ? ' · ' + sc.toFixed(1) + '%' : '');
          ttBadge.className = 'tt-badge num is-twin';
        } else {
          ttBadge.textContent = p.pos_group;
          ttBadge.className = 'tt-badge num';
        }
      }
      if (ttArch) {
        ttArch.textContent = p.archetype || p.primary_position || p.pos_group;
      }
      const rolePart = p.primary_position && p.primary_position !== p.archetype ? p.primary_position : p.pos_group;
      ttMeta.textContent = p.team + ' · ' + rolePart + ' · ' + Math.round(p.minutes) + ' min';

      tooltipEl.hidden = false;
      const tw = tooltipEl.offsetWidth, th = tooltipEl.offsetHeight;
      let tx = sx + 16, ty = sy + 16;
      if (tx + tw > W - 8) tx = sx - tw - 16;
      if (ty + th > H - 8) ty = sy - th - 16;
      tooltipEl.style.transform = 'translate3d(' + Math.max(8, tx) + 'px,' + Math.max(8, ty) + 'px,0)';
    }
    function hideTip() { if (tooltipEl) tooltipEl.hidden = true; }

    canvas.addEventListener('pointerdown', (e) => {
      const [x, y] = localXY(e);
      drag = { x, y, moved: 0 };
      zoomAnchor = null;
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture(e.pointerId);
      hideTip();
    });
    canvas.addEventListener('pointermove', (e) => {
      const [x, y] = localXY(e);
      if (drag) {
        const dx = x - drag.x, dy = y - drag.y;
        drag.x = x; drag.y = y;
        drag.moved += Math.abs(dx) + Math.abs(dy);
        const s = scaleNow();
        camX.set(camX.x - dx / s, true);
        camY.set(camY.x - dy / s, true);
        invalidate();
        return;
      }
      const p = hitTest(x, y);
      if (p !== hoverP) {
        hoverP = p;
        canvas.style.cursor = p ? 'pointer' : '';
        onHover(p);
        invalidate();
      }
      if (p) showTip(p, x, y); else hideTip();
    });
    canvas.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const wasClick = drag.moved < 5;
      const [x, y] = localXY(e);
      drag = null;
      canvas.classList.remove('is-dragging');
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (wasClick) {
        const p = hitTest(x, y);
        if (p) onSelect(p);
      }
    });
    canvas.addEventListener('pointercancel', () => {
      drag = null;
      canvas.classList.remove('is-dragging');
    });
    canvas.addEventListener('pointerleave', () => {
      if (hoverP) { hoverP = null; onHover(null); invalidate(); }
      hideTip();
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [x, y] = localXY(e);
      zoomAt(Math.exp(-e.deltaY * 0.0016), x, y);
    }, { passive: false });

    /* ----- HUD button wiring ----- */
    const bindBtn = (sel, fn) => {
      const b = container.querySelector(sel);
      if (b) b.addEventListener('click', fn);
    };
    bindBtn('#umap-zoom-in', () => zoomAt(1.4));
    bindBtn('#umap-zoom-out', () => zoomAt(1 / 1.4));
    bindBtn('#umap-reset', resetCamera);
    bindBtn('#umap-focus-target', focusTargetCluster);

    const dimBtn = container.querySelector('#umap-dim-field');
    if (dimBtn) {
      dimBtn.addEventListener('click', () => {
        dimField = !dimField;
        dimBtn.setAttribute('aria-pressed', String(dimField));
        invalidate();
      });
    }

    const colorModeGroup = container.querySelector('#umap-color-mode');
    if (colorModeGroup) {
      colorModeGroup.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('.seg-btn') : null;
        if (!btn || !btn.dataset.color || btn.dataset.color === colorMode) return;
        colorMode = btn.dataset.color;
        colorModeGroup.querySelectorAll('.seg-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderLegendDom();
        invalidate();
      });
    }

    /* ----- Geometry & drawing helpers ----- */
    function roundRectPath(x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    }

    function drawCoordinateGrid(targetScreen, pal) {
      const s = scaleNow();
      const steps = [1.0, 0.5, 0.25, 0.125, 0.0625, 0.03125];
      let step = 0.5;
      for (const cand of steps) {
        if (cand * s >= 68) step = cand;
      }

      const [wxMin, wyMin] = toWorld(0, 0);
      const [wxMax, wyMax] = toWorld(W, H);

      ctx.lineWidth = 1;
      ctx.strokeStyle = pal.grid;
      ctx.beginPath();
      const iStart = Math.floor(wxMin / step);
      const iEnd = Math.ceil(wxMax / step);
      for (let i = iStart; i <= iEnd; i++) {
        if (i === 0) continue;
        const sx = Math.round(W / 2 + (i * step - camX.x) * s) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, H);
      }
      const jStart = Math.floor(wyMin / step);
      const jEnd = Math.ceil(wyMax / step);
      for (let j = jStart; j <= jEnd; j++) {
        if (j === 0) continue;
        const sy = Math.round(H / 2 + (j * step - camY.x) * s) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(W, sy);
      }
      ctx.stroke();

      const ox = Math.round(W / 2 - camX.x * s) + 0.5;
      const oy = Math.round(H / 2 - camY.x * s) + 0.5;
      ctx.strokeStyle = pal.gridAxis;
      ctx.beginPath();
      if (ox >= 0 && ox <= W) { ctx.moveTo(ox, 0); ctx.lineTo(ox, H); }
      if (oy >= 0 && oy <= H) { ctx.moveTo(0, oy); ctx.lineTo(W, oy); }
      ctx.stroke();

      if (targetScreen) {
        const tx = Math.round(targetScreen[0]) + 0.5;
        const ty = Math.round(targetScreen[1]) + 0.5;
        const gap = 16;

        ctx.strokeStyle = pal.targetCross;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        if (tx > gap) { ctx.moveTo(0, ty); ctx.lineTo(tx - gap, ty); }
        if (tx + gap < W) { ctx.moveTo(tx + gap, ty); ctx.lineTo(W, ty); }
        if (ty > gap) { ctx.moveTo(tx, 0); ctx.lineTo(tx, ty - gap); }
        if (ty + gap < H) { ctx.moveTo(tx, ty + gap); ctx.lineTo(tx, H); }
        ctx.stroke();
        ctx.setLineDash([]);

        const tickOut = 30;
        ctx.strokeStyle = pal.targetTick;
        ctx.beginPath();
        ctx.moveTo(tx - tickOut, ty); ctx.lineTo(tx - gap, ty);
        ctx.moveTo(tx + gap, ty); ctx.lineTo(tx + tickOut, ty);
        ctx.moveTo(tx, ty - tickOut); ctx.lineTo(tx, ty - gap);
        ctx.moveTo(tx, ty + gap); ctx.lineTo(tx, ty + tickOut);
        ctx.stroke();
      }
    }

    function drawClusterRegions(pal) {
      if (!clusters.length) return;
      const s = scaleNow();

      const visByBucket = new Map();
      for (const p of players) {
        if (filterFn(p)) visByBucket.set(p.pos_group, (visByBucket.get(p.pos_group) || 0) + 1);
      }

      ctx.save();
      clusters.forEach((cl) => {
        const [cx, cy] = toScreen(cl.cx, cl.cy);
        const rx = cl.rx * s;
        const ry = cl.ry * s;
        if (cx + rx < -20 || cx - rx > W + 20 || cy + ry < -20 || cy - ry > H + 20) return;

        const hasVis = (visByBucket.get(cl.bucket) || 0) > 0;
        const fillAlpha = dimField ? (hasVis ? 0.032 : 0.015) : (hasVis ? 0.062 : 0.024);
        const strokeAlpha = dimField ? (hasVis ? 0.14 : 0.06) : (hasVis ? 0.23 : 0.09);

        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, cl.angle, 0, Math.PI * 2);
        ctx.fillStyle = cl.color;
        ctx.globalAlpha = fillAlpha;
        ctx.fill();

        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = cl.color;
        ctx.globalAlpha = strokeAlpha;
        ctx.stroke();
        ctx.setLineDash([]);
      });

      ctx.globalAlpha = 1;
      ctx.font = '700 10px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      clusters.forEach((cl) => {
        const [cx, cy] = toScreen(cl.cx, cl.cy);
        if (cx < -80 || cx > W + 80 || cy < -30 || cy > H + 30) return;
        const hasVis = (visByBucket.get(cl.bucket) || 0) > 0;
        ctx.fillStyle = hasVis
          ? (dimField ? pal.centroidDim : pal.centroidVis)
          : pal.centroidGhost;
        const tracked = cl.label.split('').join('\u200A');
        ctx.fillText(tracked, cx, cy);
      });
      ctx.restore();
    }

    /* ----- Deterministic collision-free smart label solver ----- */
    function rectOverlapArea(ax, ay, aw, ah, bx, by, bw, bh, pad) {
      const ox = Math.min(ax + aw + pad, bx + bw + pad) - Math.max(ax - pad, bx - pad);
      const oy = Math.min(ay + ah + pad, by + bh + pad) - Math.max(ay - pad, by - pad);
      return ox > 0 && oy > 0 ? ox * oy : 0;
    }

    function rectCircleOverlap(rx, ry, rw, rh, cx, cy, cr) {
      const nx = clamp(cx, rx, rx + rw);
      const ny = clamp(cy, ry, ry + rh);
      const dx = cx - nx, dy = cy - ny;
      const d2 = dx * dx + dy * dy;
      if (d2 >= cr * cr) return 0;
      return (cr - Math.sqrt(d2)) * cr;
    }

    function layoutSmartLabels(items, dotObstacles, fixedBoxes, centroid) {
      const topSafe = 44, bottomSafe = Math.max(46, H - 38);
      const placed = fixedBoxes.slice();

      items.forEach((it) => {
        const w = it.w, h = it.h, gap = it.gap;
        const px = it.px, py = it.py;
        let outX = px - centroid[0], outY = py - centroid[1];
        const outLen = Math.hypot(outX, outY) || 1;
        outX /= outLen;
        outY /= outLen;

        const candidates = [
          [px + gap, py - h / 2],
          [px - gap - w, py - h / 2],
          [px + gap * 0.7, py - gap * 0.75 - h],
          [px + gap * 0.7, py + gap * 0.75],
          [px - gap * 0.7 - w, py - gap * 0.75 - h],
          [px - gap * 0.7 - w, py + gap * 0.75],
          [px - w / 2, py - gap - h],
          [px - w / 2, py + gap],
        ];

        let bestX = candidates[0][0], bestY = candidates[0][1], bestCost = Infinity;
        for (let c = 0; c < candidates.length; c++) {
          const cx = candidates[c][0], cy = candidates[c][1];
          let cost = c * 1.5;

          const midX = cx + w / 2 - px, midY = cy + h / 2 - py;
          const mLen = Math.hypot(midX, midY) || 1;
          const align = (midX / mLen) * outX + (midY / mLen) * outY;
          cost -= align * 14;

          for (const b of placed) {
            cost += rectOverlapArea(cx, cy, w, h, b.x, b.y, b.w, b.h, 4) * 18;
          }
          for (const d of dotObstacles) {
            cost += rectCircleOverlap(cx, cy, w, h, d.x, d.y, d.r + 3) * 28;
          }
          if (cx < 8) cost += (8 - cx) * 40;
          if (cx + w > W - 8) cost += (cx + w - (W - 8)) * 40;
          if (cy < topSafe) cost += (topSafe - cy) * 32;
          if (cy + h > bottomSafe) cost += (cy + h - bottomSafe) * 32;

          if (cost < bestCost) {
            bestCost = cost;
            bestX = cx;
            bestY = cy;
          }
        }

        it.x = bestX;
        it.y = bestY;
        placed.push(it);
      });

      const pad = 4;
      for (let iter = 0; iter < 18; iter++) {
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i], b = items[j];
            const ox = Math.min(a.x + a.w + pad, b.x + b.w + pad) - Math.max(a.x, b.x);
            const oy = Math.min(a.y + a.h + pad, b.y + b.h + pad) - Math.max(a.y, b.y);
            if (ox > 0 && oy > 0) {
              if (ox < oy) {
                const sign = (a.x + a.w / 2) <= (b.x + b.w / 2) ? -1 : 1;
                const push = ox * 0.52;
                a.x += sign * push;
                b.x -= sign * push;
              } else {
                const sign = (a.y + a.h / 2) <= (b.y + b.h / 2) ? -1 : 1;
                const push = oy * 0.52;
                a.y += sign * push;
                b.y -= sign * push;
              }
            }
          }
        }

        for (const a of items) {
          for (const fx of fixedBoxes) {
            const ox = Math.min(a.x + a.w + pad, fx.x + fx.w + pad) - Math.max(a.x, fx.x);
            const oy = Math.min(a.y + a.h + pad, fx.y + fx.h + pad) - Math.max(a.y, fx.y);
            if (ox > 0 && oy > 0) {
              if (ox < oy) a.x += ((a.x + a.w / 2) < (fx.x + fx.w / 2) ? -1 : 1) * ox;
              else a.y += ((a.y + a.h / 2) < (fx.y + fx.h / 2) ? -1 : 1) * oy;
            }
          }
          for (const d of dotObstacles) {
            const rad = d.r + 3;
            const nx = clamp(d.x, a.x, a.x + a.w);
            const ny = clamp(d.y, a.y, a.y + a.h);
            const dx = (a.x + a.w / 2) - d.x;
            const dy = (a.y + a.h / 2) - d.y;
            const distSq = (d.x - nx) * (d.x - nx) + (d.y - ny) * (d.y - ny);
            if (distSq < rad * rad) {
              const pen = rad - Math.sqrt(distSq);
              const dLen = Math.hypot(dx, dy) || 1;
              a.x += (dx / dLen) * (pen + 1.5);
              a.y += (dy / dLen) * (pen + 1.5);
            }
          }
          a.x = clamp(a.x, 6, Math.max(6, W - a.w - 6));
          a.y = clamp(a.y, 6, Math.max(6, H - a.h - 6));
        }
      }
    }

    /* ----- Main editorial render pass (zero neon glow) ----- */
    function draw(now) {
      const pal = getPalette();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const reduced = prefersReduced();
      const hasTarget = targetId !== null;
      const target = hasTarget ? byId.get(targetId) : null;
      const twins = twinIds.map((id) => byId.get(id)).filter(Boolean);
      const fgSet = new Set();
      if (target) fgSet.add(target.id);
      twins.forEach((tw) => fgSet.add(tw.id));

      const targetScreen = target ? toScreen(target.umap.x, target.umap.y) : null;

      // Layer 1: Scaling hairline coordinate grid + Target crosshair
      drawCoordinateGrid(targetScreen, pal);

      // Layer 2: Tactical cluster ellipses + uppercase editorial centroid labels
      drawClusterRegions(pal);

      // Layer 3: Background field players
      const bgR = clamp(3.0 * Math.pow(camZ.x, 0.14), 2.4, 4.3);
      const visAlpha = dimField ? 0.12 : 0.40;
      const ghostAlpha = dimField ? 0.04 : 0.08;

      const batches = new Map();
      for (const p of players) {
        if (fgSet.has(p.id)) continue;
        const vis = filterFn(p);
        const col = colorMode === 'archetype'
          ? archetypeColor(p.archetype || p.primary_position)
          : (BUCKET_COLORS[p.pos_group] || FALLBACK_COLOR);
        const key = col + (vis ? '|1' : '|0');
        let arr = batches.get(key);
        if (!arr) { arr = []; batches.set(key, arr); }
        arr.push(p);
      }

      batches.forEach((list, key) => {
        const sep = key.indexOf('|');
        const col = key.slice(0, sep);
        const isVis = key.slice(sep + 1) === '1';
        ctx.fillStyle = col;
        ctx.globalAlpha = isVis ? visAlpha : ghostAlpha;
        ctx.beginPath();
        for (const p of list) {
          const [x, y] = toScreen(p.umap.x, p.umap.y);
          if (x < -8 || y < -8 || x > W + 8 || y > H + 8) continue;
          ctx.moveTo(x + bgR, y);
          ctx.arc(x, y, bgR, 0, Math.PI * 2);
        }
        ctx.fill();
      });
      ctx.globalAlpha = 1;

      const focusTwinId = (hoverP && twinIds.indexOf(hoverP.id) >= 0) ? hoverP.id : activeTwinId;
      const fixedBoxes = [];

      // Layer 4: Snappy 210ms quadratic Bézier similarity arcs + active midpoint % pill
      const twinRecords = twins.map((tw, idx) => ({
        tw,
        idx,
        pos: toScreen(tw.umap.x, tw.umap.y),
        score: computeSimilarityScore(target, tw),
      }));

      let activeMidPill = null;
      if (target && targetScreen && twinRecords.length) {
        const ax = targetScreen[0], ay = targetScreen[1];
        twinRecords.forEach((rec) => {
          const bx = rec.pos[0], by = rec.pos[1];
          const prog = reduced ? 1 : easeOutCubic(clamp((now - arcStart - rec.idx * 18) / 210, 0, 1));
          if (prog <= 0) return;

          const dx = bx - ax, dy = by - ay;
          const dist = Math.hypot(dx, dy) || 1;
          const nx = -dy / dist, ny = dx / dist;
          const bend = Math.min(42, dist * 0.16) * (rec.idx % 2 === 0 ? 1 : -1);
          const cx = ax + dx * 0.5 + nx * bend;
          const cy = ay + dy * 0.5 + ny * bend;

          const q1x = ax + (cx - ax) * prog;
          const q1y = ay + (cy - ay) * prog;
          const u = 1 - prog;
          const ex = u * u * ax + 2 * u * prog * cx + prog * prog * bx;
          const ey = u * u * ay + 2 * u * prog * cy + prog * prog * by;

          const isActive = rec.tw.id === focusTwinId;
          const sc = rec.score !== null ? rec.score : 82;
          const strength = clamp((sc - 65) / 33, 0, 1);

          ctx.strokeStyle = pal.twin;
          ctx.lineWidth = isActive ? 2.1 : (1.0 + 0.85 * strength);
          ctx.globalAlpha = isActive ? 0.95 : (0.28 + 0.36 * strength);
          ctx.setLineDash(isActive ? [] : [4, 4]);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.quadraticCurveTo(q1x, q1y, ex, ey);
          ctx.stroke();

          if (isActive && prog > 0.82 && rec.score !== null && dist > 38) {
            const mx = 0.25 * ax + 0.5 * cx + 0.25 * bx;
            const my = 0.25 * ay + 0.5 * cy + 0.25 * by;
            const txt = rec.score.toFixed(1) + '%';
            ctx.font = '700 10.5px ' + FONT;
            const pw = Math.ceil(ctx.measureText(txt).width) + 12;
            const ph = 18;
            activeMidPill = { x: mx - pw / 2, y: my - ph / 2, w: pw, h: ph, txt };
            fixedBoxes.push(activeMidPill);
          }
        });
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      if (activeMidPill) {
        roundRectPath(activeMidPill.x, activeMidPill.y, activeMidPill.w, activeMidPill.h, 3.5);
        ctx.fillStyle = pal.panel;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = pal.twin;
        ctx.stroke();
        ctx.font = '700 10.5px ' + FONT;
        ctx.fillStyle = pal.twinPillText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(activeMidPill.txt, activeMidPill.x + activeMidPill.w / 2, activeMidPill.y + activeMidPill.h / 2 + 0.5);
      }

      // Layer 5: Foreground markers
      const twinR = 5.5;
      twinRecords.forEach((rec) => {
        const [x, y] = rec.pos;
        const isActive = rec.tw.id === focusTwinId;
        if (isActive) {
          ctx.beginPath();
          ctx.arc(x, y, twinR + 4, 0, Math.PI * 2);
          ctx.strokeStyle = pal.twin;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, twinR, 0, Math.PI * 2);
        ctx.fillStyle = pal.twin;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = pal.bg;
        ctx.stroke();
      });

      if (target && targetScreen) {
        const [tx, ty] = targetScreen;
        ctx.beginPath();
        ctx.arc(tx, ty, 12, 0, Math.PI * 2);
        ctx.strokeStyle = pal.target;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(tx, ty, 9, 0, Math.PI * 2);
        ctx.fillStyle = pal.bg;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(tx, ty, 7, 0, Math.PI * 2);
        ctx.fillStyle = pal.target;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(tx, ty, 2.1, 0, Math.PI * 2);
        ctx.fillStyle = pal.bg;
        ctx.fill();
      }

      if (hoverP) {
        const [hx, hy] = toScreen(hoverP.umap.x, hoverP.umap.y);
        const hr = hoverP.id === targetId ? 14.5 : (twinIds.indexOf(hoverP.id) >= 0 ? twinR + 4.5 : bgR + 3.5);
        ctx.beginPath();
        ctx.arc(hx, hy, hr, 0, Math.PI * 2);
        ctx.strokeStyle = pal.hoverRing;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Layer 6: Collision-free smart matte label pills + 1px leader lines
      const dotObstacles = [];
      if (targetScreen) dotObstacles.push({ x: targetScreen[0], y: targetScreen[1], r: 13 });
      twinRecords.forEach((rec) => dotObstacles.push({ x: rec.pos[0], y: rec.pos[1], r: 8 }));

      let centX = W / 2, centY = H / 2;
      if (dotObstacles.length) {
        centX = dotObstacles.reduce((s, d) => s + d.x, 0) / dotObstacles.length;
        centY = dotObstacles.reduce((s, d) => s + d.y, 0) / dotObstacles.length;
      }

      ctx.font = '600 11px ' + FONT;
      const labelItems = [];
      const pillH = 20;

      if (target && targetScreen) {
        const nameW = Math.ceil(ctx.measureText(target.name).width);
        labelItems.push({
          kind: 'target',
          prefix: '',
          name: target.name,
          px: targetScreen[0],
          py: targetScreen[1],
          dotR: 12.5,
          gap: 15,
          w: nameW + 16,
          h: pillH,
          border: pal.target,
          accent: pal.target,
        });
      }

      const orderedTwins = twinRecords.slice().sort((a, b) => {
        const aAct = a.tw.id === focusTwinId ? 0 : 1;
        const bAct = b.tw.id === focusTwinId ? 0 : 1;
        return aAct - bAct || a.idx - b.idx;
      });

      orderedTwins.forEach((rec) => {
        const prefix = '#' + (rec.idx + 1);
        const prefW = Math.ceil(ctx.measureText(prefix).width);
        const nameW = Math.ceil(ctx.measureText(rec.tw.name).width);
        const isAct = rec.tw.id === focusTwinId;
        labelItems.push({
          kind: 'twin',
          prefix,
          prefW,
          name: rec.tw.name,
          px: rec.pos[0],
          py: rec.pos[1],
          dotR: isAct ? 9.5 : 6.5,
          gap: 10,
          w: prefW + 6 + nameW + 14,
          h: pillH,
          border: isAct ? pal.twin : pal.line,
          accent: pal.twin,
        });
      });

      if (hoverP && !fgSet.has(hoverP.id)) {
        const [hx, hy] = toScreen(hoverP.umap.x, hoverP.umap.y);
        dotObstacles.push({ x: hx, y: hy, r: bgR + 4 });
        const nameW = Math.ceil(ctx.measureText(hoverP.name).width);
        labelItems.push({
          kind: 'hover',
          prefix: '',
          name: hoverP.name,
          px: hx,
          py: hy,
          dotR: bgR + 4,
          gap: 9,
          w: nameW + 14,
          h: pillH,
          border: pal.hoverBorder,
          accent: pal.text,
        });
      }

      if (labelItems.length) {
        layoutSmartLabels(labelItems, dotObstacles, fixedBoxes, [centX, centY]);

        labelItems.forEach((lb) => {
          const nx = clamp(lb.px, lb.x, lb.x + lb.w);
          const ny = clamp(lb.py, lb.y, lb.y + lb.h);
          const dist = Math.hypot(nx - lb.px, ny - lb.py);
          if (dist > lb.gap + 2.5) {
            const ux = (nx - lb.px) / (dist || 1);
            const uy = (ny - lb.py) / (dist || 1);
            ctx.beginPath();
            ctx.moveTo(lb.px + ux * lb.dotR, lb.py + uy * lb.dotR);
            ctx.lineTo(nx, ny);
            ctx.strokeStyle = lb.kind === 'target'
              ? pal.targetLead
              : (lb.kind === 'twin' ? pal.twinLead : pal.hoverBorder);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        });

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        labelItems.forEach((lb) => {
          roundRectPath(lb.x, lb.y, lb.w, lb.h, 3.5);
          ctx.fillStyle = pal.panel;
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = lb.border;
          ctx.stroke();

          const midY = lb.y + lb.h / 2 + 0.5;
          let tx = lb.x + 7;
          if (lb.kind === 'target') {
            ctx.fillStyle = pal.target;
            ctx.fillRect(lb.x + 1, lb.y + 3, 2.5, lb.h - 6);
            tx = lb.x + 8;
          }
          if (lb.prefix) {
            ctx.font = '700 10.5px ' + FONT;
            ctx.fillStyle = lb.accent;
            ctx.fillText(lb.prefix, tx, midY);
            tx += lb.prefW + 5;
          }
          ctx.font = (lb.kind === 'target' ? '700 ' : '600 ') + '11px ' + FONT;
          ctx.fillStyle = pal.text;
          ctx.fillText(lb.name, tx, midY);
        });
      }
    }

    function animating() {
      const springsMoving = !(camX.settled && camY.settled && camZ.settled);
      const revealing = targetId !== null && twinIds.length > 0 && !prefersReduced() &&
        performance.now() - arcStart < 310;
      return springsMoving || revealing;
    }

    function frame(ts) {
      raf = 0;
      if (destroyed) return;
      const dt = last ? Math.min((ts - last) / 1000, 0.04) : 1 / 60;
      last = ts;

      if (zoomAnchor) {
        if (!camZ.settled) camZ.step(dt);
        camZ.x = clamp(camZ.x, MIN_Z, MAX_Z);
        const s = baseScale() * camZ.x;
        const ax = zoomAnchor.wx - (zoomAnchor.sx - W / 2) / s;
        const ay = zoomAnchor.wy - (zoomAnchor.sy - H / 2) / s;
        camX.set(ax, true);
        camY.set(ay, true);
        if (camZ.settled) zoomAnchor = null;
      } else {
        [camX, camY, camZ].forEach((s) => { if (!s.settled) s.step(dt); });
        camZ.x = clamp(camZ.x, MIN_Z, MAX_Z);
      }

      draw(performance.now());
      if (animating()) raf = requestAnimationFrame(frame);
      else last = 0;
    }

    function invalidate() {
      if (!raf && !destroyed) raf = requestAnimationFrame(frame);
    }

    resize();

    return {
      setData,
      setFilter(fn) {
        filterFn = typeof fn === 'function' ? fn : () => true;
        renderLegendDom();
        invalidate();
      },
      /** Select a target + its twins; interrupts any in-flight fly-to immediately. */
      setSelection(id, ids) {
        targetId = id === undefined ? null : id;
        twinIds = parseTwinList(ids);
        activeTwinId = null;
        arcStart = performance.now();
        if (targetId !== null) fitTo([targetId].concat(twinIds));
        interruptInvalidate();
      },
      /** Update the twin set (e.g. live re-rank) without moving the camera. */
      setTwins(ids) {
        twinIds = parseTwinList(ids);
        if (activeTwinId !== null && twinIds.indexOf(activeTwinId) < 0) activeTwinId = null;
        invalidate();
      },
      setActiveTwin(id) { activeTwinId = id === undefined ? null : id; invalidate(); },
      flyTo(id) {
        const p = byId.get(id);
        if (!p) return;
        zoomAnchor = null;
        const snap = prefersReduced();
        camX.set(p.umap.x, snap);
        camY.set(p.umap.y, snap);
        camZ.set(Math.max(camZ.t, 2.4), snap);
        interruptInvalidate();
      },
      zoomBy(f) { zoomAt(f); },
      resetCamera,
      redraw: invalidate,
      setTheme: invalidate,
      destroy() {
        destroyed = true;
        if (raf) cancelAnimationFrame(raf);
        ro.disconnect();
      },
    };
  }

  window.FootballTwinViz = Object.freeze({ createRadar, createPitch, createUmap, zoneName, BUCKET_COLORS });
})();

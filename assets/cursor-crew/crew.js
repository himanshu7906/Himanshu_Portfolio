/*
 * Cursor Crew: a crew of cursors builds the page in front of you.
 *
 * How it works: every visible part of the page is held at opacity 0 with a Web Animation. Fake
 * cursors on a fixed overlay (in a shadow root, so no CSS leaks either way) take parts top to bottom:
 * a cursor glides to a part's corner, presses, and drags a selection frame to the far corner while a
 * clip-path animation reveals the part exactly as far as the frame has grown. Text can be typed out a
 * letter at a time instead. Every animation is cancelled when its part is done, so the page ends up
 * exactly as it was. Escape stops it.
 *
 * Injected into the active tab after defaults.js. In Node, only the pure helpers are exported (tests).
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  if (!isNode && root.CursorCrew) return; // already injected into this page

  // ------------------------------------------------------------------ constants

  const T = Object.freeze({
    VERSION: '0.1.0',
    HOST_ATTR: 'data-cursor-crew',
    Z_TOP: '2147483647',
    SKIP_TAGS: new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head', 'br', 'wbr', 'option', 'source', 'track', 'datalist']),
    MEDIA_TAGS: new Set(['img', 'video', 'svg', 'canvas', 'picture', 'iframe', 'embed', 'object', 'audio']),
    CONTROL_TAGS: new Set(['button', 'input', 'select', 'textarea', 'progress', 'meter']),
    MOVING_PROPS: ['transform', 'translate', 'left', 'right', 'top', 'marginLeft', 'marginTop', 'backgroundPosition'],
    HEADING_RE: /^h[1-6]$/,
    BIG_FONT_PX: 26,
    SMALL_AREA_PX: 48 * 48,
    CONTROL_BOX: Object.freeze({ maxW: 440, maxH: 64 }),
    LABEL: Object.freeze({ maxW: 360, maxH: 44, maxChars: 48 }),
    GROUP: Object.freeze({ maxSize: 10, rowTolerancePx: 64 }),
    BACKDROP: Object.freeze({ w: 0.9, h: 0.75 }),
    VISIBLE_ALPHA: 0.02,
    MAX_PIECES: 800,
    MAX_TYPED_CHARS: 420,
    ROW_BUCKET_PX: 24,
    EDGE_MARGIN_PX: 6,
    DRAG_MS: Object.freeze({ base: 170, perPx: 0.32, min: 220, max: 650 }),
    TYPE_MS: Object.freeze({ base: 180, perChar: 11, min: 280, max: 1400 }),
    TYPE_PAD_PX: 32,
    PRESS_MS: 90,
    TRAVEL_MAX_MS: 700,
    ARRIVE_PX: 4,
    SPRING_HZ: 2.8,
    SPRING_PACE_CAP: 4,
    GOAL_TAU_S: 0.05,
    SUBSTEP_S: 1 / 240,
    MAX_DT_S: 0.05,
    RELEASE_GLIDE_S: 0.06,
    OFFSCREEN_SLACK_PX: 40,
    START_DELAY_MS: 150,
    SCROLL_PACE_BOOST: 1.4,
    IDLE_FADE_MS: 220,
    FADE_MS: 320,
    FRAME_FADE_MS: 240,
    FRAME_BORDER_PX: 1.5,
    DRIFT_EVERY_MS: 1800,
    DRIFT_RADIUS_PX: 70,
    MAX_RUN_MS: 60000,
    SPAWN: Object.freeze({ x0: 0.1, xSpan: 0.8, y0: 0.15, ySpan: 0.6 }),
  });

  // ------------------------------------------------------------------ pure helpers

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Slow out of the corner, quick across, gentle into the far corner, like a hand dragging. */
  const easeInOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  /** Drag time grows with the piece's size; pace divides it. */
  const dragDuration = (w, h, pace) =>
    clamp(T.DRAG_MS.base + Math.hypot(w, h) * T.DRAG_MS.perPx, T.DRAG_MS.min, T.DRAG_MS.max) / pace;

  /** About 11 ms a letter at pace 1, within sensible bounds. */
  const typeDuration = (chars, pace) =>
    clamp(T.TYPE_MS.base + chars * T.TYPE_MS.perChar, T.TYPE_MS.min, T.TYPE_MS.max) / pace;

  /** The alpha of a computed CSS colour ("transparent", rgb(), rgba(), or modern "/ a" syntax). */
  function alphaOf(color) {
    if (!color || color === 'transparent') return 0;
    const slash = color.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slash) return slash[2] ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
    const inner = color.match(/\(([^)]*)\)/);
    if (!inner) return 1;
    const parts = inner[1].split(',');
    return parts.length === 4 ? parseFloat(parts[3]) : 1;
  }

  /**
   * Where a drag over `rect` starts and how far it goes, kept on screen with a margin.
   * Offsets are relative to the rect, so the frame scrolls with the piece.
   */
  function dragGeometry(rect, vw, vh, margin) {
    const x0 = clamp(rect.left, margin, vw - margin);
    const y0 = clamp(rect.top, margin, vh - margin);
    const x1 = Math.max(x0, clamp(rect.right, margin, vw - margin));
    const y1 = Math.max(y0, clamp(rect.bottom, margin, vh - margin));
    return { ox: x0 - rect.left, oy: y0 - rect.top, w: x1 - x0, h: y1 - y0 };
  }

  /** The clip that shows `el` up to the dragging corner (revealX, revealY), in % so it scales cleanly. */
  function dragInset(elRect, revealX, revealY) {
    const r = clamp((elRect.right - revealX) / Math.max(1, elRect.width), 0, 1) * 100;
    const b = clamp((elRect.bottom - revealY) / Math.max(1, elRect.height), 0, 1) * 100;
    return `inset(0% ${r.toFixed(3)}% ${b.toFixed(3)}% 0%)`;
  }

  /** Line boxes of a text block, from its client rects, relative to the block's own box. */
  function linesFromRects(rects, base) {
    const sorted = rects.filter(r => r.width > 0.5 && r.height > 0.5).sort((a, b) => a.top - b.top || a.left - b.left);
    const lines = [];
    for (const r of sorted) {
      const mid = (r.top + r.bottom) / 2;
      const line = lines.find(l => mid > l.top && mid < l.bottom);
      if (line) {
        line.left = Math.min(line.left, r.left);
        line.right = Math.max(line.right, r.right);
        line.top = Math.min(line.top, r.top);
        line.bottom = Math.max(line.bottom, r.bottom);
      } else {
        lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      }
    }
    return lines.map(l => ({ left: l.left - base.left, right: l.right - base.left, top: l.top - base.top, bottom: l.bottom - base.top }));
  }

  /** Shares `total` letters over the lines by width; every line gets at least one. */
  function assignChars(lines, total) {
    const n = lines.length;
    if (!n) return [];
    const widths = lines.map(l => Math.max(1, l.right - l.left));
    const sum = widths.reduce((a, b) => a + b, 0);
    const counts = widths.map(w => Math.max(1, Math.round((total * w) / sum)));
    let diff = Math.max(total, n) - counts.reduce((a, b) => a + b, 0);
    for (let i = 0; diff > 0; i = (i + 1) % n, diff--) counts[i]++;
    for (let i = n - 1; diff < 0; i = (i - 1 + n) % n) {
      if (counts[i] > 1) { counts[i]--; diff++; }
    }
    return counts;
  }

  const pct = (v, of) => `${((v / Math.max(1, of)) * 100).toFixed(3)}%`;

  /**
   * The clip and caret after `typed` letters: lines above are shown whole, the current line up to the
   * caret. Line cuts sit halfway between line boxes so descenders and ascenders are never sliced.
   */
  function typingFrame(typing, typed, width, height) {
    const { lines, counts } = typing;
    const pad = T.TYPE_PAD_PX;
    let i = 0;
    let before = 0;
    while (i < lines.length - 1 && typed >= before + counts[i]) { before += counts[i]; i++; }
    const line = lines[i];
    const into = clamp((typed - before) / counts[i], 0, 1);
    const x = line.left + (line.right - line.left) * into;
    const mid = (a, b) => (a + b) / 2;
    const top = i === 0 ? -pad : mid(lines[i - 1].bottom, line.top);
    const bottom = i === lines.length - 1 ? height + pad : mid(line.bottom, lines[i + 1].top);
    const L = -pad;
    const R = width + pad;
    const pts = [[L, -pad], [R, -pad], [R, top], [x, top], [x, bottom], [L, bottom]];
    return {
      clip: `polygon(${pts.map(([px, py]) => `${pct(px, width)} ${pct(py, height)}`).join(', ')})`,
      caret: { x, top: line.top, bottom: line.bottom },
    };
  }

  /**
   * Moves a cursor toward (tx, ty): the goal is eased first so new targets never jump, then followed by
   * a critically damped spring, sub-stepped so it is stable at any frame rate.
   */
  function followGoal(a, tx, ty, dt, omega) {
    const ease = 1 - Math.exp(-dt / T.GOAL_TAU_S);
    a.gx += (tx - a.gx) * ease;
    a.gy += (ty - a.gy) * ease;
    const k = omega * omega;
    const c = 2 * omega;
    const n = Math.max(1, Math.ceil(dt / T.SUBSTEP_S));
    const h = dt / n;
    for (let s = 0; s < n; s++) {
      a.vx += (k * (a.gx - a.x) - c * a.vx) * h;
      a.vy += (k * (a.gy - a.y) - c * a.vy) * h;
      a.x += a.vx * h;
      a.y += a.vy * h;
    }
  }

  const normText = s => s.replace(/\s+/g, ' ').trim();

  const helpers = {
    T, clamp, easeInOutCubic, dragDuration, typeDuration, alphaOf, dragGeometry, dragInset,
    linesFromRects, assignChars, typingFrame, followGoal, normText,
  };
  if (isNode) { module.exports = helpers; return; }

  // ------------------------------------------------------------------ reading the page

  const hasBox = cs =>
    alphaOf(cs.backgroundColor) > T.VISIBLE_ALPHA ||
    cs.backgroundImage !== 'none' ||
    cs.boxShadow !== 'none' ||
    ['Top', 'Right', 'Bottom', 'Left'].some(side =>
      parseFloat(cs[`border${side}Width`]) > 0 &&
      cs[`border${side}Style`] !== 'none' &&
      alphaOf(cs[`border${side}Color`]) > T.VISIBLE_ALPHA);

  const ownText = el => Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());

  const onlyInline = (el, view) =>
    Array.from(el.children).every(c => {
      const d = view.getComputedStyle(c).display;
      return d === 'inline' || d === 'none' || c.localName === 'br';
    });

  /** A looping animation that moves the element itself (a marquee, a logo strip): built as one piece. */
  const movesByItself = el =>
    el.getAnimations().some(a => {
      if (!a.effect || a.effect.getTiming().iterations !== Infinity) return false;
      return a.effect.getKeyframes().some(k => T.MOVING_PROPS.some(p => p in k));
    });

  function collect(doc, scope) {
    const view = doc.defaultView;
    const vw = view.innerWidth;
    const vh = view.innerHeight;
    const units = [];

    const visitChildren = el => { for (const c of Array.from(el.children)) visit(c); };
    const visit = el => {
      if (units.length >= T.MAX_PIECES) return;
      const tag = el.localName;
      if (T.SKIP_TAGS.has(tag) || el.hasAttribute(T.HOST_ATTR)) return;
      const cs = view.getComputedStyle(el);
      if (cs.display === 'none') return;
      if (cs.display === 'contents') { visitChildren(el); return; }
      if (cs.visibility !== 'visible' || parseFloat(cs.opacity) === 0) return;

      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        if (cs.overflow === 'visible') visitChildren(el);
        return;
      }
      // Off to the side (carousel slides and the like) is left alone, so it never pops in late.
      if (rect.right <= 0 || rect.left >= vw) return;
      if (scope === 'viewport' && (rect.bottom <= 0 || rect.top >= vh)) return;

      const push = kind => units.push({ el, kind, rect, text: normText(el.textContent || '') });
      if (movesByItself(el)) { push('box'); return; }
      if (T.MEDIA_TAGS.has(tag)) { push(rect.width * rect.height < T.SMALL_AREA_PX ? 'control' : 'media'); return; }
      if (T.CONTROL_TAGS.has(tag) || el.getAttribute('role') === 'button') { push('control'); return; }

      const box = hasBox(cs);
      if (ownText(el) && onlyInline(el, view)) {
        if (box && rect.height <= T.CONTROL_BOX.maxH && rect.width <= T.CONTROL_BOX.maxW) { push('control'); return; }
        const big = T.HEADING_RE.test(tag) || parseFloat(cs.fontSize) >= T.BIG_FONT_PX;
        push(big ? 'heading' : 'text');
        return;
      }
      if (box) {
        const backdrop = rect.width >= vw * T.BACKDROP.w && rect.height >= vh * T.BACKDROP.h;
        if (!backdrop) push(/url\(/.test(cs.backgroundImage) && !el.children.length ? 'media' : 'box');
      } else if (ownText(el)) {
        push('box');
      }
      visitChildren(el);
    };

    if (doc.body) visitChildren(doc.body);
    return units;
  }

  /** Groups runs of small labels, links each piece to the piece that contains it, orders top to bottom. */
  function plan(units, view) {
    const vh = view.innerHeight;
    const isLabel = u =>
      (u.kind === 'text' || u.kind === 'control') && u.text.length > 0 && u.text.length <= T.LABEL.maxChars &&
      u.rect.height <= T.LABEL.maxH && u.rect.width <= T.LABEL.maxW;
    const groupKey = el => {
      const p = el.parentElement;
      if (!p) return null;
      return p.childElementCount > 1 ? p : p.parentElement;
    };

    const batches = [];
    for (const u of units) {
      const last = batches[batches.length - 1];
      const prev = last && last[last.length - 1];
      const joins = prev && isLabel(prev) && isLabel(u) && last.length < T.GROUP.maxSize &&
        groupKey(prev.el) === groupKey(u.el) && Math.abs(u.rect.top - prev.rect.top) <= T.GROUP.rowTolerancePx &&
        !prev.el.contains(u.el);
      if (joins) last.push(u);
      else batches.push([u]);
    }

    const tasks = batches.map((batch, id) => {
      const top = Math.min(...batch.map(u => u.rect.top));
      const bottom = Math.max(...batch.map(u => u.rect.bottom));
      return {
        id,
        els: batch.map(u => u.el),
        kind: batch.length > 1 ? 'group' : batch[0].kind,
        text: batch[0].text,
        docTop: top + view.scrollY,
        inView: top < vh && bottom > 0,
        dep: null,
        state: 'todo',
        clips: [],
        frame: null,
        typing: null,
        geo: null,
        buildMs: 0,
      };
    });

    const owner = new Map();
    tasks.forEach(t => t.els.forEach(el => owner.set(el, t)));
    for (const t of tasks) {
      for (let p = t.els[0].parentElement; p; p = p.parentElement) {
        const found = owner.get(p);
        if (found && found !== t) { t.dep = found; break; }
      }
    }
    return tasks.sort((a, b) =>
      Math.round(a.docTop / T.ROW_BUCKET_PX) - Math.round(b.docTop / T.ROW_BUCKET_PX) || a.id - b.id);
  }

  function prepareTyping(el, text) {
    if (!text.length) return null;
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    const lines = linesFromRects(Array.from(range.getClientRects()), el.getBoundingClientRect());
    if (!lines.length) return null;
    const counts = assignChars(lines, text.length);
    return { lines, counts, total: counts.reduce((a, b) => a + b, 0) };
  }

  // ------------------------------------------------------------------ the overlay

  const ARROW = c => `<svg class="g arrow" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 2v18l4.8-4.4 3.4 7.6 3-1.3-3.4-7.5H17z" fill="${c}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  const CROSS = c => `<svg class="g xhair" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v8M12 14v8M2 12h8M14 12h8" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><path d="M12 2v8M12 14v8M2 12h8M14 12h8" stroke="${c}" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  const IBEAM = c => `<svg class="g ibeam" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 3h7M8.5 21h7M12 3v18" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><path d="M8.5 3h7M8.5 21h7M12 3v18" stroke="${c}" stroke-width="1.6" stroke-linecap="round"/></svg>`;

  const CSS = `
    :host{all:initial}
    .stage{position:absolute;inset:0;font:600 11px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:.01em}
    .cursor{position:absolute;left:0;top:0;opacity:0;transition:opacity ${T.FADE_MS}ms ease;will-change:transform}
    .cursor.on{opacity:1}
    .cursor .g{position:absolute;display:none;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35))}
    .cursor .arrow{display:block;left:-3px;top:-2px}
    .cursor .xhair,.cursor .ibeam{left:-12px;top:-12px}
    .cursor.cross .arrow,.cursor.type .arrow{display:none}
    .cursor.cross .xhair,.cursor.type .ibeam{display:block}
    .tag{position:absolute;left:14px;top:18px;padding:3px 7px;border-radius:999px;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.25)}
    .cursor.cross .tag,.cursor.type .tag{left:12px;top:12px}
    .frame{position:absolute;left:0;top:0;box-sizing:border-box;border:${T.FRAME_BORDER_PX}px solid var(--c);background:color-mix(in srgb,var(--c) 7%,transparent);transition:opacity ${T.FRAME_FADE_MS}ms ease}
    .frame.typing{background:transparent}
    .frame.closing{opacity:0}
    .frame i{position:absolute;width:7px;height:7px;box-sizing:border-box;background:#fff;border:1.5px solid var(--c);border-radius:1px}
    .frame .tl{left:-4px;top:-4px}.frame .tr{right:-4px;top:-4px}.frame .bl{left:-4px;bottom:-4px}.frame .br{right:-4px;bottom:-4px}
    .frame .dim{position:absolute;right:0;top:calc(100% + 7px);padding:2px 6px;border-radius:4px;background:var(--c);color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}
    .frame s{position:absolute;border:0 dashed var(--c);opacity:.5}
    .frame .gl{right:100%;top:-1px;width:100vw;border-top-width:1px}
    .frame .gr{left:100%;bottom:-1px;width:100vw;border-bottom-width:1px}
    .frame .gt{bottom:100%;left:-1px;height:100vh;border-left-width:1px}
    .frame .gb{top:100%;right:-1px;height:100vh;border-right-width:1px}
    .caret{position:absolute;left:0;top:0;width:2px;background:var(--c);border-radius:1px}
  `;

  // ------------------------------------------------------------------ the build

  function start(doc, rawSettings) {
    const view = doc.defaultView;
    const s = root.CursorCrewConfig.normalize(rawSettings);
    const downOnly = !rawSettings || rawSettings.downOnly !== false;   // build only while scrolling down
    const skipFirst = !rawSettings || rawSettings.skipFirst !== false; // first screen appears without animation
    const recur = !rawSettings || rawSettings.recur !== false;         // re-animate a piece each time it is scrolled to again
    if (!doc.body || typeof doc.body.animate !== 'function') return { ok: false, reason: 'This page cannot be animated.' };

    const units = collect(doc, s.scope);
    if (!units.length) return { ok: true, pieces: 0 };
    const tasks = plan(units, view);

    // Hold every piece at opacity 0 before the browser paints again.
    const holds = new Map();
    const hold = el => holds.set(el, el.animate({ opacity: [0, 0] }, { duration: 1, fill: 'forwards' }));
    const release = el => { const h = holds.get(el); if (h) { h.cancel(); holds.delete(el); } };
    tasks.forEach(t => t.els.forEach(hold));

    const clipAnim = (el, clip) => el.animate([{ clipPath: clip }, { clipPath: clip }], { duration: 1, fill: 'forwards' });
    const setClip = (anim, clip) => anim.effect.setKeyframes([{ clipPath: clip }, { clipPath: clip }]);

    // Put a finished piece back to "to build" and hide it again, so it re-animates
    // the next time it is scrolled into view.
    const resetTask = task => {
      task.clips.forEach(c => c.anim.cancel());
      task.clips = [];
      task.typing = null;
      task.geo = null;
      task.state = 'todo';
      task.els.forEach(el => { if (el.isConnected) hold(el); });
      if (task.frame) { task.frame.node.remove(); task.frame = null; }
    };

    const host = doc.createElement('div');
    host.setAttribute(T.HOST_ATTR, '');
    host.style.cssText = `all:initial;position:fixed;inset:0;pointer-events:none;z-index:${T.Z_TOP};overflow:hidden;contain:strict;`;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${CSS}</style><div class="stage"></div>`;
    const stage = shadow.querySelector('.stage');
    doc.documentElement.appendChild(host);

    const vw = () => view.innerWidth;
    const vh = () => view.innerHeight;

    const agents = root.CursorCrewConfig.CREW.slice(0, s.crewSize).map((member, i) => {
      const node = doc.createElement('div');
      node.className = 'cursor';
      node.innerHTML = ARROW(member.color) + IBEAM(member.color) + (s.crosshair ? CROSS(member.color) : '') + (s.names ? '<b class="tag"></b>' : '');
      const tag = node.querySelector('.tag');
      if (tag) { tag.textContent = member.name; tag.style.background = member.color; tag.style.color = member.ink; }
      stage.appendChild(node);
      const x = vw() * (T.SPAWN.x0 + Math.random() * T.SPAWN.xSpan);
      const y = vh() * (T.SPAWN.y0 + Math.random() * T.SPAWN.ySpan);
      // Cursors that have not worked yet go first, in roster order.
      return { member, node, x, y, gx: x, gy: y, ix: x, iy: y, vx: 0, vy: 0, task: null, phase: 'idle', t0: 0, idleSince: i - 1e9 };
    });
    const put = a => { a.node.style.transform = `translate3d(${a.x}px, ${a.y}px, 0)`; };
    agents.forEach(a => { put(a); if (!downOnly) a.node.classList.add('on'); }); // down-only: cursors appear only while building

    // In scroll mode a piece is handed out only while it is on screen.
    let io = null;
    if (s.scope === 'scroll') {
      const owner = new Map();
      const visible = new Set();
      tasks.forEach(t => t.els.forEach(el => owner.set(el, t)));
      io = new view.IntersectionObserver(entries => {
        for (const entry of entries) {
          const t = owner.get(entry.target);
          if (!t) continue;
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
          t.inView = t.els.some(el => visible.has(el));
          if (recur && !t.inView && t.state === 'done') resetTask(t); // left the view: let it build again next time
        }
      });
      owner.forEach((_, el) => io.observe(el));
    }

    const rectOf = task => {
      if (task.els.length === 1) return task.els[0].getBoundingClientRect();
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const el of task.els) {
        const rc = el.getBoundingClientRect();
        l = Math.min(l, rc.left); t = Math.min(t, rc.top); r = Math.max(r, rc.right); b = Math.max(b, rc.bottom);
      }
      return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t };
    };

    /** The next piece: on screen, top first; inside an unbuilt box, the outermost unbuilt box goes first. */
    const nextTask = () => {
      for (const t of tasks) {
        if (t.state !== 'todo' || !t.inView) continue;
        let pick = t;
        for (let d = t.dep; d; d = d.dep) if (d.state !== 'done') pick = d;
        if (pick.state === 'todo') return pick;
      }
      return null;
    };

    /** Where the cursor goes: the corner the frame is dragged from, or the first letter of the text. */
    const anchorOf = (task, r) => {
      if (task.typing) {
        const l = task.typing.lines[0];
        return { x: r.left + l.left, y: r.top + (l.top + l.bottom) / 2 };
      }
      const g = task.geo || dragGeometry(r, vw(), vh(), T.EDGE_MARGIN_PX);
      return { x: r.left + g.ox, y: r.top + g.oy };
    };

    const finishTask = task => {
      task.clips.forEach(c => c.anim.cancel());
      task.clips = [];
      task.els.forEach(release);
      task.state = 'done';
      if (task.frame) {
        const node = task.frame.node;
        node.classList.add('closing');
        view.setTimeout(() => node.remove(), T.FRAME_FADE_MS);
        task.frame = null;
      }
    };

    // Reveal a piece at once, with no cursor (first screen, or while not scrolling down).
    const instantReveal = task => {
      task.clips.forEach(c => c.anim.cancel());
      task.clips = [];
      task.els.forEach(release);
      task.state = 'done';
      if (task.frame) { task.frame.node.remove(); task.frame = null; }
    };

    // Cursors build while the reader is going down the page: scrolling down turns
    // building on and it stays on (so the crew finishes the content in view even if
    // you pause); scrolling up turns it off, so nothing builds on the way back up.
    let allowBuild = false, revealUp = false, lastSY = view.scrollY || 0;
    const onScrollDir = () => {
      const y = view.scrollY || 0;
      if (y > lastSY + 1) { allowBuild = true; revealUp = false; }
      else if (y < lastSY - 1) { allowBuild = false; revealUp = true; }
      lastSY = y;
    };
    view.addEventListener('scroll', onScrollDir, { passive: true });
    const buildingAllowed = () => !downOnly || allowBuild;

    const assign = now => {
      const idle = agents.filter(a => !a.task).sort((a, b) => a.idleSince - b.idleSince);
      for (const a of idle) {
        let task = nextTask();
        while (task && !task.els.some(el => el.isConnected)) { finishTask(task); task = nextTask(); }
        if (!task) return;
        task.state = 'active';
        const typable = s.text === 'type' && task.els.length === 1 && (task.kind === 'text' || task.kind === 'heading') &&
          task.text.length <= T.MAX_TYPED_CHARS;
        task.typing = typable ? prepareTyping(task.els[0], task.text) : null;
        a.task = task;
        a.phase = 'travel';
        a.t0 = now;
        a.node.classList.add('on');
      }
    };

    const openFrame = (task, r, agent) => {
      const node = doc.createElement('div');
      node.className = task.typing ? 'frame typing' : 'frame';
      node.style.setProperty('--c', agent.member.color);
      node.style.setProperty('--ink', agent.member.ink);
      node.innerHTML = (s.guides ? '<s class="gl"></s><s class="gt"></s><s class="gr"></s><s class="gb"></s>' : '') +
        '<i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i><span class="dim"></span>' +
        (task.typing ? '<span class="caret"></span>' : '');
      stage.appendChild(node);
      task.geo = task.typing ? { ox: 0, oy: 0, w: r.width, h: r.height } : dragGeometry(r, vw(), vh(), T.EDGE_MARGIN_PX);
      task.frame = { node, dim: node.querySelector('.dim'), caret: node.querySelector('.caret') };
    };

    const placeFrame = (task, r, e) => {
      const g = task.geo;
      const f = task.frame;
      f.node.style.transform = `translate3d(${r.left + g.ox}px, ${r.top + g.oy}px, 0)`;
      f.node.style.width = `${Math.max(1, g.w * e)}px`;
      f.node.style.height = `${Math.max(1, g.h * e)}px`;
      f.dim.textContent = `${Math.round(g.w * e)} × ${Math.round(g.h * e)}`;
    };

    const startBuild = (task, r, pace) => {
      if (task.typing) {
        const el = task.els[0];
        task.buildMs = typeDuration(task.typing.total, pace);
        if (el.isConnected) {
          task.clips.push({ el, anim: clipAnim(el, typingFrame(task.typing, 0, r.width, r.height).clip) });
          release(el);
        }
        return;
      }
      task.buildMs = dragDuration(task.geo.w, task.geo.h, pace);
      const x0 = r.left + task.geo.ox;
      const y0 = r.top + task.geo.oy;
      task.els.forEach(el => {
        if (!el.isConnected) return;
        task.clips.push({ el, anim: clipAnim(el, dragInset(el.getBoundingClientRect(), x0, y0)) });
        release(el);
      });
    };

    let raf = 0;
    let last = 0;
    let startAt = 0;
    let lastDrift = 0;
    let pace = s.pace;
    let boosted = false;
    let finishedAll = false;
    let disposed = false;
    const firstScreen = tasks.filter(t => t.inView);
    if (skipFirst) firstScreen.forEach(instantReveal); // the first screen shows at once, without the crew

    const stepAgent = (a, now, dt, omega, pressMs, travelMax) => {
      const task = a.task;
      let tx = a.ix;
      let ty = a.iy;
      if (task) {
        const r = rectOf(task);
        const at = anchorOf(task, r);
        if (a.phase === 'travel') {
          tx = at.x; ty = at.y;
          if (Math.hypot(at.x - a.x, at.y - a.y) < T.ARRIVE_PX || now - a.t0 > travelMax) {
            openFrame(task, r, a);
            placeFrame(task, r, task.typing ? 1 : 0);
            a.phase = 'press';
            a.t0 = now;
            a.node.classList.add(task.typing ? 'type' : s.crosshair ? 'cross' : 'drag');
          }
        } else if (a.phase === 'press') {
          // A beat on the corner, pressing down, held exactly on it.
          const p = anchorOf(task, r);
          a.x = a.gx = p.x; a.y = a.gy = p.y; a.vx = a.vy = 0;
          placeFrame(task, r, task.typing ? 1 : 0);
          if (now - a.t0 >= pressMs) { startBuild(task, r, pace); a.phase = 'build'; a.t0 = now; }
          put(a);
          return;
        } else if (a.phase === 'build') {
          const p = clamp((now - a.t0) / task.buildMs, 0, 1);
          let cx;
          let cy;
          if (task.typing) {
            const tf = typingFrame(task.typing, Math.floor(p * task.typing.total), r.width, r.height);
            task.clips.forEach(c => setClip(c.anim, tf.clip));
            placeFrame(task, r, 1);
            const caret = task.frame.caret;
            caret.style.transform = `translate3d(${tf.caret.x - T.FRAME_BORDER_PX - 1}px, ${tf.caret.top - T.FRAME_BORDER_PX}px, 0)`;
            caret.style.height = `${tf.caret.bottom - tf.caret.top}px`;
            // The text cursor rests where it clicked while the keys do the work.
            cx = at.x; cy = at.y;
          } else {
            const e = easeInOutCubic(p);
            cx = r.left + task.geo.ox + task.geo.w * e;
            cy = r.top + task.geo.oy + task.geo.h * e;
            task.clips.forEach(c => setClip(c.anim, dragInset(c.el.getBoundingClientRect(), cx, cy)));
            placeFrame(task, r, e);
          }
          if (dt > 0) { a.vx = (cx - a.x) / dt; a.vy = (cy - a.y) / dt; }
          a.x = a.gx = cx; a.y = a.gy = cy;
          if (p < 1) { put(a); return; }
          finishTask(task);
          a.task = null;
          a.phase = 'idle';
          a.idleSince = now;
          a.node.classList.remove('type', 'cross', 'drag');
          // Let go and glide to a stop right where it is.
          a.ix = tx = a.x + a.vx * T.RELEASE_GLIDE_S;
          a.iy = ty = a.y + a.vy * T.RELEASE_GLIDE_S;
        }
      } else if (s.after === 'fade' && a.node.classList.contains('on') && now - a.idleSince > T.IDLE_FADE_MS) {
        a.node.classList.remove('on');
      }
      tx = clamp(tx, -T.OFFSCREEN_SLACK_PX, vw() + T.OFFSCREEN_SLACK_PX);
      ty = clamp(ty, -T.OFFSCREEN_SLACK_PX, vh() + T.OFFSCREEN_SLACK_PX);
      followGoal(a, tx, ty, dt, omega);
      put(a);
    };

    const drift = now => {
      if (now - lastDrift < T.DRIFT_EVERY_MS) return;
      lastDrift = now;
      const m = T.EDGE_MARGIN_PX * 4;
      for (const a of agents) {
        if (a.task) continue;
        a.ix = clamp(a.ix + (Math.random() * 2 - 1) * T.DRIFT_RADIUS_PX, m, vw() - m);
        a.iy = clamp(a.iy + (Math.random() * 2 - 1) * T.DRIFT_RADIUS_PX, m, vh() - m);
      }
    };

    const skipAll = () => {
      tasks.forEach(t => { if (t.state !== 'done') finishTask(t); });
      agents.forEach(a => { a.task = null; a.phase = 'idle'; a.node.classList.remove('type', 'cross', 'drag'); });
    };

    const allDone = () => {
      finishedAll = true;
      if (s.after === 'fade') {
        agents.forEach(a => a.node.classList.remove('on'));
        view.setTimeout(dispose, T.FADE_MS + 50);
      }
    };

    const tick = t => {
      if (disposed) return;
      raf = view.requestAnimationFrame(tick);
      try {
        if (!last) last = t;
        const dt = Math.min(T.MAX_DT_S, (t - last) / 1000);
        last = t;
        if (!startAt) startAt = t + T.START_DELAY_MS;
        if (t < startAt) return;
        if (s.scope === 'viewport' && !finishedAll && t - startAt > T.MAX_RUN_MS) skipAll();
        // Once the first screen is up, parts reached by scrolling are built at a brisker pace.
        if (!boosted && firstScreen.every(x => x.state === 'done')) { boosted = true; pace = s.pace * T.SCROLL_PACE_BOOST; }

        if (buildingAllowed()) assign(t);
        else if (revealUp) { let due; while ((due = nextTask())) instantReveal(due); } // going up: reveal without cursors
        const omega = 2 * Math.PI * T.SPRING_HZ * Math.sqrt(Math.min(pace, T.SPRING_PACE_CAP));
        const pressMs = T.PRESS_MS / pace;
        const travelMax = T.TRAVEL_MAX_MS / Math.sqrt(pace);
        for (const a of agents) stepAgent(a, t, dt, omega, pressMs, travelMax);
        if (s.after === 'drift') drift(t);
        if (!finishedAll && tasks.every(x => x.state === 'done')) allDone();
      } catch (err) {
        console.warn('Cursor Crew stopped:', err);
        dispose();
      }
    };

    const onKey = e => { if (e.key === 'Escape') dispose(); };

    function dispose() {
      if (disposed) return;
      disposed = true;
      view.cancelAnimationFrame(raf);
      tasks.forEach(t => t.clips.forEach(c => c.anim.cancel()));
      holds.forEach(h => h.cancel());
      holds.clear();
      if (io) io.disconnect();
      view.removeEventListener('keydown', onKey, true);
      view.removeEventListener('pagehide', dispose);
      view.removeEventListener('scroll', onScrollDir);
      host.remove();
      if (active && active.dispose === dispose) active = null;
    }

    view.addEventListener('keydown', onKey, true);
    view.addEventListener('pagehide', dispose);
    raf = view.requestAnimationFrame(tick);

    return { ok: true, pieces: tasks.length, dispose };
  }

  // ------------------------------------------------------------------ public API

  let active = null;

  root.CursorCrew = Object.freeze({
    version: T.VERSION,
    /** Starts a build on this page (stopping any running one). Returns a plain, serializable summary. */
    play(settings) {
      try {
        if (active) active.dispose();
        const run = start(document, settings);
        if (run.dispose) active = run;
        return { ok: run.ok, pieces: run.pieces || 0, reason: run.reason || '' };
      } catch (err) {
        if (active) active.dispose();
        return { ok: false, pieces: 0, reason: String((err && err.message) || err) };
      }
    },
    /** Stops the build and puts the page back exactly as it was. */
    stop() {
      if (!active) return false;
      active.dispose();
      return true;
    },
    isPlaying: () => active !== null,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);

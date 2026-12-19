// ==UserScript==
// @name         YT Perception
// @version      2.0.0
// @description  Shows the system time (top-right) in YouTube fullscreen. Fades with the player controls; click it to pin it on screen. Spring-physics + blur animations.
// @match        https://www.youtube.com/*
// @match        https://www.youtube-nocookie.com/embed/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ================================================================
   *  Config (tweak freely)
   * ============================================================== */
  const TOP_PX = 14;          // distance from top of the player
  const RIGHT_EDGE_PX = 24;   // distance from right edge when NO top-right buttons are visible
  const BUTTON_GAP_PX = 8;    // gap between the clock and the leftmost visible top-right button
  const STORE_KEY = 'ytfsclock_pinned';

  // Spring presets: stiffness / damping / mass (+ settle tolerance).
  // Lower damping = bouncier.
  const SPRINGS = {
    in:  { k: 420, c: 17, m: 1, eps: 0.004 }, // controls come back: bouncy
    out: { k: 520, c: 40, m: 1, eps: 0.004 }, // controls go poof: tight, barely bounces
    pop: { k: 380, c: 11, m: 1, eps: 0.012 }, // pin / unpin: very bouncy
  };

  const CLOCK_ID  = 'ytp-fs-clock';
  const TEXT_CLS  = 'ytp-fs-clock__text';
  const DOT_CLS   = 'ytp-fs-clock__dot';
  const WASH_CLS  = 'ytp-fs-clock-wash';
  const STYLE_ID  = 'ytp-fs-clock-style';

  /* ================================================================
   *  Spring physics -> CSS linear() easing
   *  Integrates a damped spring (x'' = -k(x-1) - c x') and samples it,
   *  so the same curve drives both CSS transitions and the Web Animations API.
   * ============================================================== */
  function makeSpring({ k, c, m, eps }) {
    const dt = 1 / 240;
    const xs = [0];
    let x = 0, v = 0;
    for (let i = 0; i < 240 * 2; i++) {           // simulate up to 2s
      const a = (-k * (x - 1) - c * v) / m;
      v += a * dt;                                  // semi-implicit Euler
      x += v * dt;
      xs.push(x);
    }
    let last = xs.length - 1;
    while (last > 0 && Math.abs(xs[last] - 1) < eps) last--;
    const settle = Math.min(xs.length - 1, last + 6);
    const ms = Math.max(180, Math.round((settle * dt) * 1000));

    const N = 48;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const idx = Math.round((i / N) * settle);
      pts.push(i === N ? 1 : +xs[idx].toFixed(3));
    }
    return { ms, css: `linear(${pts.join(', ')})` };
  }

  const supportsLinear = (() => {
    try { return CSS.supports('animation-timing-function', 'linear(0, 1)'); }
    catch (e) { return false; }
  })();

  const SPR = {};
  for (const name of Object.keys(SPRINGS)) {
    SPR[name] = supportsLinear
      ? makeSpring(SPRINGS[name])
      : (name === 'out'
          ? { ms: 260, css: 'cubic-bezier(0.4, 0, 0.2, 1)' }
          : { ms: 560, css: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });  // overshoot fallback
  }

  /* ================================================================
   *  Styles (built from YouTube's own player CSS conventions)
   * ============================================================== */
  const css = `
    .${CLOCK_ID} {
      display: none;
      position: absolute;
      top: ${TOP_PX}px;
      right: var(--ytp-fs-clock-right, ${RIGHT_EDGE_PX}px);
      z-index: 60; /* same layer as .ytp-chrome-top / .ytp-chrome-bottom */
      padding: 4px 10px;
      border-radius: 4px;
      font-family: "YouTube Noto", Roboto, Arial, Helvetica, sans-serif;
      font-size: 18px;
      font-weight: 500;
      line-height: 24px;
      letter-spacing: 0.3px;
      color: #eee;
      text-shadow: 0 0 2px rgba(0, 0, 0, 0.5);
      background: transparent;
      cursor: pointer;
      user-select: none;
      -webkit-user-select: none;
      white-space: nowrap;
      pointer-events: auto;
      opacity: 1;
      transform: none;
      filter: blur(0);
      transform-origin: 100% 50%;
      will-change: transform, filter, opacity;
      transition:
        opacity 0.18s cubic-bezier(0, 0, 0.2, 1),
        transform ${SPR.in.ms}ms ${SPR.in.css},
        filter ${Math.round(SPR.in.ms * 0.6)}ms cubic-bezier(0, 0, 0.2, 1),
        right ${SPR.in.ms}ms ${SPR.in.css},
        background-color 0.15s;
    }

    /* Only exists in fullscreen; springs in with a blur-to-sharp reveal */
    .html5-video-player.ytp-fullscreen .${CLOCK_ID} {
      display: block;
      animation: ytp-fs-clock-in ${SPR.in.ms}ms ${SPR.in.css} backwards;
    }
    @keyframes ytp-fs-clock-in {
      from { opacity: 0; transform: translateY(-14px) scale(0.7); filter: blur(10px); }
    }

    /* Fade out together with the player controls (YouTube adds .ytp-autohide):
       shrinks, drifts up and dissolves into blur */
    .html5-video-player.ytp-autohide .${CLOCK_ID}:not(.${CLOCK_ID}--pinned) {
      opacity: 0;
      transform: translateY(-8px) scale(0.88);
      filter: blur(8px);
      pointer-events: none;
      transition:
        opacity 0.16s cubic-bezier(0.4, 0, 1, 1),
        transform ${SPR.out.ms}ms ${SPR.out.css},
        filter 0.2s cubic-bezier(0.4, 0, 1, 1),
        right ${SPR.in.ms}ms ${SPR.in.css},
        background-color 0.15s;
    }

    .${CLOCK_ID}:hover { background: rgba(28, 28, 28, 0.6); }
    .${CLOCK_ID}:active { transform: scale(0.93); }

    .${TEXT_CLS} {
      display: inline-block;
      vertical-align: middle;
      will-change: transform, filter;
    }

    /* Pin indicator dot (springs open / collapses shut) */
    .${DOT_CLS} {
      display: inline-block;
      vertical-align: middle;
      position: relative;
      top: -1px;
      width: 0;
      height: 5px;
      margin-right: 0;
      border-radius: 50%;
      background: #f03;
      box-shadow: 0 0 6px rgba(255, 0, 51, 0.7);
      opacity: 0;
      transform: scale(0);
      transition:
        width ${SPR.pop.ms}ms ${SPR.pop.css},
        margin-right ${SPR.pop.ms}ms ${SPR.pop.css},
        transform ${SPR.pop.ms}ms ${SPR.pop.css},
        opacity 0.12s linear;
    }
    .${CLOCK_ID}--pinned .${DOT_CLS} {
      width: 5px;
      margin-right: 8px;
      opacity: 1;
      transform: scale(1);
    }

    /* Radial glow that washes over the video on pin / unpin */
    .${WASH_CLS} {
      position: absolute;
      border-radius: 50%;
      pointer-events: none;
      z-index: 30;
      mix-blend-mode: screen;
      will-change: transform, opacity;
    }

    @media (prefers-reduced-motion: reduce) {
      .${CLOCK_ID}, .${DOT_CLS} { transition-duration: 0.01ms !important; animation: none !important; }
    }
  `;

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ================================================================
   *  State
   * ============================================================== */
  function loadPinned() {
    try {
      if (typeof GM_getValue === 'function') return !!GM_getValue(STORE_KEY, false);
    } catch (e) { /* fall through */ }
    try { return localStorage.getItem(STORE_KEY) === '1'; } catch (e) { return false; }
  }

  function savePinned(v) {
    try {
      if (typeof GM_setValue === 'function') { GM_setValue(STORE_KEY, v); return; }
    } catch (e) { /* fall through */ }
    try { localStorage.setItem(STORE_KEY, v ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  let pinned = loadPinned();

  /* ================================================================
   *  Animation helpers
   * ============================================================== */
  const reduceMotion = () => {
    try { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (e) { return false; }
  };

  function anim(node, keyframes, opts) {
    try { return node.animate(keyframes, opts); } catch (e) { return null; }
  }

  function getVideo(player) {
    return player.querySelector('video.html5-main-video') || player.querySelector('video');
  }

  // Expanding / collapsing outline around the clock
  function ring(el, { color, keyframes, duration, delay = 0, easing }) {
    const r = document.createElement('div');
    r.style.cssText =
      `position:absolute;inset:-1px;border-radius:5px;border:2px solid ${color};` +
      'pointer-events:none;box-sizing:border-box;';
    el.appendChild(r);
    const a = anim(r, keyframes, { duration, delay, easing, fill: 'backwards' });
    if (a) a.onfinish = () => r.remove(); else r.remove();
  }

  // Big soft radial glow centred on the clock, painted over the video
  function wash(el, player, { color, keyframes, duration, easing }) {
    const pr = player.getBoundingClientRect();
    const cr = el.getBoundingClientRect();
    const R = Math.min(pr.width, pr.height) * 0.55;
    const cx = cr.left + cr.width / 2 - pr.left;
    const cy = cr.top + cr.height / 2 - pr.top;
    const w = document.createElement('div');
    w.className = WASH_CLS;
    w.style.cssText =
      `left:${cx - R}px;top:${cy - R}px;width:${R * 2}px;height:${R * 2}px;` +
      `background:radial-gradient(circle, ${color} 0%, rgba(0,0,0,0) 68%);`;
    player.appendChild(w);
    const a = anim(w, keyframes, { duration, easing, fill: 'backwards' });
    if (a) a.onfinish = () => w.remove(); else w.remove();
  }

  // The red pin dot, dropped like a bead when you unpin
  function fallingDot(player, rect) {
    const pr = player.getBoundingClientRect();
    const d = document.createElement('div');
    d.style.cssText =
      `position:absolute;z-index:61;pointer-events:none;border-radius:50%;background:#f03;` +
      `box-shadow:0 0 6px rgba(255,0,51,.7);width:${rect.width || 5}px;height:${rect.height || 5}px;` +
      `left:${rect.left - pr.left}px;top:${rect.top - pr.top}px;`;
    player.appendChild(d);
    const a = anim(d, [
      { transform: 'translateY(0) scale(1)',      opacity: 1, easing: 'cubic-bezier(0.5, 0, 1, 0.6)' },
      { transform: 'translateY(34px) scale(1)',    opacity: 1, offset: 0.5, easing: 'cubic-bezier(0, 0.4, 0.5, 1)' },
      { transform: 'translateY(20px) scale(0.9)',  opacity: 1, offset: 0.7, easing: 'cubic-bezier(0.5, 0, 1, 0.6)' },
      { transform: 'translateY(40px) scale(0.5)',  opacity: 0 },
    ], { duration: 820 });
    if (a) a.onfinish = () => d.remove(); else d.remove();
  }

  /* ---- PIN: "lock-in" ------------------------------------------------
   *  Clock is stamped down and springs up; digits snap together from a wide,
   *  blurry, red-hot spread; two red shockwave rings ripple out; the video
   *  underneath gets thumped (punch-in + flash that settles) with a red glow
   *  washing outward from the clock.
   * ------------------------------------------------------------- */
  function playPin(el, player) {
    if (reduceMotion()) return;
    const text = el.querySelector('.' + TEXT_CLS);
    const opt = { duration: SPR.pop.ms, easing: SPR.pop.css };

    anim(el, [
      { transform: 'scale(0.8)', filter: 'blur(3px)' },
      { transform: 'scale(1)',   filter: 'blur(0px)' },
    ], opt);

    if (text) {
      anim(text, [
        { letterSpacing: '7px',   filter: 'blur(7px)', opacity: 0.2, color: '#ff8a9b',
          textShadow: '0 0 14px rgba(255,0,51,0.95)' },
        { letterSpacing: '0.3px', filter: 'blur(0px)', opacity: 1,   color: '#eeeeee',
          textShadow: '0 0 2px rgba(0,0,0,0.5)' },
      ], opt);
    }

    ring(el, {
      color: 'rgba(255,0,51,0.9)', duration: 750, easing: 'cubic-bezier(0.1, 0.7, 0.2, 1)',
      keyframes: [
        { transform: 'scale(1, 1)',     opacity: 0.9 },
        { transform: 'scale(1.5, 2.4)',  opacity: 0 },
      ],
    });
    ring(el, {
      color: 'rgba(255,0,51,0.5)', duration: 900, delay: 140, easing: 'cubic-bezier(0.1, 0.7, 0.2, 1)',
      keyframes: [
        { transform: 'scale(1, 1)',     opacity: 0.7 },
        { transform: 'scale(2.1, 3.6)',  opacity: 0 },
      ],
    });

    wash(el, player, {
      color: 'rgba(255,0,51,0.34)', duration: 900, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
      keyframes: [
        { transform: 'scale(0.15)', opacity: 0 },
        { transform: 'scale(0.7)',  opacity: 1, offset: 0.25 },
        { transform: 'scale(1.5)',  opacity: 0 },
      ],
    });

    const video = getVideo(player);
    if (video) {
      anim(video, [
        { transform: 'scale(1.022)', filter: 'brightness(1.22) blur(2.5px)' },
        { transform: 'scale(1)',     filter: 'brightness(1) blur(0px)' },
      ], { ...opt, composite: 'add' });
    }
  }

  /* ---- UNPIN: "let go" ----------------------------------------------
   *  The opposite energy: clock tilts and sags like something was released,
   *  digits go cold and woozy (squeezed, skewed, blue-grey) before settling;
   *  the red dot falls off and bounces away; a white ring and a pale glow
   *  collapse INTO the clock; the video exhales (sinks, dims) and rebounds.
   * ------------------------------------------------------------- */
  function playUnpin(el, player, dotRect) {
    if (reduceMotion()) return;
    const text = el.querySelector('.' + TEXT_CLS);
    const opt = { duration: SPR.pop.ms, easing: SPR.pop.css };

    anim(el, [
      { transform: 'rotate(-6deg) translateY(-7px) scale(1.07)', filter: 'blur(3px)' },
      { transform: 'rotate(0deg) translateY(0) scale(1)',         filter: 'blur(0px)' },
    ], opt);

    if (text) {
      anim(text, [
        { transform: 'translateY(-5px) skewX(-8deg)', letterSpacing: '-1.2px', filter: 'blur(5px)',
          opacity: 0.35, color: '#9aa0a6' },
        { transform: 'translateY(0) skewX(0deg)',     letterSpacing: '0.3px',  filter: 'blur(0px)',
          opacity: 1,    color: '#eeeeee' },
      ], opt);
    }

    if (dotRect) fallingDot(player, dotRect);

    ring(el, {
      color: 'rgba(255,255,255,0.75)', duration: 620, easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)',
      keyframes: [
        { transform: 'scale(1.8, 2.8)', opacity: 0 },
        { transform: 'scale(1.35, 1.9)', opacity: 0.8, offset: 0.4 },
        { transform: 'scale(1, 1)',      opacity: 0 },
      ],
    });

    wash(el, player, {
      color: 'rgba(210,225,255,0.26)', duration: 760, easing: 'cubic-bezier(0.5, 0, 0.8, 0.6)',
      keyframes: [
        { transform: 'scale(1.5)', opacity: 0 },
        { transform: 'scale(0.9)', opacity: 1, offset: 0.35 },
        { transform: 'scale(0.1)', opacity: 0 },
      ],
    });

    const video = getVideo(player);
    if (video) {
      anim(video, [
        { transform: 'scale(0.982)', filter: 'brightness(0.78) blur(2px)' },
        { transform: 'scale(1)',     filter: 'brightness(1) blur(0px)' },
      ], { ...opt, composite: 'add' });
    }
  }

  // Minute rollover: digits drop in with a springy blur
  function playTick(text) {
    if (reduceMotion() || !text) return;
    anim(text, [
      { transform: 'translateY(10px)', filter: 'blur(6px)', opacity: 0 },
      { transform: 'translateY(0)',    filter: 'blur(0px)', opacity: 1 },
    ], { duration: SPR.in.ms, easing: SPR.in.css });
  }

  /* ================================================================
   *  Clock element
   * ============================================================== */
  function formatTime() {
    return new Date().toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  function applyPinned(el) {
    el.classList.toggle(`${CLOCK_ID}--pinned`, pinned);
    el.title = pinned ? 'Click: fade with controls' : 'Click: keep on screen';
  }

  function createClock() {
    const el = document.createElement('div');
    el.id = CLOCK_ID;
    el.className = CLOCK_ID;

    const dot = document.createElement('span');
    dot.className = DOT_CLS;
    const text = document.createElement('span');
    text.className = TEXT_CLS;
    text.textContent = formatTime();
    el.append(dot, text);

    applyPinned(el);

    // Keep clicks from reaching the video (which would play/pause it)
    const stop = (e) => e.stopPropagation();
    el.addEventListener('mousedown', stop);
    el.addEventListener('mouseup', stop);
    el.addEventListener('dblclick', stop);
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();

      const player = el.parentElement;
      const wasPinned = pinned;
      const dotRect = wasPinned ? dot.getBoundingClientRect() : null; // grab before it collapses

      pinned = !pinned;
      savePinned(pinned);
      applyPinned(el);

      if (player) (pinned ? playPin(el, player) : playUnpin(el, player, dotRect));
    });

    return el;
  }

  function ensureClock() {
    const player = document.getElementById('movie_player') ||
                   document.querySelector('.html5-video-player');
    if (!player) return null;

    let el = player.querySelector(`#${CLOCK_ID}`);
    if (!el) {
      el = createClock();
      player.appendChild(el);
    }
    return el;
  }

  /* ================================================================
   *  Dynamic positioning
   *  Tucks the clock just left of the leftmost *visible* button in YouTube's
   *  top-right group (info/cards button etc.); slides to the edge if none.
   * ============================================================== */
  function isVisible(node) {
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(node);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function updatePosition(player, el) {
    if (!player.classList.contains('ytp-fullscreen')) return;

    const group = player.querySelector('.ytp-chrome-top-buttons');
    const playerRect = player.getBoundingClientRect();
    let leftmost = Infinity;

    if (group) {
      for (const child of group.children) {
        if (!isVisible(child)) continue;
        const left = child.getBoundingClientRect().left;
        if (left < leftmost) leftmost = left;
      }
    }

    const right = Number.isFinite(leftmost)
      ? Math.max(RIGHT_EDGE_PX, Math.round(playerRect.right - leftmost + BUTTON_GAP_PX))
      : RIGHT_EDGE_PX;

    const value = right + 'px';
    if (el.style.getPropertyValue('--ytp-fs-clock-right') !== value) {
      el.style.setProperty('--ytp-fs-clock-right', value);
    }
  }

  /* ================================================================
   *  Update loop
   * ============================================================== */
  let lastText = '';
  function tick() {
    const el = ensureClock();
    if (!el) return;
    const player = el.parentElement;
    updatePosition(player, el);

    const textEl = el.querySelector('.' + TEXT_CLS);
    const t = formatTime();
    if (textEl && textEl.textContent !== t) {
      const shouldAnimate = lastText !== '' && player.classList.contains('ytp-fullscreen');
      textEl.textContent = t;
      if (shouldAnimate) playTick(textEl);
    }
    lastText = t;
  }

  injectStyle();
  tick();
  setInterval(tick, 1000);

  // YouTube is a SPA; make sure we re-attach after navigations / fullscreen changes
  window.addEventListener('yt-navigate-finish', tick);
  document.addEventListener('fullscreenchange', tick);

  // React instantly when the info button appears/disappears (new video, cards loading)
  const obs = new MutationObserver(() => {
    const el = document.getElementById(CLOCK_ID);
    if (el && el.parentElement) updatePosition(el.parentElement, el);
  });
  function observeTopButtons() {
    const group = document.querySelector('.ytp-chrome-top-buttons');
    if (group && !group.__ytfsclockObserved) {
      group.__ytfsclockObserved = true;
      obs.observe(group, {
        attributes: true, childList: true, subtree: true,
        attributeFilter: ['style', 'class', 'hidden', 'aria-hidden'],
      });
    }
  }
  observeTopButtons();
  setInterval(observeTopButtons, 2000);
})();
// ==UserScript==
// @name         Sniper Mode
// @version      1.2.0
// @description  Alt/Option+D to aim, scroll to pick a layer, drag to group, click to hide. Springs, blur and shaders included, Vibecoded.
// @match        *://*/*
// @run-at       document-start
// @noframes
// @grant        GM_addStyle
// @grant        GM_addElement
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  const YELLOW = '#ffd60a';
  const DISSOLVE_MS = 700;
  const STORE = 'hidden:' + location.host;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ───────────────────────── saved rules ───────────────────────── */

  let saved = GM_getValue(STORE, []);
  let savedStyle = null;

  function applySaved() {
    savedStyle?.remove();
    savedStyle = saved.length
      ? GM_addStyle(saved.map((s) => `${s}{display:none!important}`).join('\n'))
      : null;
  }
  applySaved();

  /* ───────────────────────── springs ───────────────────────── */

  class Spring {
    constructor(value, stiffness = 420, damping = 32) {
      this.x = this.t = value;
      this.v = 0;
      this.k = stiffness;
      this.d = damping;
    }
    step(dt) {
      if (reducedMotion) { this.x = this.t; this.v = 0; return this.x; }
      const n = Math.ceil(dt / 0.004);
      const h = dt / n;
      for (let i = 0; i < n; i++) {
        this.v += (this.k * (this.t - this.x) - this.d * this.v) * h;
        this.x += this.v * h;
      }
      return this.x;
    }
    snap(value) { this.x = this.t = value; this.v = 0; }
    get settled() { return Math.abs(this.t - this.x) < 0.005 && Math.abs(this.v) < 0.05; }
  }

  const sp = {
    mode: new Spring(0, 220, 26),
    bx: new Spring(0, 600, 42), by: new Spring(0, 600, 42),
    bw: new Spring(0, 600, 42), bh: new Spring(0, 600, 42),
    pw: new Spring(160, 380, 28), ph: new Spring(40, 380, 28),
    py: new Spring(0, 260, 26),
    card: new Spring(0, 460, 30),
    toast: new Spring(0, 380, 27),
  };

  /* ───────────────────────── state ───────────────────────── */

  let active = false;
  let locked = false;          // true after scrolling: the layer list stops following the mouse
  let stack = [];              // elements under the aim point, topmost first
  let index = 0;
  let mouse = { x: innerWidth / 2, y: innerHeight / 2 };
  let aimDirty = false;
  let pillAtTop = false;
  let wheelSum = 0;
  let wheelAt = 0;
  let cardFor = null;
  let forceStyle = null;
  let raf = 0;
  let last = 0;
  let cardWanted = false;
  const history = [];          // hidden batches, for undo
  const asking = [];           // batches waiting for "keep it hidden?"
  let group = [];              // drag selection under review
  const marks = new Map();     // element -> its highlight in the group
  let drag = null;             // { x, y, moved, base }
  let skipClick = false;       // the click that follows a drag is not a real click
  let peek = null;             // group member hovered in the list
  let ghosts = new WeakSet();  // see-through overlays found under the pointer
  let inerted = [];            // elements whose `inert` we lifted while aiming
  const bursts = [];           // dissolve effects in flight
  let ripple = null;

  /* ───────────────────────── UI ───────────────────────── */

  let ui = null;

  const STYLES = `
    * { box-sizing: border-box; margin: 0; padding: 0;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif; }
    .catcher { position: fixed; inset: 0; cursor: crosshair; pointer-events: none; user-select: none; touch-action: none; }
    .marquee, .mark { position: fixed; left: 0; top: 0; pointer-events: none; display: none; }
    .marquee { border: 1.5px dashed ${YELLOW}; border-radius: 6px; background: rgba(255,214,10,.08); }
    .mark { display: block; border: 2px solid ${YELLOW}; border-radius: 8px; background: rgba(255,214,10,.2);
            box-shadow: 0 0 14px rgba(255,214,10,.4); }
    .actions { position: absolute; bottom: 8px; left: 8px; width: 322px; display: none; gap: 6px; }
    canvas { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .frame { position: fixed; inset: 0; border: 2px solid ${YELLOW}; border-radius: 10px; pointer-events: none; opacity: 0; }
    .box { position: fixed; left: 0; top: 0; border: 2px solid ${YELLOW}; border-radius: 8px; pointer-events: none;
           background: rgba(255,214,10,.10); opacity: 0;
           box-shadow: 0 0 0 1px rgba(0,0,0,.35), 0 0 22px rgba(255,214,10,.45); }
    .glass { background: rgba(28,28,30,.74); color: #f5f5f7; border: 1px solid rgba(255,255,255,.14);
             backdrop-filter: blur(28px) saturate(180%); -webkit-backdrop-filter: blur(28px) saturate(180%);
             box-shadow: 0 16px 48px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.08); }
    .pill { position: fixed; left: 50%; overflow: hidden; border-radius: 20px; pointer-events: none; opacity: 0; }
    .head { position: absolute; top: 0; left: 0; height: 38px; width: max-content; max-width: 340px; min-width: 160px;
            display: flex; align-items: center; gap: 9px; padding: 0 14px; cursor: pointer; font-size: 13px; white-space: nowrap; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: ${YELLOW}; box-shadow: 0 0 10px ${YELLOW}; flex: none; }
    .name { overflow: hidden; text-overflow: ellipsis; font-weight: 590; }
    .count { opacity: .5; font-variant-numeric: tabular-nums; margin-left: auto; }
    .list { position: absolute; top: 40px; left: 0; width: 338px; overflow: hidden; padding: 4px 6px 6px; }
    .row { display: flex; align-items: center; gap: 10px; height: 44px; padding: 0 8px; border-radius: 12px; cursor: pointer;
           transition: background .18s; }
    .row.on { background: rgba(255,214,10,.18); }
    .badge { flex: none; width: 46px; text-align: center; font-size: 10px; font-weight: 700; padding: 3px 0; border-radius: 6px;
             background: rgba(255,255,255,.1); color: ${YELLOW}; text-transform: uppercase; overflow: hidden; }
    .text { min-width: 0; }
    .title, .sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .title { font-size: 13px; }
    .sub { font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; opacity: .5; }
    .card { position: fixed; border-radius: 16px; padding: 10px; pointer-events: none; opacity: 0; width: 300px; }
    .stage { position: relative; height: 180px; border-radius: 9px; overflow: hidden; }
    .meta { font-size: 11px; opacity: .6; padding-top: 8px; text-align: center; }
    .toast { position: fixed; right: 20px; top: 20px; width: 340px; border-radius: 18px; padding: 14px; pointer-events: none; opacity: 0; }
    .toast b { display: block; font-size: 13px; }
    .toast span { display: block; font-size: 12px; opacity: .6; margin: 3px 0 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .btns { display: flex; flex-wrap: wrap; gap: 6px; }
    .btns button { flex-basis: 40%; }
    button { flex: 1; border: 0; border-radius: 10px; padding: 7px 0; font-size: 12px; font-weight: 590; cursor: pointer;
             background: rgba(255,255,255,.12); color: inherit; transition: transform .15s, filter .15s; }
    button:hover { filter: brightness(1.2); }
    button:active { transform: scale(.95); }
    button.primary { background: ${YELLOW}; color: #1c1c1e; }
  `;

  function el(tag, className, parent, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    parent?.appendChild(node);
    return node;
  }

  function buildUI() {
    const host = document.createElement('sniper-mode-ui');
    host.setAttribute('popover', 'manual');
    const fixed = {
      all: 'initial', position: 'fixed', inset: '0', width: '100%', height: '100%', display: 'block',
      margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible',
      'pointer-events': 'none', 'z-index': '2147483647',
    };
    for (const [k, v] of Object.entries(fixed)) host.style.setProperty(k, v, 'important');
    const root = host.attachShadow({ mode: 'open' });
    GM_addElement(root, 'style', { textContent: STYLES });

    const catcher = el('div', 'catcher', root);
    const canvas = el('canvas', '', root);
    const frame = el('div', 'frame', root);
    const box = el('div', 'box', root);

    const markLayer = el('div', '', root);
    const marquee = el('div', 'marquee', root);
    const pill = el('div', 'pill glass', root);
    const head = el('div', 'head', pill);
    head.dataset.act = 'expand';
    el('i', 'dot', head);
    const name = el('span', 'name', head, 'Aim at something');
    const count = el('span', 'count', head);
    const list = el('div', 'list', pill);
    const actions = el('div', 'actions', pill);
    const hideAll = el('button', 'primary', actions, 'Hide all ↵');
    hideAll.dataset.act = 'hide-group';
    el('button', '', actions, 'Cancel · esc').dataset.act = 'cancel-group';

    const card = el('div', 'card glass', root);
    const stage = el('div', 'stage', card);
    const meta = el('div', 'meta', card);

    const toast = el('div', 'toast glass', root);
    const toastTitle = el('b', '', toast);
    const toastSub = el('span', '', toast);
    const btns = el('div', 'btns', toast);
    const keep = el('button', 'primary', btns, 'Always');
    keep.dataset.act = 'keep';
    const wide = el('button', '', btns, 'Look-alikes too');
    wide.dataset.act = 'wide';
    el('button', '', btns, 'Just for now').dataset.act = 'once';
    el('button', '', btns, 'Undo').dataset.act = 'undo-asked';

    document.documentElement.appendChild(host);
    ui = { host, catcher, canvas, frame, box, pill, head, name, count, list, card, stage, meta, toast, toastTitle, toastSub, keep, wide, markLayer, marquee, actions, hideAll, gl: null };
    ui.gl = initShader(canvas);
  }

  function raise() {
    let home = document.documentElement;
    try {   // live inside an open modal dialog, or we can't be clicked
      home = [...document.querySelectorAll('dialog:modal')].filter((d) => d.getClientRects().length).pop() || home;
    } catch { /* no :modal support */ }
    if (ui.host.parentNode !== home) home.appendChild(ui.host);
    try {
      if (ui.host.matches(':popover-open')) ui.host.hidePopover();
      ui.host.showPopover();
    } catch { /* old browser: z-index will have to do */ }
  }

  /* ───────────────────────── shader ───────────────────────── */

  const FRAG = `
    precision highp float;
    uniform vec2 res;
    uniform float time, mode, dpr;
    uniform vec3 ripple;          // x, y, progress
    uniform vec4 boxes[16];       // x, y, w, h
    uniform float ages[16];        // 0..1, negative = unused

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                 mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
      return v;
    }

    void main() {
      vec2 p = vec2(gl_FragCoord.x, res.y * dpr - gl_FragCoord.y) / dpr;
      vec3 gold = vec3(1.0, 0.84, 0.04);
      vec3 hot = vec3(1.0, 0.97, 0.75);
      vec3 col = vec3(0.0);
      float alpha = 0.0;

      // flowing light around the page edge
      float edge = min(min(p.x, res.x - p.x), min(p.y, res.y - p.y));
      float flow = fbm(p * 0.008 + vec2(time * 0.35, -time * 0.22));
      float glow = exp(-edge / (6.0 + 24.0 * flow * flow)) * (0.35 + flow) * mode;
      col += mix(gold, hot, smoothstep(0.55, 0.8, flow)) * glow * 0.8;
      alpha += glow * 0.7;

      // scan ripple on activation
      if (ripple.z >= 0.0) {
        float reach = length(res) * 1.1;
        float d = length(p - ripple.xy) - ripple.z * reach;
        d += (noise(p * 0.03 + time * 2.0) - 0.5) * 18.0;
        float ring = exp(-d * d / 900.0) + 0.18 * exp(d / 160.0) * step(d, 0.0);
        ring *= 1.0 - ripple.z;
        float grid = 1.0 + 0.6 * step(0.92, fract(p.y / 6.0));
        col += mix(gold, hot, exp(-d * d / 200.0)) * ring * grid;
        alpha += ring * 0.8;
      }

      // dissolve: burning cells plus rising embers
      for (int i = 0; i < 16; i++) {
        float t = ages[i];
        if (t < 0.0) continue;
        vec4 b = boxes[i];
        vec2 q = p + vec2((noise(p * 0.02 + time) - 0.5) * 50.0 * t, 70.0 * t * t);
        vec2 local = q - b.xy;
        if (local.x < 0.0 || local.y < 0.0 || local.x > b.z || local.y > b.w) continue;
        float n = fbm(q * 0.035);
        float front = t * 1.15;
        float burn = (1.0 - smoothstep(0.0, 0.09, abs(n - front * 0.75 - 0.1)));
        vec2 cell = floor(q / 3.0);
        float ember = step(1.0 - 0.22 * (1.0 - t), hash(cell)) * smoothstep(0.1, 0.35, t);
        float fade = 1.0 - smoothstep(0.65, 1.0, t);
        float e = (burn * 0.9 + ember) * fade;
        col += mix(gold, hot, hash(cell + 7.0)) * e;
        alpha += e;
      }

      alpha = clamp(alpha, 0.0, 1.0);
      gl_FragColor = vec4(min(col, vec3(alpha)), alpha);   // premultiplied
    }
  `;

  function initShader(canvas) {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false });
    if (!gl) return null;
    const program = gl.createProgram();
    const sources = [
      [gl.VERTEX_SHADER, 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }'],
      [gl.FRAGMENT_SHADER, FRAG],
    ];
    for (const [type, src] of sources) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.warn('[Sniper Mode] shader:', gl.getShaderInfoLog(shader));
        return null;
      }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const u = {};
    for (const n of ['res', 'time', 'mode', 'dpr', 'ripple', 'boxes[0]', 'ages[0]']) u[n] = gl.getUniformLocation(program, n);
    return { gl, u };
  }

  function draw(now) {
    if (!ui.gl) return;
    const { gl, u } = ui.gl;
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (ui.canvas.width !== w || ui.canvas.height !== h) { ui.canvas.width = w; ui.canvas.height = h; }
    gl.viewport(0, 0, w, h);

    let rp = -1;
    if (ripple) {
      rp = (now - ripple.start) / 900;
      if (rp >= 1) { ripple = null; rp = -1; }
    }
    const boxes = new Float32Array(64);
    const ages = new Float32Array(16).fill(-1);
    for (let i = bursts.length - 1; i >= 0; i--) {
      if (now - bursts[i].start > DISSOLVE_MS + 200) bursts.splice(i, 1);
    }
    bursts.slice(-16).forEach((b, i) => {
      boxes.set([b.rect.left, b.rect.top, b.rect.width, b.rect.height], i * 4);
      ages[i] = Math.min(1, (now - b.start) / (DISSOLVE_MS + 200));
    });

    gl.uniform2f(u.res, w / dpr, h / dpr);
    gl.uniform1f(u.time, (now / 1000) % 1000);
    gl.uniform1f(u.mode, Math.max(0, sp.mode.x));
    gl.uniform1f(u.dpr, dpr);
    gl.uniform3f(u.ripple, ripple?.x ?? 0, ripple?.y ?? 0, rp);
    gl.uniform4fv(u['boxes[0]'], boxes);
    gl.uniform1fv(u['ages[0]'], ages);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ───────────────────────── picking ───────────────────────── */

  // Everything painted under a point, including inside open shadow roots.
  function stackAt(x, y, root = document, seen = new Set()) {
    const out = [];
    for (const node of root.elementsFromPoint(x, y)) {
      if (node === ui.host || node === document.documentElement || node === document.body) continue;
      if (node.getRootNode() !== root || seen.has(node)) continue;
      seen.add(node);
      if (node.shadowRoot) out.push(...stackAt(x, y, node.shadowRoot, seen));
      out.push(node);
    }
    return out;
  }

  /* ───────────────────────── seeing through overlays ───────────────────────── */

  const MEDIA = 'img,svg,video,canvas,iframe,input,textarea,select,object,embed';

  const clear = (color) => color === 'transparent' || /(,|\/)\s*0(\.0[0-4]\d*)?\)$/.test(color) && /rgba|\//.test(color);

  // opacity multiplies down the tree, so ask every ancestor
  function opacityOf(node) {
    let o = 1;
    for (let n = node; n && o > 0.05; n = n.parentElement || n.getRootNode().host) o *= Number(getComputedStyle(n).opacity);
    return o;
  }

  const fills = (s) => s.backgroundImage !== 'none' || s.boxShadow !== 'none' || !clear(s.backgroundColor) ||
    (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && !clear(s.borderTopColor));

  // does this element draw something right here, not just somewhere?
  function showsAt(node, x, y) {
    if (node.matches(MEDIA) || node.closest('svg')) return true;
    if (fills(getComputedStyle(node))) return true;
    for (const pseudo of ['::before', '::after']) {
      const s = getComputedStyle(node, pseudo);
      if (s.content !== 'none' && s.opacity !== '0' && s.visibility !== 'hidden' && fills(s)) return true;
    }
    const range = document.createRange();
    return [...node.childNodes].some((c) => {
      if (c.nodeType !== 3 || !c.data.trim()) return false;
      range.selectNodeContents(c);
      return [...range.getClientRects()].some((r) => inside(r, x, y));
    });
  }

  const isEmpty = (node) => !node.shadowRoot && !node.matches(MEDIA) && !node.querySelector(MEDIA) && !textOf(node);

  // Reorders a stack so that real content comes first and see-through layers sink to the bottom.
  function seeThrough(list, x, y) {
    const shows = list.map((n) => showsAt(n, x, y));
    const real = [], ghost = [];
    list.forEach((node, i) => {
      const s = getComputedStyle(node);
      const r = node.getBoundingClientRect();
      const huge = r.width * r.height > innerWidth * innerHeight * 0.6;
      const veil = huge && isEmpty(node) &&                       // dimming scrims and click blockers
        (/rgba|\/|transparent/.test(s.backgroundColor) || Number(s.opacity) < 0.98);
      const hollow = !shows[i] && !list.some((o, j) => o !== node && shows[j] && holds(node, o)) &&
        (isEmpty(node) ||                                         // ripples, invisible hit areas
          ((s.position === 'absolute' || s.position === 'fixed') && // empty part of a floating layer
            list.some((o, j) => j > i && shows[j] && !holds(o, node) && !holds(node, o))));
      if (veil || hollow || opacityOf(node) <= 0.05) { ghosts.add(node); ghost.push(node); }
      else { ghosts.delete(node); real.push(node); }
    });
    return [...real, ...ghost];
  }

  const pick = (x, y) => seeThrough(stackAt(x, y), x, y);

  const KINDS = {
    a: 'Link', img: 'Image', svg: 'Icon', video: 'Video', iframe: 'Embedded frame', button: 'Button',
    input: 'Input', textarea: 'Text field', nav: 'Navigation', header: 'Header', footer: 'Footer',
    aside: 'Sidebar', section: 'Section', article: 'Article', p: 'Paragraph', ul: 'List', ol: 'List',
    li: 'List item', h1: 'Heading', h2: 'Heading', h3: 'Heading', canvas: 'Canvas', form: 'Form',
    table: 'Table', dialog: 'Dialog', span: 'Text', div: 'Box',
  };

  // the first few words inside an element, with spaces between separate pieces
  function textOf(node) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let out = '';
    for (let i = 0; i < 60 && out.length < 40 && walker.nextNode(); i++) {
      const parent = walker.currentNode.parentElement?.localName;
      if (parent !== 'script' && parent !== 'style') out = (out + ' ' + walker.currentNode.data).trim();
    }
    return out;
  }

  function describe(node) {
    const tag = node.localName;
    const kind = KINDS[tag] || tag;
    const label = (node.getAttribute('aria-label') || node.getAttribute('alt') || node.getAttribute('title') ||
      textOf(node)).replace(/\s+/g, ' ').trim().slice(0, 40);
    const id = node.id ? '#' + node.id : '';
    const cls = [...node.classList].slice(0, 2).map((c) => '.' + c).join('');
    return { tag, title: label ? `${kind} · ${label}` : kind, selector: tag + id + cls };
  }

  const showingGroup = () => group.length > 0 && !locked;
  const listed = () => (showingGroup() ? group : stack);

  function aim() {
    aimDirty = false;
    stack = pick(mouse.x, mouse.y);
    index = 0;
    if (!group.length) {       // during review the pill stays put so you can reach it
      pillAtTop = mouse.y > innerHeight * 0.6 ? true : mouse.y < innerHeight * 0.4 ? false : pillAtTop;
    }
    if (showingGroup()) updatePill();
    else renderList();
  }

  function renderList() {
    ui.list.replaceChildren();
    listed().forEach((node, i) => {
      const d = describe(node);
      const row = el('div', 'row', ui.list);
      row.dataset.row = i;
      el('span', 'badge', row, d.tag);
      const text = el('div', 'text', row);
      el('div', 'title', text, d.title);
      el('div', 'sub', text, ghosts.has(node) ? `overlay · ${d.selector}` : d.selector);
    });
    updatePill();
  }

  function updatePill() {
    const grouped = showingGroup();
    const node = grouped ? peek : stack[index];
    const current = stack[index];
    ui.name.textContent = group.length && !locked
      ? `${group.length} selected · click to add or remove`
      : current ? describe(current).title : 'Aim at something';
    ui.count.textContent = !grouped && current ? `${index + 1}/${stack.length}` : '';
    [...ui.list.children].forEach((row, n) => row.classList.toggle('on', listed()[n] === node));
    if (!grouped) ui.list.scrollTop = Math.max(0, index * 44 - 88);

    const open = locked || group.length > 0;
    const listHeight = Math.min(5, listed().length) * 44 + 10;
    const footer = group.length ? 44 : 0;
    ui.list.style.height = listHeight + 'px';
    ui.actions.style.display = group.length ? 'flex' : 'none';
    ui.hideAll.textContent = `Hide ${group.length} ↵`;
    sp.pw.t = open ? 340 : ui.head.offsetWidth + 2;
    sp.ph.t = open ? 40 + listHeight + footer : 40;
    if (open && node) showCard(node);
    else cardWanted = false;
  }

  function select(i) {
    index = Math.max(0, Math.min(stack.length - 1, i));
    updatePill();
  }

  function lock(on) {
    locked = on;
    peek = null;
    if (!on) aimDirty = true;
    renderList();
  }

  /* ───────────────────────── drag grouping ───────────────────────── */

  const SKIP = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template', 'br']);
  const SOLID = 'img,svg,video,iframe,canvas,input,textarea,select,button,object,embed';

  const childrenOf = (node) => [...(node.shadowRoot?.children || []), ...node.children];

  // contains(), but also looking through shadow roots
  function holds(outer, inner) {
    for (let n = inner; n; n = n.parentNode || n.host) if (n === outer) return true;
    return false;
  }

  const hasText = (node) => [...node.childNodes].some((c) => c.nodeType === 3 && c.data.trim());

  // does the element itself put pixels on screen?
  function paintsItself(node) {
    if (node.matches(SOLID) || hasText(node)) return true;
    const s = getComputedStyle(node);
    return s.backgroundImage !== 'none' || s.boxShadow !== 'none' ||
      !['transparent', 'rgba(0, 0, 0, 0)'].includes(s.backgroundColor) ||
      (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none');
  }

  const hasContent = (node) =>
    paintsItself(node) || !!textOf(node) || !!node.querySelector(SOLID) || !!node.shadowRoot;

  const signature = (node) => node.localName + '.' + [...node.classList].sort().join('.');

  // A bare container of repeated items (a grid, a feed). We want the items, not the container.
  function isListWrapper(node) {
    const kids = childrenOf(node).filter((c) => !SKIP.has(c.localName));
    if (kids.length < 2 || paintsItself(node)) return false;
    const counts = new Map();
    for (const k of kids) counts.set(signature(k), (counts.get(signature(k)) || 0) + 1);
    return Math.max(...counts.values()) >= Math.max(2, kids.length * 0.6);
  }

  // Is any part of it (inside the drag box) actually visible, not buried under a popup?
  function onTop(node, r, box) {
    const left = Math.max(r.left, box.left, 0), right = Math.min(r.right, box.right, innerWidth - 1);
    const top = Math.max(r.top, box.top, 0), bottom = Math.min(r.bottom, box.bottom, innerHeight - 1);
    return [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]].some(([fx, fy]) => {
      const x = left + (right - left) * fx, y = top + (bottom - top) * fy;
      const first = pick(x, y).find((n) => !ghosts.has(n) && showsAt(n, x, y));
      return !first || holds(node, first) || holds(first, node);
    });
  }

  // Outermost visible things that sit at least 80% inside the box.
  function collect(box, parent = document.body, out = []) {
    for (const node of childrenOf(parent)) {
      if (out.length >= 100) break;
      if (node === ui.host || SKIP.has(node.localName)) continue;
      const r = node.getBoundingClientRect();
      const w = Math.min(r.right, box.right) - Math.max(r.left, box.left);
      const h = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
      const enclosed = w > 0 && h > 0 && r.width > 3 && r.height > 3 && (w * h) / (r.width * r.height) >= 0.8;
      if (enclosed && getComputedStyle(node).visibility !== 'hidden' && opacityOf(node) > 0.05 && hasContent(node) && !isListWrapper(node)) {
        if (onTop(node, r, box)) out.push(node);
        else collect(box, node, out);
      } else if (node.localName !== 'svg') {
        collect(box, node, out);   // children can stick out of their parents, so keep looking
      }
    }
    return out;
  }

  // a container of something already selected: clicking the gap in a grid shouldn't grab the grid
  const wrapsPick = (node) => !!node && group.some((n) => n !== node && holds(node, n));

  const dragBox = () => ({
    left: Math.min(drag.x, mouse.x), top: Math.min(drag.y, mouse.y),
    right: Math.max(drag.x, mouse.x), bottom: Math.max(drag.y, mouse.y),
  });

  // merge without ever selecting both a parent and its child
  const merge = (base, extra) => [
    ...base.filter((b) => !extra.some((e) => holds(e, b) || holds(b, e))),
    ...extra,
  ];

  function setGroup(nodes) {
    group = nodes;
    peek = null;
    for (const [node, mark] of marks) {
      if (!group.includes(node)) { mark.div.remove(); marks.delete(node); }
    }
    for (const node of group) {
      if (!marks.has(node)) marks.set(node, { div: el('div', 'mark', ui.markLayer), pop: new Spring(0, 500, 24) });
    }
    renderList();
    wake();
  }

  function refreshDrag() {
    drag.dirty = false;
    drag.at = performance.now();
    setGroup(merge(drag.base, collect(dragBox())));
  }

  function toggleMember(x, y) {
    const inGroup = group.find((n) => inside(n.getBoundingClientRect(), x, y));
    if (locked) {              // a scrolled-to layer: add or remove exactly that one
      const node = stack[index];
      if (!node || !inside(node.getBoundingClientRect(), x, y)) return lock(false);
      locked = false;
      return setGroup(group.includes(node) ? group.filter((n) => n !== node) : merge(group, [node]));
    }
    if (inGroup) return setGroup(group.filter((n) => n !== inGroup));
    if (aimDirty) aim();
    if (stack[index] && !wrapsPick(stack[index])) setGroup(merge(group, [stack[index]]));
  }

  /* ───────────────────────── thumbnail ───────────────────────── */

  const COPY = ('display position top left right bottom float width height min-width min-height max-width max-height ' +
    'margin padding box-sizing border border-radius box-shadow outline background-color background-image ' +
    'background-size background-position background-repeat color font-family font-size font-weight font-style ' +
    'line-height letter-spacing text-align text-transform text-decoration white-space text-overflow overflow ' +
    'flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self justify-content gap ' +
    'grid-template-columns grid-template-rows grid-column grid-row opacity visibility object-fit transform ' +
    'vertical-align list-style fill stroke stroke-width z-index').split(' ');

  // Rebuilds a harmless, styled copy: no scripts, handlers, custom elements or frames.
  function snapshot(node, budget) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.data.slice(0, 500));
    if (node.nodeType !== Node.ELEMENT_NODE || budget.n-- <= 0) return null;
    const tag = node.localName;
    if (['script', 'style', 'link', 'meta', 'noscript', 'template', 'audio'].includes(tag)) return null;
    const style = getComputedStyle(node);
    if (style.display === 'none') return null;

    const isSvg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    const media = ['iframe', 'video', 'object', 'embed'].includes(tag);
    const copy = isSvg
      ? document.createElementNS(node.namespaceURI, tag)
      : document.createElement(media || tag.includes('-') ? 'div' : tag);

    if (isSvg) {
      for (const { name, value } of node.attributes) {
        if (!name.startsWith('on') && name !== 'id' && !name.includes(':')) copy.setAttribute(name, value);
      }
    } else if (tag === 'img') {
      copy.src = node.currentSrc || node.src;
    } else if (tag === 'input' && node.type !== 'password' && node.type !== 'file') {
      copy.type = node.type;
      copy.value = node.value;
    }
    for (const p of COPY) copy.style.setProperty(p, style.getPropertyValue(p));
    copy.style.animation = copy.style.transition = 'none';

    if (tag === 'canvas') {
      copy.width = node.width;
      copy.height = node.height;
      try { copy.getContext('2d').drawImage(node, 0, 0); } catch { /* blank is fine */ }
    } else if (media) {
      copy.textContent = tag === 'video' ? '▶ video' : '⧉ embedded content';
      copy.style.background = '#2c2c2e';
      copy.style.color = '#fff';
      copy.style.display = 'grid';
      copy.style.placeContent = 'center';
    } else if (tag !== 'img' && tag !== 'input') {
      for (const child of (node.shadowRoot || node).childNodes) {
        const c = snapshot(child, budget);
        if (c) copy.appendChild(c);
      }
    }
    return copy;
  }

  function backdropOf(node) {
    for (let n = node; n; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor;
      if (c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)') return c;
    }
    return '#fff';
  }

  function showCard(node) {
    cardWanted = true;
    if (cardFor === node) return;
    cardFor = node;
    const r = node.getBoundingClientRect();
    ui.meta.textContent = `${Math.round(r.width)} × ${Math.round(r.height)} px`;
    ui.stage.replaceChildren();
    ui.stage.style.background = backdropOf(node);
    const copy = snapshot(node, { n: 250 });
    if (!copy || !r.width || !r.height) {
      ui.meta.textContent += ' · nothing visible';
      return;
    }
    Object.assign(copy.style, {
      position: 'relative', inset: 'auto', margin: '0', transform: 'none',
      width: r.width + 'px', height: r.height + 'px', maxWidth: 'none', maxHeight: 'none',
    });
    const scale = Math.min(1, 264 / r.width, 164 / r.height);
    const wrap = el('div', '', ui.stage);
    Object.assign(wrap.style, {
      position: 'absolute', width: r.width + 'px', height: r.height + 'px', transformOrigin: '0 0',
      left: (278 - r.width * scale) / 2 + 'px', top: (180 - r.height * scale) / 2 + 'px',
      transform: `scale(${scale})`,
    });
    wrap.appendChild(copy);
    sp.card.x = Math.min(sp.card.x, 0.6);   // little pop on every new layer
  }

  /* ───────────────────────── hiding ───────────────────────── */

  // A selector that matches only this element, or null if we can't make one.
  function selectorFor(node) {
    if (node.getRootNode() !== document) return null;
    const unique = (s) => {
      const found = document.querySelectorAll(s);
      return found.length === 1 && found[0] === node;
    };
    const stable = (s) => s && !/\d{3,}|^(css|sc|jsx)-|[A-Za-z0-9]{6,}__|^:/.test(s);
    const parts = [];
    for (let n = node; n && n !== document.documentElement; n = n.parentElement) {
      let part = CSS.escape(n.localName);
      if (stable(n.id)) {
        parts.unshift('#' + CSS.escape(n.id));
        const s = parts.join(' > ');
        if (unique(s)) return s;
        parts.shift();
      }
      part += [...n.classList].filter(stable).slice(0, 2).map((c) => '.' + CSS.escape(c)).join('');
      const twins = n.parentElement ? [...n.parentElement.children].filter((c) => c.localName === n.localName) : [];
      if (twins.length > 1) part += `:nth-of-type(${twins.indexOf(n) + 1})`;
      parts.unshift(part);
      const s = parts.join(' > ');
      if (unique(s)) return s;
    }
    return null;
  }
  // A looser selector that also catches siblings built the same way, or null if that'd be reckless.
  function lookAlikeFor(node, picked) {
    const parent = node.parentElement;
    if (!parent || node.getRootNode() !== document) return null;
    const base = parent === document.body ? 'body' : selectorFor(parent);
    if (!base) return null;
    const classes = [...node.classList].filter((c) => !/\d{3,}|^(css|sc|jsx)-|[A-Za-z0-9]{6,}__/.test(c)).slice(0, 2);
    const twinsPicked = picked.filter((p) => p.parentElement === parent && p.localName === node.localName).length;
    if (!classes.length && (twinsPicked < 2 || parent === document.body)) return null;
    const rule = `${base} > ${CSS.escape(node.localName)}` + classes.map((c) => '.' + CSS.escape(c)).join('');
    return document.querySelectorAll(rule).length <= 50 ? rule : null;
  }

  function hide(nodes) {
    const hidden = (n) => history.some((b) => b.records.some((r) => r.node === n));
    const targets = [nodes].flat().filter((n) => n && !hidden(n));
    if (!targets.length) return;

    const exact = [], wide = [];
    let loose = false;
    for (const node of targets) {
      const own = selectorFor(node);
      const alike = targets.length > 1 ? lookAlikeFor(node, targets) : null;
      if (own) exact.push(own);
      if (alike) loose = true;
      if (alike || own) wide.push(alike || own);
    }
    const batch = {
      exact, wide: loose ? [...new Set(wide)] : [], saved: [], extra: 0,
      title: targets.length > 1 ? `${targets.length} elements` : describe(targets[0]).title,
      records: targets.map((node) => ({
        node, rect: node.getBoundingClientRect(),
        prev: node.style.getPropertyValue('display'), priority: node.style.getPropertyPriority('display'),
      })),
    };
    if (loose) {
      batch.extra = [...document.querySelectorAll(batch.wide.join(','))].filter((n) => !targets.includes(n)).length;
    }
    history.push(batch);
    cardWanted = false;
    const start = performance.now();
    for (const r of batch.records) bursts.push({ rect: r.rect, start });

    const finish = () => {
      for (const r of batch.records) {
        r.anim?.cancel();
        r.node.style.setProperty('display', 'none', 'important');
      }
      raise();                 // in case we just hid the dialog we were living in
      if (active) { locked = false; aimDirty = true; }
      wake();
    };
    if (reducedMotion) finish();
    else {
      for (const r of batch.records) {
        try {
          r.anim = r.node.animate(
            [{ opacity: 1, filter: 'blur(0px) brightness(1)' },
             { opacity: 0.8, filter: 'blur(3px) brightness(1.5)', offset: 0.3 },
             { opacity: 0, filter: 'blur(18px) brightness(2)' }],
            { duration: DISSOLVE_MS, easing: 'cubic-bezier(.3,0,.2,1)', fill: 'forwards' });
        } catch { /* just hide it */ }
      }
      batch.timer = setTimeout(finish, DISSOLVE_MS);
    }
    asking.push(batch);
    renderToast();
    wake();
  }

  function unhide(batch) {
    if (!batch) return;
    clearTimeout(batch.timer);
    for (const r of batch.records) {
      r.anim?.cancel();
      if (r.prev) r.node.style.setProperty('display', r.prev, r.priority);
      else r.node.style.removeProperty('display');
    }
    if (batch.saved.length) {
      saved = saved.filter((s) => !batch.saved.includes(s));
      GM_setValue(STORE, saved);
      applySaved();
    }
    for (const list of [history, asking]) {
      const i = list.indexOf(batch);
      if (i >= 0) list.splice(i, 1);
    }
    if (active) { locked = false; aimDirty = true; }
    renderToast();
    wake();
  }

  function renderToast() {
    if (!ui) return;
    const batch = asking[0];
    sp.toast.t = batch ? 1 : 0;
    if (!batch) return;
    const many = batch.records.length > 1;
    const can = batch.exact.length > 0;
    ui.toastTitle.textContent = can ? 'Keep hidden on this site?' : 'Hidden until you reload';
    ui.toastSub.textContent = batch.title +
      (batch.wide.length ? ` · look-alikes: ${batch.extra} more now, plus future ones` : '') +
      (asking.length > 1 ? `  (+${asking.length - 1} queued)` : '');
    ui.toastSub.style.whiteSpace = 'normal';
    ui.keep.textContent = many ? 'Only these' : 'Always';
    ui.keep.style.display = can ? '' : 'none';
    ui.wide.style.display = batch.wide.length ? '' : 'none';
  }

  function answer(choice) {
    const batch = asking.shift();
    const rules = choice === 'keep' ? batch?.exact : choice === 'wide' ? batch?.wide : [];
    if (rules?.length) {
      batch.saved = rules.filter((s) => !saved.includes(s));
      saved = [...saved, ...batch.saved];
      GM_setValue(STORE, saved);
      applySaved();
    }
    renderToast();
    wake();
  }

  function restoreAll() {
    saved = [];
    GM_deleteValue(STORE);
    applySaved();
    while (history.length) unhide(history[history.length - 1]);
  }

  /* ───────────────────────── mode ───────────────────────── */

  function setActive(on) {
    if (on === active) return;
    if (!document.body) return;
    if (!ui) buildUI();
    active = on;
    locked = false;
    drag = null;
    if (group.length) setGroup([]);
    sp.mode.t = on ? 1 : 0;
    ui.catcher.style.pointerEvents = on ? 'auto' : 'none';
    ui.pill.style.pointerEvents = on ? 'auto' : 'none';
    if (on) {
      raise();
      inerted = [...document.querySelectorAll('[inert]')];
      for (const n of inerted) n.removeAttribute('inert');
      // lets us hit-test things the page marked as unclickable
      forceStyle = GM_addStyle('*, *::before, *::after { pointer-events: auto !important; }');
      ripple = { x: mouse.x, y: mouse.y, start: performance.now() };
      sp.py.snap(-30);
      sp.py.t = 0;
      aim();
      const r = stack[0]?.getBoundingClientRect();
      if (r) { sp.bx.snap(r.left); sp.by.snap(r.top); sp.bw.snap(r.width); sp.bh.snap(r.height); }
    } else {
      forceStyle?.remove();
      forceStyle = null;
      for (const n of inerted) n.setAttribute('inert', '');
      inerted = [];
      raise();
      cardWanted = false;
      sp.py.t = -30;
    }
    wake();
  }

  function wake() {
    if (!raf && ui) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    raf = 0;
    const dt = Math.min(0.032, Math.max(0, (now - last) / 1000));
    last = now;
    if (drag?.dirty && now - drag.at > 60) refreshDrag();
    if (active && !drag?.moved && aimDirty && !locked) aim();

    const aimed = showingGroup() && wrapsPick(stack[index]) ? null : stack[index];
    const target = !active || drag?.moved ? null : showingGroup() && peek ? peek : aimed;
    const r = target?.getBoundingClientRect();
    if (r) { sp.bx.t = r.left - 2; sp.by.t = r.top - 2; sp.bw.t = r.width + 4; sp.bh.t = r.height + 4; }
    sp.card.t = active && cardWanted ? 1 : 0;
    for (const s of Object.values(sp)) s.step(dt);

    const m = Math.max(0, Math.min(1, sp.mode.x));
    ui.frame.style.opacity = m;

    Object.assign(ui.box.style, {
      opacity: target ? m : 0,
      transform: `translate(${sp.bx.x}px, ${sp.by.x}px)`,
      width: Math.max(0, sp.bw.x) + 'px',
      height: Math.max(0, sp.bh.x) + 'px',
    });

    for (const [node, mark] of marks) {
      const b = node.getBoundingClientRect();
      const p = mark.pop.step(dt);
      mark.pop.t = 1;
      Object.assign(mark.div.style, {
        transform: `translate(${b.left}px, ${b.top}px) scale(${0.94 + 0.06 * p})`,
        width: b.width + 'px', height: b.height + 'px', opacity: Math.max(0, Math.min(1, p)) * m,
      });
    }
    if (drag?.moved) {
      const b = dragBox();
      Object.assign(ui.marquee.style, {
        display: 'block', transform: `translate(${b.left}px, ${b.top}px)`,
        width: b.right - b.left + 'px', height: b.bottom - b.top + 'px',
      });
    } else ui.marquee.style.display = 'none';

    const edge = 22 + sp.py.x;
    Object.assign(ui.pill.style, {
      opacity: m,
      width: sp.pw.x + 'px',
      height: sp.ph.x + 'px',
      top: pillAtTop ? edge + 'px' : 'auto',
      bottom: pillAtTop ? 'auto' : edge + 'px',
      transform: `translateX(-50%) scale(${0.85 + 0.15 * sp.mode.x})`,
      filter: m > 0.99 ? 'none' : `blur(${(1 - m) * 12}px)`,
    });

    const c = Math.max(0, Math.min(1, sp.card.x));
    const sideways = innerWidth / 2 + sp.pw.x / 2 + 320 < innerWidth;
    const offset = sideways ? 22 : 30 + sp.ph.x;
    Object.assign(ui.card.style, {
      opacity: c,
      // beside the pill when there's room, so it doesn't cover what you're aiming at
      left: (sideways ? innerWidth / 2 + sp.pw.x / 2 + 12 : Math.max(8, innerWidth / 2 - 150)) + 'px',
      top: pillAtTop ? offset + 'px' : 'auto',
      bottom: pillAtTop ? 'auto' : offset + 'px',
      transform: `scale(${0.8 + 0.2 * sp.card.x})`,
      filter: c > 0.99 ? 'none' : `blur(${(1 - c) * 14}px)`,
    });

    const t = Math.max(0, Math.min(1, sp.toast.x));
    Object.assign(ui.toast.style, {
      opacity: t,
      pointerEvents: sp.toast.t ? 'auto' : 'none',
      transform: `translateX(${(1 - sp.toast.x) * 60}px)`,
      filter: t > 0.99 ? 'none' : `blur(${(1 - t) * 10}px)`,
    });

    draw(now);

    const busy = active || ripple || bursts.length || Object.values(sp).some((s) => !s.settled);
    if (busy) raf = requestAnimationFrame(tick);
    else {
      if (!asking.length) {   // the prompt may still need an answer
        try { ui.host.hidePopover(); } catch { /* not open */ }
      }
      ui.stage.replaceChildren();
      cardFor = null;
    }
  }

  /* ───────────────────────── input ───────────────────────── */

  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const ours = (e) => ui && e.composedPath().includes(ui.host);
  const hit = (e, key) => e.composedPath().find((n) => n.dataset && n.dataset[key] !== undefined);
  const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };

  function onPointerMove(e) {
    mouse = { x: e.clientX, y: e.clientY };
    if (!active) return;
    e.stopImmediatePropagation();
    if (drag) {
      if (!drag.moved && Math.hypot(mouse.x - drag.x, mouse.y - drag.y) > 8) {
        drag.moved = true;
        locked = false;
        cardWanted = false;
      }
      if (drag.moved) { drag.dirty = true; wake(); return; }
    }
    const row = ours(e) && hit(e, 'row');
    if (row) {
      const i = Number(row.dataset.row);
      if (showingGroup()) {
        if (peek !== group[i]) { peek = group[i]; updatePill(); }
      } else if (i !== index) select(i);
    } else if (!ours(e) || e.composedPath()[0] === ui.catcher) {
      if (peek) { peek = null; updatePill(); }
      if (!locked) aimDirty = true;
    }
  }

  function onPointerDown(e) {
    skipClick = false;
    if (!active || e.button !== 0) return;
    if (ours(e) && e.composedPath()[0] !== ui.catcher) return;   // pressing on our own UI
    drag = { x: e.clientX, y: e.clientY, moved: false, dirty: false, at: 0, base: e.shiftKey ? group : [] };
  }

  function onPointerUp(e) {
    if (!drag) return;
    if (drag.moved) {
      mouse = { x: e.clientX, y: e.clientY };
      refreshDrag();
      skipClick = true;
      // park the pill away from what was just selected
      pillAtTop = (drag.y + mouse.y) / 2 > innerHeight / 2;
      aimDirty = true;
    }
    drag = null;
    wake();
  }

  function onClick(e) {
    if (skipClick) { skipClick = false; swallow(e); return; }
    const onUI = ours(e);
    const act = onUI && hit(e, 'act')?.dataset.act;
    // the prompt stays clickable after sniper mode is closed
    if (act === 'keep' || act === 'wide' || act === 'once') { swallow(e); answer(act); return; }
    if (act === 'undo-asked') { swallow(e); unhide(asking[0]); return; }
    if (!active) return;
    swallow(e);
    if (e.button !== 0) return;
    if (act === 'expand') { lock(!locked); return; }
    if (act === 'hide-group') { hideGroup(); return; }
    if (act === 'cancel-group') { setGroup([]); aimDirty = true; return; }
    const row = onUI && hit(e, 'row');
    if (row) {
      const node = listed()[Number(row.dataset.row)];
      if (showingGroup()) setGroup(group.filter((n) => n !== node));
      else if (group.length) { locked = false; setGroup(merge(group, [node])); }
      else hide(node);
      return;
    }
    if (onUI && e.composedPath()[0] !== ui.catcher) return;
    mouse = { x: e.clientX, y: e.clientY };
    if (group.length) { toggleMember(mouse.x, mouse.y); return; }
    if (locked) {
      const r = stack[index]?.getBoundingClientRect();
      if (r && inside(r, mouse.x, mouse.y)) hide(stack[index]);
      else lock(false);        // clicked elsewhere: aim again
    } else {
      if (aimDirty) aim();
      hide(stack[index]);
    }
  }

  function hideGroup() {
    const nodes = group;
    setGroup([]);
    hide(nodes);
  }

  function onWheel(e) {
    if (!active) return;
    swallow(e);
    const delta = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 16 : 1);
    if (drag?.moved) return;
    if (showingGroup() && ours(e) && e.composedPath().includes(ui.list)) { ui.list.scrollTop += delta; return; }
    if (e.shiftKey) {          // shift + scroll moves the page
      scrollBy(0, delta);
      locked = false;
      aimDirty = true;
      return;
    }
    wheelSum += delta;
    const now = performance.now();
    if (Math.abs(wheelSum) < 30 || now - wheelAt < 110) return;
    const step = Math.sign(wheelSum);
    wheelSum = 0;
    wheelAt = now;
    if (!locked && aimDirty) aim();
    const wasLocked = locked;
    locked = true;
    if (!wasLocked && group.length) renderList();
    select(index + step);
  }

  function onKey(e) {
    // e.code, because Option+D on a Mac types "∂"
    if (e.code === 'KeyD' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      swallow(e);
      if (!e.repeat) setActive(!active);
      return;
    }
    if (!active) return;
    if (e.key === 'Escape') {
      if (group.length || drag) { drag = null; locked = false; setGroup([]); aimDirty = true; }
      else setActive(false);
    }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!locked) lock(true);
      select(index + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') group.length ? hideGroup() : hide(stack[index]);
    else if (e.key === ' ') lock(!locked);
    else if (e.code === 'KeyZ' && !e.altKey) unhide(history[history.length - 1]);
    else return;
    swallow(e);
  }

  const capture = { capture: true, passive: false };
  addEventListener('keydown', onKey, capture);
  addEventListener('pointermove', onPointerMove, capture);
  addEventListener('click', onClick, capture);
  addEventListener('wheel', onWheel, capture);
  addEventListener('contextmenu', (e) => {
    if (!active) return;
    swallow(e);
    lock(false);
  }, capture);
  addEventListener('pointerdown', onPointerDown, capture);
  addEventListener('pointerup', onPointerUp, capture);
  addEventListener('pointercancel', onPointerUp, capture);
  // keep the page from reacting to any part of a sniper click
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick', 'touchstart', 'touchend']) {
    addEventListener(type, (e) => {
      if (!active && !(ours(e) && hit(e, 'act'))) return;
      e.stopImmediatePropagation();
      if (type === 'mousedown') e.preventDefault();
    }, capture);
  }

  GM_registerMenuCommand('Toggle sniper mode', () => setActive(!active));
  GM_registerMenuCommand('Restore hidden elements on this site', restoreAll);
})();

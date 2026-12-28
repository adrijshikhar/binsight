import { sample, initialIndex } from '../data/sample';

type Band = { y: number; depth: number };
type Highlight = {
  index: number;
  ribbon: number;
  row: number;
  position: number;
  opacity: number;
};

export function setupByteStream(stage: HTMLElement, plot: HTMLElement) {
  const canvas = stage.querySelector<HTMLCanvasElement>('.byte-motion')!;
  const context = canvas.getContext('2d');
  const source = canvas.dataset.source;
  if (!context || !source?.startsWith('data:') || !window.IntersectionObserver) return;
  const ctx = context;
  const raw = atob(source.split(',')[1]);
  const css = getComputedStyle(stage);
  const blue = css.getPropertyValue('--site-blue');
  const bars = [...plot.querySelectorAll('#bars rect')];
  const hex = Array.from(raw, (c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());
  const samples = sample.map(({ position: start, bytes: size, type }, i) => {
    // Keep eight bytes before the four-byte checksum, even for short SQL such as BEGIN.
    const sql = type === 'QUERY' ? raw.slice(start, start + size).search(/CREATE |ALTER |TRUNCATE |BEGIN/) : -1;
    const offset = start + Math.min(sql < 0 ? 19 : sql, size - 12);
    return { words: hex.slice(offset, offset + 8), color: getComputedStyle(bars[i]).fill };
  });
  let width: number, height: number, pitch: number, small: boolean, bands: Band[];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = reduced.matches;
  let time = 0,
    lastFrame = 0,
    frame = 0,
    current = initialIndex;
  let moveAt = 4,
    started = 0,
    duration = 0;
  let focus = { index: current, ribbon: Math.random(), row: Math.random(), position: Math.random(), opacity: 1 };
  let outgoing: (Highlight & { start: number }) | null = null;
  function moveHighlight(idle = false) {
    // Keep only the stronger of the two highlights when scrubbing interrupts a fade.
    if (!outgoing || focus.opacity >= outgoing.opacity) outgoing = { ...focus, start: focus.opacity };
    focus = {
      index: current,
      ribbon: Math.random(),
      row: small ? (outgoing.row + 0.5) % 1 : Math.random(),
      position: (outgoing.position + 0.38 + Math.random() * 0.24) % 1,
      opacity: 0,
    };
    started = time;
    duration = idle ? 0.62 : 0.28;
    moveAt = time + 4;
  }
  function fadeHighlights() {
    const t = paused || !outgoing ? 1 : clamp((time - started) / duration);
    focus.opacity = t * t * (3 - 2 * t);
    if (t === 1) outgoing = null;
    else if (outgoing) outgoing.opacity = outgoing.start * (1 - focus.opacity);
  }
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  function resize() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    if (!width || !height) return;
    small = width <= 840;
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    ctx.font = (small ? '11px ' : '12px ') + css.getPropertyValue('--site-mono');
    ctx.textBaseline = 'middle';
    pitch = ctx.measureText('FF ').width;
    const bounds = stage.getBoundingClientRect();
    const content = [stage.querySelector('.hero-copy')!, stage.querySelector('.sample-card')!].map((el) =>
      el.getBoundingClientRect(),
    );
    const top = Math.min(...content.map((r) => r.top)) - bounds.top;
    const bottom = Math.max(...content.map((r) => r.bottom)) - bounds.top;
    const depth = Math.min(small ? 78 : 156, height - bottom - 28);
    bands = [{ y: (height + bottom) / 2, depth }];
    if (!small && top > 66) bands.push({ y: top * 0.5, depth: Math.min(126, top - 28) });
    requestDraw();
  }

  function drawBand({ y, depth }: Band, side: number) {
    const rows = 1 + 2 * Math.max(1, Math.min(4, Math.floor(depth / 49)));
    const middle = Math.floor(rows / 2);
    const margin = Math.max(1, Math.floor((width * 0.08) / pitch));
    const endMargin = side ? margin : Math.max(margin, Math.ceil(64 / pitch));
    const span = Math.max(0, Math.floor(width / pitch) - 8 - margin - endMargin);
    function locate(point: Highlight | null) {
      if (!point || Math.floor(point.ribbon * bands.length) !== side) return;
      return {
        row: Math.floor(point.row * (middle + 1)) * 2,
        anchor: margin + Math.round(point.position * span),
        opacity: point.opacity,
        sample: samples[point.index],
      };
    }
    const entering = locate(focus);
    const leaving = locate(outgoing);
    const columns = Math.ceil(width / pitch) + 2;
    for (let r = 0; r < rows; r++) {
      const lane = r - middle;
      const offset = (r - (rows - 1) / 2) / rows;
      const phase = side * 2.1 + r * 0.67;
      // Alternate continuous streams with gently drifting rows that keep all eight bytes in view.
      const travel = r % 2 ? time * (0.64 + 0.12 * (r % 4)) : 0;
      const drift = !(r % 2) ? Math.sin(time * 0.55 + phase) * pitch * (small ? 0.3 : 0.7) : (travel % 1) * pitch;
      for (let col = -1; col < columns; col++) {
        const x = col * pitch + drift;
        const u = x / width;
        const arc = (u - 0.58) * 4;
        const wave = Math.sin(u * 5.2 + side * 2 + time * 0.28);
        const dy = depth * (0.18 * wave + offset * (0.58 + 0.17 * Math.cos(arc)));
        const cy = y + dy;
        const highlight =
          entering?.row === r && col >= entering.anchor && col < entering.anchor + 8
            ? entering
            : leaving?.row === r && col >= leaving.anchor && col < leaving.anchor + 8
              ? leaving
              : null;
        const index = (side * 1800 + r * columns + col + 1 - Math.floor(travel)) % hex.length;
        const byte = hex[(index + hex.length) % hex.length];
        const edge = clamp(Math.min(x + 15, width - x) / (width * 0.09));
        const light = Math.pow((1 + Math.cos(7 * u - time * 0.82 - phase)) * 0.5, 6);
        const alpha = (0.19 + 0.32 * light) * (1 - (0.92 * Math.abs(lane)) / rows);
        ctx.save();
        ctx.translate(x, cy);
        ctx.rotate(
          Math.atan(
            (depth * (0.936 * Math.cos(u * 5.2 + side * 2 + time * 0.28) - 0.68 * offset * Math.sin(arc))) / width,
          ),
        );
        if (highlight) {
          const { sample, opacity, anchor } = highlight;
          ctx.fillStyle = sample.color;
          ctx.globalAlpha = 0.12 * opacity;
          ctx.fillRect(-pitch / 6, -9, pitch, 18);
          ctx.globalAlpha = alpha * edge + (1 - alpha * edge) * opacity;
          ctx.fillText(sample.words[col - anchor], 0, 0);
        } else {
          ctx.globalAlpha = alpha * edge;
          ctx.fillStyle = blue;
          ctx.fillText(byte, 0, 0);
        }
        ctx.restore();
      }
    }
  }
  let visible = false;
  function requestDraw() {
    if (visible && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    if (!bands) return;
    if (!paused) time += Math.min(50, now - lastFrame) / 1000;
    lastFrame = now;
    if (stage.matches(':focus-within') || plot.matches(':hover')) moveAt = time + 4;
    if (!paused && time >= moveAt) moveHighlight(true);
    fadeHighlights();
    ctx.clearRect(0, 0, width, height);
    bands.forEach(drawBand);
    if (!paused) requestDraw();
  }
  const toggle = stage.querySelector<HTMLButtonElement>('.motion-toggle')!;
  function setPaused(value: boolean) {
    paused = value;
    toggle.dataset.paused = String(paused);
    toggle.title = (paused ? 'Play' : 'Pause') + ' background animation';
    toggle.setAttribute('aria-label', toggle.title);
    requestDraw();
  }
  toggle.hidden = false;
  toggle.onclick = () => setPaused(!paused);
  reduced.onchange = () => setPaused(reduced.matches);
  setPaused(paused);
  function syncVisibility() {
    if (visible && !document.hidden) {
      lastFrame = performance.now();
      requestDraw();
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncVisibility();
  }).observe(stage);
  document.addEventListener('visibilitychange', syncVisibility);
  const observer = new ResizeObserver(resize);
  for (const el of [stage, stage.querySelector('.hero-copy')!, stage.querySelector('.sample-card')!])
    observer.observe(el);

  // Debounce only the decorative highlight while the pointer crosses multiple bars.
  let pendingHover: number | undefined;
  return (index: number) => {
    clearTimeout(pendingHover);
    if (current === index) return;
    const update = () => {
      current = index;
      moveHighlight();
      requestDraw();
    };
    if (!paused && plot.matches(':hover')) pendingHover = window.setTimeout(update, 60);
    else update();
  };
}

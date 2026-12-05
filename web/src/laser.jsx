// Laser pointer: press and drag to draw a glowing trail that fades about a second after it is drawn.
// Costs nothing when off (the canvas only exists while the laser is on) and nothing at rest: the
// animation frame loop runs only while some trail is still fading, then stops.
import { useEffect, useRef } from 'preact/hooks';

const LIFE = 1000;          // ms a point stays visible
const COLOR = '#ff3b30';

export function Laser({ onExit }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, raf = 0, current = null;
    const strokes = [];

    const resize = () => {
      w = innerWidth; h = innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    };

    const segment = (a, b, width, alpha) => {
      ctx.globalAlpha = alpha; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    };

    const frame = () => {
      const now = performance.now();
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = COLOR;
      for (let s = strokes.length - 1; s >= 0; s--) {
        const pts = strokes[s];
        while (pts.length && now - pts[0].t > LIFE) pts.shift();      // the tail fades away first
        if (!pts.length && pts !== current) { strokes.splice(s, 1); continue; }
        for (let i = 1; i < pts.length; i++) {
          const life = 1 - (now - pts[i].t) / LIFE;
          segment(pts[i - 1], pts[i], 2 + 10 * life, 0.22 * life);   // soft glow
          segment(pts[i - 1], pts[i], 1 + 3 * life, life);           // bright core
        }
        if (pts.length === 1) segment(pts[0], pts[0], 5, 1 - (now - pts[0].t) / LIFE);  // a tap leaves a dot
      }
      raf = strokes.length ? requestAnimationFrame(frame) : 0;
    };
    const wake = () => { if (!raf) raf = requestAnimationFrame(frame); };

    const point = (e) => ({ x: e.clientX, y: e.clientY, t: performance.now() });
    const down = (e) => {
      if (e.button > 0) return;
      canvas.setPointerCapture(e.pointerId);
      current = [point(e)];
      strokes.push(current);
      wake();
    };
    const move = (e) => {
      if (!current) return;
      for (const ev of e.getCoalescedEvents?.() || [e]) current.push(point(ev));
      wake();
    };
    const up = () => { current = null; };
    // Keep the note scrollable with the wheel / trackpad while drawing is on.
    const wheel = (e) => {
      document.querySelector('.pane .reader-scroll')?.scrollBy({ left: e.deltaX, top: e.deltaY });
    };

    resize();
    addEventListener('resize', resize);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', wheel, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', resize);
    };
  }, []);

  return (
    <>
      <canvas ref={ref} class="laser" onContextMenu={(e) => { e.preventDefault(); onExit(); }} />
      <div class="laser-hint">Laser on · draw anywhere · Esc to exit</div>
    </>
  );
}

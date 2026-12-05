// Laser pointer, Slack-huddle style: press and drag to draw; everything stays while you keep drawing, and the
// whole drawing fades out together once you have paused for HOLD ms.
// Costs nothing when off (the canvas only exists while the laser is on). While on, it redraws only when the
// pointer moves (at most once per frame), does no work at all while a drawing sits on screen, fades with a CSS
// opacity transition (compositor, no JS), and releases the canvas's pixel buffer (~25 MB for a Retina window)
// after the fade; the buffer is allocated again on the next touch.
import { useEffect, useRef } from 'preact/hooks';

const HOLD = 2500;          // ms after the last stroke before the drawing fades
const COLOR = '#ff3b30';

export function Laser({ onExit }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0, h = 0, raf = 0, hold = 0, current = null, strokes = [];

    const allocate = () => {
      w = innerWidth; h = innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    };
    const release = () => { strokes = []; canvas.width = canvas.height = 0; };

    // One path per stroke, so overlapping translucent segments don't leave darker beads at the joints.
    const trace = (pts) => {
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (pts.length === 1) ctx.lineTo(pts[0].x + 0.01, pts[0].y);     // a tap leaves a dot
    };
    const draw = () => {
      raf = 0;
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = COLOR;
      for (const pts of strokes) {
        trace(pts);
        ctx.globalAlpha = 0.22; ctx.lineWidth = 12; ctx.stroke();      // soft glow
        ctx.globalAlpha = 1; ctx.lineWidth = 3.5; ctx.stroke();        // bright core
      }
    };
    const redraw = () => { if (!raf) raf = requestAnimationFrame(draw); };

    const fade = () => canvas.classList.add('fading');
    const unfade = () => canvas.classList.remove('fading');
    const faded = (e) => { if (e.propertyName === 'opacity' && canvas.classList.contains('fading')) { unfade(); release(); } };

    const point = (e) => ({ x: e.clientX, y: e.clientY });
    const down = (e) => {
      if (e.button > 0) return;
      clearTimeout(hold);
      if (canvas.classList.contains('fading')) { unfade(); strokes = []; }   // drawing again mid-fade starts fresh
      canvas.setPointerCapture(e.pointerId);
      if (!canvas.width) allocate();
      current = [point(e)];
      strokes.push(current);
      redraw();
    };
    const move = (e) => {
      if (!current) return;
      for (const ev of e.getCoalescedEvents?.() || [e]) current.push(point(ev));
      redraw();
    };
    const up = () => {
      if (!current) return;
      current = null;
      hold = setTimeout(fade, HOLD);
    };
    // Keep the note scrollable with the wheel / trackpad while the laser is on.
    const wheel = (e) => {
      document.querySelector('.pane .reader-scroll')?.scrollBy({ left: e.deltaX, top: e.deltaY });
    };
    const resize = () => { if (canvas.width) { allocate(); draw(); } };

    canvas.width = canvas.height = 0;                 // no pixel buffer until the first touch
    addEventListener('resize', resize);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', wheel, { passive: true });
    canvas.addEventListener('transitionend', faded);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(hold);
      removeEventListener('resize', resize);
    };
  }, []);

  return (
    <>
      <canvas ref={ref} class="laser" onContextMenu={(e) => { e.preventDefault(); onExit(); }} />
      {/* Always-visible way out (phones have no Esc key); the toolbar button also stays clickable above the canvas. */}
      <button class="laser-done" onClick={onExit} title="Turn off the laser (Esc or L)">
        <i />Laser<span>Done</span>
      </button>
    </>
  );
}

import { RotateCw } from 'lucide-react';
import { useRef, useState, type PointerEvent } from 'react';

type Point = { x: number; y: number };
const still = { scale: 1, x: 0, y: 0 };

/** The KTP above the fields that are typed from it: pinched or tapped twice to enlarge, turned when it lies on its side. */
export function KtpPhoto({ src }: { src: string }) {
  const [view, setView] = useState(still);
  const [turn, setTurn] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const points = useRef(new Map<number, Point>());
  const spread = useRef(0);
  if (!src) return null;
  const at = (event: PointerEvent): Point => {
    const rect = box.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  };
  const zoom = (factor: number, p: Point) => setView((v) => {
    const scale = Math.min(6, Math.max(1, v.scale * factor));
    if (scale === 1) return still;
    const ratio = scale / v.scale;
    return { scale, x: p.x - (p.x - v.x) * ratio, y: p.y - (p.y - v.y) * ratio };
  });
  const lift = (event: PointerEvent) => { points.current.delete(event.pointerId); spread.current = 0; };
  return <div ref={box} aria-label="Foto KTP untuk dicocokkan" role="group" className="relative h-52 touch-pan-y overflow-hidden rounded-2xl bg-[#0d1410] select-none [container-type:size]" style={view.scale > 1 ? { touchAction: 'none' } : undefined}
    onDoubleClick={(event) => { const rect = box.current!.getBoundingClientRect(); if (view.scale > 1) setView(still); else zoom(2.5, { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 }); }}
    onPointerDown={(event) => { points.current.set(event.pointerId, at(event)); if (view.scale > 1) event.currentTarget.setPointerCapture?.(event.pointerId); }}
    onPointerMove={(event) => {
      const before = points.current.get(event.pointerId);
      if (!before) return;
      const now = at(event);
      points.current.set(event.pointerId, now);
      const [a, b] = [...points.current.values()];
      if (b) {
        const apart = Math.hypot(a.x - b.x, a.y - b.y);
        if (spread.current) zoom(apart / spread.current, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        spread.current = apart;
      } else if (view.scale > 1) setView((v) => ({ ...v, x: v.x + now.x - before.x, y: v.y + now.y - before.y }));
    }}
    onPointerUp={lift} onPointerCancel={lift} onPointerLeave={lift}>
    <div className="absolute inset-0 grid place-items-center" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
      <img src={src} alt="Foto KTP" draggable={false} className="object-contain" style={{ maxWidth: turn % 180 ? '100cqh' : '100cqw', maxHeight: turn % 180 ? '100cqw' : '100cqh', transform: turn ? `rotate(${turn}deg)` : undefined }} />
    </div>
    <button type="button" aria-label="Putar foto KTP" title="Putar foto" className="absolute right-2 bottom-2 grid size-11 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-[#d7b764] focus-visible:outline-none" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()} onClick={() => { setTurn(turn + 90); setView(still); }}><RotateCw className="size-5" aria-hidden="true" /></button>
  </div>;
}

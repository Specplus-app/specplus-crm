import { PIN_HIT_PX, pinDotPx, pinLabelOffset, pinTransform } from '../lib/photoPins'

// Marker for a customer "Tap to Mark" pin: a small dot centered on the exact
// spot (x/y in photo %), with its number (and the part name, when given) in a
// compact label just beside it, so a small part stays visible. The outer box is
// a PIN_HIT_PX square centered on the spot: the tap/click target where the pin
// is clickable, much larger than the dot. Everything is sized in screen pixels
// at every zoom; pass the zoom of the layer it sits in (1 when not zoomed).
// 'rgb(r,g,b)' -> 'rgba(r,g,b,0.3)'; other color formats are used as given.
function translucent(color: string): string {
  const m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(color)
  return m ? `rgba(${m[1]},${m[2]},${m[3]},0.3)` : color
}

export default function PhotoPin({
  x, y, number, color, zoom = 1, label, title, onClick,
}: {
  x: number
  y: number
  number: number | undefined
  color: string
  zoom?: number
  label?: string
  title?: string
  onClick?: () => void
}) {
  const dot = pinDotPx(zoom)
  const offset = pinLabelOffset(zoom)
  const style: React.CSSProperties = {
    left: `${x}%`,
    top: `${y}%`,
    width: PIN_HIT_PX,
    height: PIN_HIT_PX,
    transform: pinTransform(zoom),
  }
  const body = (
    <>
      <span
        data-pin-dot
        className="absolute left-1/2 top-1/2 rounded-full"
        style={{
          width: dot,
          height: dot,
          transform: 'translate(-50%, -50%)',
          // See-through center with a solid edge: the dot marks the exact spot
          // while a tiny part under it (emblem, side marker) still shows through.
          backgroundColor: translucent(color),
          border: `1.5px solid ${color}`,
          boxShadow: '0 0 0 1px rgba(255,255,255,0.9), 0 0 1px 1.5px rgba(0,0,0,0.45)',
        }}
      />
      <span
        data-pin-label
        className="absolute inline-flex items-stretch whitespace-nowrap rounded overflow-hidden text-[10px] leading-[14px] font-semibold text-white shadow-[0_1px_2px_rgba(0,0,0,0.6)] ring-1 ring-black/40"
        style={{ left: `calc(50% + ${offset.x}px)`, bottom: `calc(50% + ${offset.y}px)` }}
      >
        <span className="px-1 min-w-[14px] text-center font-bold tabular-nums" style={{ backgroundColor: color }}>{number ?? ''}</span>
        {label && <span className="px-1 bg-zinc-950/90">{label}</span>}
      </span>
    </>
  )
  if (onClick) {
    return (
      <button type="button" data-photo-pin={number} onClick={onClick} title={title} aria-label={title} className="absolute p-0 bg-transparent cursor-pointer" style={style}>
        {body}
      </button>
    )
  }
  return (
    <span data-photo-pin={number} title={title} className="absolute pointer-events-none" style={style}>
      {body}
    </span>
  )
}

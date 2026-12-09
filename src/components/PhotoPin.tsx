import { PIN_PX, pinTransform, pinVisiblePx } from '../lib/photoPins'

// Numbered map-pin marker for a customer "Tap to Mark" pin. Its bottom tip sits
// on the pinned spot (x/y in photo %). The outer box is a fixed PIN_PX-wide
// target on screen at every zoom; the visible pin inside it is smaller at
// fit-to-screen and grows with zoom (pinVisiblePx). Pass the zoom of the layer
// it sits in; 1 when the photo is not zoomed.
export default function PhotoPin({
  x, y, number, color, zoom = 1, title, onClick,
}: {
  x: number
  y: number
  number: number | undefined
  color: string
  zoom?: number
  title?: string
  onClick?: () => void
}) {
  const style: React.CSSProperties = {
    left: `${x}%`,
    top: `${y}%`,
    width: PIN_PX,
    height: PIN_PX * 1.25,
    transform: pinTransform(zoom),
    transformOrigin: '50% 100%',
  }
  const visible = pinVisiblePx(zoom)
  const body = (
    <svg
      viewBox="0 0 28 35"
      width={visible}
      height={visible * 1.25}
      aria-hidden="true"
      className="absolute bottom-0 left-1/2 -translate-x-1/2"
      style={{ overflow: 'visible', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.6))' }}
    >
      <path d="M14 34 C14 34 2 21.5 2 13.5 A12 12 0 0 1 26 13.5 C26 21.5 14 34 14 34 Z" fill={color} stroke="white" strokeWidth={2} />
      <text x="14" y="18" textAnchor="middle" fontSize={number != null && number >= 10 ? 11 : 14} fontWeight={700} fill="white" fontFamily="system-ui, sans-serif">
        {number ?? ''}
      </text>
    </svg>
  )
  if (onClick) {
    return (
      <button type="button" data-photo-pin={number} onClick={onClick} title={title} aria-label={title} className="absolute p-0 cursor-pointer" style={style}>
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

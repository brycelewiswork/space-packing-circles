import { memo } from "react"
import { AnimatePresence, motion, useTransform, type MotionValue, type Transition } from "motion/react"
import type { PackedCircle } from "@/lib/circle-packing"

export type AvatarStyle = "initials" | "glyph" | "solid"

export interface BubbleClusterProps {
  circles: PackedCircle[]
  /** Pixel radius of the parent circle. */
  radius: number
  /** Live rotation of the whole cluster, in degrees. */
  rotation: MotionValue<number>
  /** Keep each bubble's contents upright while the cluster spins. */
  uprightFaces: boolean
  avatar: AvatarStyle
  hue: number
  hueSpread: number
  showParent: boolean
  showRanks: boolean
  /** How a bubble animates when it enters, leaves, or gets re-packed. */
  transition: Transition
}

const NAMES = [
  "Avery Chen", "Blake Ito", "Casey Nair", "Devon Marsh", "Elliot Roy",
  "Frankie Lu", "Georgia Okon", "Harper Vale", "Indigo Bass", "Jules Ferre",
  "Kai Osman", "Lennox Ray", "Marlow Diaz", "Nova Kirk", "Onyx Bello",
  "Parker Sol", "Quinn Adeyemi", "River Tan", "Sage Delacroix", "Tatum Wolfe",
  "Umi Sato", "Vesper Cole", "Wren Halloway", "Xan Petrov", "Yuki Abe",
  "Zephyr Nunes",
]

function personName(id: number) {
  const base = NAMES[id % NAMES.length]
  const cycle = Math.floor(id / NAMES.length)
  return cycle === 0 ? base : `${base} ${cycle + 1}`
}

function initials(id: number) {
  return personName(id)
    .split(" ")
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
}

/** Golden-angle hue walk, so neighbouring ids never land on the same colour. */
function personFill(id: number, hue: number, spread: number) {
  const h = (hue + id * 137.508 * (spread / 100)) % 360
  return `oklch(0.68 0.15 ${h.toFixed(1)})`
}

/** A head-and-shoulders glyph drawn in the bubble's own unit space. */
function Glyph() {
  return (
    <g fill="currentColor" opacity={0.92}>
      <circle cx={0} cy={-0.22} r={0.28} />
      <path d="M -0.46 0.52 A 0.46 0.46 0 0 1 0.46 0.52 L 0.46 0.62 L -0.46 0.62 Z" />
    </g>
  )
}

const Bubble = memo(function Bubble({
  circle,
  radius,
  rotation,
  uprightFaces,
  avatar,
  hue,
  hueSpread,
  showRanks,
  transition,
}: {
  circle: PackedCircle
} & Omit<BubbleClusterProps, "circles" | "showParent">) {
  const counter = useTransform(rotation, (deg) => (uprightFaces ? -deg : 0))
  const px = circle.r * radius
  // Type shrinks a little faster than the bubble does, so a small bubble reads
  // as "a smaller avatar" rather than "the same avatar, zoomed out".
  const fontSize = Math.max(0, px * 0.62 - 1)

  return (
    <motion.g
      initial={{ x: 0, y: 0, scale: 0, opacity: 0 }}
      animate={{
        x: circle.x * radius,
        y: circle.y * radius,
        scale: px,
        opacity: 1,
      }}
      exit={{ scale: 0, opacity: 0 }}
      transition={transition}
      style={{ color: "#fff" }}
    >
      <circle r={1} fill={personFill(circle.id, hue, hueSpread)} />
      <motion.g style={{ rotate: counter }}>
        {avatar === "glyph" && <Glyph />}
        {avatar === "initials" && (
          <text
            textAnchor="middle"
            dominantBaseline="central"
            fill="#fff"
            fontWeight={560}
            // Drawn inside a unit circle that the parent scales up by `px`, so
            // the size is expressed as a fraction of the bubble, not in pixels.
            fontSize={fontSize / px}
            letterSpacing={-0.02}
            style={{ fontFamily: "var(--font-sans)" }}
          >
            {initials(circle.id)}
          </text>
        )}
        {showRanks && (
          <text
            textAnchor="middle"
            dominantBaseline="central"
            y={0.62}
            fill="rgba(255,255,255,0.65)"
            fontSize={0.24}
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {circle.rank}
          </text>
        )}
      </motion.g>
    </motion.g>
  )
})

export function BubbleCluster({
  circles,
  radius,
  rotation,
  uprightFaces,
  avatar,
  hue,
  hueSpread,
  showParent,
  showRanks,
  transition,
}: BubbleClusterProps) {
  const size = radius * 2
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-radius} ${-radius} ${size} ${size}`}
      role="img"
      aria-label={`Group of ${circles.length} ${circles.length === 1 ? "person" : "people"}`}
    >
      {showParent && (
        <circle
          r={radius - 0.5}
          fill="none"
          stroke="var(--color-stroke-faint)"
          strokeWidth={1}
        />
      )}
      <motion.g style={{ rotate: rotation }}>
        <AnimatePresence>
          {circles.map((c) => (
            <Bubble
              key={c.id}
              circle={c}
              radius={radius}
              rotation={rotation}
              uprightFaces={uprightFaces}
              avatar={avatar}
              hue={hue}
              hueSpread={hueSpread}
              showRanks={showRanks}
              transition={transition}
            />
          ))}
        </AnimatePresence>
      </motion.g>
    </svg>
  )
}

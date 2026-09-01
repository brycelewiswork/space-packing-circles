import { useEffect, useRef, useState } from "react"
import { motion, useTransform, type MotionValue, type Transition } from "motion/react"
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
  /** Lightness spread between the top and bottom of a bubble. */
  sheen: number
  motion: BubbleMotion
}

export interface BubbleMotion {
  /** Drives x/y — how a bubble travels when the cluster re-packs. */
  repack: Transition
  /** Drives scale. Bouncy on purpose: the overshoot is the "pop". */
  pop: Transition
  /** How far a bubble swells before it bursts, as a multiple of its size. */
  burst: number
  /** The out's own curve — deliberately not derived from `pop`. */
  burstTransition: Transition
  /** How long the burst runs, in ms. Drives when a departed bubble is dropped. */
  burstMs: number
  /** Degrees a bubble is twisted by when it appears. Negative = anticlockwise. */
  twist: number
  /** ± degrees of per-person variation on that twist. */
  twistJitter: number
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

const BASE_LIGHTNESS = 0.68

/**
 * The angle a bubble starts at before it settles upright. Varied per person so
 * a row of arrivals doesn't twist in lockstep — hashed off the id rather than
 * drawn at random, so a bubble keeps its angle across re-renders instead of
 * jumping to a new one mid-flight.
 */
function entryTwist(id: number, twist: number, jitter: number) {
  if (jitter === 0) return twist
  const noise = Math.sin((id + 1) * 127.1) * 43758.5453
  const offset = (noise - Math.floor(noise)) * 2 - 1
  return twist + offset * jitter
}

/** Golden-angle hue walk, so neighbouring ids never land on the same colour. */
function personHue(id: number, hue: number, spread: number) {
  return (hue + id * 137.508 * (spread / 100)) % 360
}

/**
 * Top and bottom stops for one bubble. Lit from above: the top edge lifts and
 * the bottom drops by the same amount, so the mid-tone stays put and only the
 * shading changes as `sheen` opens up.
 */
function personStops(id: number, hue: number, spread: number, sheen: number) {
  const h = personHue(id, hue, spread).toFixed(1)
  return {
    top: `oklch(${(BASE_LIGHTNESS + sheen).toFixed(3)} 0.15 ${h})`,
    bottom: `oklch(${(BASE_LIGHTNESS - sheen).toFixed(3)} 0.15 ${h})`,
  }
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
  sheen,
  motion: bubbleMotion,
}: BubbleClusterProps) {
  const size = radius * 2
  const { repack, pop, burst, burstTransition, burstMs, twist, twistJitter } = bubbleMotion

  const spinRef = useRef<SVGGElement>(null)
  useEffect(() => {
    const apply = (deg: number) => spinRef.current?.setAttribute("transform", `rotate(${deg})`)
    apply(rotation.get())
    return rotation.on("change", apply)
  }, [rotation])

  // One counter-rotation for the whole cluster rather than one per bubble —
  // every face needs exactly the same correction.
  const counter = useTransform(rotation, (deg) => (uprightFaces ? -deg : 0))

  // Departures are tracked by hand rather than with AnimatePresence, which
  // finished the burst but then left the node mounted at scale 0 — one dead
  // node per person removed. Here the bubble is kept in the list, animated
  // out, and dropped on a timer we own.
  const [departing, setDeparting] = useState<PackedCircle[]>([])
  const lastSeen = useRef(new Map<number, PackedCircle>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())

  // Cleared only on unmount. Tying these to the effect's cleanup would cancel
  // a pending removal every time the count changed again, so rapid clicking
  // stranded a ghost per burst that was still in flight.
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])

  useEffect(() => {
    const live = new Map(circles.map((c) => [c.id, c]))
    const gone: PackedCircle[] = []
    for (const [id, circle] of lastSeen.current) {
      if (!live.has(id)) gone.push(circle)
    }
    lastSeen.current = live
    if (gone.length === 0) return

    const goneIds = new Set(gone.map((c) => c.id))
    // Keyed by person, so someone removed, re-added and removed again inside
    // one burst window can't end up in the list twice under the same key.
    setDeparting((current) => [...current.filter((c) => !goneIds.has(c.id)), ...gone])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setDeparting((current) => current.filter((c) => !goneIds.has(c.id)))
    }, burstMs + 80)
    timers.current.add(timer)
  }, [circles, burstMs])

  // A bubble that left and came straight back is live again, so it must not
  // also render as a departing ghost under the same key.
  const present = new Set(circles.map((c) => c.id))
  const ghosts = departing.filter((c) => !present.has(c.id))
  const rendered = [...circles, ...ghosts]

  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-radius} ${-radius} ${size} ${size}`}
      role="img"
      aria-label={`Group of ${circles.length} ${circles.length === 1 ? "person" : "people"}`}
    >
      <defs>
        {rendered.map((c) => {
          const { top, bottom } = personStops(c.id, hue, hueSpread, sheen)
          return (
            <linearGradient key={c.id} id={`bubble-${c.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={top} />
              <stop offset="1" stopColor={bottom} />
            </linearGradient>
          )
        })}
      </defs>
      {showParent && (
        // Filled, not just outlined — a hairline ring on the page background is
        // too faint to read the bubbles against, so the container carries a
        // tint that separates it from the page behind it.
        <circle
          r={radius - 0.5}
          fill="var(--color-fill-quaternary)"
          stroke="var(--color-stroke-faint)"
          strokeWidth={1}
        />
      )}
      {/*
        Rotation goes through SVG's own `transform` attribute rather than a CSS
        transform. SVG `rotate(deg)` turns about the current user-space origin,
        which is exactly the parent circle's centre — no transform-origin to
        resolve. A CSS rotate is subject to `transform-box`: the default
        `fill-box` spins the cluster about its own bounding-box centre (off the
        circle's centre, so bubbles swing outside the rim), and `view-box` is
        resolved inconsistently when the viewBox origin is negative, as ours is.

        Driven imperatively off the motion value so spinning still costs no
        React renders.
      */}
      <g ref={spinRef}>
        {rendered.map((c) => {
          const leaving = !present.has(c.id)
          const px = c.r * radius
            // Type shrinks a little faster than the bubble does, so a small
            // bubble reads as "a smaller avatar" rather than "the same avatar,
            // zoomed out". It's drawn inside a unit circle that the parent
            // scales up by `px`, so the size is a fraction of the bubble
            // rather than a pixel value.
            const fontSize = Math.max(0, px * 0.62 - 1) / px

            return (
              <motion.g
                key={c.id}
                // Grows in place rather than flying out from the middle — a
                // bubble appears where it is, it doesn't travel to get there.
                // `initial` only runs on mount, so only a genuinely new bubble
                // twists — re-packing an existing one leaves it upright.
                initial={{
                  x: c.x * radius,
                  y: c.y * radius,
                  scale: 0,
                  opacity: 0,
                  rotate: entryTwist(c.id, twist, twistJitter),
                }}
                animate={
                  leaving
                    ? // Swell, then burst — upright. The twist belongs to the
                      // arrival only, so a bubble pulled while it is still
                      // turning in drops the rest of its rotation rather than
                      // carrying it into the burst.
                      { scale: [px, px * burst, 0], opacity: [1, 1, 0], rotate: 0 }
                    : { x: c.x * radius, y: c.y * radius, scale: px, opacity: 1, rotate: 0 }
                }
                transition={
                  leaving
                    ? // Bursting is a different gesture from growing in, so it
                      // uses its own curve rather than the springs below.
                      // Rotation resolves instantly so it never reads as part
                      // of the exit.
                      { ...burstTransition, rotate: { duration: 0 } }
                    : {
                        default: repack,
                        scale: pop,
                        // Untwisting rides the same spring as the pop, so the
                        // bubble lands its angle and its size together.
                        rotate: pop,
                        opacity: { duration: 0.18 },
                      }
                }
                style={{ color: "#fff" }}
              >
                {/*
                  The fill lives inside the upright group so the light keeps
                  coming from the top while the cluster spins, instead of the
                  shading tumbling around with the bubble.
                */}
                <motion.g style={{ rotate: counter }}>
                  <circle r={1} fill={`url(#bubble-${c.id})`} />
                  {avatar === "glyph" && <Glyph />}
                  {avatar === "initials" && (
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#fff"
                      fontWeight={560}
                      fontSize={fontSize}
                      letterSpacing={-0.02}
                      style={{ fontFamily: "var(--font-sans)" }}
                    >
                      {initials(c.id)}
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
                      {c.rank}
                    </text>
                  )}
                </motion.g>
              </motion.g>
          )
        })}
      </g>
    </svg>
  )
}

import { useCallback, useEffect, useMemo, useRef } from "react"
import useMeasure from "react-use-measure"
import { useAnimationFrame, useMotionValue, type Transition } from "motion/react"
import { IconMinus, IconPlus, IconRotateClockwise } from "@tabler/icons-react"
import { useDialKitController } from "@/components/dialkit"
import { Button } from "@/components/ui/button"
import { BubbleCluster, type AvatarStyle, type BubbleMotion } from "@/components/bubble-cluster"
import { packGroup, type Order, type Strategy } from "@/lib/circle-packing"

const MAX_PEOPLE = 40

/** A dialkit spring/easing control value, as a motion transition. */
function toTransition(value: { type: "spring" | "easing" } & Record<string, unknown>): Transition {
  return value.type === "easing"
    ? { duration: value.duration as number, ease: value.ease as [number, number, number, number] }
    : { ...value, type: "spring" }
}

/**
 * The exit runs three keyframes (size → swell → gone), so `times` places the
 * peak and each segment needs its own easing. A spring can't express that, so
 * if the control is flipped to Physics the keyframe timing is dropped and the
 * spring drives the whole burst instead.
 */
function burstTransition(value: { type: "spring" | "easing" } & Record<string, unknown>): Transition {
  if (value.type !== "easing") return { ...value, type: "spring" }
  const ease = value.ease as [number, number, number, number]
  return { duration: value.duration as number, times: [0, 0.38, 1], ease: [ease, ease] }
}

/**
 * How long the burst runs. A spring has no duration, so fall back to a value
 * long enough for any reasonable one to have finished.
 */
function burstDurationMs(value: { type: "spring" | "easing" } & Record<string, unknown>): number {
  return value.type === "easing" ? (value.duration as number) * 1000 : 900
}

export function Home() {
  const [stageRef, stage] = useMeasure()

  // Read live values through a ref so the onAction closure below always sees
  // the current jitter without re-registering the panel on every change.
  const jitterRef = useRef(0)

  const { values: v, setValue } = useDialKitController(
    "Group bubbles",
    {
      count: { type: "slider", default: 5, min: 1, max: MAX_PEOPLE, step: 1, help: "People in the thread" },

      size: {
        _help: "How bubble size falls off from the biggest to the smallest",
        dropoff: {
          type: "slider",
          default: 0.55,
          min: 0.1,
          max: 1,
          step: 0.01,
          help: "Smallest bubble ÷ largest. 1 = every bubble the same size.",
        },
        curve: {
          type: "slider",
          default: 0.5,
          min: 0,
          max: 1,
          step: 0.01,
          help: "0 = linear (every rank steps down the same amount) · 1 = logarithmic (size falls away fast from the largest, then levels into a long tail of similar small bubbles). Needs a low Dropoff to show much — if largest and smallest are close, there is no room for a shape.",
        },
        order: {
          type: "select",
          options: [
            { value: "newest-smallest", label: "Newest smallest" },
            { value: "newest-largest", label: "Newest largest" },
            { value: "balanced", label: "Alternating" },
          ],
          default: "newest-smallest",
          help: "Where a person you just added lands in the size order",
        },
      },

      packing: {
        _help: "How the bubbles are arranged inside the parent circle",
        strategy: {
          type: "select",
          options: [
            { value: "chain", label: "Front chain" },
            { value: "ring", label: "Concentric rings" },
            { value: "spiral", label: "Phyllotaxis" },
            { value: "orbit", label: "Single orbit" },
          ],
          default: "chain",
          help: "Front chain packs tangent-to-tangent (the bubble-chart look); orbit puts everyone on one ring",
        },
        gap: { type: "slider", default: 0.02, min: 0, max: 0.15, step: 0.005, help: "Breathing room between bubbles" },
        inset: { type: "slider", default: 0.02, min: 0, max: 0.3, step: 0.01, help: "Padding between the cluster and the parent rim" },
        relax: { type: "slider", default: 40, min: 0, max: 160, step: 5, help: "Settling passes — alternates separating and compacting. More = tighter and more even." },
        compaction: { type: "slider", default: 0.5, min: 0, max: 1, step: 0.01, help: "How hard settling pulls everything toward the middle" },
        centerAnchor: { type: "toggle", default: false, help: "Pin the largest bubble dead centre" },
        radialSort: {
          type: "slider",
          default: 0,
          min: -1,
          max: 1,
          step: 0.01,
          help: "Sort by size along the radius. Positive draws the big bubbles into the middle and pushes the small ones out to the rim; negative reverses it — though the unsorted front chain is already close to that, so there is little for it to do.",
        },
        centering: {
          type: "slider",
          default: 0,
          min: 0,
          max: 1,
          step: 0.01,
          help: "0 centres the cluster's extent — fills the circle as fully as possible, but one outlying bubble can leave the mass looking pushed to one side. 1 centres its visual mass instead, at the cost of a little slack at the rim.",
        },
        jitter: { type: "slider", default: 0, min: 0, max: 0.6, step: 0.01, help: "Random nudge before settling — breaks up perfect symmetry" },
        seed: { type: "slider", default: 1, min: 1, max: 200, step: 1, help: "Which random arrangement the jitter produces" },
        shuffle: { type: "action", label: "Shuffle arrangement" },
      },

      rotation: {
        _help: "Spin the whole cluster",
        angle: { type: "slider", default: 0, min: 0, max: 360, step: 1, help: "Fixed rotation of the whole cluster" },
        spin: { type: "toggle", default: false, help: "Rotate continuously" },
        speed: { type: "slider", default: 12, min: -120, max: 120, step: 1, help: "Degrees per second while spinning" },
        upright: { type: "toggle", default: true, help: "Counter-rotate each face so the initials stay readable" },
      },

      look: {
        _help: "Presentation only — none of this affects the packing",
        avatar: {
          type: "select",
          options: [
            { value: "initials", label: "Initials" },
            { value: "glyph", label: "Person glyph" },
            { value: "solid", label: "Solid" },
          ],
          default: "initials",
        },
        hue: { type: "slider", default: 250, min: 0, max: 360, step: 1, help: "Starting hue of the colour walk" },
        hueSpread: { type: "slider", default: 100, min: 0, max: 100, step: 1, help: "0 = one flat colour for everyone" },
        sheen: { type: "slider", default: 0.07, min: 0, max: 0.2, step: 0.005, help: "Top-to-bottom shading on each bubble. 0 = flat colour." },
        showParent: { type: "toggle", default: true, help: "Outline the circle being filled" },
        showRanks: { type: "toggle", default: false, help: "Label each bubble with its size rank" },
      },

      pop: {
        _help: "How a bubble comes in and goes out",
        grow: {
          type: "spring",
          stiffness: 900,
          damping: 46,
          mass: 2.1,
          help: "Drives scale on the way in. The overshoot is the pop.",
        },
        travel: {
          type: "spring",
          stiffness: 220,
          damping: 26,
          help: "Drives how bubbles slide to their new spots when the pack rearranges",
        },
        twist: {
          type: "slider",
          default: -30,
          min: -180,
          max: 180,
          step: 1,
          help: "Degrees a bubble is twisted by when it appears, before it settles upright. Negative = anticlockwise.",
        },
        twistJitter: {
          type: "slider",
          default: 6,
          min: 0,
          max: 45,
          step: 1,
          help: "± variation on the twist, per person, so arrivals don't all turn in lockstep",
        },
        burst: { type: "slider", default: 1.09, min: 1, max: 1.6, step: 0.01, help: "How far a bubble swells before it bursts" },
        shrink: {
          type: "easing",
          duration: 0.3,
          // Leaves fast and eases into nothing — a burst wants a different
          // shape from the spring that brings it in.
          ease: [0.09, 0.72, 0.6, 1] as [number, number, number, number],
          help: "The out's own curve and duration — independent of Grow",
        },
      },
    },
    {
      id: "group-bubbles",
      onAction: (action) => {
        if (action.endsWith("shuffle")) {
          setValue("packing.seed", 1 + Math.floor(Math.random() * 200))
          // Jitter is what the seed actually feeds, so shuffling with it at zero
          // would look like a dead button — dial in a little on first use.
          if (jitterRef.current === 0) setValue("packing.jitter", 0.25)
        }
      },
    },
  )
  jitterRef.current = v.packing.jitter

  const count = Math.round(v.count)
  const setCount = useCallback(
    (next: number) => setValue("count", Math.min(MAX_PEOPLE, Math.max(1, next))),
    [setValue],
  )

  // ± from the keyboard, so you can sweep the count without leaving the canvas.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return
      if (e.key === "+" || e.key === "=" || e.key === "ArrowUp") setCount(count + 1)
      if (e.key === "-" || e.key === "_" || e.key === "ArrowDown") setCount(count - 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [count, setCount])

  const circles = useMemo(
    () =>
      packGroup({
        count,
        dropoff: v.size.dropoff,
        curve: v.size.curve,
        order: v.size.order as Order,
        strategy: v.packing.strategy as Strategy,
        gap: v.packing.gap,
        inset: v.packing.inset,
        relaxIterations: Math.round(v.packing.relax),
        compaction: v.packing.compaction,
        centerAnchor: v.packing.centerAnchor,
        radialSort: v.packing.radialSort,
        centering: v.packing.centering,
        jitter: v.packing.jitter,
        seed: v.packing.seed,
      }),
    [
      count,
      v.size.dropoff,
      v.size.curve,
      v.size.order,
      v.packing.strategy,
      v.packing.gap,
      v.packing.inset,
      v.packing.relax,
      v.packing.compaction,
      v.packing.centerAnchor,
      v.packing.radialSort,
      v.packing.centering,
      v.packing.jitter,
      v.packing.seed,
    ],
  )

  // A dialkit `spring` control can be flipped to an easing curve in the panel,
  // so normalise whichever it is into a motion transition.
  const bubbleMotion = useMemo<BubbleMotion>(
    () => ({
      pop: toTransition(v.pop.grow),
      repack: toTransition(v.pop.travel),
      burst: v.pop.burst,
      burstTransition: burstTransition(v.pop.shrink),
      burstMs: burstDurationMs(v.pop.shrink),
      twist: v.pop.twist,
      twistJitter: v.pop.twistJitter,
    }),
    [v.pop.grow, v.pop.travel, v.pop.burst, v.pop.shrink, v.pop.twist, v.pop.twistJitter],
  )

  // Rotation lives in a motion value so spinning never re-renders React.
  const rotation = useMotionValue(0)
  const spun = useRef(0)
  useAnimationFrame((_, delta) => {
    if (v.rotation.spin) spun.current += (delta / 1000) * v.rotation.speed
    rotation.set(v.rotation.angle + spun.current)
  })

  // Before the first ResizeObserver callback — and in any context that never
  // fires one, like a backgrounded tab — fall back to the viewport so the
  // cluster paints on the first frame instead of popping in.
  const measured = Math.min(stage.width, stage.height)
  const box = measured > 0 ? measured : Math.min(window.innerWidth, window.innerHeight) * 0.62
  // Held off the edges of the stage rather than filling it, so the cluster
  // reads as an object on the page instead of something cropped by it.
  const radius = Math.max(40, (box / 2) * 0.85)

  return (
    <div className="flex h-svh flex-col items-center justify-center gap-stack-m overflow-hidden bg-surface px-inset-m py-inset-l">
      <div ref={stageRef} className="flex min-h-0 w-full flex-1 items-center justify-center py-stack-s">
        <BubbleCluster
          circles={circles}
          radius={radius}
          rotation={rotation}
          uprightFaces={v.rotation.upright}
          avatar={v.look.avatar as AvatarStyle}
          hue={v.look.hue}
          hueSpread={v.look.hueSpread}
          showParent={v.look.showParent}
          showRanks={v.look.showRanks}
          sheen={v.look.sheen}
          motion={bubbleMotion}
        />
      </div>

      <footer className="flex w-full max-w-md flex-col items-center gap-stack-xs">
        <div className="flex items-center gap-inline-m">
          <div className="w-14 text-right font-mono text-title-2 tabular-nums text-label">{count}</div>

          {/* − and + sit as one stepper rather than straddling the number, so
              you can thumb both without moving your hand across the count. */}
          <div className="flex items-center gap-inline-3xs">
            <Button
              variant="secondary"
              size="icon-lg"
              className="size-12 [&_svg]:size-5"
              aria-label="Remove a person"
              disabled={count <= 1}
              onClick={() => setCount(count - 1)}
            >
              <IconMinus />
            </Button>

            <Button
              variant="secondary"
              size="icon-lg"
              className="size-12 [&_svg]:size-5"
              aria-label="Add a person"
              disabled={count >= MAX_PEOPLE}
              onClick={() => setCount(count + 1)}
            >
              <IconPlus />
            </Button>
          </div>

          <Button
            variant={v.rotation.spin ? "default" : "outline"}
            size="icon-lg"
            className="size-12 [&_svg]:size-5"
            aria-label="Toggle global rotation"
            aria-pressed={v.rotation.spin}
            onClick={() => setValue("rotation.spin", !v.rotation.spin)}
          >
            <IconRotateClockwise />
          </Button>
        </div>

        <p className="text-caption text-label-tertiary">
          ± or ↑↓ to change the count · everything else is in the panel
        </p>
      </footer>
    </div>
  )
}

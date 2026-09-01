/**
 * Circle packing for the iOS-Messages-style group avatar cluster.
 *
 * Everything here is pure and works in a **unit parent circle** — the container
 * is a circle of radius 1 centred on the origin, and every packed circle comes
 * back in that same space. The view multiplies by whatever pixel radius it has.
 *
 * The pipeline is always the same four steps, whatever the strategy:
 *
 *   1. `sizeWeights`  — how big each bubble wants to be, relative to the first
 *   2. a *seed* layout — one of the strategies below, positions only
 *   3. `relax`        — push overlaps apart, pull the cluster inward
 *   4. `fitToUnit`    — solve the enclosing circle and scale it to exactly fill
 *
 * Step 4 is what makes every strategy "maximally fill" the parent: no matter how
 * loose the seed layout was, the result is scaled up until it touches the rim.
 */

export interface PackedCircle {
  /** Stable identity of the person this bubble belongs to. */
  id: number
  /** Rank in the size ordering — 0 is the largest bubble. */
  rank: number
  x: number
  y: number
  r: number
}

export type Strategy = "chain" | "ring" | "spiral" | "orbit"
export type Order = "newest-smallest" | "newest-largest" | "balanced"

export interface PackOptions {
  count: number
  /** Radius of the smallest bubble ÷ radius of the largest. 1 = all equal. */
  dropoff: number
  /** Shape of the falloff: 0 = linear, 1 = logarithmic. See `sizeWeights`. */
  curve: number
  strategy: Strategy
  order: Order
  /** Breathing room between bubbles, in unit-parent radii. */
  gap: number
  /** Padding between the cluster and the parent rim, as a fraction of radius. */
  inset: number
  /** Relaxation passes — higher settles overlaps and compacts harder. */
  relaxIterations: number
  /** How strongly relaxation pulls bubbles toward the centre of mass. */
  compaction: number
  /** Pin the largest bubble at the centre instead of letting it drift. */
  centerAnchor: boolean
  /** +1 draws big bubbles inward and small ones to the rim; -1 reverses it. */
  radialSort: number
  /** 0 centres the cluster's extent (fullest fill), 1 centres its visual mass. */
  centering: number
  /** Random positional nudge applied to the seed layout. */
  jitter: number
  seed: number
}

// ─── 1. Sizes ────────────────────────────────────────────────────────────────

/**
 * Relative radii for `n` bubbles, walking from 1 down to `dropoff`.
 *
 * `curve` shapes the path between those two fixed endpoints:
 *   - **0 — linear:** every rank steps down by the same amount
 *   - **1 — logarithmic:** the size falls away quickly from the largest, then
 *     levels off into a long tail of similarly-sized small bubbles
 *
 * This used to blend linear against a *geometric* walk (equal ratio per rank),
 * which is the textbook reading of "logarithmic" but is nearly the same path
 * between the same endpoints — the whole sweep of the dial moved a bubble by
 * about 3% at the default dropoff, and 0.1% at a shallow one. So the dial is a
 * real shaping exponent instead: it bends the curve rather than blending two
 * curves that barely differ. Geometric now sits around `curve` 0.15.
 *
 * Authority still scales with `dropoff` — if the largest and smallest bubbles
 * are only 10% apart there is very little room for any shape to show up.
 */
export function sizeWeights(n: number, dropoff: number, curve: number): number[] {
  if (n <= 0) return []
  if (n === 1) return [1]
  const end = Math.max(0.01, dropoff)
  // 1 at curve 0 (linear) down to 0.2 (hard early falloff, long flat tail).
  const gamma = 1 - curve * 0.8
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1)
    return end + (1 - end) * Math.pow(1 - t, gamma)
  })
}

/**
 * Which person sits at which size rank. Bubbles are always *laid out* in size
 * order, so this is the dial for where a newly added person lands.
 */
export function rankOrder(n: number, order: Order): number[] {
  const ids = Array.from({ length: n }, (_, i) => i)
  if (order === "newest-smallest") return ids
  if (order === "newest-largest") return ids.reverse()
  // balanced — the newcomer alternates between the big end and the small end,
  // so the cluster stays mixed instead of growing a tail of tiny circles.
  const out: number[] = []
  let head = 0
  let tail = n - 1
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) out.push(head++)
    else out.push(tail--)
  }
  return out
}

// ─── 2. Seed layouts ─────────────────────────────────────────────────────────

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Seeded {
  x: number
  y: number
  r: number
}

/** Position `c` tangent to both `a` and `b`. The front-chain primitive. */
function place(a: Seeded, b: Seeded, c: Seeded) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const d2 = dx * dx + dy * dy
  if (d2 === 0) {
    c.x = a.x + a.r + c.r
    c.y = a.y
    return
  }
  const a2 = (a.r + c.r) ** 2
  const b2 = (b.r + c.r) ** 2
  if (a2 > b2) {
    const x = (d2 + b2 - a2) / (2 * d2)
    const y = Math.sqrt(Math.max(0, b2 / d2 - x * x))
    c.x = b.x - x * dx - y * dy
    c.y = b.y - x * dy + y * dx
  } else {
    const x = (d2 + a2 - b2) / (2 * d2)
    const y = Math.sqrt(Math.max(0, a2 / d2 - x * x))
    c.x = a.x + x * dx - y * dy
    c.y = a.y + x * dy + y * dx
  }
}

function overlaps(a: Seeded, b: Seeded) {
  const dr = a.r + b.r - 1e-6
  const dx = b.x - a.x
  const dy = b.y - a.y
  return dr > 0 && dr * dr > dx * dx + dy * dy
}

interface ChainNode {
  c: Seeded
  next: ChainNode
  prev: ChainNode
}

/**
 * Front-chain packing (Wang et al. — the algorithm behind d3's `packSiblings`).
 *
 * Each new circle is placed tangent to the two circles at the front of the
 * chain; if it collides with anything else on the chain, the chain is cut back
 * to the offender and the placement is retried. The result is the tight,
 * organic cluster you get in a bubble chart.
 */
function seedChain(radii: number[]): Seeded[] {
  const n = radii.length
  const cs: Seeded[] = radii.map((r) => ({ x: 0, y: 0, r }))
  if (n <= 1) return cs
  cs[0].x = -cs[0].r
  cs[1].x = cs[1].r
  if (n === 2) return cs
  place(cs[0], cs[1], cs[2])

  const mk = (c: Seeded): ChainNode => {
    const node = { c } as ChainNode
    node.next = node
    node.prev = node
    return node
  }
  let a = mk(cs[0])
  let b = mk(cs[1])
  let c = mk(cs[2])
  a.next = c.prev = b
  b.next = a.prev = c
  c.next = b.prev = a

  for (let i = 3; i < n; i++) {
    place(a.c, b.c, cs[i])
    c = mk(cs[i])

    // Walk outward from the front in both directions looking for a collision,
    // always advancing whichever side has covered less arc so far.
    let j = b.next
    let k = a.prev
    let sj = b.c.r
    let sk = a.c.r
    let collided = false
    do {
      if (sj <= sk) {
        if (overlaps(j.c, c.c)) {
          b = j
          a.next = b
          b.prev = a
          i--
          collided = true
          break
        }
        sj += j.c.r
        j = j.next
      } else {
        if (overlaps(k.c, c.c)) {
          a = k
          a.next = b
          b.prev = a
          i--
          collided = true
          break
        }
        sk += k.c.r
        k = k.prev
      }
    } while (j !== k.next)
    if (collided) continue

    // Placed cleanly — splice it into the chain, then move the front to
    // whichever tangency sits closest to the origin so the cluster keeps
    // growing outward evenly instead of running off in one direction.
    c.prev = a
    c.next = b
    a.next = b.prev = b = c

    const score = (node: ChainNode) => {
      const p = node.c
      const q = node.next.c
      const ab = p.r + q.r
      const dx = (p.x * q.r + q.x * p.r) / ab
      const dy = (p.y * q.r + q.y * p.r) / ab
      return dx * dx + dy * dy
    }
    let best = score(a)
    let node = c
    while ((node = node.next) !== b) {
      const s = score(node)
      if (s < best) {
        best = s
        a = node
      }
    }
    b = a.next
  }
  return cs
}

/** One circle in the middle, the rest on concentric rings sized by capacity. */
function seedRing(radii: number[], centerAnchor: boolean): Seeded[] {
  const cs: Seeded[] = radii.map((r) => ({ x: 0, y: 0, r }))
  if (cs.length === 0) return cs
  let start = 0
  if (centerAnchor) {
    start = 1
  }
  if (cs.length === 1) return cs
  let ringRadius = centerAnchor ? cs[0].r + cs[start].r : cs[0].r
  let i = start
  while (i < cs.length) {
    // How many of the remaining circles fit around this ring before it closes.
    let fit = 0
    let arc = 0
    while (i + fit < cs.length) {
      const step = 2 * Math.asin(Math.min(1, cs[i + fit].r / ringRadius))
      if (arc + step > Math.PI * 2 && fit > 0) break
      arc += step
      fit++
    }
    const spread = Math.max(arc, Math.PI * 2)
    let angle = -Math.PI / 2
    for (let k = 0; k < fit; k++) {
      const c = cs[i + k]
      const step = 2 * Math.asin(Math.min(1, c.r / ringRadius))
      const share = (step / spread) * Math.PI * 2
      angle += share / 2
      c.x = Math.cos(angle) * ringRadius
      c.y = Math.sin(angle) * ringRadius
      angle += share / 2
    }
    let widest = 0
    for (let k = 0; k < fit; k++) widest = Math.max(widest, cs[i + k].r)
    ringRadius += widest * 2
    i += fit
  }
  return cs
}

/** Phyllotaxis — sunflower spacing, area-proportional so it stays even. */
function seedSpiral(radii: number[]): Seeded[] {
  const golden = Math.PI * (3 - Math.sqrt(5))
  const area = radii.reduce((sum, r) => sum + r * r, 0)
  const scale = Math.sqrt(area) * 1.4
  return radii.map((r, i) => {
    const t = (i + 0.5) / radii.length
    const dist = Math.sqrt(t) * scale
    const angle = i * golden
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, r }
  })
}

/** Everything on a single ring — the classic small-group look. */
function seedOrbit(radii: number[]): Seeded[] {
  if (radii.length === 1) return [{ x: 0, y: 0, r: radii[0] }]
  const perimeter = radii.reduce((sum, r) => sum + r * 2, 0)
  const ringRadius = (perimeter / (Math.PI * 2)) * 1.05
  let angle = -Math.PI / 2
  return radii.map((r) => {
    const share = ((r * 2) / perimeter) * Math.PI * 2
    angle += share / 2
    const c = { x: Math.cos(angle) * ringRadius, y: Math.sin(angle) * ringRadius, r }
    angle += share / 2
    return c
  })
}

// ─── 3. Relaxation ───────────────────────────────────────────────────────────

/**
 * One separation pass: push every overlapping pair apart, weighted by radius so
 * small bubbles yield to big ones. Returns the worst overlap it *found*, which
 * is what lets the caller loop until the arrangement has actually converged.
 */
function separatePass(cs: Seeded[], pinFirst: boolean): number {
  const n = cs.length
  let worst = 0
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = cs[i]
      const b = cs[j]
      let dx = b.x - a.x
      let dy = b.y - a.y
      const min = a.r + b.r
      let dist = Math.hypot(dx, dy)
      if (dist >= min) continue
      if (dist === 0) {
        dx = 1e-4
        dy = 0
        dist = 1e-4
      }
      worst = Math.max(worst, min - dist)
      const push = (min - dist) / dist
      // Heavier (bigger) circles move less.
      const wa = pinFirst && i === 0 ? 0 : b.r / (a.r + b.r)
      const wb = pinFirst && j === 0 ? 0 : a.r / (a.r + b.r)
      a.x -= dx * push * wa
      a.y -= dy * push * wa
      b.x += dx * push * wb
      b.y += dy * push * wb
    }
  }
  return worst
}

/**
 * Separate until nothing overlaps. This is a projection method — every pass can
 * only reduce the total overlap — so it converges; the cap is just a backstop.
 * Always run to convergence, whatever the settling dial says: overlapping
 * bubbles read as a broken render, not as a setting.
 */
function separate(cs: Seeded[], pinFirst: boolean) {
  for (let pass = 0; pass < 400; pass++) {
    if (separatePass(cs, pinFirst) < 1e-5) return
  }
}

/**
 * Settle the cluster: alternate separation with a pull toward the centre of
 * mass, which closes the gaps that separation opens up. More passes means a
 * tighter, more evenly distributed cluster.
 */
function relax(cs: Seeded[], iterations: number, compaction: number, pinFirst: boolean) {
  const n = cs.length
  for (let pass = 0; pass < iterations; pass++) {
    separatePass(cs, pinFirst)
    if (compaction > 0) {
      let cx = 0
      let cy = 0
      let mass = 0
      for (const c of cs) {
        const m = c.r * c.r
        cx += c.x * m
        cy += c.y * m
        mass += m
      }
      cx /= mass || 1
      cy /= mass || 1
      const pull = compaction * 0.06
      for (let i = 0; i < n; i++) {
        if (pinFirst && i === 0) continue
        cs[i].x += (cx - cs[i].x) * pull
        cs[i].y += (cy - cs[i].y) * pull
      }
    }
  }
}

/**
 * Settle passes the radial sort runs, and how far each pass closes on its
 * target shell. 48 × 0.35 converges with room to spare — the arrangement comes
 * out identical at 30 passes and at 120.
 */
const SORT_PASSES = 48
const SORT_RATE = 0.35

/**
 * Drive the pack all the way to a sorted arrangement — biggest innermost when
 * `sign` is positive, smallest innermost when it is negative. Mutates in place.
 *
 * The loop alternates separation with a radial move, and two choices keep that
 * stable:
 *
 *   - **Shells, not distances.** A bubble's radial coordinate is
 *     `dist / (clusterRadius - r)` — 0 at the centre, 1 with its edge against
 *     the rim. Being radius-aware is what makes a slot transferable: a raw
 *     centre distance only means anything for the radius that produced it, so
 *     handing the widest bubble the distance the smallest just vacated asks for
 *     a placement no arrangement can hold, and separation has to undo it.
 *   - **A target, not a velocity.** Each pass re-derives the centroid and the
 *     shell ladder, then moves a fraction of the way to a *bounded* target. An
 *     outward velocity compounds instead: pushing small bubbles out at a fixed
 *     rate per pass collapsed packing density from 0.59 to 0.01 over the top
 *     half of the dial.
 *
 * Re-deriving the centroid every pass is the other half of it. Computing it
 * once is self-defeating — moving the heaviest bubble inward drags the centre
 * of mass by about a third of a cluster radius, so the ladder ends up measured
 * against a point that no longer exists and a perfect big-to-small ordering
 * reads back scrambled.
 */
function solveSorted(cs: Seeded[], sign: number, pinFirst: boolean) {
  const movable: number[] = []
  for (let i = pinFirst ? 1 : 0; i < cs.length; i++) movable.push(i)
  const rankOf = new Map<number, number>(
    [...movable]
      .sort((a, b) => (sign > 0 ? cs[b].r - cs[a].r : cs[a].r - cs[b].r))
      .map((i, rank): [number, number] => [i, rank]),
  )

  for (let pass = 0; pass < SORT_PASSES; pass++) {
    separatePass(cs, pinFirst)

    let cx = 0
    let cy = 0
    let mass = 0
    for (const c of cs) {
      const m = c.r * c.r
      cx += c.x * m
      cy += c.y * m
      mass += m
    }
    cx /= mass || 1
    cy /= mass || 1

    let radius = 0
    for (const c of cs) radius = Math.max(radius, Math.hypot(c.x - cx, c.y - cy) + c.r)

    const shells = movable.map(i => {
      const dx = cs[i].x - cx
      const dy = cs[i].y - cy
      return {
        i,
        angle: Math.atan2(dy, dx),
        t: Math.hypot(dx, dy) / Math.max(radius - cs[i].r, 1e-6),
      }
    })
    const ladder = shells.map(s => s.t).sort((a, b) => a - b)

    for (const s of shells) {
      const t = s.t + (ladder[rankOf.get(s.i)!] - s.t) * SORT_RATE
      const dist = t * Math.max(radius - cs[s.i].r, 1e-6)
      cs[s.i].x = cx + Math.cos(s.angle) * dist
      cs[s.i].y = cy + Math.sin(s.angle) * dist
    }
  }
}

/**
 * Reorder the arrangement so size tracks distance from the middle: at +1 the
 * biggest bubbles take the innermost positions and the small ones are left on
 * the rim, at -1 the reverse.
 *
 * Sorting has to happen *with* separation rather than after it. Applied once to
 * a pack that has already settled, any reordering describes a configuration the
 * pack cannot hold: the small bubble in the middle of a front chain is caged by
 * the big ones, and a single outward nudge only presses it into the cage. The
 * settle loop in `solveSorted` lets it cross and repairs the overlap on the
 * next pass.
 *
 * `strength` interpolates between two settled packs instead of weakening the
 * sort. Scaling the loop's rate would not work — it converges on the same fixed
 * point at any non-zero rate, so the dial would snap to fully-sorted at the
 * first nudge. Interpolating keeps both endpoints valid packings, so scrubbing
 * stays tight the whole way across.
 *
 * Note that on a front chain the *reverse* direction is close to a no-op: the
 * unsorted layout already leaves small bubbles inside and big ones on the rim,
 * so there is very little for -1 to do.
 */
function sortRadially(cs: Seeded[], strength: number, pinFirst: boolean) {
  if (strength === 0 || cs.length < 2) return
  if (cs.length - (pinFirst ? 1 : 0) < 2) return

  // Equal radii carry no size order to sort by, and the comparator's tie-break
  // would rearrange the pack for nothing.
  let rMin = Infinity
  let rMax = -Infinity
  for (const c of cs) {
    rMin = Math.min(rMin, c.r)
    rMax = Math.max(rMax, c.r)
  }
  if (rMax - rMin < 1e-9) return

  const amount = Math.min(1, Math.abs(strength))
  const from = cs.map(c => ({ x: c.x, y: c.y }))
  solveSorted(cs, strength, pinFirst)
  if (amount === 1) return

  for (let i = 0; i < cs.length; i++) {
    cs[i].x = from[i].x + (cs[i].x - from[i].x) * amount
    cs[i].y = from[i].y + (cs[i].y - from[i].y) * amount
  }
}

// ─── 4. Fit ──────────────────────────────────────────────────────────────────

/**
 * Smallest circle enclosing all of `cs`. Solved by descent: `max(dist + r)` is
 * convex in the centre, so repeatedly stepping toward whichever circle is
 * currently the worst offender, with a shrinking step, converges quickly — and
 * unlike Welzl it degrades gracefully rather than throwing on degenerate input.
 */
export function enclosingCircle(cs: Seeded[]): { x: number; y: number; r: number } {
  if (cs.length === 0) return { x: 0, y: 0, r: 0 }
  if (cs.length === 1) return { x: cs[0].x, y: cs[0].y, r: cs[0].r }
  let cx = cs.reduce((s, c) => s + c.x, 0) / cs.length
  let cy = cs.reduce((s, c) => s + c.y, 0) / cs.length
  let step = 1
  for (let pass = 0; pass < 240; pass++) {
    let worst = cs[0]
    let worstReach = -Infinity
    for (const c of cs) {
      const reach = Math.hypot(c.x - cx, c.y - cy) + c.r
      if (reach > worstReach) {
        worstReach = reach
        worst = c
      }
    }
    cx += (worst.x - cx) * step * 0.5
    cy += (worst.y - cy) * step * 0.5
    step *= 0.97
  }
  let r = 0
  for (const c of cs) r = Math.max(r, Math.hypot(c.x - cx, c.y - cy) + c.r)
  return { x: cx, y: cy, r }
}

/**
 * Centre the cluster on the origin and scale it to fill the parent.
 *
 * There are two different "centres" worth having, so `centering` blends them:
 *   - **0 — extent:** the middle of the enclosing circle. Fills the parent as
 *     fully as possible, but a single outlying bubble can set the whole hull
 *     and leave the mass looking pushed to one side.
 *   - **1 — mass:** the area-weighted centroid. Visually balanced, at the cost
 *     of a little slack at the rim, since the arrangement is no longer centred
 *     on its own extent.
 *
 * Either way the scale is solved *after* choosing the centre, so the result
 * still can't spill outside the parent.
 */
function fitToUnit(cs: Seeded[], inset: number, centering: number) {
  const hull = enclosingCircle(cs)
  if (hull.r === 0) return

  let cx = hull.x
  let cy = hull.y
  if (centering > 0) {
    let mx = 0
    let my = 0
    let mass = 0
    for (const c of cs) {
      const m = c.r * c.r
      mx += c.x * m
      my += c.y * m
      mass += m
    }
    mx /= mass || 1
    my /= mass || 1
    cx += (mx - cx) * centering
    cy += (my - cy) * centering
  }

  let reach = 0
  for (const c of cs) reach = Math.max(reach, Math.hypot(c.x - cx, c.y - cy) + c.r)
  if (reach === 0) return

  const scale = (1 - inset) / reach
  for (const c of cs) {
    c.x = (c.x - cx) * scale
    c.y = (c.y - cy) * scale
    c.r *= scale
  }
}

// ─── The pipeline ────────────────────────────────────────────────────────────

export function packGroup(opts: PackOptions): PackedCircle[] {
  const n = Math.max(0, Math.round(opts.count))
  if (n === 0) return []

  const weights = sizeWeights(n, opts.dropoff, opts.curve)
  const owners = rankOrder(n, opts.order)

  // Seed layouts want raw radii, so the gap rides along as a fake radius bump —
  // the seed then already leaves room, and it comes back off before fitting.
  const pad = opts.gap / 2
  const radii = weights.map((w) => w + pad)

  let seeded: Seeded[]
  switch (opts.strategy) {
    case "ring":
      seeded = seedRing(radii, opts.centerAnchor)
      break
    case "spiral":
      seeded = seedSpiral(radii)
      break
    case "orbit":
      seeded = seedOrbit(radii)
      break
    default:
      seeded = seedChain(radii)
  }

  if (opts.jitter > 0) {
    const rand = mulberry32(Math.round(opts.seed) * 2654435761)
    for (let i = opts.centerAnchor ? 1 : 0; i < seeded.length; i++) {
      seeded[i].x += (rand() - 0.5) * opts.jitter
      seeded[i].y += (rand() - 0.5) * opts.jitter
    }
  }

  relax(seeded, opts.relaxIterations, opts.compaction, opts.centerAnchor)
  sortRadially(seeded, opts.radialSort, opts.centerAnchor)
  separate(seeded, opts.centerAnchor)

  for (const c of seeded) c.r -= pad
  fitToUnit(seeded, opts.inset, opts.centering)

  return seeded.map((c, rank) => ({ id: owners[rank], rank, x: c.x, y: c.y, r: c.r }))
}

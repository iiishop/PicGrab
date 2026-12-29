import test from 'node:test'
import assert from 'node:assert/strict'
import { ring, tracker, distance, arc, rank, dockGeometry, dockHit, spring, topZones, topTracker } from '../src/targets.ts'
import { distribute } from '../src/layout.ts'

const bounds = { left: 0, right: 412, top: 24, bottom: 890 }
const folders = Array.from({ length: 9 }, (_, id) => ({ id }))
test('all corner presses retain safe target envelopes and an exclusive bottom action', () => {
  for (let n = 0; n <= 9; n++)
    for (const x of [0, 206, 412])
      for (const y of [24, 457, 890]) {
        const c = ring({ x, y }, bounds, folders.slice(0, n))
        assert.equal(c.targets.length, Math.min(n, 6) + 1)
        assert.equal(c.targets.at(-1).angle, 180)
        assert.ok(!c.targets.at(-1).folder)
        assert.equal(c.targets.filter((t) => t.more).length, Number(n > 6))
        assert.deepEqual(
          c.targets.flatMap((t) => (t.folder ? [t.folder.id] : [])),
          folders.slice(0, n > 6 ? 5 : n).map((f) => f.id),
        )
        for (const t of c.targets) {
          assert.ok(t.x >= 50 && t.x <= 362 && t.y >= 138 && t.y <= 784)
          for (const other of c.targets) if (t !== other) assert.ok(distance(t, other) > 75)
        }
      }
})
test('recentered target cannot be chosen before leaving, hysteresis and cancel use actual finger', () => {
  const p = { x: 50, y: 400 },
    c = ring(p, bounds, folders)
  const hit = tracker(p, c.targets)
  assert.equal(hit({ x: 61, y: 400 }).moved, false)
  assert.equal(hit({ x: 65, y: 400 }).selected, undefined)
  assert.equal(hit(c).selected, undefined)
  assert.equal(hit({ x: 83, y: 393 }).selected, undefined)
  assert.equal(hit({ x: 82, y: 393 }).selected.folder.id, 2)
  assert.equal(hit({ x: 88, y: 393 }).selected.folder.id, 2)
  assert.equal(hit({ x: 89, y: 393 }).selected, undefined)
  assert.equal(hit(c.targets.at(-2)).selected.more, true)
  assert.equal(hit(c.targets.at(-1)).selected.angle, 180)
  assert.equal(hit(c).selected, undefined)
})
test('flight bends toward screen interior and ends at chosen icon', () => {
  const frames = arc({ x: 50, y: 50 }, { x: 50, y: 150 }, { x: 200, y: 400 })
  assert.match(frames[10].transform, /translate\(9px,50px\)/)
  assert.match(frames.at(-1).transform, /translate\(0px,100px\)/)
})
test('new ledger objects retain column after removal and undo', () => {
  const photos = folders.map(({ id }) => ({ id, width: 100, height: 100 + id }))
  const columns = new Map()
  distribute(photos).forEach((col, i) => col.forEach(({ photo }) => columns.set(photo.id, i)))
  for (const list of [photos.slice(1), photos]) {
    const snapshot = structuredClone(list)
    distribute(snapshot, new Map(snapshot.map((p) => [p, columns.get(p.id)]))).forEach((col, i) => {
      assert.deepEqual(
        col.map((item) => item.photo),
        list.filter((p) => columns.get(p.id) === i),
      )
    })
  }
})

test('short drags and overshoot select the nearest drop, with a stable boundary and neutral center', () => {
  const origin = { x: 206, y: 457 }
  const { targets } = ring(origin, bounds, folders)
  const hit = tracker(origin, targets)
  const up = targets.find((t) => t.angle === 38)
  const right = targets.find((t) => t.angle === 86)
  assert.equal(hit({ x: 242, y: 412 }).selected, up)
  assert.equal(hit({ x: 295, y: 340 }).selected, up)
  assert.equal(hit({ x: 299, y: 410 }).selected, up)
  assert.equal(hit({ x: 300, y: 427 }).selected, right)
  assert.equal(hit(origin).selected, undefined)
  assert.equal(hit({ x: 206, y: 510 }).selected.angle, 180)
  assert.equal(hit({ x: 206, y: 650 }).selected, undefined)
})

test('frequency, stable ties and overflow slot', () => {
  const dirs = folders.map(({ id }) => ({ id, sortCount: Number(id === 7), createdAtMs: Number(id === 0) }))
  assert.deepEqual(
    rank(dirs).map((d) => d.id),
    [7, 1, 2, 3, 4, 5, 6, 8, 0],
  )
  const { targets } = ring({ x: 390, y: 460 }, bounds, rank(dirs))
  assert.deepEqual(
    targets.map((t) => t.angle),
    [-38, 38, -86, 86, -132, 132, 180],
  )
  assert.equal(targets[5].more, true)
})
test('dock corridor is neutral, hits use rest rows and retain a 3px boundary', () => {
  const g = dockGeometry({ x: 335, y: 400 }, 412, 915, 18)
  assert.ok(g.left - g.pivot >= 56)
  for (let y = g.top; y <= g.bottom; y++) assert.equal(dockHit(g, { x: g.left - 1, y }, 0, 0), -1)
  assert.equal(dockHit(g, { x: 390, y: g.top + 62 }, 0, 0), 0)
  assert.equal(dockHit(g, { x: 390, y: g.top + 64 }, 0, 0), 1)
  assert.equal(dockHit(g, { x: 390, y: g.bottom - 1 }, g.max, -1), 17)
})
test('spring preserves velocity on mid-flight reversals and settles', () => {
  let [p, v] = spring(0, 0, true, 0.05)
  const [q, w] = spring(p, v, false, 0.005)
  assert.ok(q > p && w > 0)
  ;[p, v] = spring(q, w, false, 0.05)
  assert.ok(v < 0)
  assert.ok(spring(p, v, true, 0.001)[0] < p)
  for (let i = 0; i < 60; i++) [p, v] = spring(p, v, true, 0.016)
  assert.equal(p, 1)
})

test('top drop zones stay disjoint from upper drops and dock row 0, guard top-edge starts and grazing', () => {
  const safe = { left: 0, right: 412, top: 0, bottom: 915 }
  const zones = topZones(safe)
  assert.equal(zones.length, 2)
  const [copy, del] = zones
  assert.equal(copy.action, 'copy')
  assert.equal(del.action, 'delete')
  assert.ok(del.left - copy.right >= 16)

  // Disjoint from highest possible upper ring drop hit circle (including +6px hysteresis) and dock top (84px).
  const highRing = ring({ x: 206, y: 0 }, safe, folders)
  const highestDrop = highRing.targets.find((t) => t.angle === -38)
  assert.ok(copy.bottom + 4 < highestDrop.y - 62)
  const dockG = dockGeometry(highRing.targets.find((t) => t.more), 412, 915, 16)
  assert.ok(del.bottom + 4 < dockG.top)

  // Grazing bottom border or neutral middle gap never activates; explicit interior entry does.
  const fromMiddle = topTracker({ x: 206, y: 320 }, zones)
  assert.equal(fromMiddle({ x: 100, y: 65 }), undefined)
  assert.equal(fromMiddle({ x: 100, y: 50 })?.action, 'copy')
  // Hysteresis keeps copy active slightly past bottom while clearing cleanly in neutral gap.
  assert.equal(fromMiddle({ x: 100, y: 69 })?.action, 'copy')
  assert.equal(fromMiddle({ x: 206, y: 40 }), undefined)
  assert.equal(fromMiddle({ x: 320, y: 40 })?.action, 'delete')
  assert.equal(fromMiddle({ x: 206, y: 200 }), undefined)

  // Starting inside the top-left zone blocks accidental copy until leaving and deliberately re-entering.
  const fromTop = topTracker({ x: 100, y: 40 }, zones)
  assert.equal(fromTop({ x: 105, y: 42 }), undefined)
  assert.equal(fromTop({ x: 130, y: 42 }), undefined)
  // Crossing directly into the opposite right zone (delete) works once out of left zone.
  assert.equal(fromTop({ x: 320, y: 42 })?.action, 'delete')
  // Returning to left zone after leaving it now works intentionally.
  assert.equal(fromTop({ x: 100, y: 42 })?.action, 'copy')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { ring, tracker, distance, arc } from '../src/targets.ts'
import { distribute } from '../src/layout.ts'

const bounds = { left: 0, right: 412, top: 24, bottom: 890 }
const folders = Array.from({ length: 9 }, (_, id) => ({ id }))
test('all corner presses retain safe target envelopes and an exclusive bottom action', () => {
  for (let n = 0; n <= 9; n++)
    for (const x of [0, 206, 412])
      for (const y of [24, 457, 890]) {
        const c = ring({ x, y }, bounds, folders.slice(0, n))
        assert.equal(c.targets.length, Math.min(n, 7) + 1)
        assert.equal(c.targets.at(-1).angle, 180)
        assert.ok(!c.targets.at(-1).folder)
        assert.equal(c.targets.filter((t) => t.more).length, Number(n > 6))
        assert.deepEqual(
          c.targets.flatMap((t) => (t.folder ? [t.folder.id] : [])),
          folders.slice(0, Math.min(n, 6)).map((f) => f.id),
        )
        for (const t of c.targets) {
          assert.ok(t.x >= 50 && t.x <= 362 && t.y >= 138 && t.y <= 784)
          for (const other of c.targets) if (t !== other) assert.ok(distance(t, other) > 76)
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
  assert.equal(hit({ x: 83, y: 400 }).selected, undefined)
  assert.equal(hit({ x: 82, y: 400 }).selected.folder.id, 1)
  assert.equal(hit({ x: 88, y: 400 }).selected.folder.id, 1)
  assert.equal(hit({ x: 89, y: 400 }).selected, undefined)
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
  const up = targets.find(t => t.angle === 0)
  const right = targets.find(t => t.angle === 45)
  assert.equal(hit({ x: 206, y: 400 }).selected, up)
  assert.equal(hit({ x: 206, y: 310 }).selected, up)
  assert.equal(hit({ x: 245, y: 365 }).selected, up)
  assert.equal(hit({ x: 260, y: 375 }).selected, right)
  assert.equal(hit(origin).selected, undefined)
  assert.equal(hit({ x: 206, y: 510 }).selected.angle, 180)
  assert.equal(hit({ x: 206, y: 650 }).selected, undefined)
})

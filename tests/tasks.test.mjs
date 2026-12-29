import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createMockPicGrabStore } from '../src/native/picgrabPlugin.ts'

async function loadCoordinator() {
  const server = await createServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  const mod = await server.ssrLoadModule('/src/taskCoordinator.ts')
  return { TaskCoordinator: mod.TaskCoordinator, close: () => server.close() }
}

const root = { directoryId: null, deferred: false }

function deferredPromise() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
    dump: () => new Map(map),
  }
}

async function setupFixture(t, count = 15) {
  const store = createMockPicGrabStore(
    Array.from({ length: count }, (_, i) => ({
      mediaId: i + 1,
      uri: 'sample' + (i + 1),
      displayName: `p${i + 1}.png`,
      width: 200,
      height: 240,
      addedAtMs: 90000 + i * 1000,
    })),
  )
  await store.initialize({ initialTimeMs: 0 })
  await store.importDirectories({ paths: ['甲/头像', '乙/精选', '丙', '丁/甲'] })
  const { directories } = await store.listDirectories()
  const dir = (path) => directories.find((d) => d.relativePath === path)

  const transfers = new Map()
  globalThis.__picgrabMockTransfer = {
    enqueue(entryId, mediaId, relativeDir, fileName) {
      transfers.set(entryId, { entryId, mediaId, relativeDir, fileName, state: 'waiting' })
    },
    cancel(entryId) {
      transfers.delete(entryId)
    },
    deleteEntry(entryId) {
      if (!transfers.has(entryId)) return 'none'
      transfers.delete(entryId)
      return 'cancelled'
    },
    restoreEntry(entryId, mediaId, relativeDir, fileName, outcome) {
      if (outcome !== 'none' && relativeDir) {
        transfers.set(entryId, { entryId, mediaId, relativeDir, fileName, state: 'waiting' })
      }
    },
  }
  t.after(() => {
    delete globalThis.__picgrabMockTransfer
  })

  // Seed 3 photos into 乙 (entryIds 13, 14, 15).
  const yi = dir('乙')
  for (const entryId of [13, 14, 15]) {
    await store.sortPhoto({ entryId, targetDirectoryId: yi.id })
  }
  transfers.clear()

  const rootPhotos = (await store.listDirectoryPhotos({ directoryId: null })).photos
  const yiPhotos = (await store.listDirectoryPhotos({ directoryId: yi.id })).photos
  const { TaskCoordinator, close } = await loadCoordinator()
  t.after(close)
  return {
    store,
    directories: (await store.listDirectories()).directories,
    dir,
    rootPhotos,
    yiPhotos,
    transfers,
    TaskCoordinator,
  }
}

test('out-of-order completion keeps newer batch in slot 0, supports immediate undo while old batch runs, and projects overlay accurately', async (t) => {
  const { store, directories, dir, rootPhotos, yiPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const yi = dir('乙')
  const jingxuan = dir('乙/精选')
  const storage = memoryStorage()
  const coord = new TaskCoordinator({ store, storage, ttlMs: 3500 })

  const gates = new Map()
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    if (opts.targetDirectoryId === jia.id) {
      const gate = deferredPromise()
      gates.set(opts.entryId, gate)
      await gate.promise
    }
    return origSort(opts)
  }

  // Batch #1: 6 photos from root -> 甲 (slow receipts).
  const batch1Photos = rootPhotos.slice(0, 6)
  const sub1 = coord.submitCommit({
    photos: batch1Photos,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  assert.equal(sub1.accepted, true)
  assert.equal(sub1.batchNo, 1)

  // Overlay hides all 6 pending photos from root while still tracking pending count for 甲.
  const projectedRoot = coord.projectPhotos(rootPhotos, root)
  assert.equal(projectedRoot.length, 6)
  assert.equal(coord.getSnapshot().pending.byDirectory.get(jia.id), 6)
  assert.equal(coord.getSnapshot().pending.totalRemaining, 6)

  // Local protection explains why in-flight Batch #1 cannot be undone yet.
  const guardReason = coord.explainActiveTaskUndoProtection(sub1.taskId)
  assert.match(guardReason, /批次 #1.*还有 6 张正在处理.*自动开放撤销/)

  // Batch #2: 1 photo from 乙 -> 乙/精选 (fast receipt) completes FIRST while Batch #1 is paused!
  const sub2 = coord.submitCommit({
    photos: [yiPhotos[0]],
    choice: { folder: jingxuan },
    sourceScope: { directoryId: yi.id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: false,
  })
  assert.equal(sub2.accepted, true)
  assert.equal(sub2.batchNo, 2)
  const outcome2 = await sub2.promise
  assert.equal(outcome2.succeeded.length, 1)
  assert.equal(outcome2.failed.length, 0)
  assert.equal(coord.getSnapshot().receipts.length, 1)
  assert.equal(coord.getSnapshot().receipts[0].batchNo, 2)
  assert.equal(coord.getSnapshot().activeTasks.length, 1)

  // Let 2 entries of Batch #1 finish, keep 4 in flight.
  for (const photo of batch1Photos.slice(0, 2)) {
    while (!gates.has(photo.entryId)) await Promise.resolve()
    gates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.equal(coord.getSnapshot().pending.byDirectory.get(jia.id), 4)
  // Authoritative DB shows 2 committed in 甲; root raw still has 10, projected root hides remaining 4 -> 6!
  const rawRootMid = (await store.listDirectoryPhotos({ directoryId: null })).photos
  assert.equal(rawRootMid.length, 10)
  assert.equal(coord.projectPhotos(rawRootMid, root).length, 6)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 2)

  // Undo Batch #2 IMMEDIATELY while Batch #1 is still in flight!
  const receipt2 = coord.getSnapshot().receipts[0]
  assert.equal(coord.getReceiptConflict(receipt2), undefined)
  const undo2 = coord.submitUndo(receipt2.id)
  assert.equal(undo2.accepted, true)
  const undo2Outcome = await undo2.promise
  assert.equal(undo2Outcome.failed.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: yi.id })).photos.length, 3)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jingxuan.id })).photos.length, 0)
  assert.equal(transfers.get(yiPhotos[0].entryId)?.relativeDir, '乙')

  // Submit Batch #3 in 乙 so we can also verify out-of-order completion ordering against Batch #1.
  const sub3 = coord.submitCommit({
    photos: [yiPhotos[1]],
    choice: { folder: jingxuan },
    sourceScope: { directoryId: yi.id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: false,
  })
  await sub3.promise
  assert.deepEqual(coord.getSnapshot().receipts.map((r) => r.batchNo), [3])

  // Now finish the remaining 4 entries of Batch #1.
  for (const photo of batch1Photos.slice(2)) {
    while (!gates.has(photo.entryId)) await Promise.resolve()
    gates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  const outcome1 = await sub1.promise
  assert.equal(outcome1.succeeded.length, 6)
  assert.equal(outcome1.failed.length, 0)

  // Receipt ordering: #3 MUST stay in slot 0, late-finishing #1 goes to slot 1!
  assert.deepEqual(coord.getSnapshot().receipts.map((r) => r.batchNo), [3, 1])
  assert.equal(coord.getSnapshot().processing, false)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 6)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jingxuan.id })).photos.length, 1)
  assert.equal(transfers.size, 8)
  assert.equal(transfers.get(yiPhotos[0].entryId)?.relativeDir, '乙')
  assert.equal(transfers.get(yiPhotos[1].entryId)?.relativeDir, '乙/精选')

  // Undo Batch #1 specifically -> reverts ONLY those 6 photos to root (cancelling their 6 transfers), leaving 乙 entries untouched!
  const receipt1 = coord.getSnapshot().receipts.find((r) => r.batchNo === 1)
  const undo1 = coord.submitUndo(receipt1.id)
  assert.equal(undo1.accepted, true)
  await undo1.promise
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 12)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jingxuan.id })).photos.length, 1)
  assert.equal(transfers.size, 2)
  assert.equal(transfers.get(yiPhotos[0].entryId)?.relativeDir, '乙')
  assert.equal(transfers.get(yiPhotos[1].entryId)?.relativeDir, '乙/精选')
})

test('per-entry lock and directory move conflict protect only conflicting items and auto-recover', async (t) => {
  const { store, directories, dir, yiPhotos, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const jiaChild = dir('甲/头像')
  const yi = dir('乙')
  const jingxuan = dir('乙/精选')
  const bing = dir('丙')
  const ding = dir('丁')
  const dingJia = dir('丁/甲')
  const coord = new TaskCoordinator({ store, storage: null })

  const copyGate = deferredPromise()
  const origDup = store.duplicatePhotoToRoot.bind(store)
  store.duplicatePhotoToRoot = async (opts) => {
    await copyGate.promise
    return origDup(opts)
  }

  // Slow copy on yiPhotos[0]: stays in 乙, locked locally.
  const copySub = coord.submitCommit({
    photos: [yiPhotos[0]],
    choice: { action: 'copy' },
    sourceScope: { directoryId: yi.id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: false,
  })
  assert.equal(copySub.accepted, true)
  assert.ok(coord.getEntryLock(yiPhotos[0].entryId))
  assert.equal(coord.getEntryLock(yiPhotos[1].entryId), undefined)

  // Attempting to operate on locked yiPhotos[0] alone is locally protected with explanation.
  const blocked = coord.submitCommit({
    photos: [yiPhotos[0]],
    choice: { folder: jingxuan },
    sourceScope: { directoryId: yi.id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: false,
  })
  assert.equal(blocked.accepted, false)
  assert.match(blocked.blockedReason, /复制到根目录.*完成后自动恢复/)

  // Submitting [yiPhotos[0], yiPhotos[1]] skips only locked yiPhotos[0] and processes yiPhotos[1]!
  const partial = coord.submitCommit({
    photos: [yiPhotos[0], yiPhotos[1]],
    choice: { folder: jingxuan },
    sourceScope: { directoryId: yi.id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: true,
  })
  assert.equal(partial.accepted, true)
  assert.match(partial.lockedWarning, /1 张冲突图片已跳过/)
  await partial.promise
  assert.equal((await store.listDirectoryPhotos({ directoryId: jingxuan.id })).photos.length, 1)

  // Release copy -> yiPhotos[0] auto-recovers!
  copyGate.resolve()
  await copySub.promise
  assert.equal(coord.getEntryLock(yiPhotos[0].entryId), undefined)
  assert.equal(coord.getSnapshot().busyEntries.has(yiPhotos[0].entryId), false)

  // Now verify directory structural move conflicts.
  const sortGate = deferredPromise()
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    await sortGate.promise
    return origSort(opts)
  }
  const sortSub = coord.submitCommit({
    photos: [rootPhotos[0]],
    choice: { folder: jiaChild },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })
  assert.equal(sortSub.accepted, true)
  // Moving 甲, 甲/头像, or same-name 丁/甲 into root conflicts!
  assert.match(coord.getDirectoryMoveConflict(jia.id, bing.id, directories), /正在处理.*自动恢复/)
  assert.match(coord.getDirectoryMoveConflict(jiaChild.id, bing.id, directories), /正在处理.*自动恢复/)
  assert.match(coord.getDirectoryMoveConflict(dingJia.id, null, directories), /正在处理.*自动恢复/)
  // Moving unrelated 丙 into 丁 has NO conflict!
  assert.equal(coord.getDirectoryMoveConflict(bing.id, ding.id, directories), undefined)

  // Release sort -> directory move auto-recovers!
  sortGate.resolve()
  await sortSub.promise
  assert.equal(coord.getDirectoryMoveConflict(jia.id, bing.id, directories), undefined)
})

test('partial failure leaves failed items intact, retries only failed entries without duplicates, and preserves transfer counts', async (t) => {
  const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const coord = new TaskCoordinator({ store, storage: null })

  const selected = rootPhotos.slice(0, 6)
  const failIds = new Set([selected[2].entryId, selected[5].entryId])
  const attempted = []
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    attempted.push(opts.entryId)
    if (failIds.has(opts.entryId)) {
      failIds.delete(opts.entryId)
      throw new Error('模拟瞬时写入失败')
    }
    return origSort(opts)
  }

  const sub = coord.submitCommit({
    photos: selected,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  const outcome = await sub.promise
  assert.equal(outcome.succeeded.length, 4)
  assert.equal(outcome.failed.length, 2)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 4)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 8)
  assert.equal(transfers.size, 4)
  assert.equal(coord.getSnapshot().failedTasks.length, 1)

  // Retry failed task (works regardless of current page).
  const retry = coord.retryFailedTask(coord.getSnapshot().failedTasks[0].id, directories)
  assert.equal(retry.accepted, true)
  const retryOutcome = await retry.promise
  assert.equal(retryOutcome.succeeded.length, 2)
  assert.equal(retryOutcome.failed.length, 0)
  // Only the 2 failed entries were retried (6 initial + 2 retry = 8 total).
  assert.equal(attempted.length, 8)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 6)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 6)
  assert.equal(transfers.size, 6)
  assert.equal(coord.getSnapshot().failedTasks.length, 0)
})

test('background/foreground pauses receipt expiry and refreshes deadline on return', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  let clock = 1000
  const coord = new TaskCoordinator({ store, storage: null, now: () => clock, ttlMs: 3500 })

  coord.setHidden(true)
  const sub = coord.submitCommit({
    photos: [rootPhotos[0]],
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })
  await sub.promise
  assert.equal(coord.getSnapshot().receipts.length, 1)

  // Even 10 seconds later while backgrounded, receipt must not silently expire.
  clock = 11000
  assert.equal(coord.nextExpiryMs(), null)
  coord.pruneExpiredReceipts()
  assert.equal(coord.getSnapshot().receipts.length, 1)

  // Returning to foreground refreshes deadline to clock + 3500.
  coord.setHidden(false)
  assert.equal(coord.nextExpiryMs(), 3500)
  clock = 14499
  coord.pruneExpiredReceipts()
  assert.equal(coord.getSnapshot().receipts.length, 1)
  clock = 14500
  coord.pruneExpiredReceipts()
  assert.equal(coord.getSnapshot().receipts.length, 0)
})

test('cold restart mid-batch reconciles persisted journal against authoritative store with zero lost or duplicated items', async (t) => {
  const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const storage = memoryStorage()
  const coord1 = new TaskCoordinator({ store, storage })

  const selected = rootPhotos.slice(0, 6)
  const haltGate = deferredPromise()
  let count = 0
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    count++
    if (count <= 2) return origSort(opts)
    // Simulate process killed while entry #3 is in flight (promise never resolves).
    await haltGate.promise
    return origSort(opts)
  }

  coord1.submitCommit({
    photos: selected,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })

  // Wait until 2 entries committed and entry #3 is running.
  while (count < 3) await new Promise((r) => setTimeout(r, 5))
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 2)
  assert.equal(transfers.size, 2)
  assert.ok(storage.getItem('picgrab:inflight-tasks:v1'))

  // Simulate cold restart: restore normal store method and mount fresh TaskCoordinator #2.
  store.sortPhoto = origSort
  const coord2 = new TaskCoordinator({ store, storage })
  const recoveries = await coord2.reconcileInterrupted()
  assert.equal(recoveries.length, 1)
  assert.equal(recoveries[0].confirmedCount, 2)
  assert.equal(recoveries[0].remainingCount, 4)
  assert.match(recoveries[0].summary, /已确认 2 张，剩余 4 张留在 根目录/)

  // Journal cleared (second boot has no stale recovery) and zero lingering locks.
  assert.equal(storage.getItem('picgrab:inflight-tasks:v1'), null)
  assert.equal(coord2.getSnapshot().processing, false)
  assert.equal(coord2.getSnapshot().busyEntries.size, 0)

  // Authoritative counts: 2 in 甲, 10 in root (4 remaining + 6 untouched), 2 in transfer.
  const rootAfterBoot = (await store.listDirectoryPhotos({ directoryId: null })).photos
  assert.equal(rootAfterBoot.length, 10)
  const remaining4 = selected.slice(2)
  assert.ok(remaining4.every((p) => rootAfterBoot.some((r) => r.entryId === p.entryId)))

  // User can immediately sort the remaining 4 photos to 甲 -> final 6 in 甲, 6 in transfer, zero duplicates.
  const finishSub = coord2.submitCommit({
    photos: remaining4,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  const finishOutcome = await finishSub.promise
  assert.equal(finishOutcome.succeeded.length, 4)
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 6)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 6)
  assert.equal(transfers.size, 6)
})

test('mid-batch projection keeps already-succeeded departures hidden on stale snapshots while revealing failed entries immediately', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const coord = new TaskCoordinator({ store, storage: null })

  const selected = rootPhotos.slice(0, 6)
  const gates = new Map()
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    const gate = deferredPromise()
    gates.set(opts.entryId, gate)
    await gate.promise
    if (opts.entryId === selected[1].entryId) throw new Error('模拟单张失败')
    return origSort(opts)
  }

  const sub = coord.submitCommit({
    photos: selected,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })

  // Before any photo commits, stale 12-photo snapshot projects to 6.
  assert.equal(coord.projectPhotos(rootPhotos, root).length, 6)

  // Release #1 (succeeds): stale 12-photo snapshot MUST STILL project to 6 (never resurrects #1 -> 7!).
  while (!gates.has(selected[0].entryId)) await Promise.resolve()
  gates.get(selected[0].entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(coord.projectPhotos(rootPhotos, root).length, 6)
  assert.equal(coord.projectPhotos(rootPhotos, root).some((p) => p.entryId === selected[0].entryId), false)

  // Release #2 (fails): failed #2 reappears immediately (6 -> 7) while succeeded #1 and pending #3..#6 stay hidden!
  while (!gates.has(selected[1].entryId)) await Promise.resolve()
  gates.get(selected[1].entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))
  const afterFail = coord.projectPhotos(rootPhotos, root)
  assert.equal(afterFail.length, 7)
  assert.equal(afterFail.some((p) => p.entryId === selected[1].entryId), true)
  assert.equal(afterFail.some((p) => p.entryId === selected[0].entryId), false)

  // Finish remaining #3..#6.
  for (const photo of selected.slice(2)) {
    while (!gates.has(photo.entryId)) await Promise.resolve()
    gates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  const outcome = await sub.promise
  assert.equal(outcome.succeeded.length, 5)
  assert.equal(outcome.failed.length, 1)

  // Now verify undo projection while staying on 甲: releasing undo #1 MUST NOT resurrect it in stale 甲 snapshot!
  const jiaSnapshot = (await store.listDirectoryPhotos({ directoryId: jia.id })).photos
  assert.equal(jiaSnapshot.length, 5)
  const undoGates = new Map()
  const origUndo = store.undoMove.bind(store)
  store.undoMove = async (opts) => {
    const gate = deferredPromise()
    undoGates.set(opts.entryId, gate)
    await gate.promise
    return origUndo(opts)
  }
  const receipt = coord.getSnapshot().receipts[0]
  const undoSub = coord.submitUndo(receipt.id)
  assert.equal(undoSub.accepted, true)
  const jiaScope = { directoryId: jia.id, deferred: false }
  assert.equal(coord.projectPhotos(jiaSnapshot, jiaScope).length, 0)

  // Release first undo entry -> stale 5-photo 甲 snapshot MUST STILL project to 0!
  while (!undoGates.has(receipt.entries[0].photo.entryId)) await Promise.resolve()
  undoGates.get(receipt.entries[0].photo.entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(coord.projectPhotos(jiaSnapshot, jiaScope).length, 0)

  for (const entry of receipt.entries.slice(1)) {
    while (!undoGates.has(entry.photo.entryId)) await Promise.resolve()
    undoGates.get(entry.photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  await undoSub.promise
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 12)
})

test('interrupted undo recovery accurately distinguishes 0/6, partial 2/6, and full 6/6 with transfers, covers all undo types, and keeps journal on read errors', async (t) => {
  // 1. Move undo interrupted at 0/6, 2/6, and 6/6 + DB read error retention.
  for (const undoneTarget of [0, 2, 6]) {
    const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
    const jia = dir('甲')
    const storage = memoryStorage()
    const coord1 = new TaskCoordinator({ store, storage })
    const selected = rootPhotos.slice(0, 6)
    await coord1.submitCommit({
      photos: selected,
      choice: { folder: jia },
      sourceScope: root,
      sourcePath: '根目录',
      directories,
      batch: true,
    }).promise
    assert.equal(transfers.size, 6)

    const halt = deferredPromise()
    let undoCalls = 0
    const origUndo = store.undoMove.bind(store)
    store.undoMove = async (opts) => {
      undoCalls++
      if (undoCalls <= undoneTarget) return origUndo(opts)
      await halt.promise
      return origUndo(opts)
    }

    const receipt = coord1.getSnapshot().receipts[0]
    coord1.submitUndo(receipt.id)
    if (undoneTarget < 6) {
      while (undoCalls <= undoneTarget) await new Promise((r) => setTimeout(r, 5))
    } else {
      // Wait for all 6 writes to commit before simulating crash right before journal clear.
      while (transfers.size > 0) await new Promise((r) => setTimeout(r, 5))
      // Snapshot journal with all 6 marked completed to simulate crash before clear.
      if (!storage.getItem('picgrab:inflight-tasks:v1')) {
        storage.setItem(
          'picgrab:inflight-tasks:v1',
          JSON.stringify([
            {
              id: 99,
              batchNo: 1,
              kind: 'undo',
              title: '撤销批次 #1',
              sourceScope: root,
              sourcePath: '根目录',
              targetDirectoryId: null,
              targetDeferred: false,
              undoOriginPath: '甲',
              undoEntries: selected.map((p) => ({
                kind: 'move',
                entryId: p.entryId,
                fromDirectoryId: jia.id,
                toDirectoryId: null,
                toDeferred: false,
              })),
              entryIds: selected.map((p) => p.entryId),
              completedEntryIds: selected.map((p) => p.entryId),
              startedAtMs: Date.now(),
            },
          ]),
        )
      }
    }
    store.undoMove = origUndo

    // Verify transfer queue matches exact committed undo count before boot recovery.
    assert.equal(transfers.size, 6 - undoneTarget)

    // Test read-error resilience on the 0/6 case: journal MUST be kept when store read fails!
    const coord2 = new TaskCoordinator({ store, storage })
    if (undoneTarget === 0) {
      const origList = store.listDirectoryPhotos.bind(store)
      store.listDirectoryPhotos = async () => {
        throw new Error('模拟启动读库失败')
      }
      const failedBoot = await coord2.reconcileInterrupted()
      assert.equal(failedBoot.length, 0)
      assert.equal(coord2.hasUnresolvedJournal(), true)
      assert.ok(storage.getItem('picgrab:inflight-tasks:v1'))
      store.listDirectoryPhotos = origList
    }

    const recoveries = await coord2.reconcileInterrupted()
    assert.equal(recoveries.length, 1)
    assert.equal(recoveries[0].confirmedCount, undoneTarget)
    assert.equal(recoveries[0].remainingCount, 6 - undoneTarget)
    assert.equal(coord2.hasUnresolvedJournal(), false)
    assert.equal(storage.getItem('picgrab:inflight-tasks:v1'), null)
    if (undoneTarget === 0) {
      assert.match(recoveries[0].summary, /尚未撤销，仍留在 甲/)
      assert.doesNotMatch(recoveries[0].summary, /确认完成/)
    } else if (undoneTarget === 2) {
      assert.match(recoveries[0].summary, /已撤销 2 张，剩余 4 张仍留在 甲/)
    } else {
      assert.match(recoveries[0].summary, /上次撤销已确认完成.*共 6 张已恢复到 根目录/)
    }
  }

  // 2. Copy, delete, and defer undo interruptions (1/2 committed, 1/2 remaining).
  {
    const { store, directories, rootPhotos, TaskCoordinator } = await setupFixture(t)
    const storage = memoryStorage()
    const coord = new TaskCoordinator({ store, storage })
    const pair = rootPhotos.slice(0, 2)

    // Copy undo interrupted at 1/2.
    await coord.submitCommit({
      photos: pair,
      choice: { action: 'copy' },
      sourceScope: root,
      sourcePath: '根目录',
      directories,
      batch: true,
    }).promise
    const origUndoDup = store.undoDuplicatePhoto.bind(store)
    let dupCalls = 0
    store.undoDuplicatePhoto = async (opts) => {
      dupCalls++
      if (dupCalls === 1) return origUndoDup(opts)
      await deferredPromise().promise
    }
    coord.submitUndo(coord.getSnapshot().receipts[0].id)
    while (dupCalls < 2) await new Promise((r) => setTimeout(r, 5))
    store.undoDuplicatePhoto = origUndoDup
    const copyRec = await new TaskCoordinator({ store, storage }).reconcileInterrupted()
    assert.equal(copyRec[0].confirmedCount, 1)
    assert.equal(copyRec[0].remainingCount, 1)

    // Delete undo interrupted at 1/2.
    const coordDel = new TaskCoordinator({ store, storage })
    const delPair = rootPhotos.slice(2, 4)
    await coordDel.submitCommit({
      photos: delPair,
      choice: { action: 'delete' },
      sourceScope: root,
      sourcePath: '根目录',
      directories,
      batch: true,
    }).promise
    const origUndoDel = store.undoDeletePhoto.bind(store)
    let delCalls = 0
    store.undoDeletePhoto = async (opts) => {
      delCalls++
      if (delCalls === 1) return origUndoDel(opts)
      await deferredPromise().promise
    }
    coordDel.submitUndo(coordDel.getSnapshot().receipts[0].id)
    while (delCalls < 2) await new Promise((r) => setTimeout(r, 5))
    store.undoDeletePhoto = origUndoDel
    const delRec = await new TaskCoordinator({ store, storage }).reconcileInterrupted()
    assert.equal(delRec[0].confirmedCount, 1)
    assert.equal(delRec[0].remainingCount, 1)

    // Defer undo interrupted at 0/2.
    const coordDef = new TaskCoordinator({ store, storage })
    const defPair = rootPhotos.slice(4, 6)
    await coordDef.submitCommit({
      photos: defPair,
      choice: {},
      sourceScope: root,
      sourcePath: '根目录',
      directories,
      batch: true,
    }).promise
    const origRestore = store.restoreDeferredPhoto.bind(store)
    store.restoreDeferredPhoto = async () => {
      await deferredPromise().promise
    }
    coordDef.submitUndo(coordDef.getSnapshot().receipts[0].id)
    await new Promise((r) => setTimeout(r, 10))
    store.restoreDeferredPhoto = origRestore
    const defRec = await new TaskCoordinator({ store, storage }).reconcileInterrupted()
    assert.equal(defRec[0].confirmedCount, 0)
    assert.equal(defRec[0].remainingCount, 2)
    assert.doesNotMatch(defRec[0].summary, /确认完成/)
  }
})

test('newer mutations supersede only touched entries in older receipts and stop old batch projection from hiding returned items', async (t) => {
  const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const jiaSub = dir('甲/头像')
  const coord = new TaskCoordinator({ store, storage: null })
  const selected = rootPhotos.slice(0, 6)

  const gates = new Map()
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    if (opts.targetDirectoryId === jia.id) {
      const g = deferredPromise()
      gates.set(opts.entryId, g)
      await g.promise
    }
    return origSort(opts)
  }

  // Batch #1: 6 photos from root -> 甲; release only photo 0 (1/6).
  const sub1 = coord.submitCommit({
    photos: selected,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  while (!gates.has(selected[0].entryId)) await Promise.resolve()
  gates.get(selected[0].entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))

  // Batch #2: move photo 0 from 甲 -> 甲/头像; Batch #3: return photo 0 from 甲/头像 -> 甲.
  await coord.submitCommit({
    photos: [selected[0]],
    choice: { folder: jiaSub },
    sourceScope: { directoryId: jia.id, deferred: false },
    sourcePath: '甲',
    directories,
    batch: false,
  }).promise
  await coord.submitCommit({
    photos: [selected[0]],
    choice: {},
    sourceScope: { directoryId: jiaSub.id, deferred: false },
    sourcePath: '甲/头像',
    directories,
    batch: false,
  }).promise

  // Release remaining 5 of Batch #1.
  for (const photo of selected.slice(1)) {
    while (!gates.has(photo.entryId)) await Promise.resolve()
    gates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  await sub1.promise

  // Receipt #1 must exclude superseded photo 0 and preserve undo for the remaining 5 entries!
  const receipts = coord.getSnapshot().receipts
  assert.deepEqual(receipts.map((r) => r.batchNo), [3, 1])
  const r1 = receipts.find((r) => r.batchNo === 1)
  const r3 = receipts.find((r) => r.batchNo === 3)
  assert.equal(r1.entries.length, 5)
  assert.equal(r1.entries.some((e) => e.photo.entryId === selected[0].entryId), false)

  // Undo #1 -> leaves photo 0 in 甲 with 1 waiting transfer; then undo #3 cleanly restores photo 0 to 甲/头像!
  await coord.submitUndo(r1.id).promise
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.map((p) => p.entryId), [
    selected[0].entryId,
  ])
  assert.equal(transfers.size, 1)
  assert.equal(transfers.get(selected[0].entryId)?.relativeDir, '甲')
  const undo3 = await coord.submitUndo(r3.id).promise
  assert.equal(undo3.failed.length, 0)
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: jiaSub.id })).photos.map((p) => p.entryId), [
    selected[0].entryId,
  ])

  // Also verify return-to-root mid-batch: photo returned by Batch #2 must NOT be hidden by still-running Batch #1!
  const { store: s2, directories: d2, dir: dir2, rootPhotos: rp2, TaskCoordinator: TC2 } = await setupFixture(t)
  const jia2 = dir2('甲')
  const coord2 = new TC2({ store: s2, storage: null })
  const sel2 = rp2.slice(0, 6)
  const gates2 = new Map()
  const origSort2 = s2.sortPhoto.bind(s2)
  s2.sortPhoto = async (opts) => {
    if (opts.targetDirectoryId === jia2.id) {
      const g = deferredPromise()
      gates2.set(opts.entryId, g)
      await g.promise
    }
    return origSort2(opts)
  }
  const b1 = coord2.submitCommit({
    photos: sel2,
    choice: { folder: jia2 },
    sourceScope: root,
    sourcePath: '根目录',
    directories: d2,
    batch: true,
  })
  while (!gates2.has(sel2[0].entryId)) await Promise.resolve()
  gates2.get(sel2[0].entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))
  await coord2.submitCommit({
    photos: [sel2[0]],
    choice: {},
    sourceScope: { directoryId: jia2.id, deferred: false },
    sourcePath: '甲',
    directories: d2,
    batch: false,
  }).promise
  const rawRootNow = (await s2.listDirectoryPhotos({ directoryId: null })).photos
  assert.equal(rawRootNow.length, 12)
  const projected = coord2.projectPhotos(rawRootNow, root)
  assert.equal(projected.length, 7)
  assert.equal(projected.some((p) => p.entryId === sel2[0].entryId), true)
  for (const photo of sel2.slice(1)) {
    while (!gates2.has(photo.entryId)) await Promise.resolve()
    gates2.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  await b1.promise
})

test('unresolved interrupted journal uses unique cross-restart identity and survives concurrent new task after restart', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const storage = memoryStorage()
  const old = new TaskCoordinator({ store, storage })
  const origSort = store.sortPhoto.bind(store)
  const gate = deferredPromise()
  store.sortPhoto = async (opts) => {
    await gate.promise
    return origSort(opts)
  }

  old.submitCommit({
    photos: [rootPhotos[0]],
    choice: { folder: dir('甲') },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })

  // Cold boot hits transient read failure -> keeps old journal record.
  const fresh = new TaskCoordinator({ store, storage })
  const origRead = store.listDirectoryPhotos.bind(store)
  store.listDirectoryPhotos = async () => {
    throw new Error('read unavailable')
  }
  assert.deepEqual(await fresh.reconcileInterrupted(), [])
  assert.equal(fresh.hasUnresolvedJournal(), true)

  // Before retry, user starts a brand-new task (in-flight) -> must NOT collide with old journal record!
  store.listDirectoryPhotos = origRead
  fresh.submitCommit({
    photos: [rootPhotos[1]],
    choice: { folder: dir('甲') },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })
  const restored = await fresh.reconcileInterrupted()
  assert.equal(restored.length, 1)
  assert.equal(restored[0].batchNo, 1)
  assert.equal(restored[0].remainingCount, 1)
  assert.equal(fresh.hasUnresolvedJournal(), false)
  // Live in-flight task #2 must still remain persisted in journal.
  const persisted = JSON.parse(storage.getItem('picgrab:inflight-tasks:v1'))
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].batchNo, 2)
})

test('sortPhotos batch bridge integrates with TaskCoordinator hooks, out-of-order completion, partial failure, and undo', async (t) => {
  const { store, directories, dir, rootPhotos, yiPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const yiSub = dir('乙/精选')
  const coord = new TaskCoordinator({ store, storage: null })
  const selected = rootPhotos.slice(0, 6)
  const failEntryId = selected[2].entryId

  const batchGate = deferredPromise()
  const origSort = store.sortPhoto.bind(store)
  store.sortPhotos = async ({ entryIds, targetDirectoryId, viaDirectoryId }) => {
    await batchGate.promise
    const results = []
    for (const entryId of entryIds) {
      if (entryId === failEntryId) {
        results.push({ entryId, error: { code: 'PERMISSION', message: '请允许访问所有照片' } })
      } else {
        const move = await origSort({ entryId, targetDirectoryId, viaDirectoryId })
        results.push({ entryId, move })
      }
    }
    return { results }
  }

  // Batch #1 runs over store.sortPhotos (DEA-1004 native bridge).
  const sub1 = coord.submitCommit({
    photos: selected,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  // Entries in the in-flight sortPhotos group are immediately marked running & protected.
  assert.equal(coord.getSnapshot().activeTasks.length, 1)
  assert.equal(coord.getSnapshot().activeTasks[0].entries.every((e) => e.state === 'running'), true)

  // While batch #1 is waiting on sortPhotos, batch #2 completes in 乙 -> 乙/精选 out of order.
  const sub2 = coord.submitCommit({
    photos: [yiPhotos[0]],
    choice: { folder: yiSub },
    sourceScope: { directoryId: dir('乙').id, deferred: false },
    sourcePath: '乙',
    directories,
    batch: false,
  })
  await sub2.promise
  assert.equal(coord.getSnapshot().receipts[0].batchNo, 2)

  // Release batch #1: 5 succeed, 1 fails with PERMISSION.
  batchGate.resolve()
  await sub1.promise
  const snap = coord.getSnapshot()
  assert.equal(snap.activeTasks.length, 0)
  // Newer receipt #2 stays on top; #1 carries only the 5 succeeded entries; failedBatch carries the 1 failure.
  assert.deepEqual(snap.receipts.map((r) => [r.batchNo, r.entries.length]), [
    [2, 1],
    [1, 5],
  ])
  assert.equal(snap.failedTasks.length, 1)
  assert.deepEqual(snap.failedTasks[0].failed.map((f) => f.photo.entryId), [failEntryId])

  // Undo batch #1 restores the 5 succeeded photos to root cleanly without disturbing #2.
  const receipt1 = snap.receipts.find((r) => r.batchNo === 1)
  await coord.submitUndo(receipt1.id).promise
  assert.equal((await store.listDirectoryPhotos({ directoryId: jia.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: yiSub.id })).photos.length, 1)
})

test('superseded failed entries are excluded on batch settle and retry while untouched failures stay retryable', async (t) => {
  const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const coord = new TaskCoordinator({ store, storage: null })
  const batch3 = rootPhotos.slice(0, 3)

  // Batch #1 deletes [p0, p1, p2]: p0 & p1 fail immediately, p2 pauses.
  const origDelete = store.deletePhotoEntry.bind(store)
  const p2Gate = deferredPromise()
  let deleteAttempt = 0
  store.deletePhotoEntry = async (opts) => {
    deleteAttempt++
    if (opts.entryId === batch3[0].entryId && deleteAttempt === 1) throw new Error('写入暂缓')
    if (opts.entryId === batch3[1].entryId && deleteAttempt === 2) throw new Error('写入暂缓')
    if (opts.entryId === batch3[2].entryId) await p2Gate.promise
    return origDelete(opts)
  }

  const sub1 = coord.submitCommit({
    photos: batch3,
    choice: { action: 'delete' },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  while (deleteAttempt < 3) await new Promise((r) => setTimeout(r, 5))

  // User archives p0 -> 甲 while batch #1 is still in flight on p2.
  await coord.submitCommit({
    photos: [batch3[0]],
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  }).promise
  assert.equal(transfers.has(batch3[0].entryId), true)

  // Now p2 finishes: batch #1 MUST exclude superseded p0 and retain ONLY untouched p1!
  p2Gate.resolve()
  const outcome1 = await sub1.promise
  assert.deepEqual(
    outcome1.failed.map((f) => f.photo.entryId),
    [batch3[1].entryId],
  )
  assert.equal(coord.getSnapshot().failedTasks.length, 1)
  assert.deepEqual(
    coord.getSnapshot().failedTasks[0].failed.map((f) => f.photo.entryId),
    [batch3[1].entryId],
  )

  // Retrying failed task #1 retries ONLY p1; p0 stays archived in 甲 with its transfer intact.
  const retryRes = coord.retryFailedTask(coord.getSnapshot().failedTasks[0].id, directories)
  assert.equal(retryRes.accepted, true)
  await retryRes.promise
  assert.deepEqual(
    (await store.listDirectoryPhotos({ directoryId: jia.id })).photos.map((p) => p.entryId),
    [batch3[0].entryId],
  )
  assert.equal(transfers.has(batch3[0].entryId), true)
  assert.equal(
    (await store.listDirectoryPhotos({ directoryId: null })).photos.some((p) => p.entryId === batch3[1].entryId),
    false,
  )

  // Also verify an in-flight newer mutating task supersedes an older failed entry even before committing.
  const pair = rootPhotos.slice(4, 6)
  const pauseDelete = deferredPromise()
  const pauseSort = deferredPromise()
  let pairCall = 0
  store.deletePhotoEntry = async (opts) => {
    pairCall++
    if (pairCall === 1) throw new Error('写入暂缓')
    await pauseDelete.promise
    return origDelete(opts)
  }
  const origSort = store.sortPhoto.bind(store)
  store.sortPhoto = async (opts) => {
    if (opts.entryId === pair[0].entryId) await pauseSort.promise
    return origSort(opts)
  }
  const oldDel = coord.submitCommit({
    photos: pair,
    choice: { action: 'delete' },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  while (pairCall < 2) await new Promise((r) => setTimeout(r, 5))
  const inFlightSort = coord.submitCommit({
    photos: [pair[0]],
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })
  pauseDelete.resolve()
  const oldOutcome = await oldDel.promise
  assert.equal(oldOutcome.failed.length, 0)
  assert.equal(oldOutcome.failedTask, undefined)
  assert.equal(coord.getSnapshot().failedTasks.length, 0)
  pauseSort.resolve()
  await inFlightSort.promise
})

test('commit and undo settle outcomes report only still-owned entries and drop superseded undo failures', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const jiaSub = dir('甲/头像')
  const coord = new TaskCoordinator({ store, storage: null })
  const batch6 = rootPhotos.slice(0, 6)

  // 1) Commit settle: return batch6[0] to root mid-batch -> outcome.ownedSucceeded must exclude batch6[0].
  const origSort = store.sortPhoto.bind(store)
  const sortGates = new Map()
  store.sortPhoto = async (opts) => {
    if (opts.targetDirectoryId === jia.id) {
      const g = deferredPromise()
      sortGates.set(opts.entryId, g)
      await g.promise
    }
    return origSort(opts)
  }
  const commitSub = coord.submitCommit({
    photos: batch6,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  })
  while (!sortGates.has(batch6[0].entryId)) await Promise.resolve()
  sortGates.get(batch6[0].entryId).resolve()
  await new Promise((r) => setTimeout(r, 10))

  // Return batch6[0] from 甲 -> 根目录.
  await coord.submitCommit({
    photos: [batch6[0]],
    choice: {},
    sourceScope: { directoryId: jia.id, deferred: false },
    sourcePath: '甲',
    directories,
    batch: false,
  }).promise

  for (const photo of batch6.slice(1)) {
    while (!sortGates.has(photo.entryId)) await Promise.resolve()
    sortGates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  const commitOutcome = await commitSub.promise
  assert.equal(commitOutcome.succeeded.length, 6)
  assert.equal(commitOutcome.ownedSucceeded.length, 5)
  assert.equal(
    commitOutcome.ownedSucceeded.some((r) => r.photo.entryId === batch6[0].entryId),
    false,
  )

  // 2) Undo settle: during undo of the 5 items, item 0 succeeds then gets re-archived to 甲;
  // item 1 fails undo then gets moved to 甲/头像 -> ownedSucceeded must exclude item 0 AND
  // remaining failed receipt must exclude superseded item 1!
  store.sortPhoto = origSort
  const receipt = coord.getSnapshot().receipts.find((r) => r.batchNo === 1)
  assert.ok(receipt)
  const origUndo = store.undoMove.bind(store)
  const undoGates = new Map()
  let undoSeq = 0
  store.undoMove = async (opts) => {
    undoSeq++
    if (undoSeq === 1) return origUndo(opts) // batch6[1] undone immediately
    if (undoSeq === 2) throw new Error('暂不可撤销') // batch6[2] fails undo immediately
    const g = deferredPromise()
    undoGates.set(opts.entryId, g)
    await g.promise
    return origUndo(opts)
  }
  const undoSub = coord.submitUndo(receipt.id)
  while (!undoGates.has(batch6[3].entryId)) await new Promise((r) => setTimeout(r, 5))

  // Re-sort undone batch6[1] back into 甲, and move undo-failed batch6[2] into 甲/头像.
  await coord.submitCommit({
    photos: [batch6[1]],
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  }).promise
  await coord.submitCommit({
    photos: [batch6[2]],
    choice: { folder: jiaSub },
    sourceScope: { directoryId: jia.id, deferred: false },
    sourcePath: '甲',
    directories,
    batch: false,
  }).promise

  for (const photo of batch6.slice(3)) {
    while (!undoGates.has(photo.entryId)) await Promise.resolve()
    undoGates.get(photo.entryId).resolve()
    await new Promise((r) => setTimeout(r, 5))
  }
  const undoOutcome = await undoSub.promise
  assert.equal(undoOutcome.ownedSucceeded.some((r) => r.photo.entryId === batch6[1].entryId), false)
  assert.equal(undoOutcome.ownedSucceeded.length, 3)
  assert.equal(undoOutcome.failed.length, 0)
  assert.equal(
    coord.getSnapshot().receipts.some((r) => r.message.includes('未撤销')),
    false,
  )
})

test('hydrated interrupted journal survives concurrent new task while startup read is pending and coalesces duplicate reconciles', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const storage = memoryStorage()
  const submit = (c, idx) =>
    c.submitCommit({
      photos: [rootPhotos[idx]],
      choice: { folder: dir('甲') },
      sourceScope: root,
      sourcePath: '根目录',
      directories,
      batch: false,
    })

  // Interrupt #1.
  store.sortPhoto = () => new Promise(() => {})
  submit(new TaskCoordinator({ store, storage }), 0)

  // Restart with hung startup read, submit #2 before read settles, then simulate second crash.
  const fresh = new TaskCoordinator({ store, storage })
  const origRead = store.listDirectoryPhotos.bind(store)
  const readGate = deferredPromise()
  store.listDirectoryPhotos = async (opts) => {
    await readGate.promise
    return origRead(opts)
  }
  const r1 = fresh.reconcileInterrupted()
  const r2 = fresh.reconcileInterrupted()
  assert.equal(r1, r2)
  assert.equal(submit(fresh, 1).accepted, true)

  // Second restart sees BOTH #1 and #2 persisted cleanly without overwriting #1.
  store.listDirectoryPhotos = origRead
  const third = new TaskCoordinator({ store, storage })
  const recovered = await third.reconcileInterrupted()
  assert.deepEqual(
    recovered.map((x) => x.batchNo).sort((a, b) => a - b),
    [1, 2],
  )
  // Clean up hung promise from `fresh`.
  readGate.resolve()
  await r1
})

test('retrying failed batch while some or all entries are temporarily locked preserves locked entries and recovers automatically on unlock', async (t) => {
  const { store, directories, dir, rootPhotos, transfers, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const coord = new TaskCoordinator({ store, storage: null })
  const pair = [rootPhotos[0], rootPhotos[2]]

  // Fail both entries initially via simulated sortPhotos bridge.
  let failLeft = 2
  const origSort = store.sortPhoto.bind(store)
  store.sortPhotos = async ({ entryIds, targetDirectoryId, viaDirectoryId }) => {
    const results = []
    for (const entryId of entryIds) {
      if (failLeft > 0) {
        failLeft--
        results.push({ entryId, error: { code: 'STORAGE', message: '写入暂缓' } })
      } else {
        results.push({ entryId, move: await origSort({ entryId, targetDirectoryId, viaDirectoryId }) })
      }
    }
    return { results }
  }
  await coord.submitCommit({
    photos: pair,
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  }).promise
  assert.equal(coord.getSnapshot().failedTasks.length, 1)
  assert.equal(coord.getSnapshot().failedTasks[0].failed.length, 2)

  // Temporarily lock ONLY pair[0] with an in-flight copy-to-root.
  const copyGate = deferredPromise()
  const origCopy = store.duplicatePhotoToRoot.bind(store)
  store.duplicatePhotoToRoot = async (opts) => {
    await copyGate.promise
    return origCopy(opts)
  }
  const copySub = coord.submitCommit({
    photos: [pair[0]],
    choice: { action: 'copy' },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: false,
  })
  const failedItem = coord.getSnapshot().failedTasks[0]
  assert.deepEqual(
    {
      runnable: coord.getFailedTaskConflict(failedItem).runnableCount,
      locked: coord.getFailedTaskConflict(failedItem).lockedCount,
    },
    { runnable: 1, locked: 1 },
  )

  // Partial retry submits pair[1] immediately, reports lockedWarning, and keeps pair[0] in failedTasks!
  const partialRetry = coord.retryFailedTask(failedItem.id, directories)
  assert.equal(partialRetry.accepted, true)
  assert.match(partialRetry.lockedWarning ?? '', /暂被占用已保留待重试/)
  await partialRetry.promise
  assert.equal(coord.getSnapshot().failedTasks.length, 1)
  assert.deepEqual(
    coord.getSnapshot().failedTasks[0].failed.map((f) => f.photo.entryId),
    [pair[0].entryId],
  )

  // Retrying while ALL remaining failed entries are locked keeps failedTasks intact and returns lockedCount=1.
  const blockedRetry = coord.retryFailedTask(coord.getSnapshot().failedTasks[0].id, directories)
  assert.equal(blockedRetry.accepted, false)
  assert.equal(blockedRetry.lockedCount, 1)
  assert.equal(coord.getSnapshot().failedTasks.length, 1)

  // Once copy finishes, lock clears automatically and retrying archives original pair[0] without touching the new copy.
  copyGate.resolve()
  await copySub.promise
  const remaining = coord.getSnapshot().failedTasks[0]
  assert.equal(coord.getFailedTaskConflict(remaining).lockedCount, 0)
  assert.equal(coord.getFailedTaskConflict(remaining).runnableCount, 1)
  const finalRetry = coord.retryFailedTask(remaining.id, directories)
  assert.equal(finalRetry.accepted, true)
  await finalRetry.promise
  assert.equal(coord.getSnapshot().failedTasks.length, 0)
  assert.deepEqual(
    (await store.listDirectoryPhotos({ directoryId: jia.id })).photos.map((p) => p.entryId).sort((a, b) => a - b),
    [pair[0].entryId, pair[1].entryId].sort((a, b) => a - b),
  )
  assert.equal(transfers.size, 2)
})

test('dismissFailedTask(id) removes only the targeted failed batch and preserves unrelated older failed batches', async (t) => {
  const { store, directories, dir, rootPhotos, TaskCoordinator } = await setupFixture(t)
  const jia = dir('甲')
  const bing = dir('丙')
  const coord = new TaskCoordinator({ store, storage: null })

  const origSort = store.sortPhoto.bind(store)
  let failCount = 4
  store.sortPhoto = async (opts) => {
    if (failCount > 0) {
      failCount--
      throw new Error('写入暂缓')
    }
    return origSort(opts)
  }

  // Batch #1 fails on [p0, p2] -> 甲; Batch #2 fails on [p1, p3] -> 丙.
  await coord.submitCommit({
    photos: [rootPhotos[0], rootPhotos[2]],
    choice: { folder: jia },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  }).promise
  await coord.submitCommit({
    photos: [rootPhotos[1], rootPhotos[3]],
    choice: { folder: bing },
    sourceScope: root,
    sourcePath: '根目录',
    directories,
    batch: true,
  }).promise

  const before = coord.getSnapshot().failedTasks
  assert.deepEqual(
    before.map((f) => f.batchNo),
    [2, 1],
  )
  // Dismiss ONLY batch #2 -> batch #1 must stay intact and retry cleanly with exact submittedEntryIds.
  coord.dismissFailedTask(before[0].id)
  const afterDismiss = coord.getSnapshot().failedTasks
  assert.deepEqual(
    afterDismiss.map((f) => f.batchNo),
    [1],
  )
  const retry = coord.retryFailedTask(afterDismiss[0].id, directories)
  assert.equal(retry.accepted, true)
  assert.deepEqual(retry.submittedEntryIds, [rootPhotos[0].entryId, rootPhotos[2].entryId])
  await retry.promise
  assert.deepEqual(
    (await store.listDirectoryPhotos({ directoryId: jia.id })).photos.map((p) => p.entryId).sort((a, b) => a - b),
    [rootPhotos[0].entryId, rootPhotos[2].entryId].sort((a, b) => a - b),
  )
})

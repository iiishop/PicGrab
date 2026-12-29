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

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMockPicGrabStore } from '../src/native/picgrabPlugin.ts'
import { commitBatch, undoBatch } from '../src/batch.ts'

const root = { directoryId: null, deferred: false }
async function fixture() {
  const store = createMockPicGrabStore(Array.from({ length: 6 }, (_, i) => ({
    mediaId: i + 1, uri: 'sample' + i, displayName: i + '.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  const { photos } = await store.initialize({ initialTimeMs: 0 })
  return { store, photos }
}
const ids = photos => photos.map(p => p.entryId)
test('five entries go directly to the child and undo cancels exactly those transfers', async t => {
  const { store, photos } = await fixture()
  const parent = await store.createDirectory({ parentId: null, name: '甲' })
  const folder = await store.createDirectory({ parentId: parent.id, name: '头像' })
  const calls = []
  globalThis.__picgrabMockTransfer = {
    enqueue: (id, _, path) => calls.push([id, path]), cancel: id => calls.push([id, null]),
  }
  t.after(() => { delete globalThis.__picgrabMockTransfer })
  const selected = photos.slice(0, 5)
  const result = await commitBatch(store, [...selected, selected[0]], { folder }, root)
  assert.deepEqual(result.failed, [])
  assert.deepEqual(calls, ids(selected).map(id => [id, '甲/头像']))
  assert.deepEqual(ids((await store.bootstrap()).photos), ids(photos.slice(5)))
  assert.equal((await store.listDirectoryPhotos({ directoryId: parent.id })).photos.length, 0)
  assert.deepEqual((await undoBatch(store, result.succeeded)).failed, [])
  assert.deepEqual(calls.slice(5), ids(selected).map(id => [id, null]))
  assert.deepEqual(ids((await store.bootstrap()).photos), ids(photos))
  assert.ok((await store.listDirectories()).directories.every(d => !d.photoCount && !d.sortCount))
})

test('copy retries only failures, keeps independent entries and reports stale undo', async () => {
  const { store, photos } = await fixture()
  const copy = await store.duplicatePhotoToRoot(photos[0])
  const sibling = (await store.bootstrap()).photos.find(p => p.entryId === copy.entryId)
  const deleted = await store.deletePhotoEntry(photos[1])
  const choice = { action: 'copy' }
  const result = await commitBatch(store, [photos[0], photos[1], sibling, sibling], choice, root)
  assert.deepEqual(ids(result.failed.map(f => f.photo)), [photos[1].entryId])
  assert.equal(result.succeeded.length, 2)
  await store.undoDeletePhoto(deleted)
  const retry = await commitBatch(store, result.failed.map(f => f.photo), choice, root)
  assert.equal((await store.bootstrap()).photos.length, 10)
  const stale = result.succeeded[0]
  await store.undoDuplicatePhoto({ entryId: stale.createdEntryId })
  const undo = await undoBatch(store, [...result.succeeded, ...retry.succeeded])
  assert.deepEqual(undo.failed.map(f => f.receipt), [stale])
  assert.equal(undo.succeeded.length, 2)
  assert.equal((await store.bootstrap()).photos.length, 7)
})

test('delete restores each transfer outcome and leaves unselected entries alone', async t => {
  const { store, photos } = await fixture()
  const selected = photos.slice(0, 2)
  const restored = []
  globalThis.__picgrabMockTransfer = {
    deleteEntry: id => id === selected[0].entryId ? 'saved' : 'cancelled',
    restoreEntry: (id, m, d, f, outcome) => restored.push([id, outcome]),
  }
  t.after(() => { delete globalThis.__picgrabMockTransfer })
  const result = await commitBatch(store, selected, { action: 'delete' }, root)
  assert.deepEqual(ids((await store.bootstrap()).photos), ids(photos.slice(2)))
  await undoBatch(store, result.succeeded)
  assert.deepEqual(restored, [[selected[0].entryId, 'saved'], [selected[1].entryId, 'cancelled']])
  assert.deepEqual(ids((await store.bootstrap()).photos), ids(photos))
})

test('down defers, restores or returns according to scope, each reversible', async () => {
  const { store, photos } = await fixture()
  const deferred = await commitBatch(store, photos, {}, root)
  assert.equal((await store.bootstrap()).deferredCount, 6)
  const list = await store.listDirectoryPhotos({ directoryId: null, includeDeferred: true })
  const restored = await commitBatch(store, list.photos, {}, { ...root, deferred: true })
  assert.equal((await store.bootstrap()).deferredCount, 0)
  await undoBatch(store, restored.succeeded)
  assert.equal((await store.bootstrap()).deferredCount, 6)
  await undoBatch(store, deferred.succeeded)
  assert.equal((await store.bootstrap()).deferredCount, 0)
  const folder = await store.createDirectory({ name: '甲', parentId: null })
  await commitBatch(store, photos, { folder }, root)
  const scope = { directoryId: folder.id, deferred: false }
  const back = await commitBatch(store, (await store.listDirectoryPhotos(scope)).photos, {}, scope)
  assert.equal((await store.bootstrap()).photos.length, 6)
  await undoBatch(store, back.succeeded)
  assert.equal((await store.listDirectoryPhotos(scope)).photos.length, 6)
})

test('native sort uses one ordered call, keeps partial receipts and never replays unknown writes', async () => {
  const { store, photos } = await fixture()
  const folder = { id: 9, parentId: 7 }
  const selected = photos.slice(0, 3)
  const calls = []
  store.sortPhotos = async options => {
    calls.push(options)
    return { results: options.entryIds.map((entryId, i) => i === 1
      ? { entryId, error: { code: 'PERMISSION', message: 'denied' } }
      : { entryId, move: { entryId, toDirectoryId: 9 } }) }
  }
  const result = await commitBatch(store, [...selected, selected[0]], { folder }, root)
  assert.deepEqual(calls, [{ entryIds: ids(selected), targetDirectoryId: 9, viaDirectoryId: 7 }])
  assert.deepEqual(result.succeeded.map(r => [r.move.entryId, r.viaDirectoryId]), [[selected[0].entryId, 7], [selected[2].entryId, 7]])
  assert.equal(result.failed[0].photo, selected[1])
  assert.equal(result.failed[0].error.code, 'PERMISSION')
  store.sortPhotos = async () => { throw new Error('bridge') }
  const unknown = await commitBatch(store, selected, { folder }, root)
  assert.deepEqual(unknown.failed.map(r => r.error.message), ['bridge', 'bridge', 'bridge'])
})

test('native sort bounds each group and rejects mismatched receipts before accepting any in it', async () => {
  const { store, photos } = await fixture()
  const selected = Array.from({ length: 17 }, (_, i) => ({ ...photos[0], entryId: i + 1 }))
  const sizes = []
  store.sortPhotos = async ({ entryIds }) => {
    sizes.push(entryIds.length)
    return { results: entryIds.map(entryId => ({ entryId, move: { entryId, toDirectoryId: 9 } })).reverse() }
  }
  const result = await commitBatch(store, selected, { folder: { id: 9, parentId: null } }, root)
  assert.deepEqual(sizes, [16, 1])
  assert.deepEqual(result.failed.map(f => f.photo.entryId), ids(selected.slice(0, 16)))
  assert.deepEqual(result.succeeded.map(r => r.move.entryId), [17])
})

test('a malformed row cannot leave the same entry both committed and failed', async () => {
  const { store, photos } = await fixture()
  store.sortPhotos = async () => ({ results: [
    { entryId: photos[0].entryId, move: { entryId: photos[0].entryId, toDirectoryId: 9 } },
    { entryId: photos[1].entryId, error: null },
  ] })
  const result = await commitBatch(store, photos.slice(0, 2), { folder: { id: 9, parentId: null } }, root)
  assert.equal(result.succeeded.length, 0)
  assert.equal(result.failed.length, 2)
})

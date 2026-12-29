import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMockPicGrabStore } from '../src/native/picgrabPlugin.ts'

test('desktop store preserves deferrals, archive and time semantics', async () => {
  const store = createMockPicGrabStore([{
    mediaId: 1, uri: 'sample', displayName: 'sample_1.png', width: 1, height: 1, addedAtMs: 90000,
  }])
  assert.equal((await store.bootstrap()).initialTimeMs, null)
  assert.equal((await store.initialize({ initialTimeMs: 121000 })).photos.length, 0)
  assert.deepEqual(await store.updateInitialTime({ newInitialTimeMs: 61000 }), { scanned: true, addedCount: 1 })
  assert.deepEqual(await store.updateInitialTime({ newInitialTimeMs: 120000 }), { scanned: false, addedCount: 0 })
  const { id } = await store.createDirectory({ parentId: null, name: ' A ' })
  await assert.rejects(store.createDirectory({ parentId: null, name: 'a' }))
  const mediaId = 1
  await store.deferPhoto({ mediaId })
  assert.equal((await store.bootstrap()).photos.length, 0)
  assert.equal((await store.bootstrap()).deferredCount, 1)
  const moved = await store.sortPhoto({ mediaId, targetDirectoryId: id })
  assert.equal(moved.wasDeferred, true)
  assert.equal((await store.listDirectories()).directories[0].sortCount, 1)
  await assert.rejects(store.undoMove({ mediaId, expectedDirectoryId: null, restoreDirectoryId: null }))
  await store.undoMove({ mediaId, expectedDirectoryId: id, restoreDirectoryId: null, restoreDeferred: true, decrementDirectoryId: id })
  assert.equal((await store.listDirectories()).directories[0].sortCount, 0)
  assert.equal((await store.bootstrap()).deferredCount, 1)
  await store.restoreDeferredPhoto({ mediaId })
  assert.equal((await store.bootstrap()).photos.length, 1)
})

test('desktop notifications deduplicate media and stop after removal', async () => {
  const store = createMockPicGrabStore()
  const events = []
  const handle = await store.addListener('shaftSaved', photo => events.push(photo.mediaId))
  const { lastScanEndMs } = await store.initialize({ initialTimeMs: Date.now() - 60000 })
  const sample = { mediaId: 1, addedAtMs: lastScanEndMs, uri: 'sample', displayName: 'a_1.jpg', width: 2, height: 1 }
  store.simulateSave(sample)
  store.simulateSave(sample)
  await handle.remove()
  store.simulateSave({ ...sample, mediaId: 2 })
  assert.deepEqual(events, [1])
  assert.deepEqual((await store.bootstrap()).photos.map(row => row.mediaId), [2, 1])
})

test('directory imports merge ancestors, keep local paths and isolate same-named children', async () => {
  const store = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await store.initialize({ initialTimeMs: 60000 })
  const local = await store.createDirectory({ parentId: null, name: '立绘' })
  const paths = ['收藏/角色/甲/立绘', '收藏/角色/乙/立绘']
  assert.equal((await store.importDirectories({ paths })).addedCount, 6)
  const { directories } = await store.listDirectories()
  assert.equal((await store.importDirectories({ paths: paths.toReversed() })).addedCount, 0)
  for (const path of ['../x', 'a//b', '/root', 'X:/bad', 'a/ b', 'a\\b'])
    await assert.rejects(store.importDirectories({ paths: ['新建', path] }))
  assert.deepEqual((await store.listDirectories()).directories, directories)
  assert.ok(directories.some(t => t.id === local.id))
  const [a, b] = paths.map(path => directories.find(t => t.relativePath === path))
  assert.notEqual(a.subfolderId, b.subfolderId)
  const children = directories.filter(t => t.parentId === a.parentId)
  assert.deepEqual(children.map(s => s.id), [a.id])
  await store.createDirectory({ parentId: a.id, name: 'Extra' })
  assert.equal((await store.importDirectories({ paths: [paths[0] + '/extra'] })).addedCount, 0)
  for (const mediaId of [1, 2]) {
    for (const relativePath of ['收藏','收藏/角色','收藏/角色/甲',paths[0]]) {
      await store.sortPhoto({ mediaId, targetDirectoryId: directories.find(t => t.relativePath === relativePath).id })
    }
  }
  await store.returnPhotoToParent({ mediaId: 2 })
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: a.parentId })).photos.map(p => p.mediaId), [2])
  assert.equal((await store.listDirectoryPhotos({ directoryId: b.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: a.id })).photos[0].mediaId, 1)
  await store.undoMove({ mediaId: 2, expectedDirectoryId: a.parentId, restoreDirectoryId: a.id })
  assert.equal((await store.listDirectoryPhotos({ directoryId: a.id })).photos.length, 2)
})

test('source visibility affects only inbox items and preserves hidden and archived state', async () => {
  const store = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await store.initialize({ initialTimeMs: 60000 })
  const { id: targetDirectoryId } = await store.createDirectory({ parentId: null, name: 'A' })
  await store.deferPhoto({ mediaId: 1 })
  let changes = 0
  const listener = await store.addListener('inboxChanged', () => changes++)
  store.simulateVisibility(1, false)
  assert.deepEqual((await store.bootstrap()).photos.map(p => p.mediaId), [2])
  await assert.rejects(store.sortPhoto({ mediaId: 1, targetDirectoryId }))
  assert.equal((await store.listDirectoryPhotos({ directoryId: targetDirectoryId })).photos.length, 0)
  store.simulateVisibility(1, true)
  store.simulateVisibility(1, true)
  assert.equal(changes, 2)
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: null })).photos.map(p => p.mediaId), [2])
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: null, includeDeferred: true })).photos.map(p => p.mediaId), [2, 1])
  await listener.remove()
  await store.sortPhoto({ mediaId: 2, targetDirectoryId })
  store.simulateVisibility(2, false)
  assert.equal(changes, 2)
  assert.equal((await store.listDirectoryPhotos({ directoryId: targetDirectoryId })).photos[0].storedUri, 'sample2')
  await store.returnPhotoToParent({ mediaId: 2 })
  assert.equal((await store.bootstrap()).photos[0].storedUri, 'sample2')
  await store.sortPhoto({ mediaId: 2, targetDirectoryId })
})

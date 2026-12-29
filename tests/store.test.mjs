import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMockPicGrabStore } from '../src/native/picgrabPlugin.ts'

test('desktop store preserves exclusions, archive and time semantics', async () => {
  const store = createMockPicGrabStore([{
    mediaId: 1, uri: 'sample', displayName: 'sample_1.png', width: 1, height: 1, addedAtMs: 90000,
  }])
  assert.equal((await store.bootstrap()).initialTimeMs, null)
  assert.equal((await store.initialize({ initialTimeMs: 121000 })).photos.length, 0)
  assert.deepEqual(await store.updateInitialTime({ newInitialTimeMs: 61000 }), { scanned: true, addedCount: 1 })
  assert.deepEqual(await store.updateInitialTime({ newInitialTimeMs: 120000 }), { scanned: false, addedCount: 0 })
  const { id: themeId } = await store.createTheme({ name: ' A ' })
  await assert.rejects(store.createTheme({ name: 'a' }))
  const other = await store.createTheme({ name: 'B' })
  const { id: subfolderId } = await store.createSubfolder({ themeId, name: 'X' })
  await store.excludePhoto({ mediaId: 1, themeId })
  assert.equal((await store.listInboxPhotos({ themeId })).photos.length, 0)
  assert.equal((await store.listInboxPhotos({ themeId: other.id })).photos.length, 1)
  await store.archivePhoto({ mediaId: 1, subfolderId })
  assert.equal((await store.listInboxPhotos()).photos.length, 0)
  await store.undoArchivePhoto({ mediaId: 1 })
  await store.undoExcludePhoto({ mediaId: 1, themeId })
  assert.equal((await store.listInboxPhotos({ themeId })).photos.length, 1)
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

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

test('directory imports merge ancestors, keep local paths and isolate same-named children', async () => {
  const store = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await store.initialize({ initialTimeMs: 60000 })
  const local = await store.createTheme({ name: '立绘' })
  const paths = ['收藏/角色/甲/立绘', '收藏/角色/乙/立绘']
  assert.equal((await store.importDirectories({ paths })).addedCount, 6)
  const { themes } = await store.listThemes()
  assert.equal((await store.importDirectories({ paths: paths.toReversed() })).addedCount, 0)
  for (const path of ['../x', 'a//b', '/root', 'X:/bad', 'a/ b', 'a\\b'])
    await assert.rejects(store.importDirectories({ paths: ['新建', path] }))
  assert.deepEqual((await store.listThemes()).themes, themes)
  assert.ok(themes.some(t => t.id === local.id))
  const [a, b] = paths.map(path => themes.find(t => t.relativePath === path))
  assert.notEqual(a.subfolderId, b.subfolderId)
  await store.setActiveTheme({ themeId: a.parentId })
  const { subfolders } = await store.listSubfolders({ themeId: a.parentId })
  assert.deepEqual(subfolders.map(s => s.id), [a.subfolderId])
  await store.createSubfolder({ themeId: a.id, name: 'Extra' })
  assert.equal((await store.importDirectories({ paths: [paths[0] + '/extra'] })).addedCount, 0)
  for (const mediaId of [1, 2]) await store.archivePhoto({ mediaId, subfolderId: a.subfolderId })
  await store.undoArchivePhoto({ mediaId: 2 })
  assert.deepEqual((await store.bootstrap()).photos.map(p => p.mediaId), [2])
  assert.equal((await store.listSubfolderPhotos({ subfolderId: b.subfolderId })).photos.length, 0)
  assert.equal((await store.listSubfolderPhotos({ subfolderId: a.subfolderId })).photos[0].mediaId, 1)
})

test('source visibility affects only inbox items and preserves hidden and archived state', async () => {
  const store = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await store.initialize({ initialTimeMs: 60000 })
  const { id: themeId } = await store.createTheme({ name: 'A' })
  const { id: subfolderId } = await store.createSubfolder({ themeId, name: 'X' })
  await store.excludePhoto({ mediaId: 1, themeId })
  let changes = 0
  const listener = await store.addListener('inboxChanged', () => changes++)
  store.simulateVisibility(1, false)
  assert.deepEqual((await store.bootstrap()).photos.map(p => p.mediaId), [2])
  await assert.rejects(store.archivePhoto({ mediaId: 1, subfolderId }))
  assert.equal((await store.listSubfolderPhotos({ subfolderId })).photos.length, 0)
  store.simulateVisibility(1, true)
  store.simulateVisibility(1, true)
  assert.equal(changes, 2)
  assert.deepEqual((await store.listInboxPhotos({ themeId })).photos.map(p => p.mediaId), [2])
  assert.deepEqual((await store.bootstrap()).photos.map(p => p.mediaId), [2, 1])
  await listener.remove()
  await store.archivePhoto({ mediaId: 2, subfolderId })
  store.simulateVisibility(2, false)
  assert.equal(changes, 2)
  assert.equal((await store.listSubfolderPhotos({ subfolderId })).photos[0].storedUri, 'sample2')
})

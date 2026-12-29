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
  const entryId = 1
  await store.deferPhoto({ entryId })
  assert.equal((await store.bootstrap()).photos.length, 0)
  assert.equal((await store.bootstrap()).deferredCount, 1)
  const moved = await store.sortPhoto({ entryId, targetDirectoryId: id })
  assert.equal(moved.wasDeferred, true)
  assert.equal((await store.listDirectories()).directories[0].sortCount, 1)
  await assert.rejects(store.undoMove({ entryId, expectedDirectoryId: null, restoreDirectoryId: null }))
  await store.undoMove({ entryId, expectedDirectoryId: id, restoreDirectoryId: null, restoreDeferred: true, decrementDirectoryId: id })
  assert.equal((await store.listDirectories()).directories[0].sortCount, 0)
  assert.equal((await store.bootstrap()).deferredCount, 1)
  await store.restoreDeferredPhoto({ entryId })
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
  for (const entryId of [1, 2]) {
    for (const relativePath of ['收藏','收藏/角色','收藏/角色/甲',paths[0]]) {
      await store.sortPhoto({ entryId, targetDirectoryId: directories.find(t => t.relativePath === relativePath).id })
    }
  }
  await store.returnPhotoToParent({ entryId: 2 })
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: a.parentId })).photos.map(p => p.entryId), [2])
  assert.equal((await store.listDirectoryPhotos({ directoryId: b.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: a.id })).photos[0].entryId, 1)
  await store.undoMove({ entryId: 2, expectedDirectoryId: a.parentId, restoreDirectoryId: a.id })
  assert.equal((await store.listDirectoryPhotos({ directoryId: a.id })).photos.length, 2)
})

test('source visibility affects only inbox items and preserves hidden and archived state', async () => {
  const store = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await store.initialize({ initialTimeMs: 60000 })
  const { id: targetDirectoryId } = await store.createDirectory({ parentId: null, name: 'A' })
  await store.deferPhoto({ entryId: 1 })
  let changes = 0
  const listener = await store.addListener('inboxChanged', () => changes++)
  store.simulateVisibility(1, false)
  assert.deepEqual((await store.bootstrap()).photos.map(p => p.entryId), [2])
  await assert.rejects(store.sortPhoto({ entryId: 1, targetDirectoryId }))
  assert.equal((await store.listDirectoryPhotos({ directoryId: targetDirectoryId })).photos.length, 0)
  store.simulateVisibility(1, true)
  store.simulateVisibility(1, true)
  assert.equal(changes, 2)
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: null })).photos.map(p => p.entryId), [2])
  assert.deepEqual((await store.listDirectoryPhotos({ directoryId: null, includeDeferred: true })).photos.map(p => p.entryId), [2, 1])
  await listener.remove()
  await store.sortPhoto({ entryId: 2, targetDirectoryId })
  store.simulateVisibility(2, false)
  assert.equal(changes, 2)
  assert.equal((await store.listDirectoryPhotos({ directoryId: targetDirectoryId })).photos[0].storedUri, 'sample2')
  await store.returnPhotoToParent({ entryId: 2 })
  assert.equal((await store.bootstrap()).photos[0].storedUri, 'sample2')
  await store.sortPhoto({ entryId: 2, targetDirectoryId })
})

test('copy to root, independent sorting, soft-delete, undo, and non-resurrection on rescan', async () => {
  const source = { mediaId: 10, uri: 'sample10', displayName: '1.png', width: 200, height: 200, addedAtMs: 90000 }
  const store = createMockPicGrabStore([source])
  await store.initialize({ initialTimeMs: 60000 })
  const dirA = await store.createDirectory({ parentId: null, name: 'A' })
  const dirB = await store.createDirectory({ parentId: null, name: 'B' })
  const dirC = await store.createDirectory({ parentId: null, name: 'C' })

  const [entryA] = (await store.listDirectoryPhotos({ directoryId: null })).photos
  await store.sortPhoto({ entryId: entryA.entryId, targetDirectoryId: dirA.id })

  const dup1 = await store.duplicatePhotoToRoot({ entryId: entryA.entryId })
  const dup2 = await store.duplicatePhotoToRoot({ entryId: entryA.entryId })
  const dup3 = await store.duplicatePhotoToRoot({ entryId: entryA.entryId })
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirA.id })).photos.length, 1)
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 3)

  // Undo copy removes only that single copy.
  await store.undoDuplicatePhoto({ entryId: dup3.entryId })
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 2)

  await store.sortPhoto({ entryId: dup1.entryId, targetDirectoryId: dirB.id })
  await store.sortPhoto({ entryId: dup2.entryId, targetDirectoryId: dirC.id })
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirA.id })).photos.length, 1)
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirB.id })).photos.length, 1)
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirC.id })).photos.length, 1)

  // Delete B -> A and C remain intact; undo restores B.
  const delB = await store.deletePhotoEntry({ entryId: dup1.entryId })
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirB.id })).photos.length, 0)
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirA.id })).photos.length, 1)
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirC.id })).photos.length, 1)
  await store.undoDeletePhoto({ entryId: dup1.entryId, transferOutcome: delB.transferOutcome })
  assert.equal((await store.listDirectoryPhotos({ directoryId: dirB.id })).photos.length, 1)

  // Delete all remaining copies -> rescan, earlier initial time, and repeated callback cannot resurrect.
  await store.deletePhotoEntry({ entryId: entryA.entryId })
  await store.deletePhotoEntry({ entryId: dup1.entryId })
  await store.deletePhotoEntry({ entryId: dup2.entryId })
  assert.equal((await store.bootstrap()).photos.length, 0)
  assert.deepEqual(await store.updateInitialTime({ newInitialTimeMs: 0 }), { scanned: true, addedCount: 0 })
  store.simulateSave({ ...source, addedAtMs: Date.now() })
  assert.equal((await store.listDirectoryPhotos({ directoryId: null })).photos.length, 0)
})

test('folder drag rechecks nested conflicts, keeps both archives and protects replacements', async () => {
  const s = createMockPicGrabStore([1, 2].map(mediaId => ({
    mediaId, uri: 'sample' + mediaId, displayName: 'same.png', width: 1, height: 1, addedAtMs: 90000,
  })))
  await s.initialize({ initialTimeMs: 60000 })
  await s.importDirectories({ paths: ['A/X/empty', 'B/a/x', 'B/a/old'] })
  const at = async path => (await s.listDirectories()).directories.find(d => d.relativePath === path)
  for (const [mediaId, names] of [[1, ['A','A/X']], [2, ['B','B/a','B/a/x']]]) {
    for (const path of names) await s.sortPhoto({mediaId, targetDirectoryId:(await at(path)).id})
  }
  s.simulateVisibility(1, false)
  const sourceId = (await at('A')).id
  const args = {sourceId, parentId:(await at('B')).id}
  await assert.rejects(s.moveDirectory({sourceId, parentId:(await at('A/X')).id}))
  const preview = await s.moveDirectory(args)
  assert.equal(preview.conflict.photos, 1)
  assert.ok(await at('A/X'))
  await s.importDirectories({paths:['B/a/new']})
  const again = await s.moveDirectory({...args,token:preview.conflict.token,action:'replace'})
  assert.ok(again.conflict)
  assert.ok(await at('A'))
  await s.moveDirectory({...args,token:again.conflict.token,action:'merge'})
  assert.ok(await at('B/a/x/empty'))
  assert.equal((await at('B/a/x')).photoCount, 2)
  assert.equal((await s.listDirectoryPhotos({directoryId:(await at('B/a/x')).id})).photos.length,2)
  await s.importDirectories({ paths: ['A/other'] })
  const up = {sourceId:(await at('B/a')).id, parentId:null}
  const {conflict} = await s.moveDirectory(up)
  const receipt = await s.moveDirectory({...up, token:conflict.token, action:'replace'})
  assert.ok(await at(receipt.backup + '/other'))
  assert.equal((await at('a/x')).photoCount, 2)
  assert.equal(await at('B/a'), undefined)
})

test('one gesture validates both edges and only queues the final folder', async () => {
  const s = createMockPicGrabStore([{
    mediaId: 1, uri: 'sample', displayName: 'test.png', width: 1, height: 1, addedAtMs: 90000,
  }])
  await s.initialize({ initialTimeMs: 60000 })
  await s.importDirectories({ paths: ['甲/头像/深层', '乙/头像'] })
  const { directories } = await s.listDirectories()
  const id = path => directories.find(d => d.relativePath === path).id
  const sort = (path, via) => s.sortPhoto({ entryId: 1, targetDirectoryId: id(path), viaDirectoryId: via && id(via) })
  const calls = []
  globalThis.__picgrabMockTransfer = { enqueue: (_, __, path) => calls.push(path), cancel: () => calls.push(null) }
  try {
    await assert.rejects(sort('甲/头像'))
    await assert.rejects(sort('甲/头像', '乙'))
    await assert.rejects(sort('甲/头像/深层', '甲/头像'))
    await s.deferPhoto({ entryId: 1 })
    const move = await sort('甲/头像', '甲')
    assert.equal(move.fromDirectoryId, null)
    assert.equal(move.wasDeferred, true)
    const undo = { entryId: 1, expectedDirectoryId: id('甲/头像'), restoreDirectoryId: null,
      restoreDeferred: true, decrementDirectoryId: id('甲/头像'), viaDirectoryId: id('甲') }
    await assert.rejects(s.undoMove({ ...undo, viaDirectoryId: id('乙') }))
    await s.undoMove(undo)
    assert.equal((await s.bootstrap()).deferredCount, 1)
    await sort('乙/头像', '乙')
    assert.deepEqual(calls, ['甲/头像', null, '乙/头像'])
    for (const d of (await s.listDirectories()).directories) {
      assert.equal(d.sortCount, Number(d.relativePath === '乙/头像'))
      assert.equal(d.photoCount, d.sortCount)
    }
  } finally {
    delete globalThis.__picgrabMockTransfer
  }
})

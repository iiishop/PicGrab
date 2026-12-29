import type { PicGrabStore, PicGrabPhoto, Move, DeleteReceipt } from './native/picgrabPlugin'
import type { SortChoice } from './Sorter'

type Scope = { directoryId: number | null; deferred: boolean }
export type BatchReceipt = { photo: PicGrabPhoto; key: string } & (
  | { kind: 'copy'; createdEntryId: number }
  | { kind: 'delete'; deleteReceipt: DeleteReceipt }
  | { kind: 'move'; move: Move; viaDirectoryId?: number }
  | { kind: 'restore' | 'defer' }
)

async function commitOne(store: PicGrabStore, photo: PicGrabPhoto, { folder, action }: SortChoice,
  { directoryId, deferred }: Scope): Promise<BatchReceipt> {
  const { entryId } = photo
  const key = 'entry:' + entryId
  if (action === 'copy') {
    const copy = await store.duplicatePhotoToRoot({ entryId })
    return { photo, kind: 'copy', key: 'copy:' + copy.entryId, createdEntryId: copy.entryId }
  }
  if (action === 'delete') {
    const deleteReceipt = await store.deletePhotoEntry({ entryId })
    return { photo, key, kind: 'delete', deleteReceipt }
  }
  if (folder) {
    const viaDirectoryId = folder.parentId === directoryId ? undefined : folder.parentId ?? undefined
    const move = await store.sortPhoto({ entryId, targetDirectoryId: folder.id, viaDirectoryId })
    return { photo, key, kind: 'move', move, viaDirectoryId }
  }
  if (directoryId !== null) {
    const move = await store.returnPhotoToParent({ entryId })
    return { photo, key, kind: 'move', move }
  }
  if (deferred) await store.restoreDeferredPhoto({ entryId })
  else await store.deferPhoto({ entryId })
  return { photo, key, kind: deferred ? 'restore' : 'defer' }
}

export async function commitBatch(store: PicGrabStore, photos: readonly PicGrabPhoto[], choice: SortChoice, scope: Scope) {
  const succeeded: BatchReceipt[] = []
  const failed: { photo: PicGrabPhoto; error: unknown }[] = []
  // Snapshot by entry, not media. Keep native writes serial even for a large selection.
  const entries = new Map(photos.map(photo => [photo.entryId, photo]))
  const { folder, action } = choice
  if (entries.size > 1 && folder && action !== 'copy' && action !== 'delete' && store.sortPhotos) {
    const viaDirectoryId = folder.parentId === scope.directoryId ? undefined : folder.parentId ?? undefined
    const selected = [...entries.values()]
    // Bound plugin-thread occupancy. Never replay an uncertain bridge write as individual sorts.
    for (let start = 0; start < selected.length; start += 16) {
      const group = selected.slice(start, start + 16)
      try {
        const { results } = await store.sortPhotos({
          entryIds: group.map(p => p.entryId), targetDirectoryId: folder.id, viaDirectoryId,
        })
        if (results.length !== group.length || group.some(({ entryId }, i) => {
          const row = results[i]
          if (row?.entryId !== entryId) return true
          if ('error' in row) return 'move' in row || !row.error?.code || typeof row.error.message !== 'string'
          return row.move?.entryId !== entryId || row.move.toDirectoryId !== folder.id
        })) throw new Error('归档回执不匹配，请刷新核对')
        results.forEach((row, i) => {
          const photo = group[i]
          if ('error' in row) failed.push({ photo, error: Object.assign(new Error(row.error.message), { code: row.error.code }) })
          else succeeded.push({ photo, key: 'entry:' + photo.entryId, kind: 'move', move: row.move, viaDirectoryId })
        })
      } catch (error) {
        for (const photo of group) failed.push({ photo, error })
      }
    }
    return { succeeded, failed }
  }
  for (const photo of entries.values()) {
    try {
      succeeded.push(await commitOne(store, photo, choice, scope))
    } catch (error) {
      failed.push({ photo, error })
    }
  }
  return { succeeded, failed }
}

function undoOne(store: PicGrabStore, item: BatchReceipt) {
  const { entryId } = item.photo
  switch (item.kind) {
    case 'copy':
      return store.undoDuplicatePhoto({ entryId: item.createdEntryId })
    case 'delete':
      return store.undoDeletePhoto({ entryId, transferOutcome: item.deleteReceipt.transferOutcome })
    case 'move': {
      const { move, viaDirectoryId } = item
      return store.undoMove({
        entryId, viaDirectoryId,
        expectedDirectoryId: move.toDirectoryId,
        restoreDirectoryId: move.fromDirectoryId,
        restoreDeferred: move.wasDeferred,
        decrementDirectoryId: move.countedSort ? move.toDirectoryId ?? undefined : undefined,
      })
    }
    case 'restore':
      return store.deferPhoto({ entryId })
    case 'defer':
      return store.restoreDeferredPhoto({ entryId })
  }
}

export async function undoBatch(store: PicGrabStore, receipts: readonly BatchReceipt[]) {
  const succeeded: BatchReceipt[] = []
  const failed: { photo: PicGrabPhoto; receipt: BatchReceipt; error: unknown }[] = []
  for (const receipt of receipts) {
    try {
      await undoOne(store, receipt)
      succeeded.push(receipt)
    } catch (error) {
      failed.push({ photo: receipt.photo, receipt, error })
    }
  }
  return { succeeded, failed }
}

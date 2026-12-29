import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useEffect, useState } from 'react'

import { Crane } from './Crane'
import { Gallery } from './Gallery'
import { appendPhoto, type Photo } from './layout'

export const watcher = registerPlugin<{
  start(): Promise<void>
  stop(): Promise<void>
  addListener(event: 'shaftSaved', handler: (image: Photo) => void): Promise<PluginListenerHandle>
  addListener(event: 'watchFailed', handler: () => void): Promise<PluginListenerHandle>
}>('ShaftWatcher')

export function ShaftMonitor({ android }: { android: boolean }) {
  const [active, setActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [photos, setPhotos] = useState<Photo[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    if (!android) return
    const saved = watcher.addListener('shaftSaved', photo => setPhotos(list => appendPhoto(list, photo)))
    const failed = watcher.addListener('watchFailed', () => {
      setPhotos([])
      setActive(false)
      setError('图库访问中断，请检查照片权限后重新开始')
    })
    return () => {
      void saved.then(handle => handle.remove())
      void failed.then(handle => handle.remove())
    }
  }, [android])

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      if (active) {
        await watcher.stop()
      } else {
        setPhotos([])
        await watcher.start()
      }
      setActive(!active)
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header>
        <Crane />
        <h1>PicGrab</h1>
        {android ? (
          <button disabled={busy} onClick={toggle} className={active ? 'stop' : ''}>
            {busy ? '处理中…' : active ? '停止监听' : '开始监听'}
          </button>
        ) : <span>开发预览</span>}
      </header>
      <div className="summary" role="status">
        <h2>Shaft 新图 <small>{photos.length} 张</small></h2>
        {android && <span className={active ? 'live' : ''}>{active ? '监听中' : '未监听'}</span>}
      </div>
      {error && <p role="alert">{error}</p>}
      {photos.length ? <Gallery photos={photos} /> : (
        <section className="empty">
          <Crane grounded />
          <h2>{active ? '等待第一张图片' : '还没有新图'}</h2>
          <p>{active ? '在 Shaft 保存图片后，回到这里查看。'
            : android ? '开始监听并允许访问所有照片，\n这里只显示 Shaft 默认目录中的新图。'
            : '请在 Android 设备上开始监听。'}</p>
        </section>
      )}
    </>
  )
}

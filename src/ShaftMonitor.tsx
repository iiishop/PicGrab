import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useEffect, useState } from 'react'

export const watcher = registerPlugin<{
  start(): Promise<void>
  stop(): Promise<void>
  addListener(event: 'shaftSaved', handler: (image: { uri: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'watchFailed', handler: () => void): Promise<PluginListenerHandle>
}>('ShaftWatcher')

export function ShaftMonitor() {
  const [active, setActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    const saved = watcher.addListener('shaftSaved', () => setCount(n => n + 1))
    const failed = watcher.addListener('watchFailed', () => {
      setActive(false)
      setError('图库访问中断，请检查照片权限后重新开始')
    })
    return () => {
      void saved.then(handle => handle.remove())
      void failed.then(handle => handle.remove())
    }
  }, [])

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      if (active) {
        await watcher.stop()
      } else {
        setCount(0)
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
    <section>
      <p role="status">{error || (active
        ? `监听中 · 已收到 ${count} 张 Shaft 图片`
        : '仅监听 Shaft 默认目录下的新图，需允许访问所有照片')}</p>
      <button disabled={busy} onClick={toggle}>
        {busy ? '处理中…' : active ? '停止监听' : '开始监听'}
      </button>
    </section>
  )
}

import { DirectoryLabel } from './DirectoryLabel'
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { Directory } from './native/picgrabPlugin'
import { FolderIcon } from './Sorter'
import { rank } from './targets'

type Level = { id: number | null; query: string; top: number }
const root: Level = { id: null, query: '', top: 0 }

export function FolderBrowser({
  directories,
  active,
  busy,
  processing,
  pendingTotal,
  pendingByDirectory,
  open,
  ref,
}: {
  directories: Directory[]
  active: boolean
  busy: boolean
  processing?: boolean
  pendingTotal?: number
  pendingByDirectory?: ReadonlyMap<number, number>
  open: (id: number) => void
  ref: Ref<{ back: () => boolean }>
}) {
  const list = useRef<HTMLDivElement>(null)
  const [history, setHistory] = useState<Level[]>([])
  const [level, setLevel] = useState(root)
  const parent = directories.find(d => d.id === level.id)
  const query = level.query.trim().toLowerCase()
  const children = new Map<number, number>()
  for (const d of directories) {
    if (d.parentId !== null) children.set(d.parentId, (children.get(d.parentId) ?? 0) + 1)
  }
  const results = rank(directories.filter(d =>
    query ? d.name.toLowerCase().includes(query) : d.parentId === level.id,
  ))

  useLayoutEffect(() => {
    if (level.id !== null && !parent) {
      setHistory([])
      setLevel(root)
    }
  }, [level.id, parent])
  useLayoutEffect(() => {
    list.current?.scrollTo(0, level.top)
  }, [level])

  function back() {
    const previous = history.at(-1)
    if (!previous) return false
    setHistory(history.slice(0, -1))
    setLevel(previous)
    return true
  }
  useImperativeHandle(ref, () => ({ back }))

  function browse(id: number | null, query = '') {
    setHistory([...history, { ...level, top: list.current!.scrollTop }])
    setLevel({ id, query, top: 0 })
  }

  return (
    <div className="panel directory-browser" hidden={!active}>
      <header>
        {history.length > 0 && <button onClick={back}>‹ 返回</button>}
        <h1>
          <DirectoryLabel path={query ? '搜索结果' : parent?.relativePath ?? '文件夹'} />
        </h1>
        {processing && (
          <small role="status" className="processing-status">
            正在处理{pendingTotal ? ` · 剩 ${pendingTotal} 张` : '…'}
          </small>
        )}
        <small aria-live="polite">{results.length} 个文件夹</small>
      </header>
      <div className="directory-search">
        <input type="search" aria-label="搜索全部文件夹" placeholder="搜索全部文件夹"
          value={level.query}
          onChange={e => {
            const value = e.target.value
            if (!value) back()
            else if (!level.query) browse(level.id, value)
            else setLevel({ ...level, query: value })
          }} />
        {level.query && <button onClick={back}>取消</button>}
      </div>
      <div className="directory-list" ref={list}>
        {results.map(d => {
          const pending = pendingByDirectory?.get(d.id) ?? 0
          return (
          <div key={d.id} className="directory-item">
            <button onClick={() => open(d.id)} disabled={busy}>
              <FolderIcon />
              <span>{d.name}
                {query && <small>{d.parentId === null ? '根目录' : d.relativePath.slice(0, -d.name.length - 1)}</small>}
              </span>
              <small>
                {d.photoCount} 张
                {pending > 0 && <em className="folder-pending"> · +{pending} 处理中</em>}
              </small>
            </button>
            {children.has(d.id) && (
              <button onClick={() => browse(d.id)} aria-label={'浏览 ' + d.relativePath + ' 的子目录'}>
                {children.get(d.id)} 个子目录 ›
              </button>
            )}
          </div>
          )
        })}
        {!results.length && <p className="tip">{query ? '没有匹配的文件夹' : '暂无文件夹，可在分拣页新建'}</p>}
      </div>
    </div>
  )
}

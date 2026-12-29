import { Capacitor } from '@capacitor/core'
import { useState, useLayoutEffect } from 'react'
import { formatScanDiagnostic, summarizeScanDiagnostic, type ScanDiagnostic } from './diagnostic'
import { directory, picGrabStore as store, type Theme } from './native/picgrabPlugin'
import { reason, type useLibrary } from './useLibrary'
export type Library = ReturnType<typeof useLibrary>
export const root = 'Pictures/PicGrab/'
export function stamp(ms: number) {
  const date = new Date(ms)
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ')
}

export function TimeForm({
  lib,
  close,
  found,
}: {
  lib: Library
  close?: () => void
  found?: (count: number) => void
}) {
  const old = lib.state!.initialTimeMs
  const [initial] = useState(() => stamp(old ?? Date.now()))
  const [date, setDate] = useState(initial.slice(0, 10))
  const [time, setTime] = useState(initial.slice(-5))
  const [error, fail] = useState(''),
    [result, report] = useState('')
  const [diag, setDiag] = useState<ScanDiagnostic>()
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagError, setDiagError] = useState('')
  const [copied, setCopied] = useState('')
  const value = Date.parse(date + 'T' + time)
  const earlier = old !== null && value < old
  const invalid =
    !Number.isFinite(value) || value < 0 || stamp(value) !== date + ' ' + time
      ? '请选择有效时间'
      : value > Date.now()
        ? '请选择现在或更早的时间'
        : ''
  const hint = earlier
    ? '将补扫 ' + stamp(value) + ' 至 ' + stamp(old)
    : old !== null && value > old
      ? '不补扫，已收录的图片会保留'
      : ''
  const title = lib.busy
    ? earlier
      ? '补扫中…'
      : '扫描中…'
    : error
      ? '重试'
      : old === null
        ? '开始扫描'
        : earlier
          ? '保存并补扫'
          : '保存'
  async function runDiagnostic() {
    if (diagBusy || lib.busy) return
    setDiagBusy(true)
    setDiagError('')
    setCopied('')
    try {
      setDiag(await store.diagnoseScan())
    } catch (e) {
      setDiagError(reason(e))
    } finally {
      setDiagBusy(false)
    }
  }
  async function copyDiagnostic() {
    if (!diag) return
    const text = formatScanDiagnostic(diag)
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const box = document.createElement('textarea')
        box.value = text
        box.setAttribute('readonly', '')
        box.style.position = 'fixed'
        box.style.opacity = '0'
        document.body.append(box)
        box.select()
        const ok = document.execCommand('copy')
        box.remove()
        if (!ok) throw new Error('copy failed')
      }
      setCopied('已复制脱敏报告')
    } catch {
      setCopied('无法自动复制，请长按下方报告文本手动复制')
    }
  }
  return (
    <form
      className={close ? 'settings' : 'card welcome'}
      onChange={() => {
        fail('')
        report('')
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if (invalid || old === value || value > Date.now()) return
        fail('')
        void lib.run(async () => {
          if (old === null) {
            const data = await lib.open(value)
            if (data) found?.(data.photos.length)
            return
          }
          const change = await store.updateInitialTime({ newInitialTimeMs: value })
          lib.update(value)
          report(
            !change.scanned
              ? '已保存，原有图片保留'
              : change.addedCount
                ? '补扫完成，新增 ' + change.addedCount + ' 张'
                : '未发现新图片',
          )
          if (change.scanned) await lib.refresh()
        }, fail)
      }}
    >
      {close ? (
        <header>
          <button autoFocus type="button" onClick={close}>
            返回
          </button>
          <h1>设置</h1>
        </header>
      ) : (
        <>
          <strong className="brand">PicGrab</strong>
          <h1>设定初始时间</h1>
          <p>从这一分钟起，查找 Shaft 默认目录里保存的图片。以后打开会自动补扫。</p>
        </>
      )}
      <section className="time-entry">
        {close && (
          <>
            <h2>初始时间</h2>
            <p>已保存　{stamp(old!)}</p>
          </>
        )}
        <div className="fields">
          <input
            type="date"
            value={date}
            aria-label="日期"
            disabled={lib.busy}
            onChange={(e) => setDate(e.target.value)}
          />
          <label className="clock">
            <span aria-hidden="true">{time || '时分'}</span>
            <input
              type="time"
              lang="zh-CN"
              value={time}
              aria-label="时间"
              disabled={lib.busy}
              onChange={(e) => setTime(e.target.value)}
            />
          </label>
        </div>
        <p className="hint" key={hint + result + error} role={invalid || error ? 'alert' : 'status'}>
          {invalid || error || result || hint}
        </p>
        <button className="primary" disabled={!!invalid || old === value || lib.busy}>
          <span key={title}>{title}</span>
        </button>
      </section>
      {close && (
        <>
          <section className="details">
            <p>
              上次启动扫描截至
              <br />
              {lib.state!.lastScanEndMs === null ? '—' : stamp(lib.state!.lastScanEndMs)}
            </p>
            <p>
              手机副本目录
              <br />
              {root}
            </p>
          </section>
          <section className="diagnostic">
            <h2>扫描诊断</h2>
            <p>仅在本机检查图库元信息统计，不含图片和作品标题，用于定位漏扫原因。</p>
            <div className="diag-actions">
              <button
                type="button"
                className="primary"
                disabled={diagBusy || lib.busy}
                onClick={() => void runDiagnostic()}
              >
                {diagBusy ? '诊断中…' : diag ? '重新诊断' : '运行扫描诊断'}
              </button>
              {diag && (
                <button type="button" className="secondary" onClick={() => void copyDiagnostic()}>
                  复制脱敏报告
                </button>
              )}
            </div>
            {(diagError || copied) && (
              <p className="hint" role={diagError ? 'alert' : 'status'}>
                {diagError || copied}
              </p>
            )}
            {diag && (
              <div className="diag-body">
                <p className="diag-verdict">{summarizeScanDiagnostic(diag)}</p>
                {diag.samples.length > 0 && (
                  <div className="diag-thumbs">
                    <small>最近 {diag.samples.length} 条本机缩略图（仅用于你自己核对编号，复制报告不含图片）：</small>
                    <div>
                      {diag.samples.map((s, i) => (
                        <figure key={s.mediaId}>
                          <img src={Capacitor.convertFileSrc(s.uri)} alt="" loading="lazy" />
                          <figcaption>#{i + 1}</figcaption>
                        </figure>
                      ))}
                    </div>
                  </div>
                )}
                <pre className="diag-report">{formatScanDiagnostic(diag)}</pre>
              </div>
            )}
          </section>
        </>
      )}
    </form>
  )
}

export type Creation = { parent?: Theme; siblings: Pick<Theme, 'name'>[]; select?: boolean }
export function Create({
  config,
  lib,
  close,
}: {
  config: Creation
  lib: Library
  close: (created?: boolean) => void
}) {
  const { parent, siblings, select } = config
  const [name, set] = useState(''),
    [error, fail] = useState('')
  useLayoutEffect(() => {
    const viewport = visualViewport
    const card = document.querySelector<HTMLElement>('.editor')!
    function fit() {
      if (viewport) {
        card.style.height = viewport.height + 'px'
        card.style.top = viewport.offsetTop + 'px'
      }
    }
    fit()
    viewport?.addEventListener('resize', fit)
    return () => viewport?.removeEventListener('resize', fit)
  }, [])
  return (
    <div className="veil editor" role="dialog" aria-modal="true" aria-labelledby="create-title">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void lib.run(async () => {
            const valid = directory(name, siblings)
            if (parent) {
              await store.createSubfolder({ name: valid, themeId: parent.id })
              await lib.refresh()
              close(true)
              return
            }
            const item = await store.createTheme({ name: valid })
            if (select) {
              try {
                await lib.choose(item)
              } catch (e) {
                await lib.refresh()
                close(false)
                lib.selectionFailed(reason(e))
                return
              }
            } else await lib.refresh()
            close(true)
          }, fail)
        }}
      >
        <h1 id="create-title">{parent ? '在「' + parent.name + '」中新建文件夹' : '新建主题'}</h1>
        <p>
          {parent ? parent.relativePath + '/' : '根目录 / '}{name.trim()}
        </p>
        <input
          autoFocus
          aria-label="名称"
          placeholder="名称"
          value={name}
          disabled={lib.busy}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing && e.key === 'Enter') e.preventDefault()
          }}
          onChange={(e) => {
            set(e.target.value)
            fail('')
          }}
        />
        <p role="alert">{error}</p>
        <footer>
          <button type="button" disabled={lib.busy} onClick={() => close()}>
            取消
          </button>
          <button className="primary" disabled={lib.busy}>
            {select ? '创建并选用' : '创建'}
          </button>
        </footer>
      </form>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { computer, validAddress } from './native/computer'
import { reason } from './useLibrary'
import './transfer.css'

function Devices() {
  return (
    <svg className="devices" aria-hidden="true" viewBox="0 0 252 80" fill="none">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#eaf8ff" />
          <stop offset="1" stopColor="#8dc9ff" />
        </linearGradient>
      </defs>
      <g stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
        <rect x="10" y="6" width="36" height="68" rx="8" fill="url(#sky)" />
        <path d="M24 12h8M23 68h10" />
        <rect x="168" y="11" width="80" height="50" rx="6" fill="url(#sky)" />
        <path d="M208 61v9m-14 0h28" />
        <path d="M56 40h102" strokeDasharray="1 7" stroke="var(--muted)" />
      </g>
      <g transform="rotate(-9 107 40)">
        <rect x="82" y="20" width="50" height="40" rx="8" fill="white" />
        <rect x="85" y="23" width="44" height="34" rx="6" fill="url(#sky)" />
        <circle cx="117" cy="33" r="5" fill="white" />
        <path d="m85 47 12-13 12 14 8-7 12 10q0 6-6 6H91q-6 0-6-6Z" fill="var(--color-system-blue)" />
      </g>
    </svg>
  )
}

type Progress = { waiting: number; sending: number; saved: number; failed: number }

export function TransferProgress({ waiting, sending, saved, failed }: Progress) {
  const total = waiting + sending + saved + failed
  return (
    <section aria-label="传输进度" className="transfer-progress">
      <h3>传输进度</h3>
      <div className="transfer-card" role="status">
        <div className="transfer-row">
          <strong>{total === 0 ? '暂无传输任务' : saved === total ? '传输完成' : '已存电脑'}</strong>
          <small>{total ? saved + ' / ' + total + ' 张' : '0 张'}</small>
        </div>
        <progress aria-label="已存电脑" max={total || 1} value={saved} />
        <dl>
          <div>
            <dt>待传</dt>
            <dd>{waiting}</dd>
          </div>
          <div>
            <dt>传输中</dt>
            <dd>{sending}</dd>
          </div>
          <div>
            <dt>已存电脑</dt>
            <dd>{saved}</dd>
          </div>
          <div>
            <dt>失败</dt>
            <dd>{failed}</dd>
          </div>
        </dl>
      </div>
    </section>
  )
}

export function Transfer({
  active,
  draft,
  setDraft,
  saving,
  setSaving,
}: {
  active: boolean
  draft?: string
  setDraft: (value?: string) => void
  saving: boolean
  setSaving: (value: boolean) => void
}) {
  const [address, setAddress] = useState<string>()
  const [error, setError] = useState('')
  const [launchError, setLaunchError] = useState('')
  const editing = draft !== undefined

  async function read() {
    setError('')
    try {
      setAddress((await computer.read()).address)
    } catch (e) {
      setError(reason(e))
    }
  }
  useEffect(() => {
    if (active && address === undefined) void read()
  }, [active, address])

  function edit(value?: string) {
    setError('')
    setDraft(value)
  }

  async function save(value: string) {
    if (saving) return
    if (value && !validAddress(value)) {
      setError('请填写 Tailscale 中这台电脑的 IPv4 地址')
      return
    }
    setSaving(true)
    try {
      await computer.save({ address: value })
      setAddress(value)
      edit()
    } catch (e) {
      setError(reason(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <header>
        <h1>PicGrab</h1>
        <button
          onClick={() => {
            setLaunchError('')
            void computer.openTailscale().catch((e) => setLaunchError(reason(e)))
          }}
        >
          打开 Tailscale ↗
        </button>
      </header>
      <section className="scroll">
        <div className="transfer">
          <h2>传输</h2>
          {launchError && <p role="alert">{launchError}</p>}
          <section className="transfer-card computer" aria-label="电脑连接">
            {!editing && <Devices />}
            {editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void save(draft.trim())
                }}
              >
                <div className="transfer-row">
                  <h3>电脑设置</h3>
                  <button type="button" disabled={saving} onClick={() => edit()}>
                    取消
                  </button>
                </div>
                <label htmlFor="computer-ip">电脑的 Tailscale IPv4 地址</label>
                <input
                  id="computer-ip"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  value={draft}
                  disabled={saving}
                  placeholder="100.x.x.x"
                  onChange={(e) => edit(e.target.value)}
                />
                <small>从 Tailscale 设备列表复制地址。地址仅保存在本机。</small>
                {error && <p role="alert">{error}</p>}
                <button className="primary" disabled={saving || !draft.trim()}>
                  保存设置
                </button>
                {address && (
                  <button type="button" disabled={saving} onClick={() => save('')}>
                    移除地址
                  </button>
                )}
              </form>
            ) : address === undefined ? (
              error ? (
                <>
                  <p role="alert">{error}</p>
                  <button onClick={read}>重新读取</button>
                </>
              ) : (
                <small>读取设置中…</small>
              )
            ) : (
              <>
                <h3>{address ? '电脑未连接' : '尚未设置电脑'}</h3>
                <small>{address || '通过 Tailscale 将图片从手机传到电脑'}</small>
                <button className="primary" onClick={() => edit(address)}>
                  {address ? '修改电脑设置' : '设置电脑'}
                </button>
              </>
            )}
          </section>
          <small className="transfer-note">
            当前版本仅支持保存设置，尚未接入电脑传输。归档图片仍保留在手机上。
          </small>
          <TransferProgress waiting={0} sending={0} saved={0} failed={0} />
        </div>
      </section>
    </>
  )
}

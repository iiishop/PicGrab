import { useEffect, useState } from 'react'
import {
  computer,
  normalizeShareRoot,
  validAddress,
  type ComputerConfig,
  type ComputerDraft,
  type ConnectionTestResult,
} from './native/computer'
import {
  EMPTY_TRANSFER_SNAPSHOT,
  formatRelativeDir,
  summarizeQueueHeadline,
  transferStateLabel,
  type TransferSnapshot,
} from './transferQueue'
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

function toDraft(cfg?: ComputerConfig): ComputerDraft {
  return {
    address: cfg?.address ?? '',
    share: cfg?.share ?? '',
    root: cfg?.root ?? '',
    username: cfg?.username ?? '',
    password: '',
    domain: cfg?.domain ?? '',
  }
}

function targetSummary(cfg: ComputerConfig) {
  if (!cfg.address) return '通过 Tailscale 将图片从手机传到电脑'
  if (!cfg.share) return cfg.address
  return cfg.address + ' / ' + cfg.share + (cfg.root ? ' / ' + cfg.root : '')
}

export function Transfer({
  active,
  draft,
  setDraft,
  saving,
  setSaving,
  onImportDirectories,
}: {
  active: boolean
  draft?: ComputerDraft
  setDraft: (value?: ComputerDraft) => void
  saving: boolean
  setSaving: (value: boolean) => void
  onImportDirectories: (paths: string[]) => Promise<number>
}) {
  const [config, setConfig] = useState<ComputerConfig>()
  const [snapshot, setSnapshot] = useState<TransferSnapshot>(EMPTY_TRANSFER_SNAPSHOT)
  const [connection, setConnection] = useState<ConnectionTestResult>()
  const [testing, setTesting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [syncNotice, setSyncNotice] = useState('')
  const [syncError, setSyncError] = useState('')
  const [launchError, setLaunchError] = useState('')
  const editing = draft !== undefined
  const busyAction = saving || testing || importing || syncing

  async function read() {
    setError('')
    try {
      setConfig(await computer.read())
    } catch (e) {
      setError(reason(e))
    }
  }

  async function loadQueue() {
    try {
      setSnapshot(await computer.transferStatus())
    } catch {
      // Queue status stays at last known snapshot on transient read failure.
    }
  }

  useEffect(() => {
    let live = true
    let handle: { remove: () => Promise<void> } | undefined
    void computer
      .addListener('transferChanged', (next) => {
        if (live) setSnapshot(next)
      })
      .then((h) => {
        if (live) handle = h
        else void h.remove()
      })
    void loadQueue()
    return () => {
      live = false
      void handle?.remove()
    }
  }, [])

  useEffect(() => {
    if (active) {
      if (config === undefined) void read()
      void loadQueue()
    }
  }, [active, config])

  function edit(value?: ComputerDraft) {
    setError('')
    setDraft(value)
  }

  async function save(next: ComputerDraft) {
    if (saving) return
    const address = next.address.trim()
    const share = next.share.trim()
    const root = normalizeShareRoot(next.root)
    const username = next.username.trim()
    const domain = next.domain.trim()
    if (address && !validAddress(address)) {
      setError('请填写 Tailscale 中这台电脑的 IPv4 地址')
      return
    }
    if (share.includes('/') || share.includes('\\')) {
      setError('共享名不能包含路径分隔符，子目录请填在根目录')
      return
    }
    setSaving(true)
    setError('')
    try {
      const saved = await computer.save({
        address,
        share,
        root,
        username,
        password: next.password,
        domain,
      })
      setConfig(saved ?? (await computer.read()))
      setConnection(undefined)
      setActionNotice('')
      setActionError('')
      edit()
      await loadQueue()
    } catch (e) {
      setError(reason(e))
    } finally {
      setSaving(false)
    }
  }

  async function runConnectionTest() {
    if (busyAction) return
    setTesting(true)
    setActionNotice('')
    setActionError('')
    try {
      const res = await computer.testConnection({ probeWrite: true })
      setConnection(res)
      if (res.ok) setActionNotice(res.message)
      else setActionError(res.message)
    } catch (e) {
      setActionError(reason(e))
    } finally {
      setTesting(false)
    }
  }

  async function runImportDirectories() {
    if (busyAction) return
    setImporting(true)
    setActionNotice('')
    setActionError('')
    try {
      const { paths } = await computer.listRemoteDirectories()
      if (!paths.length) {
        setActionNotice('电脑根目录下暂未发现子目录')
        return
      }
      const added = await onImportDirectories(paths)
      setActionNotice(
        added > 0
          ? '已导入 ' + added + ' 个新目录（共读取 ' + paths.length + ' 个电脑目录）'
          : '目录已同步，未新增重复目录（共读取 ' + paths.length + ' 个电脑目录）',
      )
    } catch (e) {
      setActionError(reason(e))
    } finally {
      setImporting(false)
    }
  }

  async function runSync(retry: boolean) {
    if (busyAction) return
    setSyncing(true)
    setSyncNotice('')
    setSyncError('')
    try {
      const res = retry ? await computer.retryFailed() : await computer.syncNow()
      setSnapshot(res.snapshot)
      if (res.offline) {
        setSyncNotice(res.message || '电脑暂不可达，任务保留在待传队列')
      } else if (res.failed > 0) {
        setSyncError(res.message || '有 ' + res.failed + ' 张传图失败，请查看下方原因后重试')
      } else if (res.saved > 0) {
        setSyncNotice('已确认写入电脑 ' + res.saved + ' 张')
      } else if (res.message) {
        setSyncNotice(res.message)
      }
    } catch (e) {
      setSyncError(reason(e))
    } finally {
      setSyncing(false)
    }
  }

  const headline = !config?.address ? '尚未设置电脑' : connection?.connected ? '已连接电脑' : '电脑未连接'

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
                  void save(draft)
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
                  value={draft.address}
                  disabled={saving}
                  placeholder="100.x.x.x"
                  onChange={(e) => edit({ ...draft, address: e.target.value })}
                />
                <label htmlFor="computer-share">Windows 共享名</label>
                <input
                  id="computer-share"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.share}
                  disabled={saving}
                  placeholder="例如 PicGrab"
                  onChange={(e) => edit({ ...draft, share: e.target.value })}
                />
                <label htmlFor="computer-root">共享内根目录（可选）</label>
                <input
                  id="computer-root"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.root}
                  disabled={saving}
                  placeholder="留空为共享根目录，如 收藏"
                  onChange={(e) => edit({ ...draft, root: e.target.value })}
                />
                <label htmlFor="computer-user">Windows 用户名</label>
                <input
                  id="computer-user"
                  autoComplete="username"
                  spellCheck={false}
                  value={draft.username}
                  disabled={saving}
                  placeholder="建议使用仅限此目录的受限本地账户"
                  onChange={(e) => edit({ ...draft, username: e.target.value })}
                />
                <label htmlFor="computer-pass">Windows 密码</label>
                <input
                  id="computer-pass"
                  type="password"
                  autoComplete="current-password"
                  value={draft.password}
                  disabled={saving}
                  placeholder={config?.hasPassword ? '已保存，留空保持不变' : '输入账户密码'}
                  onChange={(e) => edit({ ...draft, password: e.target.value })}
                />
                <label htmlFor="computer-domain">域 / 工作组（可选）</label>
                <input
                  id="computer-domain"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.domain}
                  disabled={saving}
                  placeholder="本机账户可留空"
                  onChange={(e) => edit({ ...draft, domain: e.target.value })}
                />
                <small>从 Tailscale 设备列表复制地址。地址与凭据仅保存在本机非备份区。</small>
                {error && <p role="alert">{error}</p>}
                <button className="primary" disabled={saving || !draft.address.trim()}>
                  保存设置
                </button>
                {config?.address && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      save({ address: '', share: '', root: '', username: '', password: '', domain: '' })
                    }
                  >
                    移除地址
                  </button>
                )}
              </form>
            ) : config === undefined ? (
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
                <h3>{headline}</h3>
                <small>{targetSummary(config)}</small>
                {config.address && !config.configured && (
                  <small>补全共享名、用户名和密码后即可测试连接与补传。</small>
                )}
                {actionError && <p role="alert">{actionError}</p>}
                {actionNotice && (
                  <p className="transfer-status" role="status">
                    {actionNotice}
                  </p>
                )}
                {config.configured ? (
                  <>
                    <button
                      className="primary"
                      disabled={busyAction}
                      onClick={() => void runConnectionTest()}
                    >
                      {testing ? '测试连接中…' : '测试连接并试写'}
                    </button>
                    <div className="transfer-actions">
                      <button type="button" disabled={busyAction} onClick={() => void runImportDirectories()}>
                        {importing ? '导入目录中…' : '导入电脑目录'}
                      </button>
                      <button type="button" disabled={busyAction} onClick={() => edit(toDraft(config))}>
                        修改电脑设置
                      </button>
                    </div>
                  </>
                ) : (
                  <button className="primary" onClick={() => edit(toDraft(config))}>
                    {config.address ? '修改电脑设置' : '设置电脑'}
                  </button>
                )}
              </>
            )}
          </section>
          <small className="transfer-note">
            归档后先存手机副本，3 秒内撤销不传。切回 Tailscale 回到 PicGrab 自动补传，不会上传历史图库。
          </small>
          <TransferProgress
            waiting={snapshot.waiting}
            sending={snapshot.sending}
            saved={snapshot.saved}
            failed={snapshot.failed}
          />
          {(snapshot.waiting > 0 || snapshot.failed > 0) && (
            <div className="transfer-queue-actions">
              {snapshot.waiting > 0 && config?.configured && (
                <button className="primary" disabled={busyAction} onClick={() => void runSync(false)}>
                  {syncing ? '补传中…' : '立即补传'}
                </button>
              )}
              {snapshot.failed > 0 && (
                <button
                  type="button"
                  className="retry-btn"
                  disabled={busyAction}
                  onClick={() => void runSync(true)}
                >
                  {syncing ? '重试中…' : '重试失败（' + snapshot.failed + '）'}
                </button>
              )}
            </div>
          )}
          {syncError && <p role="alert">{syncError}</p>}
          {syncNotice && (
            <p className="transfer-status" role="status">
              {syncNotice}
            </p>
          )}
          {snapshot.items.length > 0 && (
            <section className="transfer-jobs" aria-label="传输队列">
              <div className="transfer-row">
                <h3>最近任务</h3>
                <small>{summarizeQueueHeadline(snapshot)}</small>
              </div>
              <div className="transfer-card">
                {snapshot.items.map((item) => (
                  <div className="transfer-job" key={item.jobId}>
                    <div className="transfer-row">
                      <span className="transfer-job-path">
                        {item.state === 'saved'
                          ? '电脑已传 · ' + (item.remotePath ?? '位置未记录')
                          : formatRelativeDir(item.relativeDir)}
                      </span>
                      <span className={'transfer-badge ' + item.state}>
                        {transferStateLabel(item.state, item.lastErrorCode)}
                      </span>
                    </div>
                    {(item.state === 'saved' || item.state === 'sending') && (
                      <small>
                        手机 ·{' '}
                        {item.entryDeleted
                          ? item.state === 'saved'
                            ? '已从应用删除（电脑文件保留原位）'
                            : '已从应用删除（传输中，若已写入将保留）'
                          : item.phoneRelativeDir == null
                            ? '位置未记录'
                            : item.phoneRelativeDir === ''
                              ? '根目录'
                              : formatRelativeDir(item.phoneRelativeDir)}
                        {!item.entryDeleted &&
                          item.state === 'saved' &&
                          item.phoneRelativeDir != null &&
                          item.phoneRelativeDir !== item.relativeDir &&
                          '（电脑文件保留原位）'}
                      </small>
                    )}
                    <small>{item.fileName}</small>
                    {item.lastError && (
                      <small className={item.state === 'failed' ? 'transfer-job-error' : ''}>
                        {item.lastError}
                      </small>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </section>
    </>
  )
}

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { TransferJobItem, TransferSnapshot } from '../transferQueue'

export const EMPTY_TRANSFER_SNAPSHOT: TransferSnapshot = {
  waiting: 0,
  sending: 0,
  saved: 0,
  failed: 0,
  nextEligibleAtMs: null,
  items: [],
}

export type ComputerConfig = {
  address: string
  share: string
  root: string
  username: string
  domain: string
  hasPassword: boolean
  configured: boolean
}

export type ComputerDraft = {
  address: string
  share: string
  root: string
  username: string
  password: string
  domain: string
}

export type ComputerSaveInput = {
  address: string
  share?: string
  root?: string
  username?: string
  password?: string
  domain?: string
  clearPassword?: boolean
}

export type ConnectionTestResult = {
  ok: boolean
  connected: boolean
  directoryCount?: number
  probeFile?: string | null
  kind?: string | null
  message: string
  checkedAtMs: number
}

export type SyncResult = {
  attempted: number
  saved: number
  failed: number
  offline: boolean
  message: string
  snapshot: TransferSnapshot
}

export interface Computer {
  read(): Promise<ComputerConfig>
  save(target: ComputerSaveInput): Promise<ComputerConfig | void>
  openTailscale(): Promise<void>
  testConnection(options?: { probeWrite?: boolean }): Promise<ConnectionTestResult>
  listRemoteDirectories(): Promise<{ paths: string[] }>
  transferStatus(): Promise<TransferSnapshot>
  syncNow(): Promise<SyncResult>
  retryFailed(): Promise<SyncResult>
  addListener(
    event: 'transferChanged',
    listener: (snapshot: TransferSnapshot) => void,
  ): Promise<PluginListenerHandle>
}

// Only a format check. A saved address says nothing about reachability or authorization.
export function validAddress(value: string) {
  const parts = value.split('.')
  return (
    parts.length === 4 &&
    parts[0] === '100' &&
    +parts[1] >= 64 &&
    +parts[1] <= 127 &&
    parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255) &&
    value !== '100.100.100.100'
  )
}

export function normalizeShareRoot(value: string) {
  return value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

type DeleteTransferOutcome = 'none' | 'cancelled' | 'target_changed' | 'sending' | 'saved'

type MockControl = {
  offline: boolean
  denyWrite: boolean
  remotePaths: string[]
  enqueue(entryId: number, mediaId: number, relativeDir: string, fileName: string): void
  cancel(entryId: number): void
  deleteEntry(entryId: number): DeleteTransferOutcome
  restoreEntry(
    entryId: number,
    mediaId: number,
    relativeDir: string | null,
    fileName: string,
    outcome: DeleteTransferOutcome,
  ): void
  markSending(entryId: number): void
  reset(): void
}

function createMockComputer(): Computer & { __mock: MockControl } {
  let state = {
    address: '',
    share: '',
    root: '',
    username: '',
    domain: '',
    password: '',
  }
  const jobs = new Map<number, TransferJobItem>()
  const listeners = new Set<(snap: TransferSnapshot) => void>()
  const mock: MockControl = {
    offline: false,
    denyWrite: false,
    remotePaths: ['收藏/角色/甲/立绘', '收藏/角色/乙/立绘'],
    enqueue(entryId, mediaId, relativeDir, fileName) {
      const existing = jobs.get(entryId)
      if (existing?.state === 'saved' || existing?.state === 'sending') {
        existing.phoneRelativeDir = relativeDir
        existing.entryDeleted = false
        emit()
        return
      }
      jobs.set(entryId, {
        jobId: 'mock-' + entryId + '-' + Date.now(),
        entryId,
        mediaId,
        relativeDir,
        phoneRelativeDir: relativeDir,
        entryDeleted: false,
        fileName,
        state: 'waiting',
        attempts: 0,
        remotePath: null,
        lastError: null,
        lastErrorCode: null,
        updatedAtMs: Date.now(),
      })
      emit()
    },
    cancel(entryId) {
      const existing = jobs.get(entryId)
      if (existing?.state === 'saved' || existing?.state === 'sending') {
        existing.phoneRelativeDir = ''
        emit()
      } else if (existing) {
        jobs.delete(entryId)
        emit()
      }
    },
    deleteEntry(entryId) {
      const existing = jobs.get(entryId)
      if (!existing) return 'none'
      if (existing.state === 'saved' || existing.state === 'sending') {
        existing.phoneRelativeDir = ''
        existing.entryDeleted = true
        existing.updatedAtMs = Date.now()
        emit()
        return existing.state
      }
      const outcome: DeleteTransferOutcome =
        existing.lastErrorCode === 'TARGET_CHANGED' ? 'target_changed' : 'cancelled'
      jobs.delete(entryId)
      emit()
      return outcome
    },
    restoreEntry(entryId, mediaId, relativeDir, fileName, outcome) {
      if (outcome === 'none') return
      const existing = jobs.get(entryId)
      if (existing) {
        existing.entryDeleted = false
        existing.phoneRelativeDir = relativeDir ?? ''
        existing.updatedAtMs = Date.now()
        emit()
        return
      }
      if (!relativeDir) return
      if (outcome === 'target_changed') {
        jobs.set(entryId, {
          jobId: 'mock-' + entryId + '-' + Date.now(),
          entryId,
          mediaId,
          relativeDir,
          phoneRelativeDir: relativeDir,
          entryDeleted: false,
          fileName,
          state: 'failed',
          attempts: 0,
          remotePath: null,
          lastError: '电脑目标已更换，请确认后手动重试',
          lastErrorCode: 'TARGET_CHANGED',
          updatedAtMs: Date.now(),
        })
        emit()
        return
      }
      mock.enqueue(entryId, mediaId, relativeDir, fileName)
    },
    markSending(entryId) {
      const existing = jobs.get(entryId)
      if (!existing) return
      existing.state = 'sending'
      existing.updatedAtMs = Date.now()
      emit()
    },
    reset() {
      state = { address: '', share: '', root: '', username: '', domain: '', password: '' }
      jobs.clear()
      mock.offline = false
      mock.denyWrite = false
      mock.remotePaths = ['收藏/角色/甲/立绘', '收藏/角色/乙/立绘']
      emit()
    },
  }

  function publicConfig(): ComputerConfig {
    const hasPassword = state.password.length > 0
    return {
      address: state.address,
      share: state.share,
      root: state.root,
      username: state.username,
      domain: state.domain,
      hasPassword,
      configured:
        validAddress(state.address) &&
        state.share.length > 0 &&
        state.username.length > 0 &&
        hasPassword,
    }
  }

  function snapshot(): TransferSnapshot {
    const items = [...jobs.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.entryId - a.entryId)
    let waiting = 0,
      sending = 0,
      saved = 0,
      failed = 0
    for (const item of items) {
      if (item.state === 'waiting') waiting++
      else if (item.state === 'sending') sending++
      else if (item.state === 'saved') saved++
      else if (item.state === 'failed') failed++
    }
    return { waiting, sending, saved, failed, nextEligibleAtMs: waiting ? Date.now() : null, items }
  }

  function emit() {
    const snap = snapshot()
    listeners.forEach((fn) => fn(snap))
  }

  function runSync(): SyncResult {
    const cfg = publicConfig()
    if (!cfg.configured) {
      return {
        attempted: 0,
        saved: 0,
        failed: 0,
        offline: true,
        message: '请先在电脑设置中填写地址、共享名、用户名和密码',
        snapshot: snapshot(),
      }
    }
    let attempted = 0,
      saved = 0,
      failed = 0
    for (const item of jobs.values()) {
      if (item.state !== 'waiting' || item.entryDeleted) continue
      attempted++
      if (mock.offline) {
        item.lastError = '电脑未连接，恢复后自动补传'
        item.lastErrorCode = 'OFFLINE'
        item.updatedAtMs = Date.now()
        emit()
        return {
          attempted,
          saved,
          failed,
          offline: true,
          message: '无法访问电脑，请检查 Tailscale、电脑和共享状态后重试',
          snapshot: snapshot(),
        }
      }
      if (mock.denyWrite) {
        failed++
        item.state = 'failed'
        item.attempts++
        item.lastError = '电脑拒绝访问，请检查共享和文件夹的读取、创建及重命名权限'
        item.lastErrorCode = 'ACCESS_DENIED'
        item.updatedAtMs = Date.now()
        continue
      }
      saved++
      item.state = 'saved'
      item.attempts++
      item.remotePath = item.relativeDir + '/' + item.fileName
      item.lastError = null
      item.lastErrorCode = null
      item.updatedAtMs = Date.now()
    }
    emit()
    return { attempted, saved, failed, offline: false, message: '', snapshot: snapshot() }
  }

  return {
    __mock: mock,
    async read() {
      return publicConfig()
    },
    async save(input) {
      const address = (input.address ?? '').trim()
      if (!address) {
        state = { address: '', share: '', root: '', username: '', domain: '', password: '' }
        return publicConfig()
      }
      if (!validAddress(address)) throw new Error('请填写 Tailscale 中这台电脑的 IPv4 地址')
      const share = (input.share ?? '').trim()
      if (share.includes('/') || share.includes('\\')) {
        throw new Error('共享名不能包含路径分隔符，子目录请填在根目录')
      }
      const root = normalizeShareRoot(input.root ?? '')
      const username = (input.username ?? '').trim()
      const domain = (input.domain ?? '').trim()
      const nextPassword = input.clearPassword
        ? ''
        : input.password && input.password.length > 0
          ? input.password
          : state.address === address &&
              state.share === share &&
              state.username === username &&
              state.domain === domain
            ? state.password
            : ''
      const prevKey = state.address + '\n' + state.share + '\n' + state.root
      const nextKey = address + '\n' + share + '\n' + root
      const changed = state.address.length > 0 && prevKey !== nextKey
      state = { address, share, root, username, domain, password: nextPassword }
      if (changed) {
        for (const item of jobs.values()) {
          if (item.state === 'waiting' || item.state === 'sending') {
            item.state = 'failed'
            item.lastError = '电脑目标已更换，请确认后手动重试'
            item.lastErrorCode = 'TARGET_CHANGED'
            item.updatedAtMs = Date.now()
          }
        }
        emit()
      }
      return publicConfig()
    },
    async openTailscale() {
      throw new Error('请在 Android 手机上打开 Tailscale')
    },
    async testConnection(options) {
      const cfg = publicConfig()
      const probeWrite = options?.probeWrite !== false
      if (!cfg.configured) {
        return {
          ok: false,
          connected: false,
          kind: 'INVALID_TARGET',
          message: '请先填全 Tailscale 地址、共享名、用户名和密码',
          checkedAtMs: Date.now(),
        }
      }
      if (mock.offline) {
        return {
          ok: false,
          connected: false,
          kind: 'OFFLINE',
          message: '无法访问电脑，请检查 Tailscale、电脑和共享状态后重试',
          checkedAtMs: Date.now(),
        }
      }
      if (mock.denyWrite && probeWrite) {
        return {
          ok: false,
          connected: false,
          kind: 'ACCESS_DENIED',
          message: '电脑拒绝访问，请检查共享和文件夹的读取、创建及重命名权限',
          checkedAtMs: Date.now(),
        }
      }
      const probeFile = probeWrite ? 'picgrab-test.png' : null
      return {
        ok: true,
        connected: true,
        directoryCount: mock.remotePaths.length,
        probeFile,
        kind: null,
        message: probeWrite
          ? '连接正常，已读取 ' + mock.remotePaths.length + ' 个目录并核对试写文件 ' + probeFile
          : '连接正常，已读取 ' + mock.remotePaths.length + ' 个目录',
        checkedAtMs: Date.now(),
      }
    },
    async listRemoteDirectories() {
      const cfg = publicConfig()
      if (!cfg.configured) throw new Error('请先填全电脑共享设置')
      if (mock.offline) throw new Error('无法访问电脑，请检查 Tailscale、电脑和共享状态后重试')
      return { paths: [...mock.remotePaths] }
    },
    async transferStatus() {
      return snapshot()
    },
    async syncNow() {
      return runSync()
    },
    async retryFailed() {
      for (const item of jobs.values()) {
        if (item.state === 'failed') {
          item.state = 'waiting'
          item.lastError = null
          item.lastErrorCode = null
          item.updatedAtMs = Date.now()
        }
      }
      return runSync()
    },
    async addListener(event, listener) {
      if (event === 'transferChanged') listeners.add(listener)
      return {
        async remove() {
          listeners.delete(listener)
        },
      }
    },
  }
}

const mockComputer = createMockComputer()
if (Capacitor.getPlatform() !== 'android') {
  ;(globalThis as { __picgrabMockTransfer?: MockControl }).__picgrabMockTransfer = mockComputer.__mock
}

export const computer: Computer & { __mock?: MockControl } =
  Capacitor.getPlatform() === 'android' ? registerPlugin<Computer>('Computer') : mockComputer

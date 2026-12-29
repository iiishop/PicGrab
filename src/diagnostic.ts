export type ScanDiagnosticVolume = {
  name: string
  imageCount: number
}

export type ScanDiagnosticGroup = {
  path: string
  owner: string
  count: number
  latestAddedAtMs: number
  sampleShape: string
}

export type ScanDiagnosticSample = {
  mediaId: number
  uri: string
  path: string
  bucket?: string
  volume?: string
  dataPath?: string
  owner: string
  nameShape: string
  mimeType?: string
  width?: number
  height?: number
  addedAtMs: number
  dateAddedSec: number
  dateModifiedSec?: number
  dateTakenMs?: number
  inWindow: boolean
  pathMatched: boolean
  ownerMatched: boolean
  nameMatched: boolean
  ready: boolean
  pending: boolean
  sizeBytes: number
  extraColumns?: Record<string, string | number>
  exif?: Record<string, string>
}

export type ScanDiagnostic = {
  checkedAtMs: number
  sdkInt: number
  hasFullAccess: boolean
  hasPartialAccess: boolean
  initialTimeMs: number | null
  lastScanEndMs: number | null
  ledgerCount: number
  expectedPath: string
  expectedOwner: string
  queryError: string | null
  totalVisible: number
  recent10mCount: number
  inWindowCount: number
  pathMatchedCount: number
  ownerMatchedCount: number
  nameMatchedCount: number
  readyMatchedCount: number
  anyPathExactCount: number
  anyPathShaftLikeCount: number
  anyOwnerExactCount: number
  anyOwnerNullCount: number
  anyNameMatchedCount: number
  volumes?: ScanDiagnosticVolume[]
  shaftPathGroups?: ScanDiagnosticGroup[]
  samples: ScanDiagnosticSample[]
}

function formatStamp(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—'
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return String(ms)
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ')
}

function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB'
  return bytes + ' B'
}

function formatPairs(map?: Record<string, string | number>) {
  if (!map) return ''
  const entries = Object.entries(map)
  if (!entries.length) return ''
  return entries.map(([k, v]) => k + '=' + v).join(', ')
}

export function summarizeScanDiagnostic(report: ScanDiagnostic): string {
  if (report.queryError) return '图库查询失败：' + report.queryError
  if (!report.hasFullAccess) {
    return report.hasPartialAccess
      ? '当前仅为「部分照片」权限，系统会隐藏未勾选的新图片'
      : '尚未获得照片访问权限'
  }
  if (report.totalVisible === 0) {
    return 'MediaStore 返回 0 张可见图片（可能是隐私空间隔离了第三方图库查询）'
  }
  if (report.readyMatchedCount > 0) {
    return '窗口内有 ' + report.readyMatchedCount + ' 张完全命中现行规则'
  }
  if (report.inWindowCount === 0) {
    return '图库可见 ' + report.totalVisible + ' 张，但当前时间窗口内为 0 张（检查初始时间或低调下载）'
  }
  if (report.pathMatchedCount === 0) {
    return '时间窗口内有 ' + report.inWindowCount + ' 张，但没有命中 ' + report.expectedPath + ' 目录'
  }
  if (report.ownerMatchedCount === 0) {
    return '目录命中 ' + report.pathMatchedCount + ' 张，但来源包名均不是 ' + report.expectedOwner
  }
  if (report.nameMatchedCount === 0) {
    return '目录与来源命中 ' + report.ownerMatchedCount + ' 张，但文件名格式未命中现行正则'
  }
  return '规则命中 ' + report.nameMatchedCount + ' 张，但文件尚未发布或大小为 0'
}

export function formatScanDiagnostic(report: ScanDiagnostic): string {
  const access = report.hasFullAccess
    ? '全部照片'
    : report.hasPartialAccess
      ? '仅部分照片'
      : '未授权'
  const lines = [
    'PicGrab 扫描诊断（已脱敏）',
    '结论：' + summarizeScanDiagnostic(report),
    '系统：Android API ' + report.sdkInt + '｜权限：' + access + '｜已入账：' + report.ledgerCount + ' 张',
    '窗口：' + formatStamp(report.initialTimeMs) + ' ~ ' + formatStamp(report.checkedAtMs),
    'MediaStore 可见：' + report.totalVisible + ' 张（近10分钟 ' + report.recent10mCount + ' 张）',
    '窗口漏斗：窗口内 ' +
      report.inWindowCount +
      ' → 目录命中 ' +
      report.pathMatchedCount +
      ' → 来源命中 ' +
      report.ownerMatchedCount +
      ' → 命名命中 ' +
      report.nameMatchedCount +
      ' → 可入库 ' +
      report.readyMatchedCount,
    '全库统计：精确Shaft目录 ' +
      report.anyPathExactCount +
      '｜疑似Shaft/Pixiv目录 ' +
      report.anyPathShaftLikeCount +
      '｜来源ceui.pixiv ' +
      report.anyOwnerExactCount +
      '｜来源为空 ' +
      report.anyOwnerNullCount +
      '｜命名命中 ' +
      report.anyNameMatchedCount,
  ]
  if (report.volumes?.length) {
    lines.push(
      '存储卷：' + report.volumes.map((v) => v.name + '(' + v.imageCount + '张)').join('，'),
    )
  }
  if (report.queryError) lines.push('查询异常：' + report.queryError)
  if (report.shaftPathGroups?.length) {
    lines.push('疑似 Shaft/Pixiv 目录明细（前 ' + report.shaftPathGroups.length + ' 组）：')
    report.shaftPathGroups.forEach((g, i) => {
      lines.push(
        '  ' +
          (i + 1) +
          '. 目录=' +
          g.path +
          '｜来源=' +
          g.owner +
          '｜数量=' +
          g.count +
          '｜最新=' +
          formatStamp(g.latestAddedAtMs) +
          '｜样本形态=' +
          g.sampleShape,
      )
    })
  }
  if (report.samples.length) {
    lines.push('最近 ' + report.samples.length + ' 条完整元信息（按媒体ID降序，不含标题与图片）：')
    report.samples.forEach((s, index) => {
      const mark = (ok: boolean) => (ok ? '✓' : '✗')
      lines.push(
        index +
          1 +
          '. [ID:' +
          s.mediaId +
          '] 目录=' +
          s.path +
          '｜相册名=' +
          (s.bucket ?? '—') +
          '｜卷=' +
          (s.volume ?? '—') +
          '｜来源=' +
          s.owner,
      )
      lines.push(
        '   形态=' +
          s.nameShape +
          '｜类型=' +
          (s.mimeType ?? '—') +
          '｜尺寸=' +
          (s.width ?? 0) +
          'x' +
          (s.height ?? 0) +
          '｜大小=' +
          formatSize(s.sizeBytes),
      )
      if (s.dataPath) lines.push('   底层路径=' + s.dataPath)
      lines.push(
        '   时间：added=' +
          formatStamp(s.addedAtMs) +
          '｜modified=' +
          formatStamp(s.dateModifiedSec ? s.dateModifiedSec * 1000 : 0) +
          '｜taken=' +
          formatStamp(s.dateTakenMs) +
          '｜命中=窗' +
          mark(s.inWindow) +
          ' 目' +
          mark(s.pathMatched) +
          ' 源' +
          mark(s.ownerMatched) +
          ' 名' +
          mark(s.nameMatched) +
          ' 绪' +
          mark(s.ready),
      )
      const exifText = formatPairs(s.exif)
      if (exifText) lines.push('   EXIF：' + exifText)
      const extraText = formatPairs(s.extraColumns)
      if (extraText) lines.push('   扩展列：' + extraText)
    })
  }
  return lines.join('\n')
}

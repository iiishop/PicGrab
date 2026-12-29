import test from 'node:test'
import assert from 'node:assert/strict'
import { appendPhoto, distribute } from '../src/layout.ts'
import { formatScanDiagnostic, summarizeScanDiagnostic } from '../src/diagnostic.ts'

const tall = { uri: 'content://test/1', width: 300, height: 600 }
const wide = { uri: 'content://test/2', width: 600, height: 300 }

test('repeated save signals produce one photo and preserve the session order', () => {
  const batch = [tall, wide, { ...tall }].reduce(appendPhoto, [])
  assert.deepEqual(batch, [tall, wide])
})

test('new prints go to the shorter column without moving existing prints', () => {
  const batch = [tall, wide, { uri: 'content://test/3', width: 0, height: 0 }]
  const [left, right] = distribute(batch)
  assert.deepEqual(left.map(item => item.photo), [tall])
  assert.deepEqual(right.map(item => item.photo), batch.slice(1))
  assert.deepEqual(right.map(item => item.ratio), [0.5, 1])
  assert.deepEqual(distribute([]), [[], []])
})

test('scan diagnostic summary pinpoints privacy isolation and filter drop-offs', () => {
  const base = {
    checkedAtMs: Date.UTC(2026, 11, 29, 5, 20),
    sdkInt: 35,
    hasFullAccess: true,
    hasPartialAccess: false,
    initialTimeMs: Date.UTC(2026, 11, 29, 5, 0),
    lastScanEndMs: Date.UTC(2026, 11, 29, 5, 19),
    ledgerCount: 0,
    expectedPath: 'Pictures/ShaftImages/',
    expectedOwner: 'ceui.pixiv',
    queryError: null,
    totalVisible: 0,
    recent10mCount: 0,
    inWindowCount: 0,
    pathMatchedCount: 0,
    ownerMatchedCount: 0,
    nameMatchedCount: 0,
    readyMatchedCount: 0,
    anyPathExactCount: 0,
    anyPathShaftLikeCount: 0,
    anyOwnerExactCount: 0,
    anyOwnerNullCount: 0,
    anyNameMatchedCount: 0,
    samples: [],
  }
  assert.match(summarizeScanDiagnostic(base), /0 张可见图片/)
  const ownerBlocked = {
    ...base,
    totalVisible: 5,
    recent10mCount: 2,
    inWindowCount: 2,
    pathMatchedCount: 2,
    anyPathExactCount: 2,
    anyPathShaftLikeCount: 2,
    anyOwnerNullCount: 2,
    samples: [
      {
        path: 'Pictures/ShaftImages/',
        owner: '(null)',
        nameShape: '<数字>_p<数字>.png',
        addedAtMs: Date.UTC(2026, 11, 29, 5, 18),
        dateAddedSec: 1798521480,
        inWindow: true,
        pathMatched: true,
        ownerMatched: false,
        nameMatched: false,
        ready: true,
        pending: false,
        sizeBytes: 2048,
      },
    ],
  }
  assert.match(summarizeScanDiagnostic(ownerBlocked), /来源包名均不是 ceui\.pixiv/)
  const text = formatScanDiagnostic(ownerBlocked)
  assert.match(text, /MediaStore 可见：5 张（近10分钟 2 张）/)
  assert.match(text, /窗口漏斗：窗口内 2 → 目录命中 2 → 来源命中 0 → 命名命中 0 → 可入库 0/)
  assert.match(text, /目录=Pictures\/ShaftImages\/｜来源=\(null\)｜形态=<数字>_p<数字>\.png/)
})

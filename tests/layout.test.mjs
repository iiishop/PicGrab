import test from 'node:test'
import assert from 'node:assert/strict'
import { appendPhoto, distribute } from '../src/layout.ts'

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

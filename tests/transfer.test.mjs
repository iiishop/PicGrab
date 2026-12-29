import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { validAddress } from '../src/native/computer.ts'

test('computer setting accepts only a single candidate Tailscale IPv4 address', () => {
  for (const address of ['100.64.1.2', '100.127.254.1']) assert.ok(validAddress(address))
  for (const value of ['', '100.63.1.2', '100.128.1.2', '100.100.100.100', '100.80.1.256',
    '100.064.1.2', '100.64.1.1:443', '100.64.1.1/path', 'example.org', '192.0.2.1']) {
    assert.equal(validAddress(value), false, value)
  }
})

test('only confirmed transfers advance progress and a failed item prevents completion', async () => {
  const server = await createServer({
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    const { TransferProgress } = await server.ssrLoadModule('/src/Transfer.tsx')
    const render = (waiting, sending, saved, failed) =>
      renderToStaticMarkup(createElement(TransferProgress, { waiting, sending, saved, failed }))
    assert.match(render(0, 0, 0, 0), /暂无传输任务/)
    const partial = render(2, 1, 4, 1)
    assert.match(partial, /4 \/ 8 张/)
    assert.match(partial, /<progress [^>]*max="8" value="4"/)
    assert.doesNotMatch(render(0, 0, 7, 1), /传输完成/)
    assert.match(render(0, 0, 8, 0), /传输完成/)
  } finally {
    await server.close()
  }
})

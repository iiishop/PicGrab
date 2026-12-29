# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/thumbnails.py with npm ci and Playwright Chromium installed."""

import os
import socket
import subprocess
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(page, url, entry):
    pending = []
    page.route("**/tile/*", lambda route: pending.append(route))
    page.goto(url)
    page.locator(".primary").click()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    page.evaluate("""async () => {
      const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
      const folder = (name,parentId=null) => s.createDirectory({name,parentId})
      const a = await folder('甲'), b = await folder('乙')
      const x = await folder('同名',a.id), y = await folder('同名',b.id)
      window.tile = i => ({
        entryId:i, mediaId:i, displayName:'tile'+i, width:200, height:200,
        uri:'data:image/svg+xml,'+encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">'+
          '<rect width="200" height="200" fill="hsl('+i*43+',70%,45%)"/>'+
          '<text x="70" y="110" font-size="44" fill="white">'+i+'</text></svg>')
      })
      window.rows = Array.from({length:80},(_,i)=>tile(i+1))
      rows[0].uri='/tile/cold'
      let n=0
      window.refreshRows=()=>s.simulateVisibility(++n,false)
      s.listDirectoryPhotos=async ({directoryId:id})=>({
        deferredCount:0, photos:structuredClone(id===null ? rows :
          id===x.id ? [{...tile(101),uri:'/tile/late'}] : id===y.id ? [tile(102)] : [])
      })
      refreshRows()
    }""")
    photos = page.locator(".photo")
    expect(photos).to_have_count(80)
    first = page.locator('[data-entry="1"]')
    frame = first.locator(".frame")

    def response():
        for _ in range(100):
            if pending:
                return pending.pop(0)
            page.wait_for_timeout(30)
        raise AssertionError("No image request")

    cold = response()
    page.wait_for_timeout(850)
    background = frame.evaluate("e=>getComputedStyle(e).backgroundColor")
    cold.abort()
    expect(first).to_contain_text("图片无法读取")
    page.evaluate("rows.pop(); refreshRows()")
    expect(photos).to_have_count(79)
    page.wait_for_timeout(250)
    retries = len(pending)
    if not retries:
        first.click()
    response().fulfill(
        content_type="image/svg+xml",
        body='<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="teal"/></svg>',
    )
    expect(first.locator("img")).to_have_js_property("naturalWidth", 200)
    session = page.context.new_cdp_session(page)

    def heap():
        session.send("HeapProfiler.collectGarbage")
        return session.send("Runtime.getHeapUsage")["usedSize"]

    before = heap()
    feed = page.locator(".scroll").first
    cached = first.locator("img").element_handle()
    for pos in [3800, 0, 1800]:
        feed.evaluate("(e,y)=>e.scrollTop=y", pos)
        page.wait_for_timeout(160)
    assert cached.evaluate("e=>e.isConnected && e.naturalWidth === 200")
    assert not pending
    anchor = page.locator(f'[data-entry="{entry}"]')
    top = anchor.bounding_box()["y"]
    anchor.click()
    expect(page.locator(".viewer img")).to_have_attribute("alt", f"tile{entry}")
    page.locator(".viewer header button").first.click()
    expect(page.locator(".viewer")).to_have_count(0)
    assert abs(anchor.bounding_box()["y"] - top) < 1
    x = 100 if entry == 21 else 300
    count = 79
    for removed in [1, 1, 1, 1, 2, 2, 2]:
        page.evaluate("n=>{rows.splice(0,n);refreshRows()}", removed)
        count -= removed
        expect(photos).to_have_count(count)
        page.wait_for_timeout(160)
        expect(first).to_have_count(0)
        hit = page.evaluate(
            "x=>document.elementFromPoint(x,375).closest('.photo')?.dataset.entry", x
        )
        delta = anchor.bounding_box()["y"] - top
        print("preview", entry, "remaining", count, "delta", delta, "hit", hit)
        if count == 78:
            page.touchscreen.tap(x, 375)
            expect(page.locator(".viewer img")).to_have_attribute("alt", f"tile{entry}")
            page.locator(".viewer header button").first.click()
            expect(page.locator(".viewer")).to_have_count(0)
        assert hit == str(entry) and abs(delta) < 1
    shift = anchor.bounding_box()["y"] - top
    print(
        "cold",
        background,
        "automatic retries",
        retries,
        "anchor delta",
        shift,
        "JS heap bytes",
        before,
        heap(),
        flush=True,
    )
    page.evaluate(
        "id=>{rows.find(p=>p.entryId===id).storedUri='/tile/new';refreshRows()}", entry
    )
    changed = response()
    expect(anchor.locator("img")).to_have_attribute("src", "/tile/new")
    assert anchor.locator("img").evaluate("e=>!e.naturalWidth")
    page.evaluate(
        "id=>{rows.find(p=>p.entryId===id).storedUri=tile(121).uri;refreshRows()}",
        entry,
    )
    expect(anchor.locator("img")).to_have_js_property("naturalWidth", 200)
    changed.abort()
    page.wait_for_timeout(200)
    assert anchor.locator("img").evaluate(
        "e=>e.src===tile(121).uri && e.naturalWidth===200"
    )
    for name in ["甲", "同名"]:
        page.locator(".directory-strip button", has_text=name).click()
    late = response()
    for _ in range(2):
        page.get_by_label("上一级").click()
    for name in ["乙", "同名"]:
        page.locator(".directory-strip button", has_text=name).click()
    expect(photos.locator("img")).to_have_attribute("alt", "tile102")
    late.abort()
    page.wait_for_timeout(300)
    expect(photos.locator("img")).to_have_js_property("naturalWidth", 200)
    assert background != "rgb(255, 255, 255)"
    assert retries == 0
    assert abs(shift) < 1


if __name__ == "__main__":
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = subprocess.Popen(
        [
            "node",
            "node_modules/vite/bin/vite.js",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--strictPort",
        ],
        cwd=Path(__file__).resolve().parents[1],
    )
    try:
        deadline = time.monotonic() + 15
        while True:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=1):
                    break
            except OSError:
                if server.poll() is not None or time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(
                viewport={"width": 412, "height": 915},
                is_mobile=True,
                has_touch=True,
                record_video_dir=os.getenv("VIDEO_DIR"),
                record_video_size={"width": 412, "height": 915}
                if os.getenv("VIDEO_DIR")
                else None,
            )
            page.set_default_timeout(4000)
            try:
                for entry in [22, 21]:
                    page.emulate_media(
                        reduced_motion=os.getenv("REDUCED_MOTION", "no-preference")
                    )
                    exercise(page, f"http://127.0.0.1:{port}", entry)
                    page.unroute_all()
            finally:
                page.close()
                browser.close()
    finally:
        server.terminate()
        server.wait()

# /// script
# dependencies = ["playwright"]
# ///
"""Run with uv run tests/browser.py after installing Playwright Chromium and npm ci."""

import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(page):
    page.goto("http://127.0.0.1:5231")
    page.locator(".primary").click()
    page.locator(".selector").click()
    page.locator(".sheet .add").click()
    page.locator(".editor input").fill("Spring")
    page.locator(".editor .primary").click()
    expect(page.locator(".sheet")).to_have_count(0)
    expect(page.locator(".selector")).to_contain_text("Spring")
    page.evaluate("""async () => {
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="600"><rect width="500" height="600" fill="teal"/></svg>'
        window.save = i => store.simulateSave({
            mediaId:i, addedAtMs:Date.now(), width:500, height:600,
            uri:'data:image/svg+xml,'+encodeURIComponent(svg), displayName:'test'+i
        })
        for(let i=1; i<=12; i++) save(i)
        save(12)
        window.calls = 0
        store.excludePhoto = async () => {
            calls++
            await new Promise(resolve => window.finish = resolve)
            throw Error('模拟失败')
        }
    }""")
    expect(page.locator("figure")).to_have_count(12)
    page.locator(".scroll").first.evaluate("node => node.scrollTop = 360")
    page.wait_for_function("document.querySelector('.scroll').scrollTop === 360")
    page.evaluate("requestAnimationFrame(()=>requestAnimationFrame(()=>save(13)))")
    page.get_by_text("有 1 张新图").click()
    expect(page.locator("figure")).to_have_count(13)
    session = page.context.new_cdp_session(page)
    session.send(
        "Input.dispatchTouchEvent",
        {"type": "touchStart", "touchPoints": [{"x": 90, "y": 220}]},
    )
    expect(page.locator(".drop")).to_be_visible()
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    expect(page.locator(".safe")).to_contain_text("点选去处")
    page.locator(".drop").click()
    expect(page.locator(".safe")).to_contain_text("正在隐藏")
    page.locator(".drop").click()
    page.evaluate("finish()")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.get_by_role("alert")).to_contain_text("模拟失败")
    assert page.evaluate("calls") == 1
    expect(page.locator("figure")).to_have_count(13)
    expect(page.locator("aside")).to_have_count(0)


if __name__ == "__main__":
    server = subprocess.Popen(
        [
            "node",
            "node_modules/vite/bin/vite.js",
            "--host",
            "127.0.0.1",
            "--port",
            "5231",
            "--strictPort",
        ],
        cwd=Path(__file__).resolve().parents[1],
    )
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            exercise(
                browser.new_page(
                    viewport={"width": 412, "height": 915},
                    device_scale_factor=2.625,
                    has_touch=True,
                    is_mobile=True,
                )
            )
            browser.close()
    finally:
        server.terminate()
        server.wait()

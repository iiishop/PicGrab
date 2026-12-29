# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/dock.py [video-directory] · Chromium touch input, synthetic images."""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(page):
    page.goto("http://127.0.0.1:5232")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async () => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        const names = ['星海','山岚','云间','夏日','月光','花火','青空','冬雪','晨曦','湖畔','夜景','风铃','森林','海岸','小径','雨季']
        window.add = async n => {
            await s.importDirectories({paths:names.slice(0,n)})
            if(n>6) { s.simulateVisibility(1,false); s.simulateVisibility(1,true) }
        }
        await add(6)
        for(let i=1;i<=8;i++){
          const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="hsl('+i*42+',48%,53%)"/><stop offset="1" stop-color="#fee3c2"/></linearGradient></defs><rect width="200" height="240" fill="url(#sky)"/><circle cx="'+(40+i*14)+'" cy="80" r="30" fill="#fff6d7"/><path d="M0 170L84 110L200 176V240H0Z" fill="#253456" opacity=".52"/><path d="M0 210L160 135L200 160V240H0Z" fill="#263049"/></svg>'
          s.simulateSave({mediaId:i, addedAtMs:Date.now(), width:200, height:240,
            uri:'data:image/svg+xml,'+encodeURIComponent(svg),displayName:'sample'+i})
        }
        const dot = document.createElement('div')
        dot.style.cssText='position:fixed;width:27px;height:27px;border-radius:50%;border:2px solid white;box-shadow:0 0 6px #0006;background:#fe923bab;pointer-events:none;z-index:100;display:none'
        document.body.append(dot)
        for(const type of ['pointerdown','pointermove','pointerup','pointercancel'])
          window.addEventListener(type,e=>{
            dot.style.display=['pointerup','pointercancel'].includes(type)?'none':'block'
            dot.style.left=e.clientX-13+'px'
            dot.style.top=e.clientY-13+'px'
          },true)
    }""")
    page.locator(".primary").click()
    session = page.context.new_cdp_session(page)
    pause = page.wait_for_timeout
    hit = page.locator(".dock-item.hit")
    dots = page.locator(".drop[aria-label='…']")
    last = (0, 0)

    def send(kind, xy=None):
        nonlocal last
        if xy:
            last = xy
        session.send("Input.dispatchTouchEvent", {"type": "touch" + kind,
                     "touchPoints": [{"x": xy[0], "y": xy[1]}] if xy else []})

    def move(x, y, steps=1):
        a, b = last
        for i in range(1, steps+1):
            send("Move", (a+(x-a)*i/steps, b+(y-b)*i/steps))

    def load(n):
        page.evaluate("n=>add(n)", n)

    def start(n):
        expect(page.locator(".directory-strip button")).to_have_count(n+1)
        send("Start", (378, 310))
        expect(page.locator(".spoke")).to_have_count(7)
        pause(520)
        if n > 6:
            expect(dots).to_have_count(1)
            move(335, 380, 8)

    def finish(kind="End"):
        send(kind)
        expect(page.locator(".sort")).to_have_count(0)
        pause(350)

    pause(450)
    start(6)
    expect(dots).to_have_count(0)
    finish("Cancel")
    load(7)
    start(7)
    pause(400)
    expect(hit).to_have_count(0)
    finish()
    start(7)
    pause(420)
    move(188, 380, 10)
    for y, name in [(200, "星海"), (560, "青空")]:
        move(271, y, 15)
        expect(hit).to_have_count(0)
        move(349, y, 7)
        expect(hit).to_have_text(name)
        pause(250)
        move(188, 380, 10)
    finish("Cancel")
    start(7)
    pause(370)
    move(95, 385, 12)
    move(194, 228, 8)
    expect(page.locator(".drop.hit")).to_have_attribute("aria-label", "星海")
    finish("Cancel")
    start(7)
    pause(400)
    move(340, 200, 10)
    move(341, 560, 55)
    move(340, 320, 34)
    expect(hit).to_have_text("云间")
    sizes = page.locator(".dock-item").evaluate_all("els=>els.map(e=>e.getBoundingClientRect().width)")
    assert sizes[2] > sizes[1] > sizes[0] > 138
    assert abs(hit.bounding_box()["x"] + sizes[2] - 412) < 1
    pause(300)
    finish("Cancel")
    start(7)
    shade = page.locator(".dock-shade")
    for _ in range(2):
        pause(62)
        opening = float(shade.evaluate("e=>e.style.opacity"))
        assert 0 < opening < 1
        move(106, 380)
        pause(58)
        closing = float(shade.evaluate("e=>e.style.opacity"))
        assert 0 < closing < 1
        move(335, 380)
    pause(390)
    move(345, 500, 12)
    expect(hit).to_have_text("花火")
    finish()
    expect(page.locator("aside")).to_contain_text("花火")
    pause(650)
    load(16)
    start(16)
    pause(440)
    move(354, 741, 24)
    expect(hit).to_have_text("雨季")
    move(350, 90, 26)
    expect(hit).to_have_text("花火")
    move(354, 741, 26)
    expect(hit).to_have_text("雨季")
    pause(350)
    finish()
    expect(page.locator("aside")).to_contain_text("雨季")
    expect(page.locator(".photo")).to_have_count(6)
    pause(580)


if __name__ == "__main__":
    server = subprocess.Popen(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                               "--port", "5232", "--strictPort"], cwd=Path(__file__).resolve().parents[1])
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            size = {"width": 412, "height": 915}
            video = {"record_video_dir": sys.argv[1], "record_video_size": size} if len(sys.argv) > 1 else {}
            page = browser.new_page(viewport=size, has_touch=True, is_mobile=True, **video)
            page.set_default_timeout(4500)
            try:
                exercise(page)
            finally:
                page.close()
                browser.close()
    finally:
        server.terminate()
        server.wait()

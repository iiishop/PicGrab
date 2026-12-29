# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/dock.py [video-directory] · Chromium touch input, synthetic images."""
import socket
import time
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(page, reduced=False, children=False, batch=False):
    page.goto("http://127.0.0.1:5232")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async ([children,batch]) => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        const names = ['星海','山岚','云间','夏日','月光','花火','青空','冬雪','晨曦','湖畔','夜景','风铃','森林','海岸','小径','雨季']
        window.add = async n => {
            await s.importDirectories({paths:names.slice(0,n)})
            if(n>6) { s.simulateVisibility(1,false); s.simulateVisibility(1,true) }
        }
        if (children) {
            await s.importDirectories({paths:['甲/头像/甲/头像','甲/头像/乙/头像']})
            window.store = s
            window.calls = []
            const sort = s.sortPhoto
            s.sortPhoto = o => { calls.push(o); return sort(o) }
        } else await add(6)
        for(let i=1;i<=(batch ? 18 : 8);i++){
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
    }""", [children, batch])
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

    def check_row(name, y):
        expect(hit).to_have_text(name)
        box = hit.bounding_box()
        center = box["y"] + box["height"] / 2
        assert abs(center - y) < 1, (name, center, y)
        assert box["width"] > 138 and abs(box["x"] + box["width"] - 412) < 1
        if reduced:
            mini = page.locator(".safe > .mini").bounding_box()
            assert mini["x"] + mini["width"] < dots.bounding_box()["x"]
        if name == "云间" and len(sys.argv) > 1:
            mode = "reduced" if reduced else "default"
            page.screenshot(path=Path(sys.argv[1]) / f"dock-{mode}.png")

    if children:
        def begin(name, count, right=False):
            expect(page.locator(".directory-strip button")).to_have_count(count+1)
            box = page.locator(".photo").first.bounding_box()
            send("Start", (378, 310) if right else (box["x"] + box["width"]/2, box["y"] + box["height"]/2))
            expect(page.locator(".spoke")).to_have_count(count+1)
            pause(530)
            drop = page.locator(f'.drop[aria-label="{name}"]')
            rect = drop.bounding_box()
            x, y = rect["x"] + rect["width"]/2, rect["y"] + rect["height"]/2
            move(x, y, 1 if right else 6)
            return y

        def opened():
            expect(page.locator(".dock-shade")).to_have_css("opacity", "1")
            mini = page.locator(".safe > .mini").bounding_box()
            assert mini["x"] >= 0 and mini["x"] + mini["width"] < 274, mini
            expect(page.locator(".dock-item")).to_have_text(["头像"])
            expect(hit).to_have_count(0)

        def select(y):
            move(390, y, 9)
            expect(hit).to_have_text("头像")
            expect(page.locator(".drop.hit")).to_have_count(0)

        def add_paths(paths):
            page.evaluate("""async paths => {
                await store.importDirectories({paths})
                store.simulateVisibility(1,false)
                store.simulateVisibility(1,true)
            }""", paths)
            pause(400)

        pause(500)
        if batch:
            photos = page.locator(".photo")
            checked = page.locator(".photo[aria-pressed=true]")
            scroll = page.locator(".panel > .scroll").first
            expect(photos).to_have_count(18)
            page.get_by_text("多选", exact=True).tap()
            for i in [0, 1, 3, 4, 6]:
                photos.nth(i).tap()
                pause(150)
            expect(checked).to_have_count(5)
            selected = checked.evaluate_all("es=>es.map(e=>+e.dataset.entry)")
            scroll.evaluate("e=>e.scrollTo(0,500)")
            pause(400)

            def grab(target, count):
                rect = target.bounding_box()
                send("Start", (rect["x"]+rect["width"]/2, rect["y"]+rect["height"]/2))
                expect(page.locator(".safe")).to_be_visible()
                if count > 1:
                    expect(page.locator(".stack b")).to_have_text(str(count))
                    expect(page.locator(".stack img").first).to_have_attribute(
                        "src", target.locator("img").get_attribute("src"))
                pause(540)

            def drag_to(selector):
                rect = page.locator(selector).bounding_box()
                x, y = rect["x"]+rect["width"]/2, rect["y"]+rect["height"]/2
                move(x, y, 10)
                pause(440)
                return y

            grab(photos.nth(3), 5)
            drag_to(".drop.hide")
            move(208, 620, 12)
            expect(page.locator(".drop.hit")).to_have_count(0)
            finish()
            expect(checked).to_have_count(5)
            assert page.evaluate("calls.length") == 0
            grab(photos.nth(3), 5)
            drag_to(".drop.hide")
            y = drag_to('.drop[aria-label="甲"]')
            opened()
            select(y)
            pause(400)
            page.evaluate("""() => {
                const write = store.sortPhoto
                store.sortPhoto = async options => {
                    store.sortPhoto = write
                    await new Promise(resolve => window.confirmFirst = resolve)
                    return write(options)
                }
            }""")
            finish()
            expect(photos).to_have_count(13)
            expect(page.locator(".sort, aside")).to_have_count(0)
            expect(page.get_by_role("status")).to_contain_text("正在处理")
            scroll.evaluate("e=>e.scrollTo(0,300)")
            pause(300)
            assert scroll.evaluate("e=>e.scrollTop") == 300
            grab(photos.nth(2), 1)
            finish("Cancel")
            scroll.evaluate("e=>e.scrollTo(0,500)")
            pause(300)
            page.evaluate("confirmFirst()")
            expect(page.locator("aside")).to_contain_text("5 张已归档")
            expect(checked).to_have_count(0)
            assert sorted(page.evaluate("calls.map(c=>c.entryId)")) == sorted(selected)
            assert page.evaluate("calls.every(c=>c.targetDirectoryId===2 && c.viaDirectoryId===1)")
            assert page.evaluate("async()=> (await store.listDirectoryPhotos({directoryId:1})).photos.length") == 0
            assert page.evaluate("async()=> (await store.listDirectoryPhotos({directoryId:2})).photos.length") == 5
            page.get_by_text("撤销", exact=True).tap()
            expect(photos).to_have_count(18)
            pause(620)
            assert scroll.evaluate("e=>e.scrollTop") == 500
            assert page.evaluate("async()=> (await store.listDirectories()).directories.every(d=>!d.photoCount)")

            page.get_by_text("多选", exact=True).tap()
            for i in [3, 4]:
                photos.nth(i).tap()
            grab(photos.nth(3), 2)
            drag_to(".top-zone.delete")
            expect(page.locator(".destination")).to_contain_text("仅从应用移除 2 张")
            finish("Cancel")
            expect(checked).to_have_count(2)
            page.evaluate("""() => {
                const copy = store.duplicatePhotoToRoot
                window.copies = []
                store.duplicatePhotoToRoot = o => {
                    copies.push(o.entryId)
                    if (copies.length === 2) throw Error("synthetic failure")
                    return copy(o)
                }
            }""")
            grab(photos.nth(3), 2)
            drag_to(".top-zone.copy")
            finish()
            expect(checked).to_have_count(1)
            expect(page.get_by_role("alert")).to_contain_text("成功 1 张，失败 1 张")
            checked.first.scroll_into_view_if_needed()
            grab(checked.first, 1)
            drag_to(".top-zone.copy")
            finish()
            expect(photos).to_have_count(20)
            assert page.evaluate("copies.length===3 && copies[0]!==copies[1] && copies[1]===copies[2]")

            add_paths(["乙", "丙", "丁", "戊", "己", "庚"])
            page.get_by_text("多选", exact=True).tap()
            for i in range(12):
                photos.nth(i).tap()
            scroll.evaluate("e=>e.scrollTo(0,500)")
            pause(350)
            grab(photos.nth(3), 12)
            drag_to('.drop[aria-label="…"]')
            expect(page.locator(".dock-item")).to_have_count(7)
            finish()
            expect(checked).to_have_count(12)
            grab(photos.nth(3), 12)
            drag_to(".drop.hide")
            finish()
            expect(photos).to_have_count(8)
            page.get_by_text("撤销", exact=True).first.tap()
            expect(photos).to_have_count(20)
            return

        begin("甲", 1)
        opened()
        expect(page.locator(".drop.hit")).to_have_attribute("aria-label", "甲")
        finish()
        expect(page.locator(".photo")).to_have_count(7)
        y = begin("甲", 1)
        opened()
        select(y)
        expect(page.locator(".destination span")).to_have_text("甲")
        finish()
        expect(page.locator(".photo")).to_have_count(6)
        expect(page.locator("aside")).to_contain_text("甲/头像")
        assert page.evaluate("calls.length") == 2
        page.locator("aside").get_by_text("撤销").first.click()
        expect(page.locator(".photo")).to_have_count(7)
        add_paths(["乙/头像/甲/头像", "乙/头像/乙/头像", "丙"])
        y = begin("乙", 3)
        opened()
        select(y)
        finish()
        expect(page.locator("aside")).to_contain_text("乙/头像")
        y = begin("甲", 3)
        opened()
        move(234, y, 6)
        expect(page.locator(".hit")).to_have_count(0)
        finish()
        y = begin("甲", 3)
        pause(55)
        move(30, y)
        expect(page.locator(".dock-shade")).to_have_css("opacity", "0")
        move(218, y, 6)
        opened()
        select(y)
        finish("Cancel")
        assert page.evaluate("calls.length") == 3
        expect(page.locator(".photo")).to_have_count(6)
        y = begin("乙", 3, right=True)
        opened()
        expect(page.locator(".drop.hit")).to_have_attribute("aria-label", "乙")
        finish()
        expect(page.locator("aside")).to_contain_text("已归档到 乙")
        assert page.evaluate("calls.at(-1).viaDirectoryId == null")
        page.locator("aside").get_by_text("撤销").first.click()
        expect(page.locator(".photo")).to_have_count(6)
        add_paths([f"丙/子目录{i}" for i in range(16)])
        begin("丙", 3, right=True)
        expect(page.locator(".dock-shade")).to_have_css("opacity", "1")
        for edge, name in [(741, "子目录15"), (90, "子目录0")]:
            move(350, edge, 8)
            expect(hit).to_have_text(name)
        finish("Cancel")
        assert page.evaluate("calls.length") == 4
        # Enter a deep scope, then choose between identically named grandchildren.
        page.locator("[data-folder]").filter(has_text="乙").click()
        page.locator("[data-folder]").filter(has_text="头像").click()
        pause(500)
        y = begin("乙", 2)
        opened()
        select(y)
        finish()
        expect(page.locator("aside")).to_contain_text("乙/头像/乙/头像")
        assert page.evaluate("calls.length") == 5
        return

    def middle_row():
        load(7)
        start(7)
        pause(500)
        expect(hit).to_have_count(0)
        finish()
        expect(page.locator(".photo")).to_have_count(8)
        for x in (320, 370, 374):
            start(7)
            move(300, 380, 6)
            pause(500)
            move(x, 380, 8)
            check_row("夏日", 380)
            finish()
            expect(page.locator(".photo")).to_have_count(7)
            expect(page.locator("aside")).to_contain_text("夏日")
            # Undo also resets the frequency order for the next coordinate.
            page.locator("aside").get_by_text("撤销").click()
            expect(page.locator(".photo")).to_have_count(8)

    if reduced:
        middle_row()
        start(7)
        expect(page.locator(".dock-shade")).to_have_css("opacity", "1")
        for y, name in [(320, "云间"), (200, "星海"), (560, "青空")]:
            move(340, y, 5)
            check_row(name, y)
        finish("Cancel")
        load(16)
        start(16)
        for edge, center, name in [(741, 714, "雨季"), (90, 114, "星海")]:
            move(350, edge, 8)
            expect(hit).to_have_text(name)
            page.wait_for_function("""y => {
                const r = document.querySelector('.dock-item.hit')?.getBoundingClientRect()
                return r && Math.abs(r.y + r.height / 2 - y) < 1
            }""", arg=center)
            check_row(name, center)
        finish("Cancel")
        expect(page.locator(".photo")).to_have_count(8)
        return

    pause(450)
    start(6)
    expect(dots).to_have_count(0)
    finish("Cancel")
    middle_row()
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
    check_row("云间", 320)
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
    # Eleven visible rows and up to three partial/overscan slots at 915px.
    # The last row must reuse a slot, then still submit its own folder.
    assert page.locator(".dock-item").count() <= 14
    assert page.locator(".dock-lines path").count() == page.locator(".dock-item").count()
    pause(440)
    move(354, 741, 24)
    expect(hit).to_have_text("雨季")
    move(350, 90, 26)
    expect(hit).to_have_text("花火")
    move(354, 741, 26)
    expect(hit).to_have_text("雨季")
    expect(page.locator(".hit")).to_have_count(1)
    pause(350)
    finish()
    expect(page.locator("aside")).to_contain_text("雨季")
    expect(page.locator(".photo")).to_have_count(6)
    pause(580)


if __name__ == "__main__":
    server = subprocess.Popen(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                               "--port", "5232", "--strictPort"], cwd=Path(__file__).resolve().parents[1])
    try:
        deadline = time.monotonic() + 10
        while True:
            try:
                with socket.create_connection(("127.0.0.1", 5232), timeout=1):
                    break
            except OSError:
                if server.poll() is not None or time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            size = {"width": 412, "height": 915}
            video = {"record_video_dir": sys.argv[1], "record_video_size": size} if len(sys.argv) > 1 else {}
            try:
                for children, reduced, batch in [(True, False, True), (True, False, False), (True, True, False),
                                                  (False, True, False), (False, False, False)]:
                    page = browser.new_page(viewport=size, has_touch=True, is_mobile=True,
                                            reduced_motion="reduce" if reduced else "no-preference",
                                            **({} if reduced else video))
                    page.set_default_timeout(4500)
                    exercise(page, reduced, children, batch)
                    page.close()
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait()

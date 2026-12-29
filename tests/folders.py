# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/folders.py [video-directory] · synthetic touch gestures."""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(page):
    page.goto("http://127.0.0.1:5233")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async () => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        await s.importDirectories({paths:['星海','风景','收藏','星海/夜空/流星','收藏/星海/夜空',
          '风景/星海/山谷','冬雪','青空','山岚','雨季','晨曦','森林','月光','湖畔']})
        const original = s.initialize
        s.initialize = async options => {
          await original(options)
          const dirs = (await s.listDirectories()).directories
          for (const [index,path] of ['星海/夜空','收藏/星海/夜空','风景/星海/山谷'].entries()) {
            const mediaId = index + 1
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 180"><rect width="160" height="180" fill="'+['#294572','#8872a3','#299485'][index]+'"/><circle cx="102" cy="54" r="26" fill="#fff3c3"/><path d="M0 134L55 62L160 170V180H0Z" fill="#182945"/></svg>'
            s.simulateSave({mediaId, addedAtMs:Date.now(), width:160, height:180,
              uri:'data:image/svg+xml,'+encodeURIComponent(svg),displayName:'same.png'})
            for (const d of dirs.filter(d => path===d.relativePath || path.startsWith(d.relativePath+'/')))
              await s.sortPhoto({mediaId,targetDirectoryId:d.id})
          }
          return s.bootstrap()
        }
        const dot = document.createElement('div')
        dot.style.cssText='position:fixed;width:26px;height:26px;border-radius:50%;border:2px solid white;box-shadow:0 0 6px #0006;background:#fe923bab;pointer-events:none;z-index:100;display:none'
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
    strip = page.locator(".directory-strip")
    back = page.get_by_label("上一级", exact=True)
    dialog = page.get_by_role("dialog")

    def folder(name):
        return strip.locator("button").filter(has_text=name)

    def send(kind, point=None):
        session.send("Input.dispatchTouchEvent", {"type": "touch" + kind,
                     "touchPoints": [{"x": point[0], "y": point[1]}] if point else []})

    def center(el):
        b = el.bounding_box()
        return b['x'] + b['width']/2, b['y'] + b['height']/2

    def drag(name, target, end="End"):
        x, y = center(folder(name))
        send("Start", (x, y))
        pause(540)
        expect(page.locator(".folder-ghost")).to_be_visible()
        a, b = target if isinstance(target, tuple) else center(target)
        for i in range(1, 13):
            send("Move", (x+(a-x)*i/12, y+(b-y)*i/12))
        pause(390)
        if not isinstance(target, tuple):
            expect(page.locator(".folder-hit")).to_have_count(1)
        send(end)
        pause(350)

    expect(folder("星海")).to_be_visible()
    expect(page.locator(".news")).to_have_count(0)
    drag("星海", folder("收藏"))
    dialog.get_by_text("取消", exact=True).tap()
    drag("星海", folder("收藏"))
    dialog.get_by_text("合并", exact=True).tap()
    expect(folder("星海")).to_have_count(0)
    folder("收藏").tap()
    drag("星海", back)
    expect(folder("星海")).to_have_count(0)
    back.tap()
    drag("星海", folder("风景"))
    dialog.get_by_text("替换", exact=True).tap()
    dialog.get_by_text("确认替换", exact=True).tap()
    folder("风景").tap()
    expect(folder("替换备份")).to_be_visible()
    folder("星海").tap()
    folder("夜空").tap()
    expect(folder("流星")).to_be_visible()
    expect(page.locator(".photo")).to_have_count(2)
    pause(550)
    for _ in range(3):
        back.tap()
    drag("收藏", folder("风景"), "Cancel")
    drag("收藏", (210, 370))
    drag("收藏", folder("风景"))
    expect(folder("收藏")).to_have_count(0)
    page.locator("nav").get_by_text("文件夹").tap()
    page.get_by_label("搜索全部文件夹").fill("夜空")
    moved = page.locator(".directory-item").filter(has_text="风景/星海")
    expect(moved).to_contain_text("2 张")
    page.locator("nav").get_by_text("分拣").tap()
    drag("风景", (409, center(folder("风景"))[1]), "Cancel")
    assert strip.evaluate("e=>e.scrollLeft") > 30
    strip.evaluate("e=>e.scrollLeft=0")
    x, y = center(folder("冬雪"))
    send("Start", (x, y))
    for i in range(1, 11):
        send("Move", (x-14*i, y))
    send("End")
    assert strip.evaluate("e=>e.scrollLeft") > 30
    expect(page.locator(".directory-path")).to_have_text("根目录")


def exercise_browser(page):
    page.set_default_timeout(4500)
    page.goto("http://127.0.0.1:5233")
    page.locator(".primary").click()
    page.evaluate("""async () => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        await s.importDirectories({paths:['甲/头像','乙/头像',
            ...Array.from({length:48}, (_,i) => '素材'+i+'/插画')]})
        const dirs = (await s.listDirectories()).directories
        for (let mediaId=1; mediaId<=22; mediaId++) {
            s.simulateSave({mediaId, addedAtMs:Date.now(), width:160, height:180,
                uri:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="180"/>'),
                displayName:'image'+mediaId})
            if (mediaId <= 2) {
                const parent = mediaId===1 ? '甲' : '乙'
                for (const path of [parent, parent+'/头像'])
                    await s.sortPhoto({mediaId,targetDirectoryId:dirs.find(d=>d.relativePath===path).id})
            }
        }
        window.enqueues = 0
        const hook = window.__picgrabMockTransfer
        const enqueue = hook.enqueue
        hook.enqueue = (...args) => { window.enqueues++; return enqueue(...args) }
    }""")
    expect(page.locator(".photo")).to_have_count(20)
    feed = page.locator(".scroll").first
    feed.evaluate("e=>e.scrollTop=360")
    nav = page.locator("nav")
    folders = nav.get_by_text("文件夹", exact=True)
    folders.tap()
    listing = page.locator(".directory-list")
    search = page.get_by_label("搜索全部文件夹")
    expect(listing.locator(".directory-item")).to_have_count(50)
    top = listing.evaluate("e=>e.scrollTop=e.scrollHeight-e.clientHeight")
    assert top > 1000
    page.get_by_label("浏览 素材47 的子目录", exact=True).tap()
    expect(listing).to_contain_text("插画")
    page.keyboard.press("Escape")
    assert listing.evaluate("e=>e.scrollTop") == top
    search.fill("素材")
    listing.evaluate("e=>e.scrollTop=840")
    listing.locator(".directory-item").filter(has_text="素材15").locator("button").first.tap()
    expect(page.locator(".directory-path")).to_have_text("素材15")
    page.get_by_text("‹ 文件夹", exact=True).tap()
    expect(search).to_have_value("素材")
    assert listing.evaluate("e=>e.scrollTop") == 840
    search.fill("像")
    rows = listing.locator(".directory-item")
    expect(rows).to_have_count(2)
    for parent, media in [("乙", 2), ("甲", 1)]:
        row = rows.filter(has_text=parent)
        expect(row).to_contain_text("1 张")
        row.tap()
        expect(page.locator(".directory-path")).to_have_text(parent + "/头像")
        expect(page.locator(".photo")).to_have_count(1)
        expect(page.get_by_alt_text("image"+str(media), exact=True)).to_be_visible()
        page.evaluate("window.dispatchEvent(new Event('picgrab-back', {cancelable:true}))")
        expect(search).to_have_value("像")
    page.get_by_text("取消", exact=True).tap()
    assert listing.evaluate("e=>e.scrollTop") == top
    nav.get_by_text("分拣", exact=True).tap()
    expect(page.locator(".photo")).to_have_count(20)
    assert feed.evaluate("e=>e.scrollTop") == 360
    assert page.evaluate("enqueues") == 0

    folders.tap()
    search.fill("头像")
    rows.filter(has_text="甲").locator("button").first.tap()
    page.get_by_text("＋ 新建").tap()
    page.locator(".editor input").fill("精选")
    page.locator(".editor .primary").tap()
    page.locator(".photo").tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="精选").tap()
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".directory-strip")).to_contain_text("精选1")
    folders.tap()
    expect(rows.filter(has_text="甲")).to_contain_text("0 张")
    search.fill("精选")
    expect(rows).to_contain_text("甲/头像")
    expect(rows).to_contain_text("1 张")
    rows.tap()
    expect(page.locator(".photo").get_by_alt_text("image1", exact=True)).to_be_visible()
    nav.get_by_text("分拣", exact=True).tap()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    assert feed.evaluate("e=>e.scrollTop") == 360
    page.close()


if __name__ == "__main__":
    server = subprocess.Popen(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                               "--port", "5233", "--strictPort"], cwd=Path(__file__).resolve().parents[1])
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            size = {"width": 412, "height": 915}
            video = {"record_video_dir": sys.argv[1], "record_video_size": size} if len(sys.argv) > 1 else {}
            try:
                page = browser.new_page(viewport=size, has_touch=True, is_mobile=True, **video)
                page.set_default_timeout(4500)
                exercise_browser(browser.new_page(viewport=size, has_touch=True, is_mobile=True))
                exercise(page)
                page.close()
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait()

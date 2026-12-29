# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/page_layout.py [evidence-directory]"""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def visible_text(label, word):
    # Check the glyph range against every clipping ancestor, including the strip.
    assert label.evaluate("""(el, word) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
            const text = walker.currentNode
            const pos = text.data.indexOf(word)
            if (pos < 0) continue
            const range = document.createRange()
            range.setStart(text, pos)
            range.setEnd(text, pos + word.length)
            const box = range.getBoundingClientRect()
            if (!box.width || box.left < 0 || box.right > innerWidth) continue
            for (let p = text.parentElement; p; p = p.parentElement) {
                const style = getComputedStyle(p)
                if (style.overflowX === 'visible') continue
                const clip = p.getBoundingClientRect()
                const dots = style.textOverflow === 'ellipsis' && p.scrollWidth > p.clientWidth
                const end = clip.right - (dots ? parseFloat(style.fontSize) : 0)
                if (box.left < clip.left - 1 || box.right > end + 1) return false
            }
            return true
        }
        return false
    }""", word), word


def check_destinations(page, output, case):
    common = "山海旅行摄影素材与自然生态观察记录精选集"
    words = {"prefix": ["白鹭", "黑熊"], "suffix": ["海岸", "森林"],
             "parent": ["春季", "秋季"]}[case]
    if case == "parent":
        parents = [common + word for word in words]
        names = ["收藏", "收藏"]
    else:
        parents = [common + "春季/收藏"] * 2
        names = [word + common if case == "prefix" else common + word for word in words]
    paths = [parent + "/" + name for parent, name in zip(parents, names)]
    page.goto("http://127.0.0.1:6107")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async paths => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        await s.importDirectories({paths})
        const init = s.initialize
        s.initialize = async opts => {
            await init(opts)
            const dirs = (await s.listDirectories()).directories
            for (let n = 0; n < 4; n++) {
                const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="180"><rect width="160" height="180" fill="teal"/></svg>'
                s.simulateSave({mediaId:n+1, addedAtMs:Date.now(), width:160, height:180,
                    uri:'data:image/svg+xml,'+encodeURIComponent(svg), displayName:'test'+n})
                for(const d of dirs.filter(d=>paths[n%2].startsWith(d.relativePath+'/')))
                    await s.sortPhoto({mediaId:n+1,targetDirectoryId:d.id})
            }
            return s.bootstrap()
        }
    }""", paths)
    page.locator(".primary").tap()
    title = page.locator(".directory-path")

    def snap(name):
        if output:
            page.screenshot(path=output / f"{case}-{name}.png")

    def enter(i):
        page.locator("nav").get_by_text("文件夹").tap()
        page.get_by_label("搜索全部文件夹").fill(parents[i].split("/")[-1])
        page.locator(".directory-item").filter(has_text=parents[i].split("/")[0]).locator("button").first.tap()
        expect(title).to_have_text(parents[i])

    for i, word in enumerate(words):
        if i == 0 or case == "parent":
            enter(i)
        button = page.locator(".directory-strip button").filter(has_text=names[i])
        button.scroll_into_view_if_needed()
        visible_text(title if case == "parent" else button, word)
        snap(f"strip{i}")
        button.tap()
        expect(title).to_have_text(paths[i])
        visible_text(title, word)
        snap(f"title{i}")
        page.get_by_label("上一级", exact=True).tap()
        expect(title).to_have_text(parents[i])

    for i in (1, 0):
        if i == 0 and case == "parent":
            enter(i)
        page.locator(".photo").first.tap()
        page.locator(".viewer").get_by_text("分拣").tap()
        page.locator(".safe .row").filter(has_text=names[i]).tap()
        expect(page.locator(".sort")).to_have_count(0)

    page.get_by_text("2 笔").tap()
    rows = page.locator("aside > div")
    expect(rows).to_have_count(2)
    for i, word in enumerate(words):
        expect(rows.nth(i)).to_contain_text("已归档到 " + paths[i])
        visible_text(rows.nth(i), word)
        visible_text(rows.nth(i), "撤销")
    if output:
        page.wait_for_timeout(650)
    snap("receipts")
    for word in words:
        rows.filter(has_text=word).get_by_text("撤销").tap()
    expect(rows).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(2 if case == "parent" else 4)
    if case == "parent":
        enter(1)
        expect(page.locator(".photo")).to_have_count(2)
    print(case, words, "visible and undone")


def exercise(page, output):
    page.goto("http://127.0.0.1:6107")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async () => {
        const {picGrabStore:s} = await import('/src/native/picgrabPlugin.ts')
        const branch = '山海旅行摄影素材与自然生态观察记录精选集'
        const path = branch+'春季/收藏'
        await s.importDirectories({paths:[path+'/'+branch+'海岸',path+'/'+branch+'森林',
            branch+'秋季/收藏/山谷']})
        const init = s.initialize
        const list = s.listDirectories
        s.listDirectories = async () => {
            const result = await list()
            for (const d of result.directories)
                if (d.name.endsWith('海岸')) d.photoCount = 123456
            return result
        }
        s.initialize = async opts => {
            await init(opts)
            const dirs = (await list()).directories
            for(let i=1;i<=12;i++){
                const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="180"><rect width="160" height="180" fill="'+['#294572','#8872a3','#299485'][i%3]+'"/><circle cx="102" cy="54" r="26" fill="#fff3c3"/><path d="M0 134L55 62L160 170V180H0Z" fill="#182945"/></svg>'
                s.simulateSave({mediaId:i,addedAtMs:Date.now(),width:160,height:180,
                    uri:'data:image/svg+xml,'+encodeURIComponent(svg),displayName:'test'+i})
                for(const d of dirs.filter(d=>path===d.relativePath||path.startsWith(d.relativePath+'/')))
                    await s.sortPhoto({mediaId:i,targetDirectoryId:d.id})
            }
            const sort = s.sortPhoto
            let fail = true
            s.sortPhoto = async opts => {
                if (fail) {
                    fail = false
                    await new Promise(resolve=>window.finish=resolve)
                    throw Error('模拟失败')
                }
                return sort(opts)
            }
            return s.bootstrap()
        }
    }""")
    page.locator(".primary").tap()
    nav = page.locator("nav")
    search = page.get_by_label("搜索全部文件夹")
    title = page.locator(".directory-path")
    select = page.locator(".select-mode")
    photo = page.locator(".photo").first

    def capture(name):
        page.wait_for_timeout(900 if name == "receipt" else 500)
        if output:
            page.screenshot(path=output / (name + ".png"))
        if photo.is_visible():
            print(name, select.bounding_box()["x"], photo.bounding_box()["y"])

    def above(first, second):
        box = first.bounding_box()
        assert box["y"] + box["height"] <= second.bounding_box()["y"] + 0.5

    feed = page.locator(".directory-strip + .scroll")

    nav.get_by_text("文件夹").tap()
    search.fill("不存在")
    expect(page.get_by_text("没有匹配的文件夹")).to_be_visible()
    search.fill("收藏")
    rows = page.locator(".directory-item")
    expect(rows).to_have_count(2)
    capture("search")
    rows.filter(has_text="春季").locator("button").first.tap()
    expect(photo).to_be_visible()
    page.wait_for_timeout(2250)
    capture("open")
    start = photo.bounding_box()["y"]
    button_x = select.bounding_box()["x"]
    nav_y = nav.bounding_box()["y"]
    expect(title).to_contain_text("春季/收藏")
    coast = page.locator(".directory-strip button").filter(has_text="海岸")
    expect(coast).to_contain_text("123456")
    assert coast.bounding_box()["height"] >= 44
    assert coast.locator("small").evaluate("e=>e.getBoundingClientRect().right <= innerWidth")
    visible_text(title, "春季")
    visible_text(coast, "海岸")
    visible_text(coast, "123456")
    select.tap()
    photo.tap()
    expect(select).to_contain_text("1 张")
    capture("selected")
    assert photo.bounding_box()["y"] == start

    def sort():
        box = photo.bounding_box()
        page.mouse.move(box["x"]+50,box["y"]+50)
        page.mouse.down()
        expect(page.locator(".drop").first).to_be_visible()
        page.wait_for_timeout(500)
        target = page.locator(".spoke:has(.drop[aria-label*=海岸])").bounding_box()
        page.mouse.move(target["x"] + target["width"]/2, target["y"] + target["height"]/2, steps=8)
        expect(page.locator(".drop.hit")).to_be_visible()
        page.mouse.up()

    sort()
    expect(page.get_by_role("status")).to_contain_text("正在处理")
    capture("processing")
    assert select.bounding_box()["x"] == button_x
    assert photo.bounding_box()["y"] == start
    page.evaluate("finish()")
    alert = page.get_by_role("alert")
    expect(alert).to_be_visible()
    capture("failed")
    assert photo.bounding_box()["y"] == start
    above(feed, alert)
    above(alert, nav)
    assert nav.bounding_box()["y"] == nav_y
    alert.tap()
    sort()
    expect(page.locator("aside")).to_contain_text("已归档到")
    capture("receipt")
    above(feed, page.locator("aside"))
    above(page.locator("aside"), nav)
    expect(page.locator("aside")).to_contain_text("海岸")
    page.locator("aside").get_by_text("撤销").tap()
    expect(page.locator("aside")).to_have_count(0)
    page.locator("header:visible").get_by_text("文件夹").tap()
    expect(search).to_have_value("收藏")
    rows.filter(has_text="秋季").locator("button").first.tap()
    expect(title).to_contain_text("秋季/收藏")
    expect(page.get_by_text("本层还没有图片")).to_be_visible()
    page.get_by_text("返回文件夹").tap()
    expect(rows).to_have_count(2)


if __name__ == "__main__":
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    server = subprocess.Popen(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                               "--port", "6107", "--strictPort"], cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE)
    try:
        for line in server.stdout:
            if b"127.0.0.1:6107" in line:
                break
        else:
            raise RuntimeError("Vite failed")
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                for width, height in [(412, 915), (390, 844)]:
                    size = {"width": width, "height": height}
                    folder = output / str(width) if output else None
                    video = dict(record_video_dir=folder, record_video_size=size) if folder else {}
                    page = browser.new_page(viewport=size, is_mobile=True, has_touch=True, **video)
                    page.set_default_timeout(3500)
                    try:
                        exercise(page, folder)
                    finally:
                        page.close()
                    for case in ("prefix", "suffix", "parent"):
                        page = browser.new_page(viewport=size, is_mobile=True, has_touch=True,
                                                reduced_motion="reduce")
                        page.set_default_timeout(3500)
                        try:
                            check_destinations(page, folder, case)
                        finally:
                            page.close()
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait()

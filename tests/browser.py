# /// script
# dependencies = ["playwright"]
# ///
"""Run with uv run tests/browser.py after installing Playwright Chromium and npm ci."""

import socket
import time
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check_style(browser):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.goto("http://127.0.0.1:5231")
    card = page.locator(".welcome")
    action = card.locator(".primary")
    expect(card).to_have_css("border-radius", "24px")
    expect(card).to_have_css("padding", "32px")
    expect(action).to_have_css("background-color", "rgb(0, 113, 227)")
    assert set(
        action.evaluate("el => getComputedStyle(el).transitionDuration.split(', ')")
    ) == {"0.5s"}
    action.hover()
    expect(action).to_have_css("background-color", "rgb(0, 119, 237)")
    expect(action).to_have_css("transform", "matrix(1, 0, 0, 1, 0, -2)")
    field = card.locator("input[type=date]")
    before = field.bounding_box()
    page.keyboard.press("Tab")
    expect(field).to_be_focused()
    expect(field).to_have_css("outline-width", "2px")
    assert field.bounding_box() == before
    page.emulate_media(reduced_motion="reduce")
    expect(action).to_have_css("transition-duration", "0s")
    expect(action).to_have_css("transform", "none")
    action.click()
    expect(page.locator(".directory-path")).to_be_visible()
    expect(page.locator(".panel header").first).to_have_css("height", "48px")
    expect(page.locator("main")).to_have_css("max-width", "1080px")
    page.locator(".directory-strip button").first.click()
    expect(page.locator(".editor input")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(".editor")).to_have_count(0)
    expect(page.locator(".directory-strip button").first).to_be_focused()
    page.close()


def exercise(page):
    page.goto("http://127.0.0.1:5231")
    page.locator(".primary").click()
    expect(page.locator(".directory-path")).to_have_text("根目录")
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
        store.deferPhoto = async () => {
            calls++
            await new Promise(resolve => window.finish = resolve)
            throw Error('模拟失败')
        }
    }""")
    expect(page.locator("figure")).to_have_count(12)
    expect(page.locator(".photo").first).to_have_css("border-radius", "18px")
    page.locator(".scroll").first.evaluate("node => node.scrollTop = 360")
    page.wait_for_function("document.querySelector('.scroll').scrollTop === 360")
    page.evaluate("requestAnimationFrame(()=>requestAnimationFrame(()=>save(13)))")
    page.get_by_text("有 1 张新图").click()
    expect(page.locator("figure")).to_have_count(13)
    session = page.context.new_cdp_session(page)
    page.emulate_media(reduced_motion="reduce")

    def touch(kind, x=None, y=None):
        points = [] if x is None else [{"x": x, "y": y}]
        session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

    # Slight movement before the long press establishes capture on the inner frame.
    touch("touchStart", 40, 220)
    touch("touchMove", 41, 221)
    expect(page.locator(".drop")).to_be_visible()
    touch("touchMove", 60, 250)
    touch("touchMove", 154, 324)
    expect(page.locator(".drop.hit")).to_be_visible()
    curtain = page.locator(".selection-light")
    expect(curtain).to_have_css("transform", "none")
    expect(curtain).to_have_css("transition-duration", "0s")
    expect(curtain).to_contain_text("原图保留")
    touch("touchCancel")
    expect(curtain).to_have_count(0)
    expect(page.locator(".sort")).to_have_count(0)
    assert page.evaluate("calls") == 0

    touch("touchStart", 40, 220)
    touch("touchMove", 41, 221)
    expect(page.locator(".drop")).to_be_visible()
    touch("touchMove", 154, 324)
    expect(page.locator(".drop.hit")).to_be_visible()
    assert page.evaluate("calls") == 0
    touch("touchEnd")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.get_by_role("status")).to_contain_text("正在处理")
    assert page.evaluate("calls") == 1
    page.get_by_text("多选", exact=True).click()
    page.locator(".photo").first.click()
    expect(page.locator(".select-mode")).to_contain_text("1 张")
    page.locator(".select-mode").click()
    touch("touchStart", 154, 400)
    expect(page.locator(".spoke")).to_have_count(1)
    touch("touchCancel")
    expect(page.locator(".sort")).to_have_count(0)
    page.evaluate("finish()")
    expect(page.locator(".sort")).to_have_count(0)
    page.get_by_role("alert").click()
    page.evaluate("calls = 0")

    touch("touchStart", 90, 220)
    expect(page.locator(".drop")).to_be_visible()
    touch("touchEnd")
    expect(page.locator(".safe")).to_contain_text("点选去处")
    page.locator(".drop").click()
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.get_by_role("status")).to_contain_text("正在处理")
    expect(page.locator(".drop")).to_have_count(0)
    page.evaluate("finish()")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.get_by_role("alert")).to_contain_text("模拟失败")
    assert page.evaluate("calls") == 1
    expect(page.locator("figure")).to_have_count(13)
    expect(page.locator("aside")).to_have_count(0)
    page.evaluate("""async () => {
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        await store.createDirectory({parentId:null, name:'Sky'})
    }""")
    page.get_by_role("alert").click()
    page.emulate_media(reduced_motion="no-preference")
    touch("touchStart", 154, 400)
    expect(page.locator(".spoke")).to_have_count(2)
    touch("touchMove", 92, 321)
    expect(page.locator(".drop.hit")).to_have_attribute("aria-label", "Sky")
    top, bottom = page.locator(".spoke").evaluate_all("""nodes => nodes.map(node => {
        const m = new DOMMatrix(getComputedStyle(node).transform)
        return [m.m42, m.a]
    })""")
    assert top[0] < bottom[0] < 0 and top[1] > bottom[1] == 1
    expect(curtain).to_have_css("opacity", "1")
    expect(curtain).to_contain_text("根目录")
    expect(curtain).to_contain_text("Sky")
    expect(page.locator(".safe > header")).not_to_contain_text("松手归档到")
    expect(curtain).to_have_css("pointer-events", "none")
    touch("touchMove", 154, 475)
    expect(curtain).to_contain_text("原图保留")
    expect(curtain).not_to_contain_text("Sky")
    touch("touchMove", 92, 321)
    expect(curtain).to_contain_text("Sky")
    touch("touchMove", 154, 400)
    expect(page.locator(".drop.hit")).to_have_count(0)
    expect(curtain).to_have_css("opacity", "0")
    expect(page.locator(".cancel")).to_be_visible()
    touch("touchEnd")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator("figure")).to_have_count(13)
    assert page.evaluate("calls") == 1
    page.locator(".photo").first.click()
    expect(page.locator(".viewer")).to_have_css("background-color", "rgb(0, 0, 0)")
    page.keyboard.press("Escape")
    expect(page.locator(".viewer")).to_have_count(0)
    expect(page.locator(".directory-strip")).to_contain_text("Sky")
    expect(page.locator("nav button")).to_have_text(["分拣", "文件夹", "传输"])
    transfer = page.get_by_role("button", name="传输", exact=True)
    transfer.click()
    expect(transfer).to_have_attribute("aria-pressed", "true")
    expect(page.locator("nav [aria-pressed=true]")).to_have_css("color", "rgb(29, 29, 31)")
    expect(page.get_by_text("暂无传输任务")).to_be_visible()
    page.get_by_role("button", name="设置电脑", exact=True).click()
    field = page.get_by_label("电脑的 Tailscale IPv4 地址")
    field.fill("192.0.2.1")
    page.get_by_text("保存设置", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("IPv4")
    field.fill("100.101.102.103")
    page.get_by_text("保存设置", exact=True).click()
    expect(page.get_by_text("电脑未连接")).to_be_visible()
    page.get_by_text("修改电脑设置").click()
    field.fill("100.101.102.104")
    page.evaluate("window.dispatchEvent(new Event('picgrab-back', {cancelable:true}))")
    expect(page.get_by_text("100.101.102.103")).to_be_visible()
    page.locator("nav").get_by_role("button", name="分拣", exact=True).click()
    expect(page.locator(".directory-strip")).to_contain_text("Sky")
    transfer.click()
    page.get_by_text("修改电脑设置").click()
    page.get_by_text("移除地址").click()
    expect(page.get_by_text("尚未设置电脑")).to_be_visible()
    page.get_by_text("打开 Tailscale", exact=False).click()
    expect(page.get_by_role("alert")).to_contain_text("Android")
    page.keyboard.press("Escape")
    expect(page.locator(".directory-path")).to_be_visible()
    page.get_by_role("button", name="设置").click()
    page.get_by_role("button", name="运行扫描诊断").click()
    expect(page.locator(".diag-report")).to_contain_text("MediaStore 可见：13 张")
    expect(page.locator(".diag-report")).to_contain_text("窗口漏斗：窗口内 13")
    page.get_by_role("button", name="返回").click()
    expect(page.locator(".settings")).to_have_count(0)

    # Hold the ledger response to separate release feedback from confirmed arrival.
    page.evaluate("""async () => {
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        const archive = store.sortPhoto
        store.sortPhoto = async options => {
            await new Promise(resolve => window.ack = resolve)
            return archive(options)
        }
    }""")
    touch("touchStart", 154, 400)
    expect(page.locator(".spoke")).to_have_count(2)
    touch("touchMove", 92, 321)
    expect(curtain).to_contain_text("Sky")
    touch("touchEnd")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.get_by_role("status")).to_contain_text("正在处理")
    expect(page.locator("aside")).to_have_count(0)
    expect(page.locator(".trail, .arrival")).to_have_count(0)
    expect(page.locator(".gather")).to_have_count(0)
    page.evaluate("ack()")
    expect(page.locator(".gather")).to_have_count(1)
    expect(page.locator(".trail").first).to_have_css("pointer-events", "none")
    expect(page.locator(".arrival")).to_have_count(1)
    expect(page.locator("figure")).to_have_count(12)
    expect(page.locator(".sort-light, .departing")).to_have_count(0)


def sort_to(page, name):
    page.locator(".photo").first.click()
    page.locator(".viewer").get_by_text("分拣").click()
    page.locator(".safe .row").filter(has_text=name).click()
    expect(page.locator(".sort")).to_have_count(0)


def exercise_directories(page):
    page.goto("http://127.0.0.1:5231")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate("""async () => {
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        const paths = ['收藏/角色/甲/立绘','收藏/角色/乙/立绘']
        await store.importDirectories({paths})
        await store.importDirectories({paths})
        window.fixture = store
    }""")
    page.locator(".primary").click()
    for name in ("收藏", "角色"):
        page.locator(".directory-strip button").filter(has_text=name).click()
    for branch in ("甲", "乙"):
        page.locator(".directory-strip button").filter(has_text=branch).click()
        expect(page.locator(".directory-path")).to_have_text(f"收藏/角色/{branch}")
        expect(page.locator(".directory-strip").get_by_text("立绘")).to_have_count(1)
        page.keyboard.press("Escape")
    for _ in range(2):
        page.keyboard.press("Escape")
    expect(page.locator(".directory-path")).to_have_text("根目录")
    page.evaluate("""() => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="600"/>'
        for (const mediaId of [71,72]) fixture.simulateSave({
            mediaId, addedAtMs:Date.now(), width:500, height:600,
            uri:'data:image/svg+xml,'+encodeURIComponent(svg), displayName:'test'+mediaId
        })
    }""")
    expect(page.locator(".photo")).to_have_count(2)
    sort_to(page, "暂不分拣")
    expect(page.locator(".photo")).to_have_count(1)
    page.locator(".directory-strip").get_by_text("暂不分拣").click()
    expect(page.locator(".photo")).to_have_count(1)
    sort_to(page, "恢复分拣")
    expect(page.locator(".photo")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(page.locator(".photo")).to_have_count(2)
    page.context.set_offline(True)
    for name in ("收藏", "角色", "甲", "立绘"):
        for remaining in [1, 0]:
            sort_to(page, name)
            expect(page.locator(".photo")).to_have_count(remaining)
            expect(page.locator("aside")).to_contain_text("已归档到")
        if name == "立绘":
            page.locator("aside").get_by_text("撤销").click()
            expect(page.locator(".photo")).to_have_count(1)
        page.locator(".directory-strip button").filter(has_text=name).click()
    expect(page.locator(".directory-path")).to_have_text("收藏/角色/甲/立绘")
    expect(page.locator(".photo:visible")).to_have_count(1)
    page.locator(".photo:visible").click()
    expect(page.locator(".viewer")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator(".viewer")).to_have_count(0)
    page.get_by_text("＋ 新建").click()
    expect(page.locator(".editor")).to_contain_text("收藏/角色/甲/立绘/")
    page.locator(".editor input").fill("第五层")
    page.locator(".editor .primary").click()
    page.locator(".directory-strip button").filter(has_text="第五层").click()
    expect(page.locator(".directory-path")).to_have_text("收藏/角色/甲/立绘/第五层")
    page.keyboard.press("Escape")
    expect(page.locator(".directory-path")).to_have_text("收藏/角色/甲/立绘")
    sort_to(page, "第五层")
    page.locator(".directory-strip button").filter(has_text="第五层").click()
    sort_to(page, "不属于")
    expect(page.locator(".directory-path")).to_have_text("收藏/角色/甲/立绘/第五层")
    expect(page.locator(".photo")).to_have_count(0)
    page.locator("aside").get_by_text("撤销").click()
    expect(page.locator(".photo")).to_have_count(1)
    page.close()


def exercise_transfer_integration(page):
    page.goto("http://127.0.0.1:5231")
    page.locator(".primary").click()
    page.get_by_role("button", name="传输", exact=True).click()
    page.get_by_role("button", name="设置电脑", exact=True).click()
    page.get_by_label("电脑的 Tailscale IPv4 地址").fill("100.101.102.103")
    page.get_by_label("Windows 共享名").fill("PicGrab")
    page.get_by_label("共享内根目录（可选）").fill("root")
    page.get_by_label("Windows 用户名").fill("picgrab")
    page.get_by_label("Windows 密码").fill("synthetic")
    page.get_by_text("保存设置", exact=True).click()
    page.get_by_role("button", name="测试连接并试写", exact=True).click()
    expect(page.get_by_text("已连接电脑")).to_be_visible()
    expect(page.locator(".transfer-status")).to_contain_text("picgrab-test.png")
    page.get_by_role("button", name="导入电脑目录", exact=True).click()
    expect(page.locator(".transfer-status")).to_contain_text("已导入 6 个新目录")
    page.get_by_role("button", name="导入电脑目录", exact=True).click()
    expect(page.locator(".transfer-status")).to_contain_text("未新增重复目录")

    # Each offline move replaces the previous destination for that photo.
    page.evaluate("""async () => {
        const {computer} = await import('/src/native/computer.ts')
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        computer.__mock.offline = true
        window.comp = computer
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="600"/>'
        for (const mediaId of [81, 82, 83]) store.simulateSave({
            mediaId, addedAtMs:Date.now(), width:500, height:600,
            uri:'data:image/svg+xml,'+encodeURIComponent(svg), displayName:'sync_'+mediaId+'.png'
        })
    }""")
    page.locator("nav").get_by_role("button", name="分拣", exact=True).click()
    for remaining in [2, 1]:
        sort_to(page, "收藏")
        expect(page.locator(".photo")).to_have_count(remaining)
    page.locator("aside").get_by_text("撤销").click()
    expect(page.locator(".photo")).to_have_count(2)
    for name in ("收藏", "角色", "甲"):
        page.locator(".directory-strip button").filter(has_text=name).click()
        sort_to(page, {"收藏":"角色", "角色":"甲", "甲":"立绘"}[name])
    page.get_by_role("button", name="传输", exact=True).click()
    expect(page.locator(".transfer-job-path")).to_have_text("收藏 / 角色 / 甲 / 立绘")
    expect(page.locator(".transfer-progress")).to_contain_text("0 / 1 张")
    page.get_by_role("button", name="立即补传", exact=True).click()
    expect(page.locator(".transfer-badge")).to_have_text("等待连接")
    # Reconnect and flush -> confirmed 1 / 1.
    page.evaluate("comp.__mock.offline = false")
    page.get_by_role("button", name="立即补传", exact=True).click()
    expect(page.locator(".transfer-progress")).to_contain_text("传输完成")
    expect(page.locator(".transfer-progress")).to_contain_text("1 / 1 张")

    # Access denied failure -> never reports completion, retry recovers.
    page.evaluate("comp.__mock.denyWrite = true")
    page.locator("nav").get_by_role("button", name="分拣", exact=True).click()
    page.locator(".directory-strip button").filter(has_text="立绘").click()
    sort_to(page, "不属于")
    for _ in range(4):
        page.keyboard.press("Escape")
    sort_to(page, "收藏")
    page.get_by_role("button", name="传输", exact=True).click()
    expect(page.locator(".transfer-job-path").filter(has_text="电脑已传")).to_contain_text("收藏/角色/甲/立绘/")
    expect(page.get_by_text("手机 · 收藏 / 角色 / 甲（电脑文件保留原位）")).to_be_visible()
    page.get_by_role("button", name="立即补传", exact=True).click()
    expect(page.locator(".transfer-job-error")).to_contain_text("拒绝访问")
    expect(page.locator(".transfer-progress")).not_to_contain_text("传输完成")
    page.evaluate("comp.__mock.denyWrite = false")
    page.get_by_role("button", name="重试失败（1）", exact=True).click()
    expect(page.locator(".transfer-progress")).to_contain_text("传输完成")
    expect(page.locator(".transfer-progress")).to_contain_text("2 / 2 张")
    page.close()


def exercise_visibility(page):
    page.goto("http://127.0.0.1:5231")
    page.locator(".primary").click()
    page.evaluate("""async () => {
        const {picGrabStore:store} = await import('/src/native/picgrabPlugin.ts')
        window.store = store
        window.save = mediaId => store.simulateSave({
            mediaId, addedAtMs:Date.now(), width:500, height:600,
            uri:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="600"/>'),
            displayName:'test'+mediaId
        })
        for (let i=1; i<=12; i++) save(i)
    }""")
    count = page.locator(".scroll h2 span").first
    expect(count).to_have_text("12 张")
    page.get_by_alt_text("test12").click()
    expect(page.locator(".viewer")).to_be_visible()
    # A stale save query must not resurrect either the preview or an incoming badge.
    page.evaluate("""() => {
        const list = store.listDirectoryPhotos
        store.listDirectoryPhotos = async options => {
            store.listDirectoryPhotos = list
            const old = await list(options)
            await new Promise(resolve => window.releaseOld = resolve)
            return old
        }
        save(14)
    }""")
    page.wait_for_function("!!window.releaseOld")
    page.evaluate("store.simulateVisibility(14, false); store.simulateVisibility(12, false)")
    expect(count).to_have_text("11 张")
    expect(page.locator(".viewer")).to_have_count(0)
    page.evaluate("releaseOld(); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    expect(count).to_have_text("11 张")
    expect(page.get_by_text("有 1 张新图")).to_have_count(0)
    page.locator(".scroll").first.evaluate("node => node.scrollTop = 360")
    page.wait_for_function("document.querySelector('.scroll').scrollTop === 360")
    page.evaluate("requestAnimationFrame(()=>requestAnimationFrame(()=>save(13)))")
    expect(page.locator(".news")).to_have_text("有 1 张新图")
    page.evaluate("store.simulateVisibility(13, false)")
    expect(page.locator(".news")).to_have_count(0)
    expect(count).to_have_text("11 张")
    page.evaluate("store.simulateVisibility(13, true)")
    page.get_by_text("有 1 张新图").click()
    expect(count).to_have_text("12 张")
    session = page.context.new_cdp_session(page)
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 40, "y": 220}]})
    expect(page.locator(".sort")).to_be_visible()
    page.evaluate("store.simulateVisibility(Number(document.querySelector('.placeholder img').alt.slice(4)), false)")
    expect(page.locator(".sort")).to_have_count(0)
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    expect(count).to_have_text("11 张")
    expect(page.locator("aside")).to_have_count(0)
    page.locator(".photo").first.click()
    page.locator(".viewer").get_by_text("分拣").click()
    page.locator(".sort").get_by_text("新建文件夹").click()
    page.locator(".editor input").fill("Sky")
    page.locator(".editor .primary").click()
    page.locator(".sort .row").filter(has_text="Sky").click()
    expect(page.locator("aside")).to_contain_text("已归档到 Sky")
    expect(count).to_have_text("10 张")
    page.close()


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
        deadline = time.monotonic() + 10
        while server.poll() is None:
            try:
                with socket.create_connection(("127.0.0.1", 5231), timeout=1):
                    break
            except OSError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        else:
            raise RuntimeError("Vite exited before the browser test started")
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            exercise_visibility(browser.new_page(
                viewport={"width": 412, "height": 915}, has_touch=True, is_mobile=True,
            ))
            check_style(browser)
            exercise(
                browser.new_page(
                    viewport={"width": 412, "height": 915},
                    device_scale_factor=2.625,
                    has_touch=True,
                    is_mobile=True,
                )
            )
            exercise_directories(browser.new_page(
                viewport={"width": 412, "height": 915}, has_touch=True, is_mobile=True,
            ))
            exercise_transfer_integration(browser.new_page(
                viewport={"width": 412, "height": 915}, has_touch=True, is_mobile=True,
            ))
            browser.close()
    finally:
        server.terminate()
        server.wait()

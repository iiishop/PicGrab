# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/copy_delete.py [video-directory] · Mobile touch E2E for DEA-999 copy-to-root & soft-delete."""
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def make_svg(color: str, label: str) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 300">'
        f'<defs><linearGradient id="g" x2="0" y2="1">'
        f'<stop stop-color="{color}"/><stop offset="1" stop-color="#fff4e6"/>'
        f'</linearGradient></defs>'
        f'<rect width="240" height="300" fill="url(#g)"/>'
        f'<circle cx="170" cy="76" r="28" fill="#ffffffcc"/>'
        f'<text x="24" y="264" font-size="34" font-family="sans-serif" font-weight="700" fill="#1d1d1f">{label}</text>'
        f'</svg>'
    )


def exercise(page, out_dir: Path | None = None):
    page.goto("http://127.0.0.1:5234")
    expect(page.locator(".primary")).to_be_visible()
    page.evaluate(
        """async ({ svg1, svg2 }) => {
        const { picGrabStore: store } = await import('/src/native/picgrabPlugin.ts')
        const { computer } = await import('/src/native/computer.ts')
        window.__store = store
        window.__computer = computer
        await computer.save({
            address: '100.101.102.103',
            share: 'PicGrab',
            root: 'synthetic',
            username: 'picgrab',
            password: 'synthetic',
            domain: '',
        })
        await store.importDirectories({
            paths: ['A', 'B', 'C', '星海', '山岚', '云间', '夏日', '月光', '花火', '青空', '冬雪']
        })
        store.simulateSave({
            mediaId: 101,
            addedAtMs: Date.now(),
            width: 240,
            height: 300,
            uri: 'data:image/svg+xml,' + encodeURIComponent(svg1),
            displayName: '1.png',
        })
        store.simulateSave({
            mediaId: 102,
            addedAtMs: Date.now() - 1000,
            width: 240,
            height: 300,
            uri: 'data:image/svg+xml,' + encodeURIComponent(svg2),
            displayName: '2.png',
        })
        const dot = document.createElement('div')
        dot.style.cssText = 'position:fixed;width:28px;height:28px;border-radius:50%;border:2px solid white;box-shadow:0 0 8px #0006;background:#ff7a1acc;pointer-events:none;z-index:200;display:none'
        document.body.append(dot)
        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
            window.addEventListener(type, e => {
                dot.style.display = ['pointerup', 'pointercancel'].includes(type) ? 'none' : 'block'
                dot.style.left = e.clientX - 14 + 'px'
                dot.style.top = e.clientY - 14 + 'px'
            }, true)
        }
    }""",
        {"svg1": make_svg("#56a8ff", "1.png"), "svg2": make_svg("#ff8f70", "2.png")},
    )
    page.locator(".primary").click()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    expect(page.locator(".photo")).to_have_count(2)

    # 1. Idle browse, scroll, directory tap, preview, preview->list MUST NOT show top drop zones.
    expect(page.locator(".top-zone")).to_have_count(0)
    page.locator(".photo").first.click()
    expect(page.locator(".viewer")).to_be_visible()
    expect(page.locator(".top-zone")).to_have_count(0)
    page.locator(".viewer").get_by_text("分拣").click()
    expect(page.locator(".sheet")).to_be_visible()
    expect(page.locator(".top-zone")).to_have_count(0)
    # Sort 1.png into A via list sheet first.
    page.locator(".safe .row").filter(has_text="A").click()
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(1)

    # Flush A/1.png so A is already saved on PC.
    page.evaluate("() => __computer.syncNow()")

    # Enter directory A (has 1.png).
    page.locator(".directory-strip button").filter(has_text="A").first.click()
    expect(page.locator(".directory-path")).to_have_text("A")
    expect(page.locator(".photo")).to_have_count(1)

    session = page.context.new_cdp_session(page)
    pause = page.wait_for_timeout
    last = (0.0, 0.0)

    def send(kind, xy=None):
        nonlocal last
        if xy is not None:
            last = xy
        session.send(
            "Input.dispatchTouchEvent",
            {"type": "touch" + kind, "touchPoints": [{"x": xy[0], "y": xy[1]}] if xy else []},
        )

    def move(x, y, steps=10, step_ms=16):
        a, b = last
        for i in range(1, steps + 1):
            send("Move", (a + (x - a) * i / steps, b + (y - b) * i / steps))
            if step_ms:
                pause(step_ms)

    def first_photo_center():
        box = page.locator(".photo").first.bounding_box()
        return (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)

    # 2. Long-press near top of first photo in A -> drag up-left to Copy, horizontal switch to Delete,
    # verify exact copy/delete highlights & warning text, then drag out to blank space to cancel!
    px, py = first_photo_center()
    top_start = (px, max(py - 90, 210))
    send("Start", top_start)
    expect(page.locator(".top-zone")).to_have_count(2)
    expect(page.locator(".top-zone.hit")).to_have_count(0)
    pause(260)

    # Drag into Copy (left) -> highlighted!
    move(104, 38, 14)
    expect(page.locator(".top-zone.copy.hit")).to_be_visible()
    expect(page.locator(".top-zone.delete.hit")).to_have_count(0)
    expect(page.locator(".selection-light")).to_contain_text("复制到根目录")
    pause(260)
    if out_dir:
        page.screenshot(path=out_dir / "copy-zone-hit.png")

    # Cross center neutral gap -> nothing hit!
    move(206, 38, 6)
    expect(page.locator(".top-zone.hit")).to_have_count(0)
    expect(page.locator(".drop.hit")).to_have_count(0)

    # Continue right into Delete -> red highlight + explicit "只移除这一份，保留相册原图"!
    move(310, 38, 8)
    expect(page.locator(".top-zone.delete.hit")).to_be_visible()
    expect(page.locator(".top-zone.copy.hit")).to_have_count(0)
    expect(page.locator(".selection-light")).to_contain_text("只移除这一份，保留相册原图")
    pause(280)
    if out_dir:
        page.screenshot(path=out_dir / "delete-zone-hit.png")

    # Slide out to blank space and release -> cancels with zero mutation!
    move(206, 260, 12)
    expect(page.locator(".top-zone.hit")).to_have_count(0)
    expect(page.locator(".drop.hit")).to_have_count(0)
    send("End")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(1)
    expect(page.locator("aside")).to_have_count(0)

    # 3. Copy A/1.png to root THREE times, undo ONLY the 3rd copy -> A keeps 1, root gets 2 new entries!
    for i in range(3):
        send("Start", top_start)
        expect(page.locator(".top-zone")).to_have_count(2)
        pause(200)
        move(104, 38, 12)
        expect(page.locator(".top-zone.copy.hit")).to_be_visible()
        send("End")
        expect(page.locator(".sort")).to_have_count(0)
        expect(page.locator(".photo")).to_have_count(1)
        expect(page.locator("aside")).to_contain_text("已复制到根目录")
        pause(180)
    # Undo only the latest copy (3rd copy) -> 2 new copies remain in root.
    page.locator("aside").get_by_text("撤销").first.click()
    pause(220)

    # Return to root: original 2.png + 2 new copies of 1.png = 3 entries in root!
    page.get_by_role("button", name="上一级").click()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    expect(page.locator(".photo")).to_have_count(3)

    # 4. Open "…" dock (11 folders > 6) and drag up to row 0 (y=90 and y=62) -> top zones hidden & never triggered!
    send("Start", (360, 340))
    expect(page.locator(".top-zone")).to_have_count(2)
    expect(page.locator(".drop[aria-label='…']")).to_have_count(1)
    pause(260)
    move(335, 410, 10)
    pause(360)
    expect(page.locator(".top-zones-header.dock-hidden")).to_have_count(1)
    move(350, 90, 12)
    expect(page.locator(".dock-item.hit")).to_be_visible()
    expect(page.locator(".top-zone.hit")).to_have_count(0)
    # Even overshooting into y=55 while dock is open MUST NOT trigger Delete!
    move(350, 55, 6)
    expect(page.locator(".top-zone.hit")).to_have_count(0)
    send("Cancel")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(3)

    # 5. Sort the two copies of 1.png into B and C while computer is offline, then sync -> A/B/C all saved!
    page.evaluate("() => { __computer.__mock.offline = true }")
    for target_dir in ("B", "C"):
        page.locator(".photo").filter(has=page.locator("img[alt='1.png']")).first.click()
        page.locator(".viewer").get_by_text("分拣").click()
        page.locator(".safe .row").filter(has_text=target_dir).first.click()
        expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(1)  # Only 2.png left in root.
    pause(720)  # Let decorative depart animation finish cleanly before switching tab.

    # Check Transfer tab shows A saved + B & C waiting!
    page.get_by_role("button", name="传输", exact=True).click()
    expect(page.locator(".transfer-progress")).to_contain_text("1 / 3 张")
    # Reconnect and flush -> 3 / 3 saved (A/1.png, B/1.png, C/1.png)!
    page.evaluate("() => { __computer.__mock.offline = false }")
    page.get_by_role("button", name="立即补传", exact=True).click()
    expect(page.locator(".transfer-progress")).to_contain_text("3 / 3 张")
    expect(page.locator(".transfer-jobs")).to_contain_text("A/1.png")
    expect(page.locator(".transfer-jobs")).to_contain_text("B/1.png")
    expect(page.locator(".transfer-jobs")).to_contain_text("C/1.png")
    page.locator(".transfer-jobs").scroll_into_view_if_needed()
    pause(560)
    if out_dir:
        page.screenshot(path=out_dir / "transfer-abc-saved.png")

    # 6. Go back to 分拣 -> enter B -> drag 1.png up-right to Delete (already saved on PC!) ->
    # verify toast says PC file kept (never cancelled), A & C untouched, undo restores B, then delete B again!
    page.locator("nav").get_by_role("button", name="分拣", exact=True).click()
    page.locator(".directory-strip button").filter(has_text="B").first.click()
    expect(page.locator(".directory-path")).to_have_text("B")
    expect(page.locator(".photo")).to_have_count(1)

    b_start = first_photo_center()
    send("Start", b_start)
    expect(page.locator(".top-zone")).to_have_count(2)
    pause(220)
    move(310, 38, 12)
    expect(page.locator(".top-zone.delete.hit")).to_be_visible()
    send("End")
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(0)
    expect(page.locator("aside")).to_contain_text("电脑已存文件保留")
    pause(260)

    # Undo delete restores B!
    page.locator("aside").get_by_text("撤销").first.click()
    expect(page.locator(".photo")).to_have_count(1)
    pause(220)

    # Delete B permanently -> verify Transfer tab shows B as saved with "手机 · 已从应用删除（电脑文件保留原位）".
    send("Start", b_start)
    expect(page.locator(".top-zone")).to_have_count(2)
    pause(180)
    move(310, 38, 10)
    send("End")
    expect(page.locator(".photo")).to_have_count(0)
    page.get_by_role("button", name="传输", exact=True).click()
    expect(page.get_by_text("手机 · 已从应用删除（电脑文件保留原位）")).to_be_visible()

    # Check A and C still have 1 photo each!
    page.locator("nav").get_by_role("button", name="分拣", exact=True).click()
    page.get_by_role("button", name="上一级", exact=True).click()
    expect(page.locator(".directory-strip button").filter(has_text="A").first).to_contain_text("1")
    expect(page.locator(".directory-strip button").filter(has_text="B").first).to_contain_text("0")
    expect(page.locator(".directory-strip button").filter(has_text="C").first).to_contain_text("1")
    pause(350)


if __name__ == "__main__":
    server = subprocess.Popen(
        [
            "node",
            "node_modules/vite/bin/vite.js",
            "--host",
            "127.0.0.1",
            "--port",
            "5234",
            "--strictPort",
        ],
        cwd=Path(__file__).resolve().parents[1],
    )
    try:
        deadline = time.monotonic() + 10
        while server.poll() is None:
            try:
                with socket.create_connection(("127.0.0.1", 5234), timeout=1):
                    break
            except OSError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        else:
            raise RuntimeError("Vite exited before copy_delete test started")

        out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else None
        if out_dir:
            out_dir.mkdir(parents=True, exist_ok=True)
        size = {"width": 412, "height": 915}
        video = {"record_video_dir": str(out_dir), "record_video_size": size} if out_dir else {}
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                page = browser.new_page(
                    viewport=size,
                    has_touch=True,
                    is_mobile=True,
                    **video,
                )
                page.set_default_timeout(5000)
                exercise(page, out_dir)
                page.close()
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait()

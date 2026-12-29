# /// script
# dependencies = ["playwright"]
# ///
"""uv run tests/cross_page_tasks.py [video-directory] · DEA-1005 cross-page non-blocking workflow, conflict guards, recovery & video."""

import json
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def make_svg(color: str, accent: str, label: str) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 260">'
        f'<defs><linearGradient id="g" x2="0" y2="1">'
        f'<stop stop-color="{color}"/><stop offset="1" stop-color="{accent}"/>'
        f'</linearGradient></defs>'
        f'<rect width="220" height="260" fill="url(#g)"/>'
        f'<circle cx="155" cy="72" r="28" fill="#ffffffcc"/>'
        f'<rect x="16" y="196" width="188" height="44" rx="12" fill="#00000055"/>'
        f'<text x="110" y="226" text-anchor="middle" font-size="26" font-family="sans-serif" '
        f'font-weight="700" fill="#ffffff">{label}</text>'
        f'</svg>'
    )


def seed_page(page, port: int = 5235, show_dot: bool = True):
    page.goto(f"http://127.0.0.1:{port}")
    expect(page.locator(".primary")).to_be_visible()
    svgs = []
    palette = [
        ("#3b82f6", "#dbeafe"),
        ("#10b981", "#d1fae5"),
        ("#f59e0b", "#fef3c7"),
        ("#ef4444", "#fee2e2"),
        ("#8b5cf6", "#ede9fe"),
        ("#ec4899", "#fce7f3"),
        ("#06b6d4", "#cffafe"),
        ("#6366f1", "#e0e7ff"),
    ]
    for i in range(1, 19):
        c1, c2 = palette[(i - 1) % len(palette)]
        label = f"图{i}" if i <= 12 else f"乙{i - 12}"
        svgs.append(make_svg(c1, c2, label))

    page.evaluate(
        """async ({ svgs, showDot }) => {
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
        computer.__mock.offline = true
        await store.importDirectories({ paths: ['甲', '乙/精选', '丙'] })
        const dirs = (await store.listDirectories()).directories
        const yiId = dirs.find(d => d.relativePath === '乙').id
        const jiaId = dirs.find(d => d.relativePath === '甲').id
        const jingxuanId = dirs.find(d => d.relativePath === '乙/精选').id
        const bingId = dirs.find(d => d.relativePath === '丙').id
        window.__dirs = { jiaId, yiId, jingxuanId, bingId }
        window.__seedYi = async () => {
            const now = Date.now()
            const minStart = now - (now % 60000)
            for (let i = 1; i <= 18; i++) {
                const name = i <= 12 ? `root_${String(i).padStart(2, '0')}.png` : `yi_${i - 12}.png`
                store.simulateSave({
                    mediaId: i,
                    addedAtMs: Math.min(now, minStart + (20 - i)),
                    width: 220,
                    height: 260,
                    uri: 'data:image/svg+xml,' + encodeURIComponent(svgs[i - 1]),
                    displayName: name,
                })
            }
            for (let i = 13; i <= 18; i++) {
                await store.sortPhoto({ entryId: i, targetDirectoryId: yiId })
            }
            // Reset mock transfer queue after seeding initial fixtures in 乙.
            computer.__mock.reset()
            await computer.save({
                address: '100.101.102.103',
                share: 'PicGrab',
                root: 'synthetic',
                username: 'picgrab',
                password: 'synthetic',
                domain: '',
            })
            computer.__mock.offline = true
            store.simulateVisibility(1, false)
            store.simulateVisibility(1, true)
        }
        if (showDot) {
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
        }
    }""",
        {"svgs": svgs, "showDot": show_dot},
    )
    page.locator(".primary").click()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    page.evaluate("() => window.__seedYi()")
    expect(page.locator(".photo")).to_have_count(12)


def drag_selected_to_folder(page, session, folder_name: str, step_pause_ms: int = 0):
    page.locator(".scroll").first.evaluate("e => e.scrollTop = 0")
    page.wait_for_timeout(80)
    box = page.locator(".photo[aria-pressed=true]").first.bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": cx, "y": cy}]})
    expect(page.locator(".safe")).to_be_visible()
    page.wait_for_timeout(320)
    drop = page.locator(f'.drop[aria-label="{folder_name}"]').bounding_box()
    tx, ty = drop["x"] + drop["width"] / 2, drop["y"] + drop["height"] / 2
    for step in range(1, 11):
        session.send(
            "Input.dispatchTouchEvent",
            {"type": "touchMove", "touchPoints": [{"x": cx + (tx - cx) * step / 10, "y": cy + (ty - cy) * step / 10}]},
        )
        if step_pause_ms:
            page.wait_for_timeout(step_pause_ms)
    expect(page.locator(f'.drop.hit[aria-label="{folder_name}"]')).to_be_visible()
    t0 = time.perf_counter()
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    return t0


def exercise_main_cross_page(page, port: int, record_pace: bool = False):
    """Main DEA-1005 scenario: 6 photos -> 甲 (slow receipts), immediately go to 文件夹 -> 乙 -> preview -> sort -> back -> undo + out-of-order settle."""
    seed_page(page, port, show_dot=True)
    pause = (lambda ms: page.wait_for_timeout(ms)) if record_pace else (lambda _ms: None)
    session = page.context.new_cdp_session(page)

    # Gate every photo archived to 甲 so we control exact partial progress & out-of-order completion.
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        window.__jiaGates = []
        window.__releaseNextJia = (n = 1) => {
            let released = 0
            while (released < n && window.__jiaGates.length) {
                window.__jiaGates.shift()()
                released++
            }
            return released
        }
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __dirs.jiaId) {
                await new Promise(resolve => window.__jiaGates.push(resolve))
            }
            return origSort(opts)
        }
    }""")

    # Select 6 photos in 根目录.
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
        pause(80)
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(6)
    pause(200)

    # Drop 6 photos into 甲!
    t0 = drag_selected_to_folder(page, session, "甲", step_pause_ms=18 if record_pace else 0)
    expect(page.locator(".sort")).to_have_count(0)
    t_sort_closed = (time.perf_counter() - t0) * 1000

    # Immediately verify non-blocking state & task visibility.
    expect(page.locator(".photo")).to_have_count(6)
    expect(page.get_by_role("status")).to_contain_text("正在处理 · 剩 6 张")
    expect(page.locator(".task-activity")).to_contain_text("批次 #1 · 归档到 甲（0/6）")
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_contain_text("+6")

    # Immediately tap 文件夹 tab without waiting for 甲!
    page.locator("nav").get_by_role("button", name="文件夹", exact=True).tap()
    expect(page.locator(".directory-browser")).to_be_visible()
    t_folders_tab = (time.perf_counter() - t0) * 1000
    expect(page.locator(".directory-browser").get_by_role("status")).to_contain_text("正在处理 · 剩 6 张")
    expect(page.locator(".directory-item").filter(has_text="甲")).to_contain_text("+6 处理中")
    pause(450)

    # Open 乙 while Batch #1 is still in flight!
    page.locator(".directory-item").filter(has_text="乙").locator("button").first.tap()
    expect(page.locator(".directory-path")).to_have_text("乙")
    expect(page.locator(".photo")).to_have_count(6)
    t_open_yi = (time.perf_counter() - t0) * 1000
    pause(350)

    # Preview a photo in 乙 while Batch #1 is still in flight!
    page.locator(".photo").first.tap()
    expect(page.locator(".viewer")).to_be_visible()
    t_preview = (time.perf_counter() - t0) * 1000
    pause(400)

    # Sort that photo into 乙/精选 from Preview -> Batch #2 completes FIRST (out of order)!
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="精选").tap()
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(5)
    expect(page.locator("aside")).to_contain_text("已归档到 乙/精选")
    expect(page.locator("aside")).to_contain_text("#2 · 乙 → 乙/精选")
    expect(page.locator(".task-activity")).to_contain_text("批次 #1 · 归档到 甲（0/6）")
    pause(450)

    # Let 2 of the 6 photos in Batch #1 commit, leaving 4 still processing.
    for _ in range(2):
        page.wait_for_function("window.__jiaGates.length > 0")
        page.evaluate("window.__releaseNextJia(1)")
        page.wait_for_timeout(40)
    expect(page.locator(".task-activity")).to_contain_text("批次 #1 · 归档到 甲（2/6）")
    expect(page.get_by_role("status")).to_contain_text("正在处理 · 剩 4 张")
    pause(350)

    # Return to 根目录 while 4 photos of Batch #1 are STILL in flight!
    page.locator("nav").get_by_role("button", name="分拣", exact=True).tap()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    # Remaining 4 in-flight photos MUST NOT ghost back into 根目录's selectable grid!
    expect(page.locator(".photo")).to_have_count(6)
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_contain_text("2+4")
    expect(page.locator(".task-activity")).to_contain_text("批次 #1 · 归档到 甲（2/6）")
    pause(400)

    # Tapping in-flight guard on Batch #1 explains local protection inline without touching Batch #2!
    page.locator(".task-activity .task-guard").tap()
    expect(page.locator(".task-activity .task-guard-note")).to_contain_text(
        "批次 #1（归档到 甲）还有 4 张正在处理，完成后自动开放撤销"
    )
    expect(page.locator("aside")).to_contain_text("#2 · 乙 → 乙/精选")
    pause(450)

    # Undo Batch #2 IMMEDIATELY while Batch #1 is STILL running!
    page.locator("aside").get_by_text("撤销", exact=True).tap()
    expect(page.locator("aside")).to_have_count(0)
    assert page.evaluate("async () => (await __store.listDirectoryPhotos({ directoryId: __dirs.yiId })).photos.length") == 6
    assert page.evaluate("async () => (await __store.listDirectoryPhotos({ directoryId: __dirs.jingxuanId })).photos.length") == 0
    pause(350)

    # Open 乙 again, sort 1 photo (Batch #3), scroll down & multi-select 2 photos in 乙,
    # then let old Batch #1 finish OUT OF ORDER while user is working in 乙!
    page.locator("nav").get_by_role("button", name="文件夹", exact=True).tap()
    page.locator(".directory-item").filter(has_text="乙").locator("button").first.tap()
    expect(page.locator(".directory-path")).to_have_text("乙")
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="精选").tap()
    expect(page.locator("aside")).to_contain_text("#3 · 乙 → 乙/精选")

    # Enter multi-select on 2 photos in 乙, then scroll 乙 down before old Batch #1 settles.
    page.get_by_text("多选", exact=True).tap()
    page.locator(".photo").nth(0).tap()
    page.locator(".photo").nth(1).tap()
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)
    yi_scroll = page.locator(".scroll").first
    yi_scroll.evaluate("e => e.scrollTop = 180")
    scroll_before_settle = yi_scroll.evaluate("e => e.scrollTop")
    assert scroll_before_settle > 0
    pause(300)

    # Finish remaining 4 entries of old Batch #1 while user is in 乙!
    for _ in range(4):
        page.wait_for_function("window.__jiaGates.length > 0")
        page.evaluate("window.__releaseNextJia(1)")
        page.wait_for_timeout(40)
    expect(page.locator(".task-activity")).to_have_count(0)

    # Old Batch #1 settling MUST NOT pull user away from 乙, alter selection, alter scroll, or hijack slot 0!
    expect(page.locator(".directory-path")).to_have_text("乙")
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)
    assert abs(yi_scroll.evaluate("e => e.scrollTop") - scroll_before_settle) <= 1
    # Top row of aside MUST STILL be Batch #3, with "2 笔" expand button for Batch #1!
    expect(page.locator("aside > div").first).to_have_attribute("data-batch", "3")
    expect(page.locator("aside")).to_contain_text("2 笔")
    pause(450)

    # Expand 2 笔 and undo specifically Batch #1 (6 photos -> 甲) without undoing Batch #3!
    page.locator("aside").get_by_text("2 笔", exact=True).tap()
    expect(page.locator("aside > div")).to_have_count(2)
    expect(page.locator('aside > div[data-batch="1"]')).to_contain_text("6 张已归档到 甲")
    pause(450)
    page.locator('aside > div[data-batch="1"]').get_by_text("撤销", exact=True).tap()
    expect(page.locator('aside > div[data-batch="1"]')).to_have_count(0)
    expect(page.locator('aside > div[data-batch="3"]')).to_have_count(1)
    pause(450)

    # Verify exact authoritative ownership, counts, and transfer queue!
    counts = page.evaluate("""async () => {
        const dirs = (await __store.listDirectories()).directories
        const rootPhotos = (await __store.listDirectoryPhotos({ directoryId: null })).photos
        const jiaPhotos = (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos
        const yiPhotos = (await __store.listDirectoryPhotos({ directoryId: __dirs.yiId })).photos
        const jxPhotos = (await __store.listDirectoryPhotos({ directoryId: __dirs.jingxuanId })).photos
        const transfer = await __computer.transferStatus()
        return {
            root: rootPhotos.length,
            jia: jiaPhotos.length,
            yi: yiPhotos.length,
            jingxuan: jxPhotos.length,
            transferWaiting: transfer.waiting,
            transferDirs: transfer.items.map(i => i.relativeDir).sort(),
            jiaCount: dirs.find(d => d.id === __dirs.jiaId).photoCount,
        }
    }""")
    assert counts == {
        "root": 12,
        "jia": 0,
        "yi": 5,
        "jingxuan": 1,
        "transferWaiting": 1,
        "transferDirs": ["乙/精选"],
        "jiaCount": 0,
    }, counts

    return {
        "release_to_sort_close_ms": round(t_sort_closed, 1),
        "release_to_folders_tab_ms": round(t_folders_tab, 1),
        "release_to_open_yi_ms": round(t_open_yi, 1),
        "release_to_preview_yi_ms": round(t_preview, 1),
    }


def exercise_conflict_and_recovery(page, port: int):
    """Per-entry local lock on copy + directory structural move conflict + automatic recovery."""
    seed_page(page, port, show_dot=False)
    session = page.context.new_cdp_session(page)

    # Open 乙 and gate duplicatePhotoToRoot so entry yi_1 stays locked locally while copying.
    page.locator(".directory-strip button").filter(has_text="乙").tap()
    expect(page.locator(".directory-path")).to_have_text("乙")
    page.evaluate("""() => {
        const origDup = __store.duplicatePhotoToRoot.bind(__store)
        __store.duplicatePhotoToRoot = async opts => {
            await new Promise(resolve => window.__releaseCopy = resolve)
            return origDup(opts)
        }
    }""")

    # Drag first photo up-left to Copy.
    first_box = page.locator(".photo").first.bounding_box()
    fx, fy = first_box["x"] + first_box["width"] / 2, max(first_box["y"] + first_box["height"] / 2 - 40, 210)
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": fx, "y": fy}]})
    expect(page.locator(".top-zone.copy")).to_be_visible()
    page.wait_for_timeout(200)
    for step in range(1, 10):
        session.send(
            "Input.dispatchTouchEvent",
            {"type": "touchMove", "touchPoints": [{"x": fx + (104 - fx) * step / 9, "y": fy + (38 - fy) * step / 9}]},
        )
    expect(page.locator(".top-zone.copy.hit")).to_be_visible()
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    expect(page.locator(".sort")).to_have_count(0)

    # Locked entry displays busy-tag, trying to sort it from preview explains local protection,
    # while sibling photo in 乙 sorts freely!
    expect(page.locator('.photo[data-busy="true"]')).to_have_count(1)
    expect(page.locator('.photo[data-busy="true"] .busy-tag')).to_have_text("处理中")
    page.locator('.photo[data-busy="true"]').tap()
    expect(page.locator(".viewer")).to_be_visible()
    page.locator(".viewer").get_by_text("分拣").tap()
    expect(page.locator(".sort")).to_have_count(0)
    expect(page.locator(".news")).to_contain_text("正在复制到根目录，完成后自动恢复")

    # Sibling unlocked photo can still sort immediately!
    page.locator('.photo:not([data-busy="true"])').first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="精选").tap()
    expect(page.locator(".photo")).to_have_count(5)

    # Release copy -> locked photo auto-recovers!
    page.evaluate("window.__releaseCopy()")
    expect(page.locator('.photo[data-busy="true"]')).to_have_count(0)
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    expect(page.locator(".sheet")).to_be_visible()
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")

    # Return to root & test directory move conflict guard + auto-recovery!
    page.get_by_label("上一级", exact=True).tap()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __dirs.jiaId) {
                await new Promise(resolve => window.__releaseJia = resolve)
            }
            return origSort(opts)
        }
    }""")
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="甲").tap()
    expect(page.locator(".task-activity")).to_contain_text("归档到 甲")

    # Dragging 甲 onto 丙 in .directory-strip MUST be locally protected with explanation!
    def drag_folder(src_name: str, dst_name: str):
        s_box = page.locator(".directory-strip button").filter(has_text=src_name).bounding_box()
        d_box = page.locator(".directory-strip button").filter(has_text=dst_name).bounding_box()
        sx, sy = s_box["x"] + s_box["width"] / 2, s_box["y"] + s_box["height"] / 2
        dx, dy = d_box["x"] + d_box["width"] / 2, d_box["y"] + d_box["height"] / 2
        session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": sx, "y": sy}]})
        page.wait_for_timeout(520)
        expect(page.locator(".folder-ghost")).to_be_visible()
        for step in range(1, 10):
            session.send(
                "Input.dispatchTouchEvent",
                {"type": "touchMove", "touchPoints": [{"x": sx + (dx - sx) * step / 9, "y": sy + (dy - sy) * step / 9}]},
            )
        page.wait_for_timeout(120)
        session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

    drag_folder("甲", "丙")
    expect(page.get_by_role("alert")).to_contain_text("目录「甲」还有 1 张图片正在处理，完成后自动恢复移动目录")

    # Meanwhile dragging unrelated 丙 onto 乙 works immediately!
    drag_folder("丙", "乙")
    expect(page.locator(".directory-strip button").filter(has_text="丙")).to_have_count(0)

    # Release 甲 sort -> moving 甲 auto-recovers!
    page.evaluate("window.__releaseJia()")
    expect(page.locator(".task-activity")).to_have_count(0)
    page.get_by_role("alert").click()
    drag_folder("甲", "乙")
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_have_count(0)


def exercise_partial_failure_and_retry(page, port: int):
    """Partial failure while user is on another page + cross-page retry + transfer verification."""
    seed_page(page, port, show_dot=False)
    session = page.context.new_cdp_session(page)

    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        window.__attemptLog = []
        window.__failOnce = new Set()
        window.__gate = null
        __store.sortPhoto = async opts => {
            window.__attemptLog.push(opts.entryId)
            if (opts.targetDirectoryId === __dirs.jiaId && window.__attemptLog.length === 1) {
                await new Promise(resolve => window.__gate = resolve)
            }
            if (window.__failOnce.has(opts.entryId)) {
                window.__failOnce.delete(opts.entryId)
                throw new Error('模拟磁盘忙')
            }
            return origSort(opts)
        }
    }""")

    page.get_by_text("多选", exact=True).tap()
    selected_ids = []
    for i in range(6):
        el = page.locator(".photo").nth(i)
        selected_ids.append(int(el.get_attribute("data-entry")))
        el.tap()
    page.evaluate("ids => { window.__failOnce = new Set(ids) }", [selected_ids[2], selected_ids[5]])

    drag_selected_to_folder(page, session, "甲")
    expect(page.locator(".sort")).to_have_count(0)

    # Immediately go to 乙 and select 2 photos there before Batch #1 settles with partial failure!
    page.locator("nav").get_by_role("button", name="文件夹", exact=True).tap()
    page.locator(".directory-item").filter(has_text="乙").locator("button").first.tap()
    expect(page.locator(".directory-path")).to_have_text("乙")
    page.get_by_text("多选", exact=True).tap()
    page.locator(".photo").nth(0).tap()
    page.locator(".photo").nth(1).tap()
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)

    # Release Batch #1 -> 4 succeed, 2 fail!
    page.wait_for_function("!!window.__gate")
    page.evaluate("window.__gate()")
    expect(page.get_by_role("alert")).to_contain_text("成功 4 张，失败 2 张")
    expect(page.locator(".retry-failed")).to_contain_text("重试失败 (2)")

    # User MUST still be in 乙 with their 2 selections intact!
    expect(page.locator(".directory-path")).to_have_text("乙")
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)

    # Verify DB & Transfer before retry: 4 in 甲, 8 in root, 4 waiting in Transfer!
    mid = page.evaluate("""async () => ({
        jia: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.length,
        root: (await __store.listDirectoryPhotos({ directoryId: null })).photos.length,
        transferWaiting: (await __computer.transferStatus()).waiting,
    })""")
    assert mid == {"jia": 4, "root": 8, "transferWaiting": 4}, mid

    # Tap "重试失败 (2)" directly from 乙!
    page.locator(".retry-failed").tap()
    expect(page.locator(".retry-failed")).to_have_count(0)
    expect(page.locator(".directory-path")).to_have_text("乙")
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)

    # Check Transfer tab & final authoritative counts: 6 in 甲, 6 in root, 6 waiting in Transfer, 8 total sort attempts (6+2)!
    page.locator("nav").get_by_role("button", name="传输", exact=True).tap()
    expect(page.locator(".transfer-progress")).to_contain_text("0 / 6 张")
    final = page.evaluate("""async () => ({
        jia: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.length,
        root: (await __store.listDirectoryPhotos({ directoryId: null })).photos.length,
        attempts: window.__attemptLog.length,
        transferWaiting: (await __computer.transferStatus()).waiting,
    })""")
    assert final == {"jia": 6, "root": 6, "attempts": 8, "transferWaiting": 6}, final


def exercise_background_and_restart(page, port: int):
    """Background/foreground visibility reconciliation + cold restart mid-batch recovery."""
    seed_page(page, port, show_dot=False)

    # 1. Background/foreground: complete a sort while document.hidden === true, wait past 3.5s, return to visible -> receipt preserved!
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        __store.sortPhoto = async opts => {
            await new Promise(resolve => window.__bgGate = resolve)
            return origSort(opts)
        }
        window.__hiddenFlag = false
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hiddenFlag })
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__hiddenFlag ? 'hidden' : 'visible' })
    }""")
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="甲").tap()
    expect(page.locator(".task-activity")).to_contain_text("归档到 甲")

    # Background the app, complete the sort while hidden, and wait 3800ms (> 3500ms TTL).
    page.evaluate("""() => {
        window.__hiddenFlag = true
        document.dispatchEvent(new Event('visibilitychange'))
        window.__bgGate()
    }""")
    page.wait_for_timeout(3800)

    # Return to foreground -> receipt MUST still be present and undoable!
    page.evaluate("""() => {
        window.__hiddenFlag = false
        document.dispatchEvent(new Event('visibilitychange'))
    }""")
    expect(page.locator("aside")).to_contain_text("已归档到 甲")
    page.locator("aside").get_by_text("撤销", exact=True).tap()
    expect(page.locator(".photo")).to_have_count(12)

    # 2. Interrupted cold restart: simulate journal persisted mid-batch (2 committed in 甲, 4 left in root)
    # and re-open store via app's retry/bootstrap path (simulating fresh mount against persisted DB + localStorage).
    page.evaluate("""async () => {
        const { picGrabStore: store } = await import('/src/native/picgrabPlugin.ts')
        // Restore unpatched sortPhoto by creating a clean persistent restart journal matching 2 committed + 4 remaining.
        const rootPhotos = (await store.listDirectoryPhotos({ directoryId: null })).photos
        const six = rootPhotos.slice(0, 6)
        // Commit 2 directly via original sort
        window.__bgGate = null
        // Bypass gate for the 2 committed items
        const cur = store.sortPhoto
        const origPromise = (id) => {
            const p = cur({ entryId: id, targetDirectoryId: __dirs.jiaId })
            setTimeout(() => window.__bgGate && window.__bgGate(), 5)
            return p
        }
        await origPromise(six[0].entryId)
        await origPromise(six[1].entryId)
        localStorage.setItem('picgrab:inflight-tasks:v1', JSON.stringify([{
            id: 99,
            batchNo: 7,
            kind: 'sort',
            title: '归档到 甲',
            sourceScope: { directoryId: null, deferred: false },
            sourcePath: '根目录',
            targetDirectoryId: __dirs.jiaId,
            targetDeferred: false,
            entryIds: six.map(p => p.entryId),
            completedEntryIds: [six[0].entryId, six[1].entryId],
            startedAtMs: Date.now() - 2000,
        }]))
        // Simulate restart: trigger bootstrap re-open by dispatching watchFailed -> clicking 重试 (calls open() -> bootstrap() -> reconcileInterrupted()).
        // Wait: mock store doesn't expose watchFailed emitter, so invoke reconcile directly via page reload with init script?
        // Better: verify real React mount recovery by reloading with persisted mock state in sessionStorage!
        window.__persistState = {
            jiaIds: [six[0].entryId, six[1].entryId],
            allSix: six.map(p => p.entryId),
        }
    }""")

    # Run a true page.reload() simulating cold WebView restart with persisted native DB state (2 in 甲, 10 in root) + localStorage journal!
    restart_info = page.evaluate("window.__persistState")
    page.add_init_script(
        f"""
        window.__restartSeed = {json.dumps(restart_info)};
        """
    )
    page.goto(f"http://127.0.0.1:{port}")
    page.evaluate("""async () => {
        const { picGrabStore: store } = await import('/src/native/picgrabPlugin.ts')
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240"><rect width="200" height="240" fill="#4a90d9"/></svg>'
        const origInit = store.initialize.bind(store)
        store.initialize = async opts => {
            await origInit(opts)
            await store.importDirectories({ paths: ['甲'] })
            const dirs = (await store.listDirectories()).directories
            const jiaId = dirs.find(d => d.relativePath === '甲').id
            const now = Date.now()
            const minStart = now - (now % 60000)
            for (let i = 1; i <= 12; i++) {
                store.simulateSave({
                    mediaId: i, addedAtMs: Math.min(now, minStart + (14 - i)), width: 200, height: 240,
                    uri: 'data:image/svg+xml,' + encodeURIComponent(svg), displayName: 'p' + i + '.png',
                })
            }
            // Persist the 2 already-committed entries in 甲 (matching the interrupted journal targetDirectoryId).
            for (const id of window.__restartSeed.jiaIds) {
                await store.sortPhoto({ entryId: id, targetDirectoryId: jiaId })
            }
            // Align journal targetDirectoryId with re-initialized mock directory id.
            const raw = JSON.parse(localStorage.getItem('picgrab:inflight-tasks:v1'))
            raw[0].targetDirectoryId = jiaId
            localStorage.setItem('picgrab:inflight-tasks:v1', JSON.stringify(raw))
            return store.bootstrap()
        }
    }""")
    page.locator(".primary").click()
    expect(page.locator(".recovery-bar")).to_contain_text("上次中断已恢复：批次 #7（归档到 甲）已确认 2 张，剩余 4 张留在 根目录")
    expect(page.locator(".photo")).to_have_count(10)
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_contain_text("2")
    expect(page.locator(".task-activity")).to_have_count(0)
    page.locator(".recovery-bar button").tap()
    expect(page.locator(".recovery-bar")).to_have_count(0)


def exercise_mid_batch_stay_on_source(page, port: int):
    """Stay on source page while 1/6 commits (must stay 6, never resurrect #1 -> 7), and stay on 甲 while 1/6 undoes (must stay 0)."""
    seed_page(page, port, show_dot=False)
    session = page.context.new_cdp_session(page)
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        const origUndo = __store.undoMove.bind(__store)
        window.__sortGates = []
        window.__undoGates = []
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __dirs.jiaId) {
                await new Promise(resolve => window.__sortGates.push(resolve))
            }
            return origSort(opts)
        }
        __store.undoMove = async opts => {
            await new Promise(resolve => window.__undoGates.push(resolve))
            return origUndo(opts)
        }
    }""")

    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    expect(page.locator(".photo")).to_have_count(6)

    # Release 1 of 6 while staying on 根目录: 甲 becomes 1+5, 根目录 MUST remain 6 (never 7!).
    page.wait_for_function("window.__sortGates.length > 0")
    page.evaluate("window.__sortGates.shift()()")
    expect(page.locator(".task-activity")).to_contain_text("批次 #1 · 归档到 甲（1/6）")
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_contain_text("1+5")
    page.wait_for_timeout(200)
    expect(page.locator(".photo")).to_have_count(6)

    # Finish remaining 5 -> open 甲 -> undo all 6 while staying on 甲!
    for _ in range(5):
        page.wait_for_function("window.__sortGates.length > 0")
        page.evaluate("window.__sortGates.shift()()")
    expect(page.locator("aside")).to_contain_text("6 张已归档到 甲")

    page.locator(".directory-strip button").filter(has_text="甲").tap()
    expect(page.locator(".directory-path")).to_have_text("甲")
    expect(page.locator(".photo")).to_have_count(6)

    page.locator("aside").get_by_text("撤销", exact=True).tap()
    expect(page.locator(".photo")).to_have_count(0)
    # Release 1 of 6 undos while staying on 甲: photo #1 MUST NOT pop back into 甲!
    page.wait_for_function("window.__undoGates.length > 0")
    page.evaluate("window.__undoGates.shift()()")
    expect(page.locator(".task-activity")).to_contain_text("撤销批次 #1（1/6）")
    page.wait_for_timeout(200)
    expect(page.locator(".photo")).to_have_count(0)

    for _ in range(5):
        page.wait_for_function("window.__undoGates.length > 0")
        page.evaluate("window.__undoGates.shift()()")
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(0)
    assert page.evaluate("async () => (await __store.listDirectoryPhotos({ directoryId: null })).photos.length") == 12


def exercise_same_photo_superseded_and_returned(page, port: int):
    """Verify Sentinel round-2 invariants:
    1) Superseded photo (#1->#2->#3) is excluded from old #1 receipt while remaining 5 stay undoable and #3 stays intact.
    2) Photo returned from 甲 to 根目录 by #2 while #1 is at 1/6 immediately appears in 根目录 (7 visible, not 6).
    """
    seed_page(page, port, show_dot=False)
    page.evaluate("() => __store.importDirectories({ paths: ['甲/子类'] })")
    session = page.context.new_cdp_session(page)
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        window.__jiaGates = []
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __dirs.jiaId) {
                await new Promise(resolve => window.__jiaGates.push(resolve))
            }
            return origSort(opts)
        }
    }""")

    # 6 photos -> 甲, release 1/6.
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    page.wait_for_function("window.__jiaGates.length > 0")
    page.evaluate("window.__jiaGates.shift()()")
    expect(page.locator(".task-activity")).to_contain_text("1/6")

    # Open 甲, move photo 1 -> 甲/子类 (#2), then return it to 甲 (#3).
    page.locator(".directory-strip button").filter(has_text="甲").tap()
    expect(page.locator(".photo")).to_have_count(1)
    first_id = int(page.locator(".photo").first.get_attribute("data-entry"))
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="子类").tap()
    expect(page.locator(".photo")).to_have_count(0)
    page.locator(".directory-strip button").filter(has_text="子类").tap()
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="不属于").tap()
    expect(page.locator("aside")).to_contain_text("#3")

    # Finish remaining 5 of #1 -> #1 receipt must hold ONLY 5 photos, leaving photo 1 owned by #3!
    for _ in range(5):
        page.wait_for_function("window.__jiaGates.length > 0")
        page.evaluate("window.__jiaGates.shift()()")
    expect(page.locator(".task-activity")).to_have_count(0)
    page.locator("aside").get_by_text("2 笔", exact=True).tap()
    expect(page.locator('aside > div[data-batch="1"]')).to_contain_text("5 张已归档到 甲")
    page.locator('aside > div[data-batch="1"]').get_by_text("撤销", exact=True).tap()
    expect(page.locator('aside > div[data-batch="1"]')).to_have_count(0)
    state = page.evaluate("""async () => ({
        jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(p => p.entryId),
        waiting: (await __computer.transferStatus()).waiting,
    })""")
    assert state == {"jiaIds": [first_id], "waiting": 1}, state
    # Undo #3 cleanly restores photo 1 to 甲/子类 without error.
    page.locator('aside > div[data-batch="3"]').get_by_text("撤销", exact=True).tap()
    expect(page.locator(".photo")).to_have_count(1)
    expect(page.locator('[role="alert"]')).to_have_count(0)

    # Now test returning photo 1 to root mid-batch -> immediately visible as 7th photo in root!
    page.get_by_label("上一级", exact=True).tap()
    page.get_by_label("上一级", exact=True).tap()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    expect(page.locator(".photo")).to_have_count(11)
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    page.wait_for_function("window.__jiaGates.length > 0")
    page.evaluate("window.__jiaGates.shift()()")
    expect(page.locator(".task-activity")).to_contain_text("1/6")
    page.locator(".directory-strip button").filter(has_text="甲").tap()
    expect(page.locator(".photo")).to_have_count(1)
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="不属于").tap()
    page.get_by_label("上一级", exact=True).tap()
    expect(page.locator(".directory-path")).to_have_text("根目录")
    # 11 - 5 still-in-flight = 6 (the returned photo MUST be visible immediately!).
    expect(page.locator(".photo")).to_have_count(6)
    for _ in range(5):
        page.wait_for_function("window.__jiaGates.length > 0")
        page.evaluate("window.__jiaGates.shift()()")
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".photo")).to_have_count(6)


def exercise_visual_dock_and_folder_ux(page, port: int, out_dir: Path | None = None):
    """Verify all 3 Iris DEA-1048 visual checks:
    1) 12 top-level folders with last row '雨季' having child: scrollable completely above single/dual/expanded dock with zero hit occlusion.
    2) Tapping '写入中' on Folders tab shows visible inline .task-guard-note and clears on tab switch.
    3) Long target directory name '夏日旅行精选原图' preserves visible '（1/6）' progress without truncation.
    """
    seed_page(page, port, show_dot=False)
    page.evaluate("""async () => {
        await __store.importDirectories({
            paths: ['夏日旅行精选原图', '星海', '山岚', '云间', '月光', '花火', '青空', '冬雪', '晨曦', '雨季/子集']
        })
        const dirs = (await __store.listDirectories()).directories
        window.__longId = dirs.find(d => d.relativePath === '夏日旅行精选原图').id
        __store.simulateVisibility(1, false)
        __store.simulateVisibility(1, true)
        const origSort = __store.sortPhoto.bind(__store)
        window.__longGates = []
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __longId) {
                await new Promise(resolve => window.__longGates.push(resolve))
            }
            return origSort(opts)
        }
    }""")
    session = page.context.new_cdp_session(page)

    # Sort 6 photos into long folder name '夏日旅行精选原图' (#4 on ring) and release 1/6.
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "夏日旅行精选原图")
    page.wait_for_function("window.__longGates.length > 0")
    page.evaluate("window.__longGates.shift()()")
    expect(page.locator(".task-progress")).to_have_text("（1/6）")

    # Check 3: Long folder name MUST keep '批次 #1' and '（1/6）' fully visible inside .task-row!
    geom = page.evaluate("""() => {
        const row = document.querySelector('.task-row').getBoundingClientRect()
        const batch = document.querySelector('.task-batch').getBoundingClientRect()
        const prog = document.querySelector('.task-progress').getBoundingClientRect()
        const guard = document.querySelector('.task-guard').getBoundingClientRect()
        return {
            batchVisible: batch.width > 20 && batch.left >= row.left,
            progVisible: prog.width > 20 && prog.right <= guard.left + 1 && prog.right <= row.right,
        }
    }""")
    assert geom == {"batchVisible": True, "progVisible": True}, geom
    if out_dir:
        page.wait_for_timeout(420)
        page.screenshot(path=out_dir / "iris-long-name.png")

    def verify_last_row_reachable(label: str):
        listing = page.locator(".directory-list")
        listing.evaluate("e => { e.scrollTop = e.scrollHeight }")
        page.wait_for_timeout(420)
        row = page.locator(".directory-item").filter(has_text="雨季")
        child_btn = row.locator("button").nth(1)
        main_btn = row.locator("button").nth(0)
        hit_check = page.evaluate("""() => {
            const dock = document.querySelector('.activity-dock')?.getBoundingClientRect()
            const rows = [...document.querySelectorAll('.directory-item')]
            const last = rows.find(r => r.textContent.includes('雨季'))
            const rRect = last.getBoundingClientRect()
            const btns = last.querySelectorAll('button')
            const hitOf = (el) => {
                const b = el.getBoundingClientRect()
                const cx = b.left + b.width / 2
                const cy = b.top + b.height / 2
                const hit = document.elementFromPoint(cx, cy)
                return { ok: !!hit && el.contains(hit), hitText: hit?.textContent?.trim() ?? '' }
            }
            return {
                aboveDock: !dock || rRect.bottom <= dock.top + 1,
                mainHit: hitOf(btns[0]),
                childHit: hitOf(btns[1]),
            }
        }""")
        assert hit_check["aboveDock"] and hit_check["mainHit"]["ok"] and hit_check["childHit"]["ok"], (label, hit_check)
        if out_dir:
            page.wait_for_function("() => !document.querySelector('.sort-light, .departing')")
            page.screenshot(path=out_dir / f"iris-{label}.png")

    # Check 1a (single-layer dock) + Check 2 (inline guard note visible on Folders tab!).
    page.locator("nav").get_by_role("button", name="文件夹", exact=True).tap()
    expect(page.locator(".directory-browser")).to_be_visible()
    verify_last_row_reachable("single-end")

    # Tap '写入中' on Folders tab -> inline note MUST be visible, last row STILL reachable, and clears on tab switch!
    page.locator(".task-activity .task-guard").tap()
    expect(page.locator(".task-activity .task-guard-note")).to_be_visible()
    expect(page.locator(".task-activity .task-guard-note")).to_contain_text("还有 5 张正在处理，完成后自动开放撤销")
    verify_last_row_reachable("folder-guard")

    # Open 乙, sort 2 photos (#2, #3) to 乙/精选, return to Folders tab -> verify dual-layer AND expanded 2-batch reachability!
    page.locator(".directory-list").evaluate("e => { e.scrollTop = 0 }")
    page.locator(".directory-item").filter(has_text="乙").locator("button").first.tap()
    expect(page.locator(".task-activity .task-guard-note")).to_have_count(0)
    for _ in range(2):
        page.locator(".photo").first.tap()
        page.locator(".viewer").get_by_text("分拣").tap()
        page.locator(".safe .row").filter(has_text="精选").tap()
    page.get_by_text("‹ 文件夹", exact=True).tap()
    expect(page.locator(".directory-browser")).to_be_visible()
    expect(page.locator("aside")).to_contain_text("2 笔")
    verify_last_row_reachable("dual-end")

    page.locator("aside").get_by_text("2 笔", exact=True).tap()
    expect(page.locator("aside > div")).to_have_count(2)
    verify_last_row_reachable("expanded-end")

    # Drain remaining gates cleanly.
    for _ in range(5):
        page.wait_for_function("window.__longGates.length > 0")
        page.evaluate("window.__longGates.shift()()")
    expect(page.locator(".task-activity")).to_have_count(0)


def exercise_interrupted_undo_restart(page, port: int, undone_count: int, expected_phrase: str, expect_complete: bool):
    """Cold restart mid-undo at 0/6, 2/6, and 6/6: verify exact recovery message, folder counts, and transfer queue."""
    seed_page(page, port, show_dot=False)
    session2 = page.context.new_cdp_session(page)
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session2, "甲")
    expect(page.locator("aside")).to_contain_text("6 张已归档到 甲")

    # Gate undoMove so undo interrupts right after `undone_count` entries commit!
    page.evaluate(
        """(limit) => {
        const origUndo = __store.undoMove.bind(__store)
        window.__undoSeen = 0
        window.__undoDone = 0
        __store.undoMove = async opts => {
            window.__undoSeen++
            if (window.__undoSeen <= limit) {
                const res = await origUndo(opts)
                window.__undoDone++
                if (limit === 6 && window.__undoDone === 6) {
                    // Snapshot persisted journal just before completion clears it to simulate crash right after 6th DB commit.
                    window.__preClearJournal = localStorage.getItem('picgrab:inflight-tasks:v1')
                }
                return res
            }
            return new Promise(() => {})
        }
    }""",
        undone_count,
    )
    page.locator("aside").get_by_text("撤销", exact=True).tap()
    if undone_count < 6:
        page.wait_for_function("limit => window.__undoSeen > limit", arg=undone_count)
    else:
        page.wait_for_function("window.__undoDone === 6 && !!window.__preClearJournal")
    snapshot = page.evaluate(
        """async () => ({
        jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId),
        transferWaiting: (await __computer.transferStatus()).waiting,
        journal: localStorage.getItem('picgrab:inflight-tasks:v1') || window.__preClearJournal,
    })"""
    )
    assert len(snapshot["jiaIds"]) == 6 - undone_count, snapshot
    assert snapshot["transferWaiting"] == 6 - undone_count, snapshot
    assert snapshot["journal"], "Expected persisted undo journal before restart"

    page.add_init_script(f"window.__undoRestartSeed = {json.dumps(snapshot)};")
    page.goto(f"http://127.0.0.1:{port}")
    page.evaluate("""async () => {
        const { picGrabStore: store } = await import('/src/native/picgrabPlugin.ts')
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240"><rect width="200" height="240" fill="#4a90d9"/></svg>'
        const origInit = store.initialize.bind(store)
        store.initialize = async opts => {
            await origInit(opts)
            await store.importDirectories({ paths: ['甲'] })
            const dirs = (await store.listDirectories()).directories
            const jiaId = dirs.find(d => d.relativePath === '甲').id
            const now = Date.now(), minStart = now - (now % 60000)
            for (let i = 1; i <= 12; i++) {
                store.simulateSave({
                    mediaId: i, addedAtMs: Math.min(now, minStart + (14 - i)), width: 200, height: 240,
                    uri: 'data:image/svg+xml,' + encodeURIComponent(svg), displayName: 'p' + i + '.png',
                })
            }
            for (const id of window.__undoRestartSeed.jiaIds) {
                await store.sortPhoto({ entryId: id, targetDirectoryId: jiaId })
            }
            localStorage.setItem('picgrab:inflight-tasks:v1', window.__undoRestartSeed.journal)
            return store.bootstrap()
        }
    }""")
    page.locator(".primary").click()
    expect(page.locator(".recovery-bar")).to_contain_text(expected_phrase)
    assert ("确认完成" in page.locator(".recovery-bar").inner_text()) is expect_complete
    expect(page.locator(".directory-strip button").filter(has_text="甲")).to_contain_text(str(6 - undone_count))
    expect(page.locator(".photo")).to_have_count(6 + undone_count)


def exercise_superseded_retry_and_selection_stability(page, port: int):
    """Browser E2E regression for Sentinel round-3 invariants:
    1) Superseded failed delete entry is excluded on settle/retry while untouched failed entry stays retryable.
    2) Returning a photo mid-batch & selecting it in root stays selected when the older batch finishes (even with 650ms read lag),
       and the symmetric undo-settle path keeps a re-archived photo selected in 甲 when older undo finishes.
    """
    seed_page(page, port, show_dot=False)
    session = page.context.new_cdp_session(page)

    # Part A: Delete 3 photos; #1 & #2 fail immediately, #3 pauses. Move #1 -> 甲, finish #3 ->
    # retry button must show ONLY (1) for untouched #2, and retrying must keep #1 in 甲 with waiting=1.
    page.evaluate("""() => {
        let calls = 0
        const origDelete = __store.deletePhotoEntry.bind(__store)
        __store.deletePhotoEntry = async opts => {
            calls++
            if (calls === 1 || calls === 2) throw new Error('写入暂缓')
            if (calls === 3) await new Promise(resolve => { window.__resumeDel3 = resolve })
            return origDelete(opts)
        }
    }""")
    page.get_by_text("多选", exact=True).tap()
    for i in range(3):
        page.locator(".photo").nth(i).tap()
    # Drag selected 3 photos to top delete zone.
    page.locator(".scroll").first.evaluate("e => e.scrollTop = 0")
    page.wait_for_timeout(80)
    box = page.locator(".photo[aria-pressed=true]").first.bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": cx, "y": cy}]})
    expect(page.locator(".safe")).to_be_visible()
    page.wait_for_timeout(320)
    drop = page.locator(".top-zone.delete").bounding_box()
    tx, ty = drop["x"] + drop["width"] / 2, drop["y"] + drop["height"] / 2
    for step in range(1, 11):
        session.send(
            "Input.dispatchTouchEvent",
            {"type": "touchMove", "touchPoints": [{"x": cx + (tx - cx) * step / 10, "y": cy + (ty - cy) * step / 10}]},
        )
    expect(page.locator(".top-zone.delete.hit")).to_be_visible()
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

    page.wait_for_function("!!window.__resumeDel3")
    expect(page.locator(".photo")).to_have_count(11)
    first_id = int(page.locator(".photo").first.get_attribute("data-entry"))
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="甲").tap()
    expect(page.locator("aside")).to_contain_text("#2")

    page.evaluate("window.__resumeDel3()")
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".retry-failed")).to_have_text("重试失败 (1)")
    page.locator(".retry-failed").tap()
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".retry-failed")).to_have_count(0)
    after_retry = page.evaluate("""async () => ({
        jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId),
        waiting: (await __computer.transferStatus()).waiting,
    })""")
    assert after_retry == {"jiaIds": [first_id], "waiting": 1}, after_retry

    # Part B: 6 photos -> 甲 stops at 1/6; return photo 1 to root, select it in root, then finish remaining 5
    # with 650ms read latency -> selection MUST stay 1 with zero "已不可用" warning!
    seed_page(page, port, show_dot=False)
    page.evaluate("""() => {
        const origSort = __store.sortPhoto.bind(__store)
        window.__selGates = []
        __store.sortPhoto = async opts => {
            if (opts.targetDirectoryId === __dirs.jiaId) {
                await new Promise(resolve => window.__selGates.push(resolve))
            }
            return origSort(opts)
        }
    }""")
    page.get_by_text("多选", exact=True).tap()
    for i in range(6):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    page.wait_for_function("window.__selGates.length > 0")
    page.evaluate("window.__selGates.shift()()")
    expect(page.locator(".task-activity")).to_contain_text("1/6")

    page.locator(".directory-strip button").filter(has_text="甲").tap()
    expect(page.locator(".photo")).to_have_count(1)
    page.locator(".photo").first.tap()
    page.locator(".viewer").get_by_text("分拣").tap()
    page.locator(".safe .row").filter(has_text="不属于").tap()
    page.get_by_label("上一级", exact=True).tap()
    expect(page.locator(".photo")).to_have_count(7)
    page.get_by_text("多选", exact=True).tap()
    page.locator(".photo").first.tap()
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(1)

    page.evaluate("""() => {
        const origRead = __store.listDirectoryPhotos.bind(__store)
        __store.listDirectoryPhotos = async opts => {
            await new Promise(resolve => setTimeout(resolve, 650))
            return origRead(opts)
        }
    }""")
    for _ in range(5):
        page.wait_for_function("window.__selGates.length > 0")
        page.evaluate("window.__selGates.shift()()")
    expect(page.locator(".task-activity")).to_have_count(0)
    page.wait_for_timeout(900)
    expect(page.locator(".photo")).to_have_count(7)
    expect(page.locator(".photo[aria-pressed=true]")).to_have_count(1)
    expect(page.locator(".news")).to_have_count(0)


def exercise_locked_failed_retry_recovery(page, port: int):
    """Browser E2E regression for Sentinel round-4:
    1) Partial copy lock during retry (via simulated sortPhotos bridge): retries unlocked item immediately,
       preserves locked item in failedTasks, auto-recovers retry button after copy settles -> both original entries in 甲, waiting=2.
    2) Full copy lock during retry: disables retry with live lock reason, auto-recovers after copy settles -> both archived, waiting=2.
    """
    def drag_to_copy(p, sess):
        p.locator(".scroll").first.evaluate("e => e.scrollTop = 0")
        p.wait_for_timeout(80)
        box = p.locator(".photo[aria-pressed=true]").first.bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        sess.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": cx, "y": cy}]})
        expect(p.locator(".safe")).to_be_visible()
        p.wait_for_timeout(320)
        drop = p.locator(".top-zone.copy").bounding_box()
        tx, ty = drop["x"] + drop["width"] / 2, drop["y"] + drop["height"] / 2
        for step in range(1, 11):
            sess.send(
                "Input.dispatchTouchEvent",
                {"type": "touchMove", "touchPoints": [{"x": cx + (tx - cx) * step / 10, "y": cy + (ty - cy) * step / 10}]},
            )
        expect(p.locator(".top-zone.copy.hit")).to_be_visible()
        sess.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

    # Part A: Partial lock with simulated sortPhotos bridge.
    seed_page(page, port, show_dot=False)
    session = page.context.new_cdp_session(page)
    page.evaluate("""() => {
        let fails = 0
        const origSort = __store.sortPhoto.bind(__store)
        const origCopy = __store.duplicatePhotoToRoot.bind(__store)
        __store.sortPhoto = async o => {
            if (++fails <= 2) throw new Error('写入暂缓')
            return origSort(o)
        }
        __store.sortPhotos = async ({ entryIds, targetDirectoryId, viaDirectoryId }) => {
            const results = []
            for (const entryId of entryIds) {
                try {
                    results.push({ entryId, move: await __store.sortPhoto({ entryId, targetDirectoryId, viaDirectoryId }) })
                } catch {
                    results.push({ entryId, error: { code: 'STORAGE', message: '写入暂缓' } })
                }
            }
            return { results }
        }
        __store.duplicatePhotoToRoot = async o => {
            await new Promise(resolve => { window.__releaseCopy = resolve })
            return origCopy(o)
        }
    }""")
    page.get_by_text("多选", exact=True).tap()
    for i in range(2):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    expect(page.locator(".retry-failed")).to_have_text("重试失败 (2)")
    page.locator(".photo[aria-pressed=true]").last.tap()
    drag_to_copy(page, session)
    page.wait_for_function("!!window.__releaseCopy")
    expect(page.locator(".retry-failed")).to_be_enabled()
    expect(page.locator(".retry-failed")).to_have_text("重试失败 (1)")
    page.locator(".retry-failed").tap()
    expect(page.locator(".retry-failed")).to_be_disabled()
    page.evaluate("window.__releaseCopy()")
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".retry-failed")).to_be_enabled()
    page.locator(".retry-failed").tap()
    expect(page.locator(".retry-failed")).to_have_count(0)
    res_a = page.evaluate("""async () => ({
        jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId).sort((a, b) => a - b),
        waiting: (await __computer.transferStatus()).waiting,
    })""")
    assert res_a == {"jiaIds": [1, 3], "waiting": 2}, res_a

    # Part B: Full lock -> disabled with live lock reason, auto-recovers after copy completes.
    seed_page(page, port, show_dot=False)
    page.evaluate("""() => {
        let fails = 0
        const origSort = __store.sortPhoto.bind(__store)
        const origCopy = __store.duplicatePhotoToRoot.bind(__store)
        __store.sortPhoto = async o => {
            if (++fails <= 2) throw new Error('写入暂缓')
            return origSort(o)
        }
        __store.duplicatePhotoToRoot = async o => {
            if (!window.__releaseCopyAll) await new Promise(resolve => { window.__releaseCopyAll = resolve })
            return origCopy(o)
        }
    }""")
    page.get_by_text("多选", exact=True).tap()
    for i in range(2):
        page.locator(".photo").nth(i).tap()
    drag_selected_to_folder(page, session, "甲")
    expect(page.locator(".retry-failed")).to_have_text("重试失败 (2)")
    drag_to_copy(page, session)
    page.wait_for_function("!!window.__releaseCopyAll")
    expect(page.locator(".retry-failed")).to_be_disabled()
    expect(page.locator(".problem-bar")).to_contain_text("正在复制到根目录，完成后自动恢复")
    page.evaluate("window.__releaseCopyAll()")
    expect(page.locator(".task-activity")).to_have_count(0)
    expect(page.locator(".retry-failed")).to_be_enabled()
    expect(page.locator(".problem-bar")).not_to_contain_text("正在复制到根目录")
    page.locator(".retry-failed").tap()
    expect(page.locator(".retry-failed")).to_have_count(0)
    res_b = page.evaluate("""async () => ({
        jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId).sort((a, b) => a - b),
        waiting: (await __computer.transferStatus()).waiting,
    })""")
    assert res_b == {"jiaIds": [1, 3], "waiting": 2}, res_b

    # Part C: Two unrelated failed batches (#1 -> 甲 with #2 copy lock, #3 -> 丙).
    # Dismissing ONLY #3 MUST keep #1 intact and retryable after #2 finishes;
    # and retrying auto-selected #3 MUST NOT flash a false "已不可用" toast!
    for dismiss_third in (True, False):
        seed_page(page, port, show_dot=False)
        page.evaluate("""() => {
            let fails = 0
            const origSort = __store.sortPhoto.bind(__store)
            const origCopy = __store.duplicatePhotoToRoot.bind(__store)
            __store.sortPhoto = async o => {
                if (++fails <= 4) throw new Error('写入暂缓')
                return origSort(o)
            }
            __store.duplicatePhotoToRoot = async o => {
                await new Promise(resolve => { window.__releaseCopyC = resolve })
                return origCopy(o)
            }
        }""")
        page.get_by_text("多选", exact=True).tap()
        for i in range(2):
            page.locator(".photo").nth(i).tap()
        drag_selected_to_folder(page, session, "甲")
        expect(page.locator(".retry-failed")).to_have_text("重试失败 (2)")
        page.locator(".photo[aria-pressed=true]").last.tap()
        drag_to_copy(page, session)
        page.wait_for_function("!!window.__releaseCopyC")

        page.get_by_text("多选", exact=True).tap()
        for eid in (2, 4):
            page.locator(f'.photo[data-entry="{eid}"]').tap()
        drag_selected_to_folder(page, session, "丙")
        expect(page.locator(".problem-bar")).to_contain_text("#3")

        if dismiss_third:
            # Dismissing #3 must reveal #1 without losing it!
            page.locator(".problem-bar [role=alert]").tap()
            expect(page.locator(".problem-bar")).to_contain_text("#1")
        else:
            # Retrying auto-selected #3 must NOT trigger a false "已不可用" toast and must reveal #1!
            page.locator(".retry-failed").tap()
            expect(page.locator(".problem-bar")).to_contain_text("#1")
            expect(page.locator(".news")).not_to_contain_text("已不可用")

        page.evaluate("window.__releaseCopyC()")
        expect(page.locator(".task-activity")).to_have_count(0)
        expect(page.locator(".retry-failed")).to_have_text("重试失败 (2)")
        expect(page.locator(".retry-failed")).to_be_enabled()
        page.locator(".retry-failed").tap()
        expect(page.locator(".retry-failed")).to_have_count(0)
        res_c = page.evaluate("""async () => ({
            jiaIds: (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId).sort((a, b) => a - b),
            waiting: (await __computer.transferStatus()).waiting,
        })""")
        expected_waiting = 2 if dismiss_third else 4
        assert res_c == {"jiaIds": [1, 3], "waiting": expected_waiting}, (dismiss_third, res_c)


def exercise_retry_selection_isolation(page, port: int):
    """Browser E2E regression for Sentinel round-6:
    Late retry partial-failure callbacks MUST NEVER replace user's current selection ([2] or [2, 4])
    or re-open cancelled multi-select (cancel button / Escape), while still keeping the failed item retryable.
    """
    session = page.context.new_cdp_session(page)
    for mode in ("partial", "cancel", "back", "change", "success"):
        seed_page(page, port, show_dot=False)
        limit = 2 if mode == "success" else 3
        page.evaluate("""(limit) => {
            let n = 0
            const origSort = __store.sortPhoto.bind(__store)
            __store.sortPhoto = async o => {
                if (++n <= limit) throw new Error('写入暂缓')
                return origSort(o)
            }
            __store.sortPhotos = async ({ entryIds, targetDirectoryId, viaDirectoryId }) => {
                window.__retryCalls = (window.__retryCalls || 0) + 1
                if (window.__retryCalls === 2) {
                    await new Promise(resolve => { window.__finishRetry = resolve })
                }
                const results = []
                for (const entryId of entryIds) {
                    try {
                        results.push({ entryId, move: await __store.sortPhoto({ entryId, targetDirectoryId, viaDirectoryId }) })
                    } catch {
                        results.push({ entryId, error: { code: 'STORAGE', message: '写入暂缓' } })
                    }
                }
                return { results }
            }
        }""", limit)
        page.get_by_text("多选", exact=True).tap()
        for eid in (1, 3):
            page.locator(f'.photo[data-entry="{eid}"]').tap()
        drag_selected_to_folder(page, session, "甲")
        expect(page.locator(".retry-failed")).to_have_text("重试失败 (2)")
        expect(page.locator(".photo[aria-pressed=true]")).to_have_count(2)

        # Exit multi-select, re-enter and select ONLY photo 2, then retry failed batch [1, 3].
        page.locator(".select-mode").tap()
        page.get_by_text("多选", exact=True).tap()
        page.locator('.photo[data-entry="2"]').tap()
        selected_ids = lambda: page.locator(".photo[aria-pressed=true]").evaluate_all("els => els.map(e => +e.dataset.entry)")
        assert selected_ids() == [2]

        page.locator(".retry-failed").tap()
        page.wait_for_function("!!window.__finishRetry")
        assert selected_ids() == [2]

        if mode in ("cancel", "back"):
            if mode == "back":
                page.keyboard.press("Escape")
            else:
                page.locator(".select-mode").tap()
            expect(page.locator(".select-mode")).to_have_text("多选")
        elif mode == "change":
            page.locator('.photo[data-entry="4"]').tap()

        page.evaluate("window.__finishRetry()")
        expect(page.locator(".task-activity")).to_have_count(0)
        page.wait_for_timeout(300)

        counts = page.evaluate("""async () => [
            (await __store.listDirectoryPhotos({ directoryId: __dirs.jiaId })).photos.map(x => x.entryId).sort((a, b) => a - b),
            (await __computer.transferStatus()).waiting,
        ]""")
        assert counts == ([[1, 3], 2] if mode == "success" else [[3], 1]), (mode, counts)
        if mode in ("cancel", "back"):
            assert selected_ids() == [], (mode, selected_ids())
            expect(page.locator(".select-mode")).to_have_text("多选")
        elif mode == "change":
            assert sorted(selected_ids()) == [2, 4], (mode, selected_ids())
        else:
            assert selected_ids() == [2], (mode, selected_ids())
        if mode != "success":
            expect(page.locator(".retry-failed")).to_have_text("重试失败 (1)")


if __name__ == "__main__":
    port = 5235
    server = subprocess.Popen(
        ["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
        cwd=Path(__file__).resolve().parents[1],
    )
    try:
        deadline = time.monotonic() + 10
        while True:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=1):
                    break
            except OSError:
                if server.poll() is not None or time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)

        out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else None
        if out_dir:
            out_dir.mkdir(parents=True, exist_ok=True)
        size = {"width": 412, "height": 915}

        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                # 1. Measure fast timing without artificial video pacing (3 runs for median).
                samples = []
                for _ in range(3):
                    p = browser.new_page(viewport=size, has_touch=True, is_mobile=True)
                    p.set_default_timeout(6000)
                    samples.append(exercise_main_cross_page(p, port, record_pace=False))
                    p.close()

                # 2. If video directory requested, record a clean human-paced cross-page continuous video.
                if out_dir:
                    vp = browser.new_page(
                        viewport=size,
                        has_touch=True,
                        is_mobile=True,
                        record_video_dir=str(out_dir),
                        record_video_size=size,
                    )
                    vp.set_default_timeout(8000)
                    exercise_main_cross_page(vp, port, record_pace=True)
                    video_path = vp.video.path()
                    vp.close()
                    print(f"VIDEO_SAVED={video_path}")

                # 3. Stay-on-source + same-photo superseding/return + visual dock/folder UX + conflict guards + partial retry + background/restart + interrupted undo (0/6, 2/6, 6/6).
                for fn in (
                    exercise_mid_batch_stay_on_source,
                    exercise_same_photo_superseded_and_returned,
                    exercise_superseded_retry_and_selection_stability,
                    exercise_locked_failed_retry_recovery,
                    exercise_retry_selection_isolation,
                    exercise_conflict_and_recovery,
                    exercise_partial_failure_and_retry,
                    exercise_background_and_restart,
                ):
                    p = browser.new_page(viewport=size, has_touch=True, is_mobile=True)
                    p.set_default_timeout(6000)
                    fn(p, port)
                    p.close()
                p = browser.new_page(viewport=size, has_touch=True, is_mobile=True)
                p.set_default_timeout(6000)
                exercise_visual_dock_and_folder_ux(p, port, out_dir)
                p.close()
                for undone_count, expected_phrase, expect_complete in [
                    (0, "上次撤销已中断：批次 #1 的 6 张尚未撤销，仍留在 甲", False),
                    (2, "上次中断已恢复：批次 #1（撤销批次 #1）已撤销 2 张，剩余 4 张仍留在 甲", False),
                    (6, "上次撤销已确认完成：批次 #1（共 6 张已恢复到 根目录）", True),
                ]:
                    p = browser.new_page(viewport=size, has_touch=True, is_mobile=True)
                    p.set_default_timeout(6000)
                    exercise_interrupted_undo_restart(p, port, undone_count, expected_phrase, expect_complete)
                    p.close()

                print("TIMING_SAMPLES=" + json.dumps(samples, ensure_ascii=False))
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait()

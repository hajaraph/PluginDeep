"""One bounded local preview per invocation, in a fresh Chromium context."""
import base64
import json
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def preview(request):
    origin = request["origin"]
    local = urlsplit(origin)
    errors, logs = [], []

    def allowed(url):
        target = urlsplit(url)
        return target.scheme == "http" and target.netloc == local.netloc

    def record(target, text):
        if len(target) < 20:
            target.append(str(text)[:350])

    with sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": request["width"], "height": request["height"]},
            service_workers="block", accept_downloads=False,
        )
        context.route("**/*", lambda r: r.continue_() if allowed(r.request.url) else r.abort())
        context.route_web_socket("**/*", lambda ws: ws.close())
        page = context.new_page()
        page.set_default_timeout(3500)
        page.on("pageerror", lambda e: record(errors, e))
        page.on("console", lambda m: record(errors if m.type == "error" else logs, m.text))
        page.on("response", lambda r: record(errors, f"HTTP {r.status} {urlsplit(r.url).path}") if r.status >= 400 else None)
        try:
            page.goto(origin + request["path"], wait_until="domcontentloaded", timeout=12000)
            for action in request["actions"]:
                target = page.locator(action["selector"]).first
                op = action["op"]
                if op == "click":
                    target.click()
                elif op == "fill":
                    target.fill(action["value"])
                elif op == "press":
                    target.press(action["value"])
                elif op == "visible":
                    target.wait_for(state="visible")
                elif op == "text":
                    from playwright.sync_api import expect
                    expect(target).to_contain_text(action["value"], timeout=3500)
            page.wait_for_load_state("load")
        except Exception as exc:
            record(errors, exc)
        shot = page.screenshot(type="jpeg", quality=78, animations="disabled")
        result = {"title": page.title()[:200], "errors": errors, "console": logs,
                  "text": page.locator("body").inner_text()[:5000],
                  "screenshot": base64.b64encode(shot).decode("ascii")}
        browser.close()
        return result


print(json.dumps(preview(json.loads(sys.stdin.buffer.read()))))

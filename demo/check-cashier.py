"""Run on a fresh disposable local fixture only. Requires Python Playwright and Chromium."""
import os
from playwright.sync_api import sync_playwright, expect

origin = "http://127.0.0.1:8790"
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("POS_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1160, "height": 900})
    page.set_default_timeout(30000)
    expect.set_options(timeout=30000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(origin)
    find = page.locator
    expect(find("#checkout")).to_be_visible()
    expect(find("#stock")).to_have_text("12")
    find("#barcode").fill("000")
    find("#barcode").press("Enter")
    expect(find("#sell")).to_be_disabled()
    find("#sample").click()
    find("#add").click()
    expect(find("#sell")).to_be_disabled()
    find("#customer").select_option("0002")
    find("#cash").fill("400")
    find("#card").fill("600.01")
    expect(find("#sell")).to_be_disabled()
    find("#card").fill("600")
    expect(find("#sell")).to_be_enabled()
    if os.getenv("POS_CAPTURE_UI"):
        page.screenshot(path="ui-cart.png",full_page=True)

    # Drop only the response, after the server commits the sale.
    def lose_reply(route):
        reply = route.fetch(timeout=60000)
        assert reply.status == 200, reply.status
        assert reply.json()["state"] == "sold"
        route.abort()
    page.route(origin+"/cashier",lose_reply,times=1)
    find("#sell").click()
    expect(find("#message")).to_contain_text("אינו ידוע")
    expect(find("#checkout")).to_be_hidden()
    find("#refresh").click()
    expect(find("#stock")).to_have_text("11")
    expect(find("#reportTitle")).to_contain_text("X")
    expect(find("#drawer")).to_contain_text("400")
    order = find("#order").inner_text()
    assert order.startswith("order_")
    headers = {"Origin":origin,"X-POS-Demo":"cashier"}
    def post(data):
        return page.request.post(origin+"/cashier",headers=headers,data=data)
    sale = dict(action="sell",barcode="729000100001",customer="0002",cashAgorot=40000,cardAgorot=60000)
    replay = post(sale)
    assert replay.ok and replay.json()["orderId"] == order
    assert not post(dict(sale, cashAgorot=0,cardAgorot=100000)).ok
    page.reload()
    expect(find("#order")).to_have_text(order)
    page.set_viewport_size({"width":390,"height":844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    find("#refund").click()
    expect(find("#confirm")).to_be_disabled()
    find("#approved").check()
    find("#confirm").click()
    expect(find("#reportTitle")).to_contain_text("Z")
    expect(find("#stock")).to_have_text("12")
    expect(find("#net")).to_have_text("0 ₪")
    expect(find("#drawer")).to_have_text("0 ₪")
    if os.getenv("POS_CAPTURE_UI"):
        page.screenshot(path="ui-return.png",full_page=True)
    refund = dict(action="return",orderId=order,reason="החזרת פריט תקין",approved=True)
    assert not post(dict(refund,orderId="order_wrong")).ok
    replay = post(refund)
    assert replay.ok and replay.json()["state"] == "returned"
    assert not post(sale).ok
    page.reload()
    expect(find("#order")).to_have_text(order)
    expect(find("#refund")).to_be_hidden()
    assert not errors, errors
    print("PASS browser checkout, lost reply, split replay, X, full refund, Z, stock and reload")
    browser.close()

"""Playwright smoke test for PilotRegister on a fresh disposable local demo."""
import argparse
import os
from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--offline", action="store_true", help="Start without the local verification lanes")
mode.add_argument("--resume", metavar="ORDER_ID", help="Continue after restarting with lanes online")
args = parser.parse_args()

origin = "http://127.0.0.1:8790"
endpoint = origin + "/register"
lines = [
    dict(id="item-2", quantity=2, unitAgorot=14990),
    dict(id="item-3", quantity=1, unitAgorot=17990),
]
sale = dict(action="sell", customerId="customer-3", lines=lines, totalAgorot=47970)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("POS_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1160, "height": 900})
    expect.set_options(timeout=90000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    find = page.get_by_test_id

    def post(body):
        return page.request.post(endpoint, data=body, timeout=60000, max_redirects=0,
                                 headers={"Origin": origin, "X-POS-Demo": "cashier"})

    page.goto(origin)
    scan = find("pilotSearch")
    sell = find("medusaSell")
    if args.resume:
        expect(find("medusaOrderId")).to_have_text(args.resume)
        expect(find("medusaReceiptTotal")).to_have_text("479.70 ₪ · customer-3")
        expect(scan).not_to_be_editable()
        expect(sell).to_contain_text("אישור המשך הטיוטה")
        expect(sell).to_be_enabled()
        assert post({"action": "status"}).json()["state"] == "draft"
    else:
        expect(scan).to_be_editable()
        # Keep the sum internally consistent so this checks server pricing.
        forged = [dict(lines[0], unitAgorot=14989), lines[1]]
        assert post(dict(sale, lines=forged, totalAgorot=47968)).status == 400
        assert post({"action": "status"}).json()["state"] == "ready"

        for sku in ["DEMO-0002", "DEMO-0002", "DEMO-0003"]:
            scan.fill(sku)
            scan.press("Enter")
            expect(scan).to_have_value("")
        expect(sell).to_contain_text("479.70")
        expect(sell).to_be_disabled()
        page.get_by_role("button", name="בחירת לקוח").click()
        page.get_by_role("button", name="customer-3").click()
        expect(sell).to_be_enabled()

    if args.offline:
        sell.click()
        expect(sell).to_contain_text("אישור המשך הטיוטה")
        draft = post({"action": "status"}).json()
        assert draft["state"] == "draft" and draft["customerId"] == sale["customerId"]
        assert draft["lines"] == lines and draft["totalAgorot"] == sale["totalAgorot"]
        expect(find("medusaOrderId")).to_have_text(draft["orderId"])
        expect(scan).not_to_be_editable()
        assert not errors, errors
        browser.close()
        print(draft["orderId"])
        raise SystemExit(0)

    actions = []
    committed = {}

    def lose_sale_reply(route):
        body = route.request.post_data_json
        actions.append(body["action"])
        if body["action"] == "status":
            route.continue_()
            return
        assert route.request.method == "POST" and body == sale and not committed
        response = route.fetch(timeout=60000, max_redirects=0)
        assert response.status == 200, response.status
        committed.update(response.json())
        assert committed["state"] == "sold" and committed["orderId"].startswith("order_")
        route.abort()

    def check_receipt():
        expect(sell).to_have_count(0)
        expect(find("medusaOrderId")).to_be_visible()
        expect(find("medusaOrderId")).to_have_text(committed["orderId"])
        expect(find("medusaReceiptTotal")).to_have_text("479.70 ₪ · customer-3")
        expect(page.get_by_text("שולם בדמו 479.70 ₪", exact=True)).to_be_visible()
        expect(scan).not_to_be_editable()

    page.route(endpoint, lose_sale_reply)
    sell.click()
    check_receipt()
    if args.resume:
        assert committed["orderId"] == args.resume
    assert actions == ["sell", "status"], actions
    replay = post(sale)
    assert replay.status == 200 and replay.json() == committed
    for change in [dict(lines=lines[1:], totalAgorot=17990), dict(customerId="customer-4")]:
        conflict = post(dict(sale, **change))
        assert conflict.status == 409 and conflict.json() == {"error": "REGISTER_CART_CONFLICT"}
    page.reload()
    check_receipt()
    assert actions == ["sell", "status", "status"], actions
    assert not errors, errors
    browser.close()
    print("PilotRegister: sale, lost response, replay, conflict and reload passed")

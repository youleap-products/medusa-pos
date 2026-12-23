"""Playwright smoke test for PilotRegister on a fresh disposable local demo."""
import argparse
import os
from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--offline", action="store_true", help="Start without the local verification lanes")
mode.add_argument("--pending", action="store_true", help="Run with a local interruption after capture")
mode.add_argument("--resume", metavar="ORDER_ID", help="Continue after restarting with lanes online")
args = parser.parse_args()

origin = "http://127.0.0.1:8790"
endpoint = origin + "/register"
lines = [
    dict(id="item-2", quantity=2, unitAgorot=14990),
    dict(id="item-3", quantity=1, unitAgorot=17990),
]
cart = dict(customerId="customer-3", lines=lines, totalAgorot=47970, cashAgorot=10000, cardAgorot=37970)
sale = dict(action="sell", **cart)
changed_split = dict(cashAgorot=10001, cardAgorot=37969)
split_text = "מזומן 100.00 ₪ · אשראי 379.70 ₪"
resume_labels = {"draft": "אישור המשך הטיוטה", "pending": "בדיקה והמשך העסקה"}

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

    def expect_conflict(change):
        conflict = post(dict(sale, **change))
        assert conflict.status == 409 and conflict.json() == {"error": "REGISTER_CART_CONFLICT"}

    def check_saved(row):
        assert row["orderId"].startswith("order_")
        assert all(row[key] == value for key, value in cart.items())
        expect(find("medusaOrderId")).to_have_text(row["orderId"])
        expect(find("medusaReceiptTotal")).to_have_text("479.70 ₪ · customer-3")
        expect(find("medusaSplit")).to_have_text(split_text)
        expect(find("medusaCash")).to_have_count(0)
        expect(scan).not_to_be_editable()

    def interrupted_order():
        row = post({"action": "status"}).json()
        assert row["state"] in resume_labels
        check_saved(row)
        expect(sell).to_contain_text(resume_labels[row["state"]])
        expect(sell).to_be_enabled()
        expect_conflict(changed_split)
        assert post({"action": "status"}).json() == row
        return row

    requests = []
    page.on("request", lambda req: requests.append(req.post_data_json)
            if req.url == endpoint and req.method == "POST" else None)
    page.goto(origin)
    scan = find("pilotSearch")
    sell = find("medusaSell")
    if args.resume:
        expect(find("medusaOrderId")).to_have_text(args.resume)
        assert interrupted_order()["orderId"] == args.resume
        assert requests == [{"action": "status"}], requests
    else:
        expect(scan).to_be_editable()
        # Keep the sum internally consistent so this checks server pricing.
        forged = [dict(lines[0], unitAgorot=14989), lines[1]]
        assert post(dict(sale, lines=forged, totalAgorot=47968, cardAgorot=37968)).status == 400
        assert post(dict(sale, cashAgorot=10001)).status == 400
        assert post({"action": "status"}).json()["state"] == "ready"

        for sku in ["DEMO-0002", "DEMO-0002", "DEMO-0003"]:
            scan.fill(sku)
            scan.press("Enter")
            expect(scan).to_have_value("")
        expect(sell).to_contain_text("479.70")
        expect(sell).to_be_disabled()
        page.get_by_role("button", name="בחירת לקוח").click()
        page.get_by_role("button", name="customer-3").click()
        cash = find("medusaCash")
        for invalid in ["479.71", "100.001"]:
            cash.fill(invalid)
            expect(sell).to_be_disabled()
        cash.fill("100.00")
        expect(find("medusaSplit")).to_have_text(split_text)
        expect(sell).to_be_enabled()

    if args.offline or args.pending:
        expected = "draft" if args.offline else "pending"
        sell.click()
        expect(sell).to_contain_text(resume_labels[expected])
        saved = interrupted_order()
        assert saved["state"] == expected
        assert requests == [{"action": "status"}, sale, {"action": "status"}], requests
        assert not errors, errors
        browser.close()
        print(saved["orderId"])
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
        check_saved(committed)
        expect(page.get_by_text("שולם בדמו 479.70 ₪", exact=True)).to_be_visible()

    page.route(endpoint, lose_sale_reply)
    sell.click()
    check_receipt()
    if args.resume:
        assert committed["orderId"] == args.resume
    assert actions == ["sell", "status"], actions
    replay = post(sale)
    assert replay.status == 200 and replay.json() == committed
    for change in [dict(lines=lines[1:], totalAgorot=17990, cardAgorot=7990),
                   dict(customerId="customer-4"), changed_split]:
        expect_conflict(change)
    page.reload()
    check_receipt()
    assert actions == ["sell", "status", "status"], actions
    assert not errors, errors
    browser.close()
    print("PilotRegister: split sale, lost response, replay, conflict and reload passed")

"""After check-register.py --pending, restart the normal local register on the same fixture."""
import json
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

origin = "http://127.0.0.1:8790"
pins = json.loads(Path(".medusa/shift-8790.json").read_text(encoding="utf-8"))

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("POS_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1160, "height": 900})
    expect.set_options(timeout=90000)
    page.set_default_timeout(90000)
    find = page.get_by_test_id
    errors = []
    page.on("pageerror", lambda e: errors.append(e))

    def enter_pin(field, role):
        try:
            find(field).fill(pins[role])
        except Exception:
            raise AssertionError("Could not fill local demo PIN") from None

    def login():
        enter_pin("shiftCashierPin", "cashier")
        find("shiftLogin").click()
        expect(find("medusaOrderId")).to_be_visible()

    def post(path, body, manager=None):
        headers = {"Origin": origin, "X-POS-Demo": "cashier", "X-Cashier-Pin": pins["cashier"]}
        if manager:
            headers["X-Manager-Pin"] = pins[manager]
        for attempt in range(15):
            try:
                response = page.request.post(origin + path, data=body, headers=headers,
                                             timeout=60000, max_redirects=0)
            except Exception:
                raise AssertionError("Local request failed") from None
            if response.status != 409 or response.json().get("error") != "BUSY":
                return response
            page.wait_for_timeout(150 + 50 * attempt)
        raise AssertionError("Register still locked")

    def status(path):
        response = post(path, {"action": "status"})
        assert response.status == 200, (path, response.status)
        return response.json()

    def check_zero_sales(state):
        snapshot = status("/shift")
        assert snapshot["state"] == state
        report = snapshot["report"]
        for field in ("netSales", "cashSales", "cardSales", "transactionCount"):
            assert report[field] == 0, field
        assert report["expectedCash"] == report["opening"] == 5000
        assert not any(event["kind"] == "sale" for event in snapshot["audit"])
        return snapshot

    def check_canceled():
        expect(find("cancelMessage")).to_contain_text("ההזמנה בוטלה")
        expect(find("medusaOrderId")).to_have_text(order_id)
        expect(find("pilotSearch")).not_to_be_editable()
        expect(find("medusaSell")).to_have_count(0)
        expect(find("cancelSubmit")).to_have_count(0)
        saved = status("/register")
        assert saved["state"] == "canceled" and saved["orderId"] == order_id
        check_zero_sales("open")

    page.goto(origin)
    login()
    order_id = find("medusaOrderId").text_content()
    assert order_id.startswith("order_")
    pending = status("/register")
    assert pending["state"] == "pending" and pending["orderId"] == order_id
    assert (pending["cashAgorot"], pending["cardAgorot"]) == (10000, 37970)
    close = dict(action="Z", counted=5000, reason="")
    blocked = post("/shift", close)
    assert blocked.status == 409 and blocked.json()["error"] == "SHIFT_CONFLICT"
    check_zero_sales("open")
    action = dict(action="cancel", orderId=order_id)
    for role in ("cashier", "south"):
        assert post("/cancel", action, role).status == 403
    assert status("/register") == pending

    expect(find("cancelSubmit")).to_be_disabled()
    enter_pin("cancelManagerPin", "manager")
    with page.expect_response(lambda r: r.url == origin + "/cancel") as result:
        find("cancelSubmit").click()
    original = result.value
    assert original.request.post_data_json == action
    assert original.status == 200, original.status
    assert original.json()["state"] == "canceled"
    check_canceled()
    replay = post("/cancel", action, "manager")
    assert replay.status == 200 and replay.json() == original.json()
    page.reload()
    login()
    check_canceled()

    find("shiftCounted").fill("50")
    find("shiftZ").click()
    expect(find("shiftReport")).to_contain_text("Z")
    final = check_zero_sales("closed")
    assert final["report"]["counted"] == 5000 and final["report"]["variance"] == 0
    assert [e["id"] for e in final["audit"] if e["kind"] == "Z"] == [final["report"]["id"]]
    find("docsLoad").click()
    expect(find("docsClosed")).to_be_visible()
    expect(find("docsCount")).to_contain_text("מסמכים 1")
    docs = status("/documents")
    assert docs["netAgorot"] == 0 and docs["closed"]
    assert len(docs["documents"]) == 1 and docs["documents"][0]["kind"] == "cancel"
    assert docs["documents"][0]["orderId"] == order_id and docs == status("/documents")
    assert not errors
    browser.close()
    print("PASS pending close blocked, manager cancellation, replay, reload and balanced zero-sale Z")

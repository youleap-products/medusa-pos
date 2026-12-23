"""After check-register.py, on the same open disposable north shift and local store only."""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
modes = parser.add_mutually_exclusive_group()
modes.add_argument("--pause", action="store_true", help="Test fixture stops between receiving and refunding")
modes.add_argument("--resume", action="store_true", help="Confirm the paused return after restart")
args = parser.parse_args()
origin = "http://127.0.0.1:8790"
endpoint = origin + "/returns"
pins = json.loads(Path(".medusa/shift-8790.json").read_text(encoding="utf-8"))
plan = [
    dict(itemId="item-2", quantity=1, condition="good", cashAgorot=0, cardAgorot=14990),
    dict(itemId="item-2", quantity=1, condition="damaged", cashAgorot=0, cardAgorot=14990),
    dict(itemId="item-3", quantity=1, condition="good", cashAgorot=10000, cardAgorot=7990),
]

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("POS_TEST_CHROMIUM"))
    page = browser.new_page(viewport={"width": 1160, "height": 900})
    expect.set_options(timeout=20000)
    page.set_default_timeout(20000)
    find = page.get_by_test_id
    errors = []
    page.on("pageerror", lambda e: errors.append(e))

    def enter_pin(field, role):
        try:
            find(field).fill(pins[role])
        except Exception:
            raise AssertionError("Could not fill local demo PIN") from None

    def post(body, manager=None, url=endpoint):
        headers = {"Origin": origin, "X-POS-Demo": "cashier", "X-Cashier-Pin": pins["cashier"]}
        if manager:
            headers["X-Manager-Pin"] = pins[manager]
        for attempt in range(15):
            try:
                response = page.request.post(url, data=body, headers=headers, timeout=60000, max_redirects=0)
            except Exception:
                raise AssertionError("Local request failed") from None
            # A UI shift refresh can briefly hold the register lock.
            if response.status != 409 or response.json().get("error") != "BUSY":
                return response
            page.wait_for_timeout(150 + 50 * attempt)
        raise AssertionError("Register still locked")

    def history():
        result = post(dict(action="status", orderId=order))
        assert result.status == 200, result.status
        return result.json()

    def shift():
        result = post(dict(action="status"), url=origin + "/shift")
        assert result.status == 200, result.status
        return result.json()

    page.goto(origin)
    enter_pin("shiftCashierPin", "cashier")
    find("shiftLogin").click()
    expect(find("medusaOrderId")).to_be_visible()
    order = find("medusaOrderId").text_content()
    assert order.startswith("order_")
    expect(find("returnCount")).to_have_text("החזרות שהושלמו 0")
    expect(find("returnBalance")).to_have_text("יתרה להחזרה 479.70 ₪")
    initial = history()
    assert initial["completed"] == [] and bool(initial["pending"]) == args.resume
    assert shift()["state"] == "open"
    writes = []

    def lose_second_reply(route):
        body = route.request.post_data_json
        if body["action"] != "return":
            route.continue_()
            return
        writes.append(body)
        if len(writes) == 2:
            # The server has committed. Recovery must only read the result.
            try:
                response = route.fetch(timeout=60000, max_redirects=0)
            except Exception:
                raise AssertionError("Could not simulate lost return response") from None
            assert response.status == 200, response.status
            route.abort()
        else:
            route.continue_()

    page.route(endpoint, lose_second_reply)
    completed = []
    for n, line in enumerate(plan):
        if args.resume and n == 0:
            expect(find("returnQuantity")).not_to_be_editable()
            expect(find("returnSubmit")).to_contain_text("אישור המשך")
        else:
            find("returnItem-" + line["itemId"]).click()
            find("returnQuantity").fill("1")
            find("returnDamaged" if line["condition"] == "damaged" else "returnGood").click()
        split = f"מזומן {line['cashAgorot']/100:.2f} ₪ · אשראי {line['cardAgorot']/100:.2f} ₪"
        expect(find("returnSplit")).to_have_text(split)
        expect(find("returnSubmit")).to_be_disabled()
        enter_pin("returnManagerPin", "manager")
        find("returnSubmit").click()
        if args.pause:
            expect(find("returnSubmit")).to_contain_text("אישור המשך")
        else:
            expect(find("returnCount")).to_have_text(f"החזרות שהושלמו {n + 1}")
        assert len(writes) == n + 1
        body = writes[-1]
        request = body["request"]
        assert body["orderId"] == order and request == dict(line, id=request["id"])
        if n == 0 and args.resume:
            assert initial["pending"] == request
        if args.pause:
            paused = history()
            assert paused["completed"] == [] and paused["pending"] == request
            assert shift()["report"]["netSales"] == 47970
            assert not errors
            print("Pending", request["id"])
            browser.close()
            raise SystemExit(0)
        completed.append(request)
        assert len({r["id"] for r in completed}) == len(completed)
        balance = ["329.80", "179.90", "0.00"][n]
        expect(find("returnBalance")).to_have_text(f"יתרה להחזרה {balance} ₪")
        current = history()
        assert current["completed"] == completed and current["pending"] is None
        if n == 0:
            for role in ("cashier", "south"):
                assert post(body, role).status == 403
        replay = post(body, "manager")
        assert replay.status == 200 and replay.json() == current
        assert history() == current
        report = shift()["report"]
        assert report["cashRefunds"] == sum(r["cashAgorot"] for r in completed)
        assert report["cardRefunds"] == sum(r["cardAgorot"] for r in completed)

    expect(find("returnSubmit")).to_have_count(0)
    expect(find("shiftExpected")).to_contain_text("50.00")
    find("shiftCounted").fill("50")
    find("shiftZ").click()
    expect(find("shiftReport")).to_contain_text("Z")
    final = shift()
    assert final["state"] == "closed"
    for name, value in dict(kind="Z", opening=5000, counted=5000, expectedCash=5000, variance=0,
                            netSales=0, cashRefunds=10000, cardRefunds=37970).items():
        assert final["report"][name] == value, name
    refunds = [e for e in final["audit"] if e["kind"] == "refund"]
    assert len(refunds) == 3 and all(e["saleId"] == order and e["approverId"] == "manager-north" for e in refunds)
    assert sum(e["kind"] == "Z" for e in final["audit"]) == 1
    expect(find("medusaOrderId")).to_have_text(order)
    find("docsLoad").click()
    expect(find("docsClosed")).to_contain_text("התאמה לדוח Z הושלמה")
    expect(find("docsCount")).to_contain_text("מסמכים 4")
    expect(find("docsNet")).to_contain_text("0.00")
    def documents():
        result = post({"action": "status"}, url=origin + "/documents")
        assert result.status == 200
        return result.json()
    snapshot = documents()
    records = snapshot["documents"]
    assert snapshot["closed"] and snapshot["netAgorot"] == 0 and snapshot["expectedCashAgorot"] == 5000
    assert [r["kind"] for r in records] == ["sale", "refund", "refund", "refund"]
    assert [r["totalAgorot"] for r in records] == [47970, 14990, 14990, 17990]
    assert [r["condition"] for r in records[1:]] == ["good", "damaged", "good"]
    assert len(set(r["id"] for r in records)) == 4
    assert all(r["synthetic"] and r["orderId"] == order for r in records)
    assert snapshot == documents()
    assert not errors
    browser.close()
    print("PASS three returns, damaged item, tender caps, lost reply, replay, manager scope and balanced Z")

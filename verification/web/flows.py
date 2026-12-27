"""Role based browser flows on a fresh synthetic stack. Every step is verified in the database too.

Run through the stack runner, one suite per fresh stack:
  bash verification/run-browser.sh <evidence dir> verification/web/flows.py      (POS_QA_FLOW=journey)
Suites: journey, reload, lost-reply.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

from playwright.sync_api import expect, sync_playwright

BASE = os.environ['POS_QA_BASE']
CONTAINER = os.environ['POS_QA_CONTAINER']
EVIDENCE = Path(os.environ['POS_QA_EVIDENCE'])
HERE = Path(__file__).resolve().parent
ENVIRONMENT = 'Linux Chromium, disposable Medusa and PostgreSQL'
UNIT = 'POS synthetic unit'


class Gap(Exception):
    pass


class Suite:
    def __init__(self, page):
        self.page, self.failed, self.posts = page, False, []
        page.on('request', lambda r: self.posts.append(r.url.removeprefix(BASE).split('?')[0]) if r.method == 'POST' else None)

    def record(self, **entry):
        if os.environ.get('POS_QA_RECORDS'):
            with open(os.environ['POS_QA_RECORDS'], 'a') as out:
                out.write(json.dumps(entry, ensure_ascii=False) + '\n')
        print(entry['status'], entry['id'], entry['actual'], flush=True)

    def check(self, id, scenario, expected, run, network='local loopback'):
        started = time.monotonic()
        try:
            status, actual = 'passed_fixture', run()
        except Gap as error:
            status, actual = 'gap_observed', str(error)
        except Exception as error:
            status, actual = 'failed', str(error).strip().split('\n')[0][:300]
            self.failed = True
            self.page.screenshot(path=EVIDENCE / f'{id}.png')
        self.record(id=id, scenario=scenario, environment=ENVIRONMENT, network=network, expected=expected,
                    status=status, actual=actual, duration_ms=round((time.monotonic() - started) * 1000))
        if status == 'failed':
            raise SystemExit(1)

    # Accessible interactions
    def button(self, name):
        return self.page.get_by_role('button', name=name, exact=True)

    def tab(self, name):
        self.page.get_by_role('tab', name=name).click()

    def see(self, text):
        expect(self.page.get_by_text(text, exact=True).last).to_be_visible(timeout=15000)

    def sent(self, suffix):
        return sum(path.endswith(suffix) for path in self.posts)

    def enter(self):
        self.page.goto(BASE + '/local', wait_until='domcontentloaded')
        self.button('פתיחת הקופה').click()
        self.page.wait_for_url('**/products*')
        self.see(UNIT)

    def open_shift(self, amount):
        self.tab('Settings')
        self.page.get_by_label('Opening cash').fill(amount)
        self.button('Open shift').click()
        self.button('Confirm open').dblclick()
        self.see('X · Open shift')

    def scan(self, code):
        field = self.page.get_by_role('textbox', name='Product name, SKU or barcode')
        if not field.is_visible():
            self.tab('Scan')
        field.fill(code)
        field.press('Enter')

    def add(self):
        self.scan('00123456')
        self.button('Add one to cart').click()
        self.see(f'Added one {UNIT} to the cart.')
        self.page.get_by_label('Close scanner').click()  # The control has a label but no role
        self.tab('Cart')

    def add_after_recovery(self):
        self.page.goto(BASE + '/products')
        self.add()
        expect(self.button('Checkout')).to_be_enabled()

    def basket(self):
        self.add()
        self.button('Checkout').click()
        self.button('Add Customer').click()
        self.page.get_by_text('Demo Client', exact=True).last.click()
        self.button('Select Customer').click()
        self.page.get_by_text('In-store pickup', exact=True).last.click()
        self.page.get_by_text('Demo pickup', exact=True).last.click()
        self.see('Total')

    def pay(self, method, amount=None):
        self.page.get_by_text(method, exact=True).last.click()
        if amount:
            self.page.get_by_role('textbox', name='0.00').fill(amount)
        self.button('Add ' + method.lower()).dblclick()


def ledger():
    run = subprocess.run(['docker', 'exec', '-i', '-w', '/lab', CONTAINER, 'node', '-'], text=True,
                         input=(HERE / 'ledger.cjs').read_text(), capture_output=True, timeout=30, check=True)
    return json.loads(run.stdout)


def equal(actual, **expected):
    wrong = {k: (actual[k], v) for k, v in expected.items() if actual[k] != v}
    assert not wrong, f'database (actual, expected): {wrong}'


def api(path, token=None, method='GET', body=None):
    headers = {'Origin': BASE, 'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = urllib.request.Request(BASE + path, method=method, headers=headers, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=15) as reply:
            return reply.status, json.loads(reply.read() or 'null')
    except urllib.error.HTTPError as error:
        return error.code, None


def journey(s):
    page, state = s.page, {}

    def shift():
        s.enter()
        s.open_shift('100')
        equal(ledger(), shifts=1, closedShifts=0, orders=0, stocked=8)
        return 'One open shift with 100.00 after a double click on confirm'
    s.check('WEB-01', 'POS-FLOW-02', 'opening a shift twice creates one shift', shift)

    def unknown():
        s.scan('99999999')
        s.see('No variant matches 99999999.')
        equal(ledger(), drafts=0, orders=0)
        return 'A clear message was shown. No basket was created'
    s.check('WEB-02', 'POS-FLOW-01', 'an unknown barcode never changes the basket', unknown)

    def sale():
        s.basket()
        s.pay('Cash', '400')
        s.pay('Card')
        s.button('Complete sale').dblclick()
        s.see('Order confirmed!')
        equal(ledger(), orders=1, drafts=0, payments=1, captures=1, captured=1000, documents=1, refunds=0)
        assert s.sent('/pos-payments') == 1, f"{s.sent('/pos-payments')} payment postings"
        return 'Cash 400.00 and card 600.00. One order, one capture of 1,000.00, one demo document, one payment posting'
    s.check('WEB-03', 'POS-FLOW-02', 'a split sale with double clicks on every payment button is stored once', sale)

    def pickup():
        s.button('View Order').click()
        s.button('Mark as Fulfilled').click()
        s.button('Confirm').dblclick()
        s.button('Confirm demo handover').dblclick()
        s.button('Review full return').wait_for()
        equal(ledger(), deliveries=1, stocked=7, reserved=0)
        assert s.sent('/fulfillments') == 1 and s.sent('/pos-demo-pickup') == 1
        return 'One delivery. Stock moved from 8 to 7 with nothing reserved'
    s.check('WEB-04', 'POS-FLOW-03', 'a repeated handover delivers once and moves stock once', pickup)

    def refund():
        s.button('Review full return').click()
        s.button('Confirm return request').dblclick()
        s.button('Review stock receipt').click()
        equal(ledger(), stocked=7)
        s.button('Confirm stock receipt').dblclick()
        s.see('Stock received and verified')
        equal(ledger(), stocked=8, refunds=0)
        amount = page.get_by_role('textbox', name='Demo refund amount')
        page.get_by_role('button', name=re.compile('^Part 1 · cash')).click()
        amount.fill('401')
        s.button('Review demo refund').click()
        s.see('Check the amount and the remaining balance for this payment.')
        for part, value in (('Part 1 · cash', '400'), ('Part 2 · card', '600')):
            page.get_by_role('button', name=re.compile('^' + part)).click()
            amount.fill(value)
            s.button('Review demo refund').click()
            s.button('Confirm demo refund').dblclick()
            s.see('Demo refund verified against the payment and order.')
        equal(ledger(), refunds=2, refunded=1000, stocked=8, captures=1)
        return 'Stock returned once. 401.00 was refused on a 400.00 part. 400.00 cash and 600.00 card were refunded once each'
    s.check('WEB-05', 'POS-FLOW-04', 'a full return restores stock once and refunds each original tender up to its amount', refund)

    def manager():
        page.goto(BASE + '/products')
        s.basket()
        s.pay('Card', '300')
        remove, pin = s.button('Remove card payment ₪300.00'), page.get_by_role('textbox', name='Demo supervisor PIN')
        remove.click()
        s.button('Request manager approval').click()
        pin.fill('000000')
        s.button('Approve removal').click()
        s.see('Approval not verified. Card payment kept.')
        s.button('Keep card payment').click()
        expect(remove).to_be_visible()
        remove.click()
        s.button('Request manager approval').click()
        pin.fill('823571')
        s.button('Approve removal').click()
        expect(remove).to_have_count(0)
        s.pay('Cash')
        s.button('Complete sale').click()
        s.see('Order confirmed!')
        equal(ledger(), orders=2, captures=2, captured=2000, documents=2)
        return 'A wrong PIN kept the payment. The right PIN removed only that payment and the cashier finished in cash'
    s.check('WEB-06', 'POS-EMP-05', 'removing a card payment needs a valid manager approval for that payment', manager)

    def authorization():
        password = Path('transfer/private-test-pass').read_text().strip()
        login = lambda email, secret: api('/auth/user/emailpass', method='POST', body={'email': email, 'password': secret})
        assert login('clerk@example.invalid', 'wrong')[0] == 401
        clerk, other = (login(f'{name}@example.invalid', password)[1]['token'] for name in ('clerk', 'other'))
        order = api('/admin/orders?limit=1&fields=id', clerk)[1]['orders'][0]['id']
        pickup = {'fulfillment_id': 'ful_other', 'location_id': 'sloc_other', 'confirm': True}
        seen = {
            'no login reads the shift': api('/admin/pos-demo-shift')[0],
            'another worker reads the shift': api('/admin/pos-demo-shift', other)[0],
            'another worker hands over': api(f'/admin/orders/{order}/pos-demo-pickup', other, 'POST', pickup)[0],
            'another branch hands over': api(f'/admin/orders/{order}/pos-demo-pickup', clerk, 'POST', pickup)[0],
        }
        before = ledger()
        assert all(status in (400, 401, 403) for status in seen.values()), str(seen)
        equal(before, deliveries=1)
        return ', '.join(f'{k}: {v}' for k, v in seen.items())
    s.check('WEB-07', 'POS-EMP-02', 'the server refuses direct requests from another worker, another branch or no login', authorization)

    def z_report():
        page.goto(BASE + '/products')
        s.tab('Settings')
        s.see('X · Open shift')
        report = page.locator('body').inner_text()
        for label, value in (('Sales', '2'), ('Cash received', '₪1400.00'), ('Card received', '₪600.00'), ('Cash refunds', '₪400.00'),
                             ('Card refunds', '₪600.00'), ('Net sales', '₪1000.00'), ('Expected cash', '₪1100.00')):
            assert re.search(re.escape(label) + r'\s*' + re.escape(value), report), f'X report does not show {label} {value}'
        page.get_by_role('textbox', name='Counted cash').fill('1100')
        s.button('Close shift').click()
        page.get_by_role('button', name=re.compile('^Confirm close')).dblclick()
        s.see('Z · Closed shift')
        equal(ledger(), shifts=1, closedShifts=1)
        return 'X matched two sales, both tenders and both refunds. Expected cash 1,100.00. Two clicks closed one shift'
    s.check('WEB-08', 'POS-FLOW-05', 'X matches the journal, does not close the shift, and a repeated Z closes it once', z_report)

    def closed():
        page.goto(BASE + '/products')
        s.add()
        s.see('Open shift in Settings')
        assert s.button('Checkout').count() == 0, 'Checkout is offered on a closed shift'
        equal(ledger(), orders=2, captures=2)
        return 'The cart offers opening a shift in place of checkout. No order was created. Only the screen was checked here'
    s.check('WEB-09', 'POS-FLOW-05', 'a register with a closed shift takes no payment', closed)

    def accessibility():
        page.goto(BASE + '/products')
        problems, language = [], page.evaluate("[document.documentElement.lang, document.documentElement.dir || 'ltr']")
        script = """() => {
          // Other tabs stay mounted behind the current one, so only what a click would reach counts.
          const shown = e => {
            const r = e.getBoundingClientRect(), hit = r.width && r.height && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            return hit && (e.contains(hit) || hit.contains(e))
          }
          const all = [...document.querySelectorAll('#root *')].filter(shown)
          const roles = 'a,button,input,select,textarea,[role=button],[role=tab],[role=link],[role=radio],[role=checkbox],[role=searchbox]'
          const clickable = all.filter(e => getComputedStyle(e).cursor === 'pointer' && getComputedStyle(e.parentElement).cursor !== 'pointer')
          const controls = all.filter(e => e.matches(roles))
          const name = e => (e.getAttribute('aria-label') || e.innerText || e.placeholder || e.title || '').trim()
          return { withoutRole: clickable.filter(e => !e.closest(roles) && !e.querySelector(roles)).map(e => name(e).split('\\n')[0].slice(0, 40) || '(no text)'),
                   withoutName: controls.filter(e => !name(e) && !e.labels?.length).length,
                   small: controls.filter(e => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24 }).length }
        }"""
        # The scan screen hides the tab bar, so it comes last
        for name in ('Products', 'Orders', 'Cart', 'Settings', 'Scan'):
            s.tab(name)
            page.wait_for_timeout(1200)
            found = page.evaluate(script)
            if found['withoutRole'] or found['withoutName'] or found['small']:
                problems.append(f"{name}: {len(found['withoutRole'])} clickable without a role{' (' + ', '.join(found['withoutRole'][:4]) + ')' if found['withoutRole'] else ''}, "
                                f"{found['withoutName']} without a name, {found['small']} below 24px")
        if problems or language != ['he', 'rtl']:
            raise Gap(f'Document language {language[0] or "unset"}, direction {language[1]}. ' + '. '.join(problems))
        return 'Hebrew, right to left, and every control has a role, a name and a sufficient size'
    s.check('WEB-10', 'POS-UI-01', 'screens are Hebrew and right to left, and every control has a role, a name and a 24px target', accessibility)


def interrupted(s):
    s.enter()
    s.open_shift('100')
    s.basket()


def reload(s):
    def run():
        page = s.page
        interrupted(s)
        s.pay('Cash', '250')
        expect(s.button('Remove cash payment ₪250.00')).to_be_visible()
        page.reload(wait_until='domcontentloaded')
        s.see(UNIT)
        s.tab('Cart')
        s.button('Check payment status').click()
        s.see('Check payment status')
        page.get_by_text('Approved in simulator').wait_for()
        s.button('Refresh attempt status').click()
        page.wait_for_timeout(2500)
        equal(ledger(), orders=0, captures=0, payments=0)
        resumable = s.button('Add card').count() + s.button('Complete sale').count()
        page.goto(BASE + '/products')
        s.scan('00123456')
        s.button('Add one to cart').click()
        page.wait_for_timeout(2000)
        locked = page.get_by_text('Synthetic checkout is locked', exact=False).count() > 0
        page.goto(BASE + '/products')
        s.tab('Settings')
        s.see('X · Open shift')
        blocked = page.get_by_text('Closing is blocked', exact=False).count() > 0
        if not resumable:
            raise Gap('Nothing was charged twice, but the approved 250.00 cannot be continued or cancelled from the screen. '
                      f'New sale blocked: {"yes" if locked else "no"}. Shift closing blocked: {"yes" if blocked else "no"}')
        return 'The sale continued with the approved tender'
    s.check('WEB-20', 'POS-OFF-03', 'reloading the screen after a partial cash payment restores the sale with its approved tender', run)


def lost_reply(s):
    def run():
        page = s.page
        interrupted(s)
        s.pay('Cash')
        delivered = []

        def drop(route):
            delivered.append(route.fetch().status)
            route.abort()
        page.route('**/pos-payments', drop)
        s.button('Complete sale').click()
        s.see('Check payment status')
        page.unroute('**/pos-payments')
        equal(ledger(), payments=1, captures=1, captured=1000)
        page.reload(wait_until='domcontentloaded')
        s.see(UNIT)
        s.tab('Cart')
        page.wait_for_timeout(2500)
        check = s.button('Check payment status')
        if check.count():
            check.click()
            page.wait_for_timeout(3000)
        equal(ledger(), payments=1, captures=1, captured=1000, documents=1)
        assert delivered == [200] and s.button('Complete sale').count() == 0
        text = page.locator('body').inner_text()
        known = re.search(r'Payment status in Medusa: \w+', text)
        page.screenshot(path=EVIDENCE / 'WEB-21-after-reload.png')
        s.button('View orders').click()
        page.get_by_text(re.compile('^Order #')).first.click()
        s.see('Order Details')
        s.button('Review paid order').click()
        s.button('Confirm order completion').dblclick()
        s.button('Mark as Fulfilled').wait_for()
        equal(ledger(), orders=1, payments=1, captures=1, captured=1000, documents=1)
        page.goto(BASE + '/products')
        s.tab('Settings')
        s.see('X · Open shift')
        page.wait_for_timeout(1000)
        assert page.get_by_text('Closing is blocked', exact=False).count() == 0, 'Closing the shift is still blocked'
        s.add_after_recovery()
        return (f'One capture of 1,000.00 and no second charge was offered. After reload: {known.group(0) if known else "no server status"}. '
                'The cashier finished the original order from Orders, closing was released and a new cart opened')
    s.check('WEB-21', 'POS-OFF-04', 'a payment that was stored while its reply was lost is found again, charged once and can be finished', run,
            network='reply dropped after the server stored it')


def performance(s):
    """Interface timings in a connected browser. Samples are reported, never compared with a pilot device."""
    page = s.page
    s.enter()
    context = page.context
    state = context.storage_state()
    times = {'new_window_empty_cache': [], 'reload_same_window': [], 'scan_to_product': []}

    def timed(name, action):
        started = time.perf_counter()
        action()
        times[name].append((time.perf_counter() - started) * 1000)

    def ready(target):
        target.get_by_text(UNIT, exact=True).first.wait_for()
    for _ in range(20):
        fresh = context.browser.new_context(viewport={'width': 1320, 'height': 960}, storage_state=state)
        window = fresh.new_page()
        timed('new_window_empty_cache', lambda: (window.goto(BASE + '/products', wait_until='commit'), ready(window)))
        fresh.close()
    for _ in range(20):
        timed('reload_same_window', lambda: (page.reload(wait_until='commit'), ready(page)))
    option = page.get_by_role('radio', name=re.compile('^' + UNIT))
    for _ in range(30):
        s.scan('99999999')
        s.see('No variant matches 99999999.')
        timed('scan_to_product', lambda: (s.scan('00123456'), option.wait_for()))
    p95 = {name: round(sorted(v)[-(-len(v) * 95 // 100) - 1], 1) for name, v in times.items()}
    (EVIDENCE / 'browser-performance.json').write_text(json.dumps({
        'unit': 'ms', 'catalog': 'one synthetic product', 'samples': {name: len(v) for name, v in times.items()}, 'p95_ms': p95,
        'scope': 'Headless Chromium against a local Medusa on the same machine. No WAN, display or pilot device.'}, indent=2) + '\n')
    print('p95_ms', p95, flush=True)


SUITES = {'performance': performance, 'journey': journey, 'reload': reload, 'lost-reply': lost_reply}
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get('POS_CHROMIUM', '/usr/bin/chromium'),
                                         args=['--no-proxy-server', '--disable-dev-shm-usage'])
    page = browser.new_page(viewport={'width': 1320, 'height': 960})
    page.set_default_timeout(12000)
    try:
        SUITES[os.environ.get('POS_QA_FLOW', 'journey')](Suite(page))
    finally:
        browser.close()

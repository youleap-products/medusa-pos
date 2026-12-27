"""Shared parts of the browser suites: accessible interactions, records and database checks on a fresh synthetic stack."""
import json
import os
from pathlib import Path
import subprocess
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


def inside(script):
    """Run a script of this folder in the disposable container and return its JSON."""
    run = subprocess.run(['docker', 'exec', '-i', '-w', '/lab', CONTAINER, 'node', '-'], text=True,
                         input=(HERE / script).read_text(), capture_output=True, timeout=30, check=True)
    return json.loads(run.stdout)


def ledger():
    return inside('ledger.cjs')


def settled(**expected):
    """The interface saves in the background, so give the database a few seconds before comparing."""
    deadline = time.monotonic() + 8
    while True:
        found = ledger()
        if all(found[k] == v for k, v in expected.items()) or time.monotonic() > deadline:
            equal(found, **expected)
            return found
        time.sleep(0.3)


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


def main(suites):
    """Run the suite named by POS_QA_FLOW against the stack that run-browser.sh started."""
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get('POS_CHROMIUM', '/usr/bin/chromium'),
                                             args=['--no-proxy-server', '--disable-dev-shm-usage'])
        page = browser.new_page(viewport={'width': 1320, 'height': 960})
        page.set_default_timeout(12000)
        try:
            suites[os.environ.get('POS_QA_FLOW', next(iter(suites)))](Suite(page))
        finally:
            browser.close()

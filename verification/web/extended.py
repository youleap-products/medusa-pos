"""More browser flows: catalog and tax, basket handoff, worker session, orders and money corrections.

Run one suite per fresh stack:
  POS_QA_FLOW=catalog bash verification/run-browser.sh <evidence dir> verification/web/extended.py
Suites: catalog, handoff, session, orders. Products, tax and promotions are synthetic and exist only in the disposable container.
"""
import json
from pathlib import Path
import re

from harness import BASE, EVIDENCE, UNIT, Gap, Suite, api, equal, expect, inside, ledger, main, settled

SHIRT = 'QA shirt'
HOST = BASE.removeprefix('http://')
CLERK, OTHER = 'clerk@example.invalid', 'other@example.invalid'


def password():
    return Path('transfer/private-test-pass').read_text().strip()


def admin(path, body=None, method=None):
    """Set up synthetic data through the Medusa admin API of the disposable container."""
    global TOKEN
    if not TOKEN:
        TOKEN = api('/auth/user/emailpass', method='POST', body={'email': CLERK, 'password': password()})[1]['token']
    status, data = api('/admin' + path, TOKEN, method or ('POST' if body is not None else 'GET'), body)
    assert status == 200, f'{path} returned {status}'
    return data


TOKEN = None


def stock(sku, quantity, create=False):
    item = admin(f'/inventory-items?sku={sku}')['inventory_items'][0]['id']
    location = SEED()['location']
    path = f'/inventory-items/{item}/location-levels'
    if create:
        admin(path, {'location_id': location, 'stocked_quantity': quantity})
    else:
        admin(f'{path}/{location}', {'stocked_quantity': quantity})


def SEED():
    return json.loads(Path('transfer/seed.json').read_text())


def product(title, options, variants):
    return {'title': title, 'status': 'published', 'shipping_profile_id': SEED()['profile'], 'sales_channels': [{'id': SEED()['channel']}],
            'options': options, 'variants': variants}


def seed_catalog():
    pairs = [('S', 'Red'), ('S', 'Blue'), ('M', 'Red'), ('M', 'Blue'), ('L', 'Red')]  # There is no blue L
    admin('/products', product(SHIRT, [{'title': 'Size', 'values': ['S', 'M', 'L']}, {'title': 'Color', 'values': ['Red', 'Blue']}], [
        {'title': f'{size} / {color}', 'sku': f'QA-SH-{size}-{color}'.upper(), 'barcode': f'20000000000{i}', 'manage_inventory': True,
         'options': {'Size': size, 'Color': color}, 'prices': [{'currency_code': 'ils', 'amount': 120}]} for i, (size, color) in enumerate(pairs)]))
    for size, color in pairs:
        stock(f'QA-SH-{size}-{color}'.upper(), 0 if (size, color) == ('S', 'Red') else 5, create=True)
    bulk = [product(f'QA item {i:03}', [{'title': 'Variant', 'values': ['One']}], [
        {'title': 'One', 'sku': f'QA-IT-{i:03}', 'manage_inventory': False, 'options': {'Variant': 'One'},
         'prices': [{'currency_code': 'ils', 'amount': i + 1}]}]) for i in range(150)]
    for start in range(0, 150, 50):
        admin('/products/batch', {'create': bulk[start:start + 50]})
    assert inside('register-variants.cjs') == {'registered': 5}


def swipe_away(page):
    box = page.get_by_role('button', name='Swipeable item').last.bounding_box()
    y = box['y'] + 20
    page.mouse.move(1200, y)
    page.mouse.down()
    page.mouse.move(1000, y, steps=12)
    page.mouse.up()
    page.wait_for_timeout(700)
    page.mouse.click(1280, box['y'] + box['height'] / 2)


def discard_cart(s):
    s.button('Cancel Cart').click()
    if s.page.get_by_text('Are you sure you want to cancel the cart?').count():
        s.button('Yes').click()


def cart(s):
    s.page.goto(BASE + '/products')
    s.tab('Cart')
    s.page.wait_for_timeout(2000)


def finish(s):
    """Customer, pickup and full cash payment for the basket that is already in the cart."""
    choose(s)
    s.pay('Cash')
    s.button('Complete sale').click()
    s.see('Order confirmed!')


def choose(s):
    s.button('Checkout').click()
    s.see('Order Items')
    s.page.wait_for_timeout(800)
    if s.button('Add Customer').count():  # A basket from a kiosk already has its customer
        s.button('Add Customer').click()
        s.page.get_by_text('Demo Client', exact=True).last.click()
        s.button('Select Customer').click()
    s.page.get_by_text('In-store pickup', exact=True).last.click()
    s.page.get_by_text('Demo pickup', exact=True).last.click()
    s.see('Total')


def catalog(s):
    page = s.page
    seed_catalog()

    def shirt():
        page.goto(BASE + '/products')
        page.get_by_placeholder('Search products...').fill(SHIRT)
        page.get_by_text(SHIRT, exact=True).last.click()
        s.button('Add to cart').wait_for()

    def pick(*values):
        for value in values:
            page.get_by_role('dialog').get_by_text(value, exact=True).click()

    def search():
        s.enter()
        s.open_shift('100')
        s.tab('Products')
        first = page.get_by_text(re.compile(r'^QA item \d+$')).count()
        page.get_by_placeholder('Search products...').fill('QA item 137')
        s.see('QA item 137')
        expect(page.get_by_text(re.compile(r'^QA item \d+$'))).to_have_count(1)
        s.see('₪138.00')
        page.get_by_placeholder('Search products...').fill('')
        expect(page.get_by_text(re.compile(r'^QA item \d+$'))).not_to_have_count(1)
        seen = set()
        page.mouse.move(600, 500)
        for _ in range(60):
            seen |= set(page.get_by_text(re.compile(r'^(QA item \d+|QA shirt|' + UNIT + ')$')).all_inner_texts())
            if len(seen) == 152:
                break
            page.mouse.wheel(0, 700)
            page.wait_for_timeout(150)
        assert len(seen) == 152, f'{len(seen)} of 152 products were reached by scrolling'
        return f'Search found item 137 of 150 with its price. Scrolling reached all 152 products, {first} items were on the first screen'
    s.check('WEB-30', 'POS-FLOW-01', 'any product in a catalog of 152 is reachable by search and by scrolling', search)

    def sizes():
        shirt()
        pick('L', 'Blue')
        expect(s.button('Add to cart')).to_be_disabled()
        equal(ledger(), drafts=0)
        pick('M', 'Blue')
        s.see('Medusa reports 5 units at POS demo stock.')
        s.button('Add to cart').click()
        page.wait_for_url('**/cart')
        s.see(SHIRT)
        settled(drafts=1, draftLines=['QA-SH-M-BLUE x1 @120'])
        return 'Blue L does not exist and could not be added. Blue M was stored as SKU QA-SH-M-BLUE, one unit at 120.00'
    s.check('WEB-31', 'POS-FLOW-01', 'only a complete and existing combination of size and color enters the basket', sizes)

    def quantity():
        amount = page.locator('input').last
        box = amount.bounding_box()
        page.mouse.click(box['x'] + box['width'] + 14, box['y'] + box['height'] / 2)
        settled(draftLines=['QA-SH-M-BLUE x2 @120'], allReserved=2)
        s.see('₪240.00')
        amount.fill('3')
        settled(draftLines=['QA-SH-M-BLUE x3 @120'], allReserved=3)
        s.see('₪360.00')
        swipe_away(page)
        s.see('Your cart is empty')
        settled(draftLines=[], allReserved=0)
        discard_cart(s)
        settled(drafts=0, allReserved=0)
        return 'Plus gave 2, typing gave 3, and total and reservation followed. Removing the line and cancelling left no draft and no reservation'
    s.check('WEB-32', 'POS-FLOW-01', 'quantity changes, removal and cancel update the total, the stored draft and the reservation', quantity)

    def empty_stock():
        shirt()
        pick('S', 'Red')
        s.see('Medusa reports 0 units at POS demo stock.')
        expect(page.get_by_text('exceeding the reported stock', exact=False)).to_be_visible()
        s.button('Add to cart').click()
        s.see('Some variant does not have the required inventory')
        settled(draftLines=[], allReserved=0, orders=0, attempts=0)
        return 'A warning was shown before adding. Adding was refused with a message about missing inventory, and nothing was reserved'
    s.check('WEB-33', 'POS-OFF-05', 'an item with zero stock is announced and cannot be sold', empty_stock)

    def sold_out():
        shirt()
        pick('M', 'Red')
        s.button('Add to cart').click()
        page.wait_for_url('**/cart')
        s.see(SHIRT)
        settled(draftLines=['QA-SH-M-RED x1 @120'])
        choose(s)
        stock('QA-SH-M-RED', 0)
        s.pay('Cash')
        page.wait_for_timeout(2500)
        equal(ledger(), orders=0, payments=0, captures=0, attempts=0)
        assert s.button('Complete sale').count() == 0
        shown = page.locator('body').inner_text()
        page.screenshot(path=EVIDENCE / 'WEB-34.png')
        stock('QA-SH-M-RED', 5)
        cart(s)
        if s.button('Check payment status').count():
            s.button('Check payment status').click()
            s.see('Check payment status')
            page.wait_for_timeout(2500)
            page.screenshot(path=EVIDENCE / 'WEB-34-after.png')
            actions = [n for n in page.get_by_role('button').all_inner_texts() if n]
            page.goto(BASE + '/products')
            s.scan('200000000001')
            s.button('Add one to cart').click()
            page.wait_for_timeout(2000)
            cart(s)
            stuck = s.button('Check payment status').count() > 0
            message = 'Payment blocked. Check this sale with the other register before continuing.'
            raise Gap(f'The server refused the payment and stored nothing. The screen said "{message if message in shown else "no known message"}", which does not mention stock. '
                      f'After stock returned the cart opens only the payment check, with these actions: {", ".join(actions)}. Selling another item: {"blocked" if stuck else "possible"}')
        discard_cart(s)
        settled(drafts=0, allReserved=0)
        return 'The server refused the payment and nothing was stored. After stock returned the cart was still usable'
    s.check('WEB-34', 'POS-OFF-05', 'stock that runs out between basket and payment blocks the payment, and the register stays usable', sold_out)


def tax(s):
    page = s.page

    def run():
        seed_catalog()
        admin('/price-preferences', {'attribute': 'currency_code', 'value': 'ils', 'is_tax_inclusive': True})
        admin('/tax-regions', {'country_code': 'il', 'provider_id': 'tp_system', 'default_tax_rate': {'name': 'QA VAT', 'code': 'QA18', 'rate': 18}})
        variant = next(v['id'] for v in admin('/product-variants?fields=id,sku&limit=300')['variants'] if v['sku'] == 'QA-SH-M-BLUE')
        # Control: the same steps as the register (empty draft, then an edit that adds the item), but with the branch country on the draft
        control = admin('/draft-orders', {'email': 'client@example.invalid', 'region_id': SEED()['region'], 'sales_channel_id': SEED()['channel'],
                                          'shipping_address': {'country_code': 'il'}})['draft_order']['id']
        admin(f'/draft-orders/{control}/edit', {})
        admin(f'/draft-orders/{control}/edit/items', {'items': [{'variant_id': variant, 'quantity': 1}]})
        admin(f'/draft-orders/{control}/edit/confirm', {})
        control_tax = admin(f'/draft-orders/{control}?fields=total,tax_total')['draft_order']['tax_total']
        admin(f'/draft-orders/{control}', method='DELETE')
        assert round(control_tax, 2) == 18.31, f'control draft has tax {control_tax}'
        s.enter()
        s.open_shift('100')
        s.scan('200000000003')
        s.button('Add one to cart').click()
        s.see(f'Added one {SHIRT} to the cart.')
        page.get_by_label('Close scanner').click()
        s.tab('Cart')
        s.see('Before tax')
        page.wait_for_timeout(1500)
        cart = page.locator('body').inner_text()
        page.screenshot(path=EVIDENCE / 'WEB-35-cart.png')
        shown = re.search(r'Before tax\s*(₪[\d.,]+)\s*Tax\s*(₪[\d.,]+)\s*Total\s*(₪[\d.,]+)', cart).groups()
        finish(s)
        order = admin('/orders?limit=1&fields=total,tax_total,shipping_address.country_code')['orders'][0]
        equal(ledger(), orders=1, captured=120, documents=1)
        if round(order['tax_total'], 2) != 18.31 or shown != ('₪101.69', '₪18.31', '₪120.00'):
            raise Gap(f'Cart shows before tax {shown[0]}, tax {shown[1]}, total {shown[2]}. The completed order is stored with tax {order["tax_total"]:.2f} '
                      f'of {order["total"]:.2f}. The same steps with the branch country set when the draft is created give tax {control_tax:.2f} from the same server')
        return 'Before tax 101.69, tax 18.31, total 120.00 in the cart and in the completed order'
    s.check('WEB-35', 'POS-FLOW-02', 'with 18% VAT included in the price, a 120.00 item shows and stores tax 18.31', run)


def second_window(s):
    """Another register: separate browser storage, same worker and branch."""
    window = s.page.context.browser.new_context(viewport={'width': 1320, 'height': 960}).new_page()
    window.set_default_timeout(12000)
    other = Suite(window)
    other.enter()
    return other


def handoff(s):
    page = s.page
    s.enter()
    s.open_shift('100')
    other = second_window(s)
    unavailable = 'Handoff unavailable. Check the current cart, shift and original ticket before continuing.'

    def share(kind):
        page.goto(BASE + '/products')
        s.button('Handoff lab').click()
        s.button(kind).click()
        s.button('Add 00123456').click()
        s.button('Share basket').dblclick()
        code = page.get_by_text(re.compile(r'^(kiosk|self|seller):[0-9a-f-]{36}$'))
        code.wait_for()
        return code.inner_text()

    def read(register, code):
        register.page.goto(BASE + '/products')
        register.button('Handoff lab').click()
        register.page.get_by_placeholder('Shared basket code').fill(code)
        register.button('Read shared basket').click()

    def close(register):
        if register.button('Close handoffs').count():
            register.button('Close handoffs').click()

    def kiosk():
        code = share('Kiosk transfer')
        equal(ledger(), drafts=0)
        read(other, code)
        other.button('Open in Cart').wait_for()
        s.button('Open in Cart').click(no_wait_after=True)
        other.button('Open in Cart').click(no_wait_after=True)
        page.wait_for_timeout(4000)
        winners = [r for r in (s, other) if r.page.url.endswith('/cart')]
        assert len(winners) == 1, f'{len(winners)} registers opened the basket'
        loser = other if winners[0] is s else s
        loser.see(unavailable)
        settled(drafts=1, draftLines=['POS-SYN-001 x1 @1000'])
        finish(winners[0])
        equal(ledger(), orders=1, drafts=0, captures=1, captured=1000, documents=1)
        close(loser)
        return 'Two registers opened the same basket together. One got it and sold it once, the other got a clear refusal'
    s.check('WEB-40', 'POS-FLOW-01', 'a kiosk basket opened by two registers together becomes one draft and one sale', kiosk)

    def seller():
        code = share('Seller basket')
        assert s.button('Open in Cart').count() == 0
        s.button('Verify seller quote').dblclick()
        s.button('Confirm buyer ₪1,000.00').wait_for()
        assert s.button('Open in Cart').count() == 0
        close(s)
        read(other, code)
        other.button('Confirm buyer ₪1,000.00').dblclick()
        other.button('Open in Cart').click()
        other.page.wait_for_url('**/cart')
        settled(drafts=1)
        finish(other)
        equal(ledger(), orders=2, captures=2, captured=2000)
        return 'The basket could not be opened before the seller check and the buyer approval. It then moved to another register and was sold once'
    s.check('WEB-41', 'POS-FLOW-01', 'a seller basket needs a verified quote and buyer approval before it can be paid', seller)

    def self_scan():
        share('Self-scan')
        s.button('Open in Cart').click()
        page.wait_for_url('**/cart')
        settled(drafts=1)
        number = str(max(o['display_id'] for o in admin('/draft-orders?fields=display_id')['draft_orders']))

        def gate(register, text):
            register.page.goto(BASE + '/products')
            register.button('Handoff lab').click()
            register.page.get_by_placeholder('Self-scan order number').fill(number)
            register.button('Check exit').click()
            register.see(text)
        gate(other, 'Payment pending · exit blocked')
        assert other.button('Confirm single exit').count() == 0
        finish(s)
        gate(other, 'Paid · prepare pickup in Orders first')
        assert other.button('Confirm single exit').count() == 0
        s.button('View Order').click()
        s.button('Mark as Fulfilled').click()
        s.button('Confirm').click()
        s.button('Confirm demo handover').wait_for()
        before = ledger()['deliveries']
        for register in (s, other):
            register.page.goto(BASE + '/products')
            register.button('Handoff lab').click()
            register.page.get_by_placeholder('Self-scan order number').fill(number)
            register.button('Check exit').click()
            register.button('Confirm single exit').wait_for()
        for register in (s, other):
            register.button('Confirm single exit').click(no_wait_after=True)
        for register in (s, other):
            register.page.wait_for_timeout(2500)
        settled(deliveries=before + 1, orders=3, captures=3)
        gate(other, 'Exit verified · delivered once')
        return 'Exit was blocked before payment and before preparation. Two exit confirmations together gave one delivery'
    s.check('WEB-42', 'POS-FLOW-03', 'a self-scan exit is refused until payment and preparation, and is delivered once', self_scan)


def fill_login(s, email, secret, tab=True):
    page = s.page
    page.wait_for_timeout(700)  # The form is rebuilt once the saved session is read
    boxes = page.get_by_role('textbox')
    for box, value in ((boxes.nth(0), HOST), (boxes.nth(1), email), (page.locator('input[type=password]'), secret)):
        box.fill('')
        box.press_sequentially(value)
    if tab:
        page.keyboard.press('Tab')  # Sign In is enabled only after the last field loses focus


def sign_in(s, email, secret):
    fill_login(s, email, secret)
    s.button('Sign In').click()


def sign_out(s):
    s.tab('Settings')
    s.page.get_by_text('Log Out', exact=True).last.click()
    s.button('Log Out').last.click()
    s.page.wait_for_url('**/login')


def session(s):
    page = s.page
    stored = lambda key: page.evaluate('key => localStorage.getItem(key)', key)

    def first_click():
        s.enter()
        s.open_shift('100')
        sign_out(s)
        fill_login(s, CLERK, password(), tab=False)
        box = s.button('Sign In').bounding_box()
        clicks = 0
        while page.url.endswith('/login') and clicks < 3:
            page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            clicks += 1
            page.wait_for_timeout(2500)
        assert not page.url.endswith('/login'), 'three clicks did not sign in'
        if clicks > 1:
            raise Gap(f'After typing the password, Sign In is disabled until the field loses focus. The first click is lost and click {clicks} signs in')
        return 'One click signed the worker in'
    s.check('WEB-55', 'POS-UI-01', 'one click on Sign In after typing the password signs the worker in', first_click)

    def switch():
        page.goto(BASE + '/products')
        s.see(UNIT)
        sign_out(s)
        assert stored('apiKey') is None, 'the session token stayed on the register'
        page.goto(BASE + '/cart')
        page.wait_for_url('**/login')
        sign_in(s, OTHER, 'wrong')
        s.see('Invalid email or password')
        assert stored('apiKey') is None
        sign_in(s, OTHER, password())
        s.tab('Settings')
        s.see('Cannot verify this shift. Refresh before taking any action.')
        assert s.button('Close shift').count() == 0 and s.button('Open shift').count() == 0
        s.scan('00123456')
        s.button('Add one to cart').click()
        s.see('Cart update unconfirmed. Check the cart before scanning again.')
        equal(ledger(), shifts=1, closedShifts=0, orders=0, attempts=0, draftLines=[], allReserved=0)
        page.goto(BASE + '/products')
        s.see(UNIT)
        sign_out(s)
        sign_in(s, CLERK, password())
        s.tab('Settings')
        s.see('X · Open shift')
        return 'Logout removed the token and locked every screen. A wrong password was refused. The other worker could not see or close the open shift or fill a basket. The owner came back to it'
    s.check('WEB-50', 'POS-EMP-04', 'after logout nothing opens without a login, and another worker cannot use the open shift', switch)

    def wizard():
        page.get_by_text('Reset Setup', exact=True).last.click()
        s.button('Reset').click()
        page.wait_for_url('**/setup-wizard')
        page.goto(BASE + '/products')
        page.wait_for_url('**/setup-wizard')
        forward = page.get_by_role('button', name=re.compile('^(Next|Complete Setup)$')).last
        for choice in ('POS synthetic', 'Local demo', 'POS demo stock'):
            option = page.get_by_text(choice, exact=True).last
            option.wait_for()
            expect(forward).to_be_disabled()
            option.click()
            forward.click()
        s.button('Get Started').click()
        s.see(UNIT)
        seed = SEED()
        found = [stored(k) for k in ('sales_channel_id', 'region_id', 'stock_location_id')]
        assert found == [seed['channel'], seed['region'], seed['location']], 'the wizard saved other settings'
        s.tab('Settings')
        s.see('X · Open shift')
        return 'Reset cleared the setup. Each step needed a choice and no other screen opened before the end. The saved channel, region and location match, and the shift is still open'
    s.check('WEB-51', 'POS-EMP-01', 'a register without a setup sells nothing until channel, region and stock location are chosen', wizard)

    def abandoned():
        page.goto(BASE + '/products')
        s.add()
        settled(draftLines=['POS-SYN-001 x1 @1000'], reserved=1)
        sign_out(s)
        page.wait_for_timeout(2000)
        after = ledger()
        sign_in(s, CLERK, password())
        s.tab('Cart')
        page.wait_for_timeout(2000)
        empty = page.get_by_text('Your cart is empty').count() > 0
        if after['draftLines'] and empty:
            raise Gap(f"After logout and login the cart is empty, but the draft is still stored and holds {after['reserved']:g} unit of stock. The screen offers no way back to it")
        return 'The cart returned after login' if not empty else 'The draft and its reservation were released'
    s.check('WEB-52', 'POS-EMP-04', 'logging out with items in the cart either keeps the cart or releases its stock', abandoned)

    def outage():
        page.goto(BASE + '/products')
        s.see(UNIT)
        token = stored('apiKey')
        page.route('**/admin/**', lambda route: route.abort())
        page.reload(wait_until='domcontentloaded')
        page.wait_for_timeout(3000)
        page.screenshot(path=EVIDENCE / 'WEB-53.png')
        kept = stored('apiKey') == token
        screen = page.url.removeprefix(BASE)
        page.unroute('**/admin/**')
        page.reload(wait_until='domcontentloaded')
        page.wait_for_timeout(2500)
        if not kept or page.url.endswith('/login'):
            if page.url.endswith('/login'):
                sign_in(s, CLERK, password())
                s.see(UNIT)
            raise Gap(f'A reload while the server was unreachable deleted a valid login and opened {screen}. After the server returned the worker had to enter a password again')
        return 'The login survived and the register continued when the server returned'
    s.check('WEB-53', 'POS-OFF-01', 'a reload during a short server outage does not log the worker out', outage, network='Medusa requests fail, the application itself loads')

    def mid_payment():
        page.goto(BASE + '/products')
        s.basket()
        s.pay('Cash', '250')
        expect(s.button('Remove cash payment ₪250.00')).to_be_visible()
        attempts = ledger()['attempts']
        page.goto(BASE + '/products')
        s.see(UNIT)
        sign_out(s)
        sign_in(s, CLERK, password())
        s.see(UNIT)
        s.tab('Settings')
        s.see('X · Open shift')
        page.wait_for_timeout(1500)
        warned = page.get_by_text('Closing is blocked', exact=False).count() > 0
        s.tab('Cart')
        page.wait_for_timeout(2000)
        page.screenshot(path=EVIDENCE / 'WEB-54.png')
        offered = s.button('Check payment status').count() > 0
        equal(ledger(), attempts=attempts, orders=0, captures=0)
        if not offered:
            raise Gap(f'Logout was allowed with an approved 250.00. After login the cart no longer leads to that payment. Shift closing blocked: {"yes" if warned else "no"}')
        assert warned, 'the shift can close with an unresolved payment'
        return 'After login the cart leads to the earlier payment, closing the shift is blocked, and nothing was charged again'
    s.check('WEB-54', 'POS-OFF-03', 'logging out during a partly paid sale never hides the approved payment', mid_payment)


def orders(s):
    page = s.page

    def copy():
        s.enter()
        s.open_shift('100')
        s.basket()
        s.pay('Cash')
        s.button('Complete sale').click()
        s.see('Order confirmed!')
        s.see('Simulated printer · offline')
        before, posts = ledger(), s.sent('/pos-payments')
        s.button('Reconnect and print demo copy').dblclick()
        s.see('Simulated printer · copy ready')
        text = page.get_by_role('dialog').inner_text()
        assert '1,000.00' in text or '1000.00' in text, 'the copy does not show the amount'
        assert ledger() == before and s.sent('/pos-payments') == posts
        return 'The copy was read from the original record after the printer came back. No payment, order or document was added'
    s.check('WEB-60', 'POS-FLOW-02', 'printing a copy after a printer failure never repeats the sale', copy)

    def partial_refund():
        s.button('View Order').click()
        s.button('Mark as Fulfilled').click()
        s.button('Confirm').click()
        s.button('Confirm demo handover').click()
        s.button('Review full return').click()
        s.button('Confirm return request').click()
        s.button('Review stock receipt').click()
        s.button('Confirm stock receipt').click()
        s.see('Stock received and verified')
        amount = page.get_by_role('textbox', name='Demo refund amount')

        def refund(value):
            page.get_by_role('button', name=re.compile('^Part 1 · cash')).click()
            amount.fill(value)
            s.button('Review demo refund').click()
        refund('250.50')
        s.button('Confirm demo refund').dblclick()
        s.see('Demo refund verified against the payment and order.')
        equal(ledger(), refunds=1, refunded=250.5, captures=1, stocked=8)
        refund('749.51')
        s.see('Check the amount and the remaining balance for this payment.')
        equal(ledger(), refunds=1, refunded=250.5)
        refund('749.50')
        s.button('Confirm demo refund').dblclick()
        page.wait_for_timeout(2500)
        equal(ledger(), refunds=2, refunded=1000, captures=1, stocked=8)
        return '250.50 was refunded once after a double click. 749.51 was refused with 749.50 left, and 749.50 closed the balance'
    s.check('WEB-61', 'POS-FLOW-04', 'partial refunds with agorot add up to the original payment and never pass it', partial_refund)

    def find():
        page.goto(BASE + '/products')
        s.basket()
        s.pay('Card')
        s.button('Complete sale').click()
        s.see('Order confirmed!')
        page.goto(BASE + '/products')
        s.tab('Orders')
        cards = page.get_by_text(re.compile(r'^Order #\d+$'))
        expect(cards).to_have_count(2)
        field = page.get_by_placeholder('Search for a specific order...')
        field.fill('no-such-order')
        expect(cards).to_have_count(0)
        expect(page.get_by_text('No orders match', exact=False)).to_be_visible()
        field.fill('client@example.invalid')
        expect(cards).to_have_count(2)
        number = cards.first.inner_text().removeprefix('Order #')  # Order 1 would also match the address "Demo 1"
        field.fill(number)
        page.wait_for_timeout(1500)
        by_number = cards.all_inner_texts()
        field.fill('')
        expect(cards).to_have_count(2)

        def status(name):
            page.get_by_text('Status', exact=True).last.click()
            page.get_by_role('dialog').get_by_text(name, exact=True).click()
            page.keyboard.press('Escape')
            page.wait_for_timeout(1500)
            if page.get_by_role('dialog').count():
                page.mouse.click(660, 60)
            page.wait_for_timeout(700)
        status('Canceled')
        expect(cards).to_have_count(0)
        status('Canceled')
        status('Completed')
        expect(cards).to_have_count(2)
        if f'Order #{number}' not in by_number or len(by_number) != 1:
            raise Gap(f'Search by customer and filter by status work. Searching the order number {number} returned {len(by_number)} orders'
                      + (f': {", ".join(by_number)}' if by_number else ''))
        return 'Search by customer, by order number and an unknown text, and the status filter, returned the right orders'
    s.check('WEB-62', 'POS-FLOW-03', 'an order is found by customer or number, and the status filter matches the records', find)

    def promotion():
        admin('/promotions', {'code': 'QA10', 'type': 'standard', 'status': 'active', 'is_automatic': False,
                              'application_method': {'type': 'percentage', 'target_type': 'items', 'allocation': 'across', 'value': 10, 'currency_code': 'ils'}})
        page.goto(BASE + '/products')
        s.basket()

        def code(value):
            s.button('Add Promotion').click()
            page.get_by_role('dialog').get_by_role('textbox').fill(value)
            page.keyboard.press('Tab')
            s.button('Apply').click()
            page.wait_for_timeout(3000)
        code('QA-WRONG')
        page.screenshot(path=EVIDENCE / 'WEB-63-wrong.png')
        draft = lambda: admin('/draft-orders?fields=total,discount_total&order=-created_at&limit=1')['draft_orders'][0]
        assert draft()['total'] == 1000 and draft()['discount_total'] == 0
        cart(s)
        s.button('Checkout').click()
        code('QA10')
        stored = draft()
        assert stored['total'] == 900 and stored['discount_total'] == 100, str(stored)
        s.see('₪900.00')
        page.screenshot(path=EVIDENCE / 'WEB-63.png')
        cart(s)
        discard_cart(s)
        settled(drafts=0)
        return 'An unknown code changed nothing. QA10 gave 100.00 off, and the screen and the draft both show 900.00. The practice server does not sell discounted items, so payment was not tried'
    s.check('WEB-63', 'POS-FLOW-01', 'a wrong promotion code changes nothing and a valid one gives the same total on screen and in the draft', promotion)

    def variance():
        page.goto(BASE + '/products')
        s.tab('Settings')
        s.see('X · Open shift')
        counted = page.get_by_role('textbox', name='Counted cash')
        counted.fill('90')
        expect(page.get_by_text('Recount or record a reason.', exact=False)).to_be_visible()
        record = s.button('Record discrepancy')
        expect(record).to_be_disabled()
        page.get_by_role('button', name='Cause unknown', exact=True).click()
        record.click()
        s.button('Confirm variance').dblclick()
        s.see('X · Open shift')
        expect(page.get_by_text('Last discrepancy', exact=False)).to_contain_text('10.00')
        equal(ledger(), closedShifts=0)
        page.get_by_role('textbox', name='Counted cash').fill('100')
        s.button('Close shift').click()
        page.get_by_role('button', name=re.compile('^Confirm close')).dblclick()
        s.see('Z · Closed shift')
        equal(ledger(), shifts=1, closedShifts=1)
        page.get_by_label('Opening cash').fill('50')
        s.button('Open shift').click()
        s.button('Confirm open').click()
        s.see('X · Open shift')
        equal(ledger(), shifts=2, closedShifts=1)
        s.button('Check closed reports').click()
        page.get_by_text('Closed reports · Read only').wait_for()
        page.wait_for_timeout(2000)
        report = page.locator('body').inner_text()
        page.screenshot(path=EVIDENCE / 'WEB-64-history.png')
        assert 'Report unavailable' not in report and 'No earlier closed report' not in report, 'the closed report was not found'
        equal(ledger(), shifts=2, closedShifts=1)
        return 'A 10.00 difference needed a reason and left the shift open. After a recount one Z was stored, a second shift opened and the first report was read again.'
    s.check('WEB-64', 'POS-FLOW-05', 'a cash difference needs a reason, is recorded without closing, and the closed report can be read later', variance)


if __name__ == '__main__':
    main({'catalog': catalog, 'tax': tax, 'handoff': handoff, 'session': session, 'orders': orders})

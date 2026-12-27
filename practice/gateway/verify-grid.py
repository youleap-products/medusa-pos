import os
from urllib.parse import urlsplit
import re
from playwright.sync_api import sync_playwright, expect

base='http://127.0.0.1:'+str(int(os.environ.get('POS_PREVIEW_PORT','19885')))
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,
        args=['--no-proxy-server','--disk-cache-size=1','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':1320,'height':960})
    page.set_default_timeout(16000)
    errors=[]
    requests=[]
    page.on('pageerror',lambda err:errors.append(str(err)[:220]))
    page.on('response',lambda r: requests.append((r.request.method,urlsplit(r.url).path,r.status)))
    def click(text):
        page.get_by_text(text,exact=True).last.click()
    def see(text):
        expect(page.get_by_text(text,exact=True).last).to_be_visible(timeout=16000)
    try:
        page.goto(base+'/local',wait_until='domcontentloaded')
        click('פתיחת הקופה')
        see('POS synthetic unit')
        click('Settings')
        page.get_by_text(re.compile('No open shift|X · Open shift')).last.wait_for()
        if page.get_by_text('No open shift',exact=True).is_visible():
            page.get_by_placeholder('Opening amount').fill('100')
            click('Open shift')
            click('Confirm open')
        see('X · Open shift')
        click('Products')
        if not page.get_by_label('אימייל חשבון בדיקה').count():
            click('חיבור מוצרים מ־Migrationtest')
        page.get_by_label('אימייל חשבון בדיקה').fill('clerk-fixture@example.invalid')
        page.get_by_label('סיסמת חשבון בדיקה').fill('fixture-only')
        click('התחברות ל־Migrationtest')
        page.get_by_label('ערוץ מכירה').select_option('sc_fixture')
        page.get_by_label('מיקום מלאי').select_option('sloc_fixture')
        see('מוצר בדיקה Migrationtest')
        expect(page.get_by_text('POS synthetic unit',exact=True)).to_have_count(0)
        page.get_by_role('searchbox',name='חיפוש מוצר או מק״ט').fill('MIG-TEST-149')
        click('חיפוש')
        see('מוצר בדיקה Migrationtest')
        page.get_by_role('button',name=re.compile('MIG-TEST-149')).click()
        see('מלאי זמין במיקום שנבחר: 5')
        print('PASS main catalog, scoped product search and live stock display with a fixture',flush=True)

        click('הוספה לסל התרגול')
        see('המוצר נוסף לסל התרגול. עברו ל־Cart להמשך.')
        click('Cart')
        see('מוצר בדיקה Migrationtest')
        print('PASS adding directly from the main product grid into the local Cart',flush=True)
    except Exception:
        print('BROWSER ERRORS:', errors[-4:])
        print('REQUESTS:',requests[-28:])
        print(page.locator('body').inner_text()[-2200:])
        raise
    finally:
        browser.close()

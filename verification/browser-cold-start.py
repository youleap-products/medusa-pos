"""Probe the real Web preview's cold route after a previously paired local session."""
import json
from pathlib import Path
import sys

from playwright.sync_api import Error, expect, sync_playwright

base,output=sys.argv[1:3]
with sync_playwright() as playwright:
    browser=playwright.chromium.launch(executable_path='/usr/bin/chromium',headless=True,
        args=['--disable-dev-shm-usage','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
    context=browser.new_context()
    warm=context.new_page()
    warm.goto(base+'/local',wait_until='domcontentloaded')
    warm.get_by_role('button',name='פתיחת הקופה').click()
    warm.wait_for_url('**/products*',timeout=20000)
    expect(warm.get_by_text('POS synthetic unit',exact=True)).to_be_visible(timeout=20000)
    warm.close()
    context.set_offline(True)
    cold=context.new_page()
    error=None
    try:
        cold.goto(base+'/products',wait_until='domcontentloaded',timeout=10000)
    except Error as exc:
        error=str(exc).splitlines()[0].replace(base,'<local-fixture>')
    product_available=not error and cold.get_by_text('POS synthetic unit',exact=True).first.is_visible()
    result={
        'scenario':'POS-OFF-01','target':'browser-preview','mode':'synthetic-browser-network-offline',
        'stage':'new document with a provisioned browser context; network disabled before navigation',
        'status':'passed_fixture' if product_available else 'gap_observed',
        'catalog_available':bool(product_available),'error':error,
        'scope':'Browser offline simulation. No physical network, Windows, Android, payment or printer coverage.'
    }
    context.close()
    browser.close()

Path(output).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print('Cold Web start:',result['status'])

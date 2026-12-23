'use strict';
(() => {
  const el = id => document.getElementById(id);
  const text = (id, value) => { el(id).textContent = value; };
  const sku = '729000100001';
  const price = 100000;
  const money = n => (n / 100).toLocaleString('he-IL', {maximumFractionDigits:2}) + ' ₪';
  const valid = n => Number.isSafeInteger(n) && n >= 0 && n <= price;
  function amount(id) {
    const match = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(el(id).value.trim());
    return match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2,'0')) : NaN;
  }
  let current = null;
  let busy = false;
  let inCart = false;
  function message(value, error = false) {
    text('message',value);
    el('message').classList.toggle('error',error);
  }
  function render() {
    const ready = current?.state === 'ready';
    const draft = current?.state === 'draft';
    el('pending').hidden = !draft;
    el('resume').disabled = busy || !draft;
    if (draft) text('original','מזומן ' + money(current.cashAgorot) + ' · אשראי ' + money(current.cardAgorot));
    const sold = current?.state === 'sold';
    const returned = current?.state === 'returned';
    el('refresh').disabled = busy;
    el('checkout').hidden = !ready;
    el('record').hidden = !(sold || returned);
    text('stock',current?.stock ?? '—');
    text('status',ready ? 'מכירה חדשה' : draft ? 'ממתינים לאימות הטיוטה' : sold ? 'המכירה הושלמה' : returned ? 'ההחזרה הושלמה' : 'ממתינים לאימות מהשרת');
    const canAdd = ready && !busy && !inCart && current.stock > 0;
    for (const id of ['barcode','add','sample']) el(id).disabled = !canAdd;
    for (const id of ['customer','cash','card','remove']) el(id).disabled = !ready || busy;
    el('item').hidden = !inCart;
    text('total',money(inCart ? price : 0));
    const cash = amount('cash'), card = amount('card');
    const balance = !inCart ? 'יש להוסיף את הטבעת לסל' :
      el('customer').value !== '0002' ? 'יש לבחור לקוח דמו' :
      !valid(cash) || !valid(card) ? 'יש להזין סכומים תקינים עד שתי ספרות אחרי הנקודה' :
      cash + card < price ? 'נותרו לתשלום ' + money(price-cash-card) :
      cash + card > price ? 'יש להפחית ' + money(cash+card-price) : '';
    text('balance',balance || 'הסכומים תואמים');
    el('sell').disabled = !ready || busy || !!balance || current.stock < 1;
    el('refund').hidden = !sold || !el('approval').hidden;
    el('confirm').disabled = !sold || busy || el('approval').hidden || !el('approved').checked;
    for (const id of ['refund','approved','cancel','print']) el(id).disabled = busy;
    if (sold || returned) {
      text('title', sold ? 'סיכום מכירה' : 'סיכום מכירה והחזרה');
      text('order',current.orderId);
      text('paidCash',money(current.cashAgorot));
      text('paidCard',money(current.cardAgorot));
      text('refunded',money(returned ? price : 0));
      text('net',money(returned ? 0 : price));
      el('report').hidden = !current.summary;
      if (current.summary) {
        text('reportTitle','דוח ' + current.summary.kind + (returned ? ' · סגירת תרגול' : ' · מצב ביניים'));
        text('reportNet',money(current.summary.netAgorot));
        text('drawer',money(current.summary.expectedCashAgorot));
      }
      el('reason').hidden = !returned;
    }
  }
  function approval(open) {
    el('approved').checked = false;
    el('approval').hidden = !open;
    render();
    if (open) el('approved').focus();
  }
  async function request(payload) {
    if (busy) return;
    busy = true;
    approval(false);
    message(payload.action === 'status' ? 'בודקים את מצב העסקה…' : 'ממתינים לאישור השרת. אין להזין את הפעולה שוב.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const res = await fetch('/cashier',{
        method:'POST',mode:'same-origin',cache:'no-store',credentials:'omit',redirect:'error',
        headers:{'Content-Type':'application/json','X-POS-Demo':'cashier'},
        signal:controller.signal,body:JSON.stringify(payload),
      });
      if (!res.ok) throw Error();
      const row = await res.json();
      if (!['ready','draft','sold','returned'].includes(row?.state) || !Number.isSafeInteger(row.stock) || row.stock < 0 ||
          (row.state !== 'ready' && (typeof row.orderId !== 'string' || !row.orderId ||
            !valid(row.cashAgorot) || !valid(row.cardAgorot) || row.cashAgorot+row.cardAgorot!==price)) ||
          (payload.action === 'return' && (row.state!=='returned' || row.orderId!==payload.orderId)) ||
          (payload.action === 'sell' && (row.state!=='sold' || row.cashAgorot!==payload.cashAgorot ||
            row.cardAgorot!==payload.cardAgorot))) throw Error();
      current = row;
      if (row.state !== 'ready' || !row.stock) inCart = false;
      message(row.state === 'draft' ? 'השרת איתר טיוטה ללא תשלום. בדקו את החלוקה לפני המשך.' :
        row.state === 'ready' ? (!row.stock ? 'המלאי אזל בסניף' : inCart ? 'הסל מוכן לתשלום' : 'סרקו את הטבעת ובחרו לקוח בדיקה.') :
        row.state === 'sold' ? 'המכירה נרשמה והמלאי עודכן.' : 'הטבעת חזרה למלאי והזיכוי נרשם. התרגול הסתיים.');
    } catch {
      current = null;
      message(payload.action==='status' ? 'לא ניתן לאמת את מצב העסקה. בדקו את החיבור ורעננו. אם התקלה נמשכת יש לבדוק את רישומי הדמו לפני המשך.' :
        'מצב העסקה אינו ידוע. יש לרענן מהשרת לפני כל פעולה נוספת.',true);
    } finally {
      clearTimeout(timeout);
      busy = false;
      render();
    }
  }
  el('refresh').onclick = () => request({action:'status'});
  el('sample').onclick = () => { el('barcode').value = sku; el('barcode').focus(); };
  el('scan').onsubmit = event => {
    event.preventDefault();
    if (el('add').disabled) return;
    if (el('barcode').value.trim() !== sku) {
      message('הברקוד לא נמצא. בתרגול הזה אפשר לסרוק רק את טבעת הדוגמה.',true);
      el('barcode').select();
      return;
    }
    inCart = true;
    el('barcode').value = '';
    message('הטבעת נוספה לסל. אפשר למכור יחידה אחת בתרגול.');
    render();
    el('customer').focus();
  };
  el('remove').onclick = () => { inCart = false; render(); message('הסל ריק'); el('barcode').focus(); };
  el('customer').onchange = render;
  el('cash').oninput = () => {
    const cash = amount('cash');
    el('card').value = valid(cash) ? ((price-cash)/100).toFixed(2) : '';
    render();
  };
  el('card').oninput = render;
  el('sell').onclick = () => {
    render();
    if (!el('sell').disabled) request({action:'sell',barcode:sku,customer:el('customer').value,
      cashAgorot:amount('cash'),cardAgorot:amount('card')});
  };
  el('resume').onclick = () => {
    if (current?.state==='draft' && !busy) request({action:'sell',barcode:sku,customer:'0002',
      cashAgorot:current.cashAgorot,cardAgorot:current.cardAgorot});
  };
  el('refund').onclick = () => approval(true);
  el('cancel').onclick = () => approval(false);
  el('approved').onchange = render;
  el('confirm').onclick = () => {
    if (!el('confirm').disabled) request({action:'return',orderId:current.orderId,reason:'החזרת פריט תקין',approved:true});
  };
  el('print').onclick = () => window.print();
  request({action:'status'});
})();

'use strict';
(() => {
  const api = window.hypOffline;
  const el = id => document.getElementById(id);
  const format = new Intl.NumberFormat('he-IL',{style:'currency',currency:'ILS'});
  const money = value => Number.isSafeInteger(value) ? format.format(value / 100) : '—';
  const date = value => Number.isFinite(value) && value > 0 ? new Date(value).toLocaleString('he-IL') : '—';
  let current = null;
  let busy = false;
  let review = false;
  let displayedPendingId = null;
  const knownErrors = {
    INVALID_INPUT: 'הקלט לא תקין. בדקו את הסכום או הברקוד.',
    NOT_PROVISIONED: 'יש לבצע אתחול דמו מורשה לפני הפעלת הקופה.',
    LOCKED: 'יש לפתוח את הקופה עם הרשאת הדמו המקומית.',
    GRANT_EXPIRED: 'תוקף הרשאת הקופאי פג. נדרש חידוש מורשה לפני מכירה.',
    CLOCK_ROLLBACK: 'שעון המחשב חזר לאחור. מכירה חדשה חסומה לבירור.',
    PRICE_EXPIRED: 'תוקף המחירים המקומיים פג. מכירה חדשה חסומה.',
    POLICY_EXPIRED: 'תוקף מדיניות התשלום פג. מכירה חדשה חסומה.',
    CASH_DISABLED: 'מדיניות הדמו אינה מאפשרת קבלת מזומן.',
    CART_PRICE_EXPIRED: 'תוקף מחירי הסל פג. אין לגבות תשלום.',
    SNAPSHOT_CHANGED: 'התקבלה גרסה חדשה. יש לבדוק את הסל לפני מכירה.',
    AMBIGUOUS_BARCODE: 'לברקוד זה יותר מפריט אחד. בחרו את הפריט המדויק מהקטלוג.',
    UNKNOWN_BARCODE: 'הברקוד לא נמצא בקטלוג המקומי.',
    OUT_OF_STOCK: 'אין מלאי מקומי מאושר נוסף לפריט.',
    QUOTA_EXCEEDED: 'אין הקצאת מלאי מקומית נוספת לפריט.',
    INSUFFICIENT_CASH: 'סכום המזומן שהתקבל נמוך מסכום העסקה.',
    SHIFT_REQUIRED: 'יש לפתוח משמרת לפני הוספת פריטים.',
    SHIFT_ALREADY_OPEN: 'משמרת כבר פתוחה.',
    CART_CHANGED: 'הסל השתנה. רעננו ובדקו את הסכום לפני גבייה.',
    EMPTY_CART: 'הסל ריק.',
    CASH_RECONCILIATION_REQUIRED: 'ניסיון מזומן קודם ממתין לבירור. אין לגבות מחדש או לשנות את הסל.',
    BARCODE_NOT_FOUND: 'הברקוד לא נמצא בקטלוג המקומי.',
    STALE_CART: 'הסל השתנה. רעננו את הקופה ובדקו מה נשמר לפני גבייה.',
    CART_NOT_EMPTY: 'יש להשלים או לנקות את הסל לפני סגירת משמרת.',
    INVALID_MONEY: 'סכום המזומן לא תקין.',
    UNLOCK_RATE_LIMIT: 'יותר מדי ניסיונות פתיחה. המתינו לפני ניסיון נוסף.',
    UNLOCK_DENIED: 'פתיחת הקופה לא אושרה.',
    OPERATOR_CONFLICT: 'סל קיים משויך לקופאי אחר. נדרש בירור.',
    VARIANT_REMOVED: 'הפריט הוסר מהקטלוג. אין לגבות תשלום עבורו.',
    IPC_DENIED: 'הקופה לא הצליחה לאמת את החלון. הפעולה חסומה.',
    OPERATION_FAILED: 'הפעולה לא הושלמה. בדקו את מצב הקופה; אין לנסות גבייה חוזרת.',
    IPC_UNAVAILABLE: 'השירות המקומי אינו זמין. אין להמשיך בגבייה.',
  };
  const message = (value, error=false) => {
    el('feedback').textContent=value;
    el('feedback').classList.toggle('error',error);
  };
  const setText = (id,value) => {el(id).textContent=String(value ?? '—');};
  const setVisible = (id,visible) => {el(id).hidden=!visible;};
  const setDisabled = (id,disabled) => {el(id).disabled=!!disabled;};
  const element = (tag, className, text) => {
    const node=document.createElement(tag);
    if(className) node.className=className;
    if(text!==undefined) node.textContent=String(text);
    return node;
  };
  function amount(text) {
    const normalized=String(text).trim().replace(',','.');
    if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(normalized)) throw Error('INVALID_INPUT');
    const [whole,decimals='']=normalized.split('.');
    const agorot=Number(whole)*100+Number(decimals.padEnd(2,'0'));
    if(!Number.isSafeInteger(agorot)||agorot>1_000_000_000) throw Error('INVALID_INPUT');
    return agorot;
  }
  const describe = error => knownErrors[error?.message] || 'הפעולה נחסמה. בדקו את מצב הקופה לפני ניסיון נוסף.';
  function renderNetwork() {
    setText('network',navigator.onLine?'רשת זמינה במכשיר':'הרשת במכשיר מנותקת');
    setText('medusa',current?.lastSyncAt ? 'נרשם סנכרון קודם; חיבור חי לא אומת' : 'חיבור Medusa לא אומת');
  }
  function render() {
    const state=current;
    renderNetwork();
    setText('pending',state ? (state.pendingCount||0)+' פעולות ממתינות'+(state.reviewCount?' · '+state.reviewCount+' לבירור':'') : '—');
    setText('payment-state',state?.pendingCash?'תשלום בבירור · נעול לניסיון':'מזומן מדומה בלבד');
    setText('last-sync','סנכרון אחרון: '+date(state?.lastSyncAt));
    setText('oldest','ממתין מאז: '+date(state?.oldestPendingAt));
    setText('device',state?.identity ? 'עמדה '+state.identity.deviceId+' · סניף '+state.identity.branchId : 'קופה מקומית');
    setDisabled('refresh',busy || !api);
    setVisible('locked',!state?.unlocked);
    setVisible('register',!!state?.unlocked);
    setDisabled('unlock',busy || !state?.provisioned || !api || review);
    if(!state?.unlocked) {
      displayedPendingId=null;
      el('confirm-cash').checked=false;
      return;
    }

    const cart=state.cart;
    const shift=state.shift;
    const open=!!shift && shift.closedAt==null;
    const rows=cart?.lines||[];
    const pending=state.pendingCash;
    const blocked=!!state.blockedReason;
    // While a mutation's reply is uncertain, do not start another money-moving
    // command or modify the basket. A read-only refresh is the escape path.
    const editable=!busy&&!review&&!pending&&open&&!!cart;
    const writable=editable&&!blocked;
    const samePending=!!pending&&pending.cartId===cart?.id&&pending.cartVersion===cart?.version;
    if((pending?.id||null)!==displayedPendingId) {
      displayedPendingId=pending?.id||null;
      el('confirm-cash').checked=false;
    }
    setText('catalog-version','גרסת מחירים: '+(state.snapshotVersion||'—')+' · בתוקף עד '+date(state.validUntil));
    setText('cart-status',cart ? 'מזהה סל מקומי · גרסה '+cart.version : 'לא פתוחה משמרת');
    setText('item-count',rows.reduce((sum,line)=>sum+line.quantity,0)+' יחידות');
    setText('total',money(cart?.totalAgorot||0));
    for(const field of ['barcode','scan']) setDisabled(field,!writable);
    for(const field of ['cash','exact-cash']) setDisabled(field,!writable||!rows.length);
    setVisible('pending-cash',!!pending);
    setText('cash-label',pending?'סכום במזומן שהוכן (₪) · אין לשנות':'סכום מזומן למסירה (₪) · הדמיה');
    setText('commit',pending?'אישור קבלת מזומן ושמירת המכירה':'הכנת תשלום מזומן');
    if(pending) {
      el('cash').value=(pending.cashAgorot/100).toFixed(2);
      setText('pending-note','ניסיון '+pending.id+' נשמר ב־'+date(pending.preparedAt)+'. יש לאמת מסירת מזומן לפי הניסיון המקורי; אין לגבות פעם נוספת.');
    }
    setDisabled('confirm-cash',busy||review||!samePending);
    setDisabled('commit',pending ? busy||review||!samePending||!el('confirm-cash').checked : !writable||!rows.length);
    const query=el('barcode').value.trim().toLowerCase();
    const allCatalog=state.catalog||[];
    const matching=allCatalog.filter(product=>!query||[product.barcode,product.name,product.id].some(v=>String(v).toLowerCase().includes(query)));
    const catalog=query&&matching.length?matching:allCatalog;
    const variants=el('variants');
    variants.replaceChildren();
    if(!catalog.length) variants.append(element('p','empty','אין פריטי דמו זמינים בקטלוג המקומי.'));
    for(const product of catalog.slice(0,20)) {
      const line=element('div','product');
      const info=element('div');
      info.append(element('strong',null,product.name),
        element('span',null,money(product.unitAgorot)+' · ברקוד '+product.barcode+' · זמין '+product.quota));
      const add=element('button',null,'הוספה');
      add.type='button';
      add.disabled=!writable||product.quota<1;
      add.setAttribute('aria-label','הוספת '+product.name+' לסל');
      add.addEventListener('click',()=>void scan(product.barcode,product.id,product.name));
      line.append(info,add);
      variants.append(line);
    }
    const lines=el('lines');
    lines.replaceChildren();
    if(!rows.length) lines.append(element('p','empty','הסל ריק. סרקו ברקוד כדי להוסיף פריט.'));
    for(const item of rows) {
      const line=element('div','line');
      const info=element('div');
      info.append(element('strong',null,item.name),element('span',null,item.quantity+' × '+money(item.unitAgorot)));
      const sum=element('strong',null,money(item.lineAgorot));
      const remove=element('button',null,'−');
      remove.type='button';
      remove.disabled=!editable;
      remove.setAttribute('aria-label','הסרת יחידה של '+item.name+' מהסל');
      remove.addEventListener('click',()=>void perform(()=>api.remove(item.variantId),'היחידה הוסרה מהסל.'));
      line.append(info,sum,remove);
      lines.append(line);
    }

    setText('shift-state',open?'משמרת מקומית פעילה':shift?'משמרת מקומית נסגרה':'טרם נפתחה משמרת');
    setText('opening-value',money(shift?.openingAgorot));
    setText('sales-value',money(shift?.cashSalesAgorot));
    setText('expected-value',money(shift?.expectedCashAgorot));
    setText('variance-value',money(shift?.varianceAgorot));
    setVisible('open-form',!open);
    setVisible('close-form',open);
    setDisabled('opening',busy||review||blocked);
    setDisabled('open-shift',busy||review||blocked);
    setDisabled('counted',busy||review||!!pending);
    setDisabled('close-shift',busy||review||!!pending||rows.length>0);

    const receipt=state.latestReceipt;
    setVisible('receipt',!!receipt);
    if(receipt) {
      setText('receipt-status',state.pendingCount?'נשמר בקופה · סנכרון ממתין':'נשמר בקופה · אין פעולות ממתינות');
      setText('receipt-total',money(receipt.totalAgorot));
      setText('receipt-id',receipt.localSaleId);
      setText('document-id',receipt.document?.id||'מסמך ממתין');
      setText('received',money(receipt.tender?.receivedAgorot));
      setText('change',money(receipt.tender?.changeAgorot));
    }
    if(blocked&&!busy&&!review&&!pending) message(knownErrors[state.blockedReason]||'הקופה אינה מאשרת כרגע מכירה חדשה.',true);
  }
  async function perform(command,success,{tenderStage=null}={}) {
    if(busy||review||!api) return false;
    busy=true;
    render();
    try {
      const result=await command();
      current=tenderStage==='commit'?result.state:result;
      if(tenderStage==='commit') {
        el('cash').value='';
        message('המכירה נשמרה בקופה · '+money(result.receipt.totalAgorot)+' · אסמכתה '+result.receipt.localSaleId+'.');
      } else message(success);
      return true;
    } catch(error) {
      // Never resubmit a payment after a lost response. Re-read authoritative
      // local state, and if that fails, keep the UI locked for a supervisor.
      if(tenderStage) review=true;
      try {
        current=await api.state();
        if(tenderStage) {
          // Show expressly that the operator must inspect the retained basket
          // or receipt before any new payment rather than auto-retry.
          review=true;
          message('מצב ניסיון המזומן דורש בירור. בדקו את המכירה האחרונה ואת הסל, ולאחר מכן רעננו מצב. אין לגבות שוב אוטומטית.',true);
        } else message(describe(error),true);
      } catch {
        review=true;
        message('לא ניתן לאמת את מצב הקופה. פעולות חדשות נחסמו; רעננו מצב.',true);
      }
      return false;
    } finally {
      busy=false;
      render();
    }
  }
  async function refresh() {
    if(busy||!api) return;
    busy=true;
    render();
    try {
      current=await api.state();
      review=false;
      message(current?.provisioned?'מצב הקופה המקומית עודכן.':'נדרש אתחול דמו מורשה.',!current?.provisioned);
    } catch(error) {
      review=true;
      message(describe(error),true);
    } finally {
      busy=false;
      render();
    }
  }
  async function scan(code,variantId,name) {
    if(!code||!code.trim()) return message('הקלידו ברקוד דמו.',true);
    const accepted=await perform(()=>api.scan(code.trim(),variantId),name?'נוסף לסל · '+name:'הפריט נוסף לסל.');
    if(accepted&&!review) {
      el('barcode').value='';
      el('barcode').focus();
      render();
    }
  }
  function onSubmit(id,handler) {
    el(id).addEventListener('submit',event=>{
      event.preventDefault();
      try {handler();} catch(error) {message(describe(error),true);}
    });
  }
  el('barcode').addEventListener('input',()=>render());
  el('confirm-cash').addEventListener('change',()=>render());
  el('refresh').addEventListener('click',()=>void refresh());
  el('unlock').addEventListener('click',()=>void perform(()=>api.unlock(),'קופת הדמו נפתחה לעבודה מקומית.'));
  onSubmit('scan-form',()=>void scan(el('barcode').value));
  onSubmit('open-form',()=>{
    const opening=amount(el('opening').value);
    void perform(()=>api.openShift(opening),'משמרת דמו מקומית נפתחה.');
  });
  onSubmit('close-form',()=>{
    const counted=amount(el('counted').value);
    void perform(()=>api.closeShift(counted),'המשמרת נסגרה מקומית · לא הופק דוח Z רשמי.');
  });
  el('exact-cash').addEventListener('click',()=>{
    if(current?.cart) el('cash').value=(current.cart.totalAgorot/100).toFixed(2);
  });
  onSubmit('cash-form',()=>{
    const cart=current?.cart;
    if(busy||review||!cart?.lines?.length) return;
    const pending=current.pendingCash;
    if(pending) {
      if(pending.cartId!==cart.id||pending.cartVersion!==cart.version||!el('confirm-cash').checked)
        return message(knownErrors.CASH_RECONCILIATION_REQUIRED,true);
      const request={cartId:pending.cartId,cartVersion:pending.cartVersion,cashAgorot:pending.cashAgorot};
      void perform(()=>api.commitCash(request),'המכירה נשמרה בקופה.',{tenderStage:'commit'});
      return;
    }
    const received=amount(el('cash').value);
    if(received<cart.totalAgorot) return message(knownErrors.INSUFFICIENT_CASH,true);
    const request={cartId:cart.id,cartVersion:cart.version,cashAgorot:received};
    void perform(()=>api.prepareCash(request),'ניסיון התשלום נשמר בקופה. יש לאמת את המזומן המדומה פעם אחת בלבד.',{tenderStage:'prepare'});
  });
  window.addEventListener('online',renderNetwork);
  window.addEventListener('offline',renderNetwork);
  if(api) void refresh();
  else {
    review=true;
    render();
    message('יש לפתוח מסך זה באמצעות יישום Electron המקומי. אין חיבור למנוע הקופה.',true);
  }
})();

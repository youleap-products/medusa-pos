import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { pilotCustomers, pilotProducts } from '@/utils/inventory/pilotCatalog';
import type { quote } from './registerCart';

export const medusaDemo = __DEV__ && Platform.OS === 'web' && process.env.EXPO_PUBLIC_HYP_MEDUSA_DEMO === 'true';
const origin = 'http://127.0.0.1:8790';
type Cart = Pick<ReturnType<typeof quote>, 'lines' | 'totalAgorot'> & { customerId: string };
type Tender = { cashAgorot: number; cardAgorot: number };
type Receipt = Cart & Tender & { state: 'sold' | 'draft' | 'pending'; orderId: string };
type Request = { action: 'status' } | ({ action: 'sell' } & Cart & Tender);
const money = (amount: number) => (amount / 100).toFixed(2) + ' ₪';

function splitTender(value: string, total: number): Tender | null {
  const parts = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(value);
  if (!parts) return null;
  const cashAgorot = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'));
  return cashAgorot <= total ? { cashAgorot, cardAgorot: total - cashAgorot } : null;
}

async function post(input: Request, cashierPin: string): Promise<Receipt | null> {
  if (!medusaDemo || typeof window === 'undefined' || window.location.origin !== origin) throw Error();
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 45000);
  try {
    const response = await fetch(origin + '/register', {
      method: 'POST', credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-POS-Demo': 'cashier', 'X-Cashier-Pin': cashierPin },
      body: JSON.stringify(input), signal: abort.signal,
    });
    if (response.status !== 200 || response.redirected || !response.headers.get('content-type')?.startsWith('application/json')) throw Error();
    const row = await response.json();
    if (input.action === 'status' && row?.state === 'ready') return null;
    const interrupted = input.action === 'status' && (row?.state === 'draft' || row?.state === 'pending');
    if ((row?.state !== 'sold' && !interrupted) || typeof row.orderId !== 'string' || !/^order_[a-zA-Z0-9_-]{1,128}$/.test(row.orderId) ||
        !pilotCustomers.some(c => c.id === row.customerId) || !Array.isArray(row.lines) ||
        row.lines.length < 1 || row.lines.length > 3) throw Error();
    const seen = new Set<string>();
    let total = 0;
    for (const line of row.lines) {
      const product = pilotProducts.slice(0,3).find(p => p.id === line?.id);
      if (!product || seen.has(product.id) || product.unitAgorot !== line.unitAgorot ||
          !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 2) throw Error();
      seen.add(product.id);
      total += line.quantity * product.unitAgorot;
    }
    if (total !== row.totalAgorot || !Number.isSafeInteger(row.cashAgorot) || row.cashAgorot < 0 ||
        !Number.isSafeInteger(row.cardAgorot) || row.cardAgorot < 0 ||
        row.cashAgorot + row.cardAgorot !== total) throw Error();
    return row;
  } finally { clearTimeout(timeout); }
}

export function MedusaCheckout({ cart, onLockChange, onRestore, cashierPin, shiftOpen }: {
  cashierPin: string; shiftOpen: boolean;
  cart: Cart; onLockChange: (locked: boolean) => void; onRestore: (cart: Receipt) => void;
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('בודקים אם קיימת עסקה בעמדת הדמו…');
  const sending = useRef(false);
  const alive = useRef(false);
  const [cashEdit, setCashEdit] = useState<{ key: string; value: string } | null>(null);
  const cartKey = JSON.stringify([cart.customerId, cart.lines]);
  const cash = cashEdit?.key === cartKey ? cashEdit.value : (cart.totalAgorot / 100).toFixed(2);
  const tender = receipt
    ? { cashAgorot: receipt.cashAgorot, cardAgorot: receipt.cardAgorot }
    : splitTender(cash, cart.totalAgorot);
  const canSell = shiftOpen && ready && !busy && !!tender && receipt?.state !== 'sold' && cart.lines.length > 0 && cart.customerId !== 'guest';

  async function request(input: Request) {
    if (sending.current || (input.action === 'sell' && !canSell)) return;
    sending.current = true;
    setBusy(true);
    onLockChange(true);
    setReady(false);
    setMessage(input.action === 'sell' ? 'רושמים עסקת דמו…' : 'בודקים את מצב העסקה…');
    try {
      let row: Receipt | null;
      try { row = await post(input, cashierPin); }
      catch {
        if (input.action !== 'sell' || !alive.current) throw Error();
        // The write may already have committed. Read the register, never resend payment.
        setMessage('התשובה לא התקבלה. בודקים מה נשמר בשרת…');
        row = await post({action:'status'}, cashierPin);
      }
      if (!alive.current) return;
      if (row) {
        const matches = input.action === 'sell' && input.customerId === row.customerId &&
          input.cashAgorot === row.cashAgorot && input.cardAgorot === row.cardAgorot &&
          input.totalAgorot === row.totalAgorot && input.lines.length === row.lines.length &&
          input.lines.every(a => row.lines.some(b => b.id === a.id && b.quantity === a.quantity && b.unitAgorot === a.unitAgorot));
        setReceipt(row);
        onRestore(row);
        if (row.state === 'pending') {
          setReady(true);
          setMessage('העסקה נעצרה וייתכן שכבר נרשם תשלום. בדקו את פרטי העסקה. לאחר אישורכם השרת יבדוק את מצב התשלום לפני המשך.');
        } else if (row.state === 'draft') {
          setReady(true);
          setMessage('נשמרה טיוטה ללא תשלום. בדקו את הלקוח והסל לפני אישור המשך.');
        } else setMessage(matches ? 'המכירה נרשמה בחנות הדמו.' : 'מוצגת העסקה השמורה בעמדה. בדקו את פרטי ההזמנה.');
      } else if (!shiftOpen) {
        setMessage('המשמרת סגורה.');
      } else if (input.action === 'status' && !receipt) {
        setReady(true);
        onLockChange(false);
        setMessage('העמדה זמינה למכירת דמו אחת.');
      } else throw Error();
    } catch {
      if (alive.current) setMessage('לא ניתן לאמת את מצב העסקה. רעננו מהשרת לפני המשך. אין לבצע חיוב חוזר.');
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void request({action:'status'});
    return () => { alive.current = false; };
  }, []);

  return (
    <View style={s.panel}>
      <Text style={s.title}>Medusa · סניף צפון</Text>
      <Text style={s.text}>תשלום ידני מדומה בלבד · ללא סליקה או חשבונית</Text>
      <Text testID="medusaMessage" accessibilityLiveRegion="polite" style={s.text}>{message}</Text>
      {receipt ? <>
        <Text style={s.text}>מזהה הזמנה</Text>
        <Text selectable testID="medusaOrderId" style={s.id}>{receipt.orderId}</Text>
        <Text testID="medusaReceiptTotal" style={s.title}>{money(receipt.totalAgorot)} · {receipt.customerId}</Text>
      </> : <>
        <Text style={s.text}>מזומן בשקלים · היתרה באשראי מדומה</Text>
        <TextInput testID="medusaCash" accessibilityLabel="מזומן בשקלים" keyboardType="decimal-pad"
          editable={ready && !busy && cart.lines.length > 0} selectTextOnFocus
          value={cash} onChangeText={value => setCashEdit({ key: cartKey, value })} style={s.input} />
      </>}
      {tender
        ? <Text testID="medusaSplit" style={s.text}>מזומן {money(tender.cashAgorot)} · אשראי {money(tender.cardAgorot)}</Text>
        : <Text accessibilityRole="alert" style={s.error}>יש להזין סכום בין 0 ל־{money(cart.totalAgorot)} עם עד שתי ספרות אחרי הנקודה.</Text>}
      {shiftOpen && receipt?.state !== 'sold' && <>
        {ready && cart.customerId === 'guest' && <Text style={s.text}>בחרו לקוח דמו כדי להמשיך.</Text>}
        <Pressable testID="medusaSell" accessibilityRole="button" disabled={!canSell}
          accessibilityState={{disabled:!canSell}} style={[s.button,!canSell && s.disabled]}
          onPress={() => { if (tender) void request({ action:'sell', ...cart, ...tender }); }}>
          <Text style={s.buttonText}>{receipt?.state === 'pending' ? 'בדיקה והמשך העסקה' : receipt ? 'אישור המשך הטיוטה' : 'השלמת מכירת דמו'} · {money(cart.totalAgorot)}</Text>
        </Pressable>
        <Pressable testID="medusaStatus" accessibilityRole="button" disabled={busy}
          accessibilityState={{disabled:busy}} style={[s.button,busy && s.disabled]}
          onPress={() => void request({action:'status'})}>
          <Text style={s.buttonText}>רענון מצב מהשרת</Text>
        </Pressable>
      </>}
    </View>
  );
}

const s = StyleSheet.create({
  panel:{gap:10,padding:16,borderRadius:16,backgroundColor:'#ffffff'},
  title:{fontWeight:'700',fontSize:18,color:'#102e40',textAlign:'right'},
  text:{fontSize:15,lineHeight:22,textAlign:'right',color:'#385664'},
  id:{fontSize:15,textAlign:'left',color:'#102e40'},
  input:{minHeight:46,borderWidth:1,borderColor:'#64748b',borderRadius:10,paddingHorizontal:12,fontSize:18,textAlign:'left',color:'#102e40'},
  error:{fontSize:15,textAlign:'right',color:'#9f1818'},
  button:{minHeight:46,justifyContent:'center',borderRadius:12,backgroundColor:'#0e6659',paddingHorizontal:10},
  disabled:{backgroundColor:'#64748b'},
  buttonText:{fontWeight:'700',color:'#fff',textAlign:'center'},
});

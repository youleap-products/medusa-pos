import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { pilotProducts } from '@/utils/inventory/pilotCatalog';

type Cart = {
  lines: readonly { id: string; quantity: number; unitAgorot: number }[];
  cashAgorot: number;
  cardAgorot: number;
};
type Condition = 'good' | 'damaged';
type Refund = {
  id: string; itemId: string; quantity: number; condition: Condition; cashAgorot: number; cardAgorot: number;
};
type History = { completed: Refund[]; pending: Refund | null };
const origin = 'http://127.0.0.1:8790';
const money = (n: number) => (n / 100).toFixed(2) + ' ₪';
const pinOK = (pin: string) => /^\d{8}$/.test(pin);
const name = (id: string) => pilotProducts.find(product => product.id === id)?.name ?? id;

function remaining(cart: Cart, completed: Refund[]) {
  const lines = cart.lines.map(line => ({ ...line }));
  let cash = cart.cashAgorot;
  let card = cart.cardAgorot;
  const ids = new Set<string>();
  for (const request of completed) {
    const line = lines.find(row => row.id === request.itemId);
    if (!line || typeof request.id !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(request.id) || ids.has(request.id) ||
        !['good','damaged'].includes(request.condition) || !Number.isSafeInteger(request.quantity) ||
        request.quantity < 1 || request.quantity > line.quantity) throw Error();
    const total = line.unitAgorot * request.quantity;
    if (request.cardAgorot !== Math.min(card,total) || request.cashAgorot !== total - request.cardAgorot ||
        request.cashAgorot > cash) throw Error();
    ids.add(request.id);
    line.quantity -= request.quantity;
    card -= request.cardAgorot;
    cash -= request.cashAgorot;
  }
  if (cash + card !== lines.reduce((sum,l) => sum + l.quantity * l.unitAgorot, 0)) throw Error();
  return { lines, cash, card };
}

async function post(orderId: string, cart: Cart, pin: string, request?: Refund, manager?: string): Promise<History> {
  if (!__DEV__ || Platform.OS !== 'web' || typeof window === 'undefined' ||
      window.location.origin !== origin || !pinOK(pin) || !/^order_[a-zA-Z0-9_-]{1,128}$/.test(orderId)) throw Error();
  const headers: Record<string,string> = {
    'Content-Type':'application/json', 'X-POS-Demo':'cashier', 'X-Cashier-Pin':pin,
  };
  if (request) {
    if (!manager || !pinOK(manager)) throw Error();
    headers['X-Manager-Pin'] = manager;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 45000);
  try {
    // A shift refresh may briefly hold the same register lock. Only retry reads.
    for (let n = 0; ; n++) {
      const response = await fetch(origin + '/returns', {
        method:'POST', headers, credentials:'omit', cache:'no-store', mode:'same-origin', redirect:'error',
        signal:abort.signal, body:JSON.stringify(request ? {action:'return',orderId,request} : {action:'status',orderId}),
      });
      if (!request && response.status === 409 && n < 5) {
        await new Promise(resolve => setTimeout(resolve, 250 * (n + 1)));
        continue;
      }
      if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) throw Error();
      const history: History = await response.json();
      if (!Array.isArray(history?.completed) || typeof history.pending !== 'object') throw Error();
      remaining(cart, history.pending ? [...history.completed,history.pending] : history.completed);
      return history;
    }
  } finally { clearTimeout(timer); }
}

export function RegisterReturn({ cashierPin, orderId, cart, onChange }: {
  cashierPin: string; orderId: string; cart: Cart; onChange: () => void;
}) {
  const [history, setHistory] = useState<History | null>(null);
  const [itemId, setItem] = useState('');
  const [units, setUnits] = useState('1');
  const [condition, setCondition] = useState<Condition>('good');
  const [manager, setManager] = useState('');
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('בודקים את ההחזרות להזמנה…');
  const running = useRef(false);
  const alive = useRef(true);
  const retry = useRef<Refund | null>(null);
  const seen = useRef<number | null>(null);
  const balance = remaining(cart,history?.completed ?? []);
  const pending = history?.pending;
  const selected = balance.lines.find(l => l.id === (pending?.itemId ?? itemId) && l.quantity > 0);
  const quantity = pending?.quantity ?? (/^[1-9]\d?$/.test(units) ? Number(units) : 0);
  const total = selected && quantity <= selected.quantity ? quantity * selected.unitAgorot : 0;
  const card = Math.min(balance.card,total);
  const cash = total - card;
  const mode = pending?.condition ?? condition;

  async function send(request?: Refund) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setManager('');
    setMessage(request ? 'בודקים את ההחזרה מול החנות…' : 'בודקים את יומן ההחזרות…');
    if (request) retry.current = request;
    try {
      let row: History;
      try { row = await post(orderId,cart,cashierPin,request,manager); }
      catch {
        if (!request || !alive.current) throw Error();
        // A timeout can follow a successful refund. Never resubmit on the cashier's behalf.
        row = await post(orderId,cart,cashierPin);
      }
      if (!alive.current) return;
      if (seen.current !== null && row.completed.length < seen.current) throw Error();
      const changed = seen.current !== null && row.completed.length > seen.current;
      seen.current = row.completed.length;
      const applied = row.completed.some(r => r.id === retry.current?.id);
      const rest = remaining(cart,row.completed);
      setHistory(row);
      if (applied || changed || row.pending) {
        retry.current = null;
        setItem('');
        setUnits('1');
        setCondition('good');
      }
      if (row.pending) setMessage('החזרה נעצרה. בדקו את פרטי ההחזרה ואשרו המשך עם קוד מנהל.');
      else if (!rest.card && !rest.cash) setMessage('ההזמנה זוכתה במלואה.');
      else if (applied) setMessage('ההחזרה והזיכוי המדומה נרשמו.');
      else if (request) setMessage('אין אישור להחזרה. בדקו את הפעולה ואת קוד המנהל לפני ניסיון חוזר.');
      else setMessage('בחרו פריט להחזרה. הזיכוי המדומה יוחזר תחילה לאשראי ואחר כך למזומן.');
      if (changed) onChange();
    } catch {
      if (alive.current) {
        setHistory(null);
        setMessage('מצב ההחזרה לא אומת. רעננו את היומן לפני המשך.');
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void send();
    return () => { alive.current = false; };
  }, []);

  function submit() {
    if (!history || !selected || !total || !pinOK(manager)) return;
    const prior = pending ?? retry.current;
    if (prior && prior.itemId === selected.id && prior.quantity === quantity && prior.condition === mode &&
        prior.cashAgorot === cash && prior.cardAgorot === card) {
      void send({id:prior.id,itemId:selected.id,quantity,condition:mode,cashAgorot:cash,cardAgorot:card});
    } else if (!pending) {
      void send({id:'return-' + window.crypto.randomUUID().replace(/-/g,''),itemId:selected.id,
        quantity,condition:mode,cashAgorot:cash,cardAgorot:card});
    }
  }

  function button(id: string, label: string, press: () => void, disabled = false, active = false) {
    return <Pressable key={id} testID={id} accessibilityRole="button" onPress={press} disabled={busy || disabled}
      accessibilityState={{disabled:busy || disabled,selected:active}}
      style={[s.button,active && s.active,(busy || disabled) && s.disabled]}>
      <Text style={s.white}>{label}</Text>
    </Pressable>;
  }

  return <View style={s.panel}>
    <Text style={s.heading}>החזרת פריטים · דמו</Text>
    <Text testID="returnMessage" accessibilityLiveRegion="polite" style={s.text}>{message}</Text>
    {button('returnRefresh','רענון החזרות',() => void send())}
    {history && <>
      <Text testID="returnBalance" style={s.heading}>יתרה להחזרה {money(balance.cash + balance.card)}</Text>
      <Text testID="returnCount" style={s.text}>החזרות שהושלמו {history.completed.length}</Text>
      {history.completed.map(r => <Text key={r.id} style={s.text}>
        {name(r.itemId)} × {r.quantity} · {r.condition === 'damaged' ? 'פגום' : 'תקין'} · {money(r.cashAgorot + r.cardAgorot)}
      </Text>)}
      {balance.lines.filter(l => l.quantity > 0).map(l => button('returnItem-' + l.id,
        name(l.id) + ' · נותרו ' + l.quantity, () => {setItem(l.id);setUnits('1');setManager('');}, !!pending, selected?.id === l.id))}
      {selected && <>
        <Text style={s.text}>כמות להחזרה · עד {selected.quantity}</Text>
        <TextInput testID="returnQuantity" accessibilityLabel="כמות להחזרה" keyboardType="number-pad"
          value={pending ? String(quantity) : units} onChangeText={v => {setUnits(v);setManager('');}}
          editable={!busy && !pending} maxLength={2} style={s.input} />
        {button('returnGood','פריט תקין',() => {setCondition('good');setManager('');},!!pending,mode === 'good')}
        {button('returnDamaged','פריט פגום',() => {setCondition('damaged');setManager('');},!!pending,mode === 'damaged')}
        <Text testID="returnSplit" style={s.heading}>{total ?
          'מזומן ' + money(cash) + ' · אשראי ' + money(card) : 'בדקו את הכמות להחזרה.'}</Text>
        <Text style={s.text}>קוד מנהל לאישור ההחזרה</Text>
        <TextInput testID="returnManagerPin" accessibilityLabel="קוד מנהל להחזרה" keyboardType="number-pad"
          secureTextEntry autoComplete="off" autoCorrect={false} editable={!busy} value={manager}
          maxLength={8} onChangeText={setManager} style={s.input} />
        {button('returnSubmit',pending ? 'אישור המשך ההחזרה' : 'אישור החזרה וזיכוי מדומה',submit,!total || !pinOK(manager))}
      </>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  panel:{gap:10,padding:16,borderRadius:16,backgroundColor:'#fff'},
  heading:{fontWeight:'700',fontSize:17,color:'#102e40',textAlign:'right'},
  text:{fontSize:15,lineHeight:21,color:'#385664',textAlign:'right'},
  input:{minHeight:44,borderWidth:1,borderColor:'#64748b',borderRadius:10,paddingHorizontal:12,fontSize:17,textAlign:'left',color:'#102e40'},
  button:{minHeight:44,justifyContent:'center',borderRadius:12,backgroundColor:'#385664',paddingHorizontal:10},
  active:{backgroundColor:'#0e6659',borderWidth:2,borderColor:'#0b514d'},
  disabled:{backgroundColor:'#64748b'},
  white:{fontWeight:'700',color:'#fff',textAlign:'center'},
});

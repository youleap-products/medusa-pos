import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { parseOpeningBalance } from '@/utils/shifts/opening-balance';
import { createPilotDay, type PilotCart } from '@/utils/inventory/pilotDay';
import type { PilotBook } from '@/utils/inventory/pilotBook';
import { pilotCustomers, pilotProducts } from '@/utils/inventory/pilotCatalog';
import { PilotReceiptView } from './PilotReceiptView';

type Props = PilotCart & {
  customerName: string;
  book: PilotBook;
  onLockChange: (locked: boolean) => void;
  onStockChange: () => void;
  onComplete: () => void;
};
const price = (amount: number) => (amount / 100).toFixed(2) + ' ₪';
function parse(input: string) {
  const amount = parseOpeningBalance(input, 2);
  if (amount === null || amount > 999999999) throw Error('יש להזין סכום בשקלים עם עד שתי ספרות אחרי הנקודה');
  return amount;
}

export function PilotOperations(props: Props) {
  const { book, customerName, customerId, onLockChange, onStockChange, onComplete } = props;
  const [day] = useState(() => createPilotDay(book));
  const [collection, setCollection] = useState<ReturnType<typeof day.collect>>();
  const due = book.outstanding(customerId);
  const [starting, setStarting] = useState('0');
  const [amount, setAmount] = useState('');
  const [count, setCount] = useState('');
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<'sale' | 'shift' | 'return'>('sale');
  const [feedback, setFeedback] = useState('');
  const [revision, setRevision] = useState(0);
  const lastAction = useRef(-1);
  const { open, report, payment, pending, last, units, locked, drawerCount } = day.view();
  const remaining = payment?.remainingAgorot ?? props.totalAgorot;
  const attempt = payment?.blockedBy;
  const canCharge = pilotCustomers.some(c => c.id === customerId && c.credit);
  const empty = props.lines.length === 0;
  const tab = !empty || customerId !== 'guest' ? 'sale' : mode;

  React.useEffect(() => {
    setCount('');
    setAmount('');
    setCollection(undefined);
    setFeedback('');
    setReason('');
    setMode('sale');
  }, [customerId, props.cartKey]);

  function run(action: () => void, success = '') {
    // Ignore late presses from the same render, before the new totals are on screen.
    if (lastAction.current === revision) return;
    lastAction.current = revision;
    try {
      action();
      setFeedback(success);
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : 'הפעולה נכשלה');
    } finally {
      onLockChange(day.view().locked);
      onStockChange();
      setRevision(v => v + 1);
    }
  }
  function button(label: string, action: () => void, secondary = false, message = '') {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => run(action, message)}
        style={({ pressed }) => [s.button, secondary && s.secondary, pressed && s.pressed]}>
        <Text style={[s.buttonLabel, secondary && s.secondaryLabel]}>{label}</Text>
      </Pressable>
    );
  }
  function field(label: string, value: string, change: (v: string) => void, free = false) {
    return (
      <View style={s.field}>
        <Text style={s.note}>{label}</Text>
        <TextInput accessibilityLabel={label} value={value} onChangeText={v => { change(v); setFeedback(''); }}
          keyboardType={free ? 'default' : 'decimal-pad'} style={s.input} maxLength={free ? 120 : 12} />
      </View>
    );
  }
  function pay(method: 'cash' | 'card', result: 'approved' | 'unknown') {
    day.pay(props, method, amount.trim() ? parse(amount) : remaining, result);
    setAmount('');
    setMode('sale');
  }
  function deliver(signed: boolean) {
    day.handover(signed);
    setMode('sale');
    setReason('');
    onComplete();
  }
  function collect(method: 'cash' | 'card') {
    const received = day.collect(customerId, method, parse(count), JSON.stringify(due));
    setCollection(received);
    setCount('');
  }
  const manager = () => field('סיבה לאישור מנהל בהדמיה', reason, setReason, true);
  return (
    <View style={s.card}>
      <Text style={s.title}>{open ? 'משמרת פתוחה  ·  עמדה 01' : 'פתיחת משמרת'}</Text>
      {!open ? (
        <>
          {field('יתרת פתיחה במזומן (₪)', starting, setStarting)}
          {button('פתיחת משמרת', () => { day.open(parse(starting)); setCount(''); setMode('sale'); setReason(''); })}
        </>
      ) : pending ? (
        <>
          <PilotReceiptView receipt={pending} />
          <Text style={s.note}>{pending.credit ? 'חשבון פתוח מחייב חתימה במסירה' : 'התשלום הושלם. יש לאשר מסירה.'}</Text>
          {button('הדמיית חתימה ומסירה', () => deliver(true), false, 'המסירה נרשמה. אפשר להתחיל עסקה חדשה.')}
          {!pending.credit && button('מסירה ללא חתימה', () => deliver(false), true, 'המסירה נרשמה ללא חתימה.')}
        </>
      ) : attempt ? (
        <>
          <Text style={s.alert}>אין תשובה מהמסוף. גבייה נוספת חסומה עד בירור אסמכתה {attempt}.</Text>
          {button('הדמיית בירור • אושר', () => day.resolve(attempt, 'approved'))}
          {button('הדמיית בירור • נדחה סופית', () => day.resolve(attempt, 'declined'), true, 'אפשר לנסות שוב.')}
        </>
      ) : !empty ? (
        <>
          <Text style={s.note}>{customerName} · התקבלו {price(payment?.paidAgorot ?? 0)}</Text>
          <Text style={s.title}>יתרה {price(remaining)}</Text>
          {field('סכום חלקי (₪) • שדה ריק לתשלום כל היתרה', amount, setAmount)}
          <View style={s.row}>
            {button('מזומן', () => pay('cash', 'approved'))}
            {button('אשראי', () => pay('card', 'approved'))}
          </View>
          {canCharge && !locked && button('חשבונית בחשבון פתוח', () => { day.credit(props); setAmount(''); }, true)}
          {button('בדיקת ניתוק מסוף', () => pay('card', 'unknown'), true)}
          {locked && button('הדמיית ביטול התקבולים ושחרור הסל', () => day.cancel(), true)}
        </>
      ) : (
        <>
          <View style={s.row}>
            {button('דוח ביניים X', () => { day.x(); setMode('sale'); setReason(''); }, true)}
            {customerId === 'guest' && button(tab === 'shift' ? 'חזרה' : 'תנועות וסגירה', () => { setMode(tab === 'shift' ? 'sale' : 'shift'); setReason(''); setCount(''); }, true)}
            {last && customerId === 'guest' && button(tab === 'return' ? 'סגירת מסמך' : 'עסקה אחרונה', () => {
              setMode(tab === 'return' ? 'sale' : 'return'); setReason('');
            }, true)}
          </View>
          {canCharge && due.length > 0 && (
            <>
              <Text style={s.title}>גבייה על חשבוניות פתוחות</Text>
              <Text style={s.note}>הסכום ישויך מהחשבונית הוותיקה לחדשה בהדמיה</Text>
              {due.map(d => <Text key={d.documentId} style={s.note}>{d.documentId} · {price(d.amount)}</Text>)}
              {field('סכום לגבייה (₪)', count, setCount)}
              <View style={s.row}>
                {button('גבייה במזומן', () => collect('cash'))}
                {button('גבייה באשראי', () => collect('card'))}
              </View>
            </>
          )}
          {collection?.customerId === customerId && (
            <View style={s.report}>
              <Text style={s.title}>קבלת הדמיה · {price(collection.amount)}</Text>
              <Text style={s.note}>{collection.id}</Text>
              {collection.allocations.map(a => <Text key={a.documentId} style={s.note}>{a.documentId} · {price(a.amount)}</Text>)}
            </View>
          )}
          {tab === 'shift' && (
            <>
              {field('סכום תנועה או ספירה בסגירה (₪)', count, setCount)}
              {field('סיבת תנועה או הסבר לפער בספירה', reason, setReason, true)}
              <View style={s.row}>
                {button('הפקדה באישור מדומה', () => { day.move('in', parse(count), reason); setCount(''); setReason(''); }, true, 'ההפקדה נרשמה')}
                {button('משיכה באישור מדומה', () => { day.move('out', parse(count), reason); setCount(''); setReason(''); }, true, 'המשיכה נרשמה')}
              </View>
              {button('סגירת משמרת והפקת Z', () => { day.close(parse(count), reason); setMode('sale'); }, false, 'המשמרת נסגרה')}
            </>
          )}
          {tab === 'return' && last && customerId === 'guest' && (
            <>
              <PilotReceiptView receipt={last} />
              {!last.credit && last.returnedAgorot < last.totalAgorot && (
                <>
                  {manager()}
                  <Text style={s.note}>כל לחיצה מדמה אישור מנהל להחזרת יחידה לאמצעי התשלום המקוריים.</Text>
                  {last.lines.map(line => (units.get(line.id) ?? 0) > 0 && (
                    <View key={line.id} style={s.field}>
                      <Text style={s.note}>{pilotProducts.find(p => p.id === line.id)?.name} · {price(line.unitAgorot)}</Text>
                      <View style={s.row}>
                        {button('החזרה למלאי', () => { day.returnOne(line.id, false, reason); setReason(''); }, true, 'הזיכוי נרשם והיחידה חזרה למלאי')}
                        {button('החזרה לבלאי', () => { day.returnOne(line.id, true, reason); setReason(''); }, true, 'הזיכוי נרשם והיחידה סומנה כפגומה')}
                      </View>
                    </View>
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}
      {canCharge && <Text style={s.note}>יתרה בחשבון הלקוח בהדמיה {price(book.balance(customerId))}</Text>}
      {report && empty && (
        <View style={s.report}>
          <Text style={s.title}>דוח {report.kind} • {report.transactionCount} עסקאות</Text>
          <Text style={s.note}>מזומן {price(report.cashSales)} · אשראי {price(report.cardSales)}</Text>
          <Text style={s.note}>הקפה {price(report.creditSales)} · החזרים {price(report.cashRefunds + report.cardRefunds)}</Text>
          <Text style={s.note}>גביית חוב במזומן {price(report.cashCollections)} · באשראי {price(report.cardCollections)}</Text>
          <Text style={s.note}>מכירות נטו {price(report.netSales)} · פתיחות מגירה במכירה {drawerCount}</Text>
          <Text style={s.note}>יתרה צפויה {price(report.expectedCash)}</Text>
          {report.variance !== undefined && <Text style={s.note}>הפרש {price(report.variance)} {report.reason}</Text>}
          <Text style={s.note}>{report.id} · הדמיה בלבד</Text>
        </View>
      )}
      {!!feedback && <Text accessibilityLiveRegion="polite" style={s.alert}>{feedback}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: 'white', padding: 16, borderRadius: 16, gap: 10 },
  title: { textAlign: 'right', fontSize: 18, fontWeight: '700', color: '#102e40' },
  note: { textAlign: 'right', color: '#284758', fontSize: 15, lineHeight: 22 },
  alert: { textAlign: 'right', color: '#854305', backgroundColor: '#fff4d7', borderRadius: 8, padding: 10 },
  row: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  field: { gap: 5 },
  input: { textAlign: 'right', color: '#102e40', borderWidth: 1, borderColor: '#869da8', borderRadius: 9, padding: 12, fontSize: 16 },
  button: { backgroundColor: '#0e6659', borderRadius: 10, paddingHorizontal: 14, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  secondary: { backgroundColor: '#e6f1f3' },
  buttonLabel: { fontSize: 15, fontWeight: '700', color: 'white' },
  secondaryLabel: { color: '#164356' },
  pressed: { opacity: 0.7 },
  report: { padding: 12, gap: 5, backgroundColor: '#f1f5f7', borderRadius: 12 },
});

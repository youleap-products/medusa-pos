import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { PilotShiftReport } from '@/utils/shifts/pilotShift';

type Movement = { action: 'in' | 'out'; id: string; amount: number; reason: string };
type Command = Movement | { action: 'open'; opening: number } | { action: 'status' | 'X' } |
  { action: 'Z'; counted: number; reason: string };
type Snapshot = {
  state: 'new' | 'open' | 'closed';
  report: PilotShiftReport | null;
  audit: { id: string; kind: string; amount: number }[];
};
const origin = 'http://127.0.0.1:8790';
const money = (n: number) => (n / 100).toFixed(2) + ' ₪';
const pinOK = (value: string) => /^\d{8}$/.test(value);

function agorot(value: string) {
  const parts = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(value);
  return parts ? Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0')) : null;
}

async function post(command: Command, pin: string, manager: string): Promise<Snapshot> {
  if (!__DEV__ || Platform.OS !== 'web' || typeof window === 'undefined' ||
      window.location.origin !== origin || !pinOK(pin)) throw Error();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json', 'X-POS-Demo': 'cashier', 'X-Cashier-Pin': pin,
  };
  if (command.action === 'in' || command.action === 'out') {
    if (!pinOK(manager)) throw Error();
    headers['X-Manager-Pin'] = manager;
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15000);
  try {
    for (let n=0; ; n++) {
      const response = await fetch(origin + '/shift', {
        method: 'POST', headers, body: JSON.stringify(command), credentials: 'omit', cache: 'no-store',
        mode: 'same-origin', redirect: 'error', signal: abort.signal,
      });
      if (command.action==='status' && response.status===409 && n<5) {
        await new Promise(resolve=>setTimeout(resolve,250*(n+1)));
        continue;
      }
      if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) throw Error();
      const row: Snapshot = await response.json();
      if (!Array.isArray(row?.audit) || !['new','open','closed'].includes(row.state)) throw Error();
      const r = row.report;
      if (row.state === 'new') {
        if (r !== null) throw Error();
      } else if (!r || r.branchId !== 'north' || r.kind !== (row.state === 'open' ? 'X' : 'Z') ||
          ![r.opening,r.cashSales,r.cardSales,r.cashIn,r.cashOut,r.expectedCash,r.transactionCount]
            .every(n => Number.isSafeInteger(n) && n >= 0) ||
          (r.kind === 'Z' && (typeof r.counted !== 'number' || !Number.isSafeInteger(r.counted) ||
            r.variance !== r.counted - r.expectedCash))) throw Error();
      return row;
    }
  } finally { clearTimeout(timer); }
}

export function RegisterShift({ onAccess, revision }: {
  onAccess: (cashierPin: string, open: boolean) => void;
  revision: number;
}) {
  const [pin, setPin] = useState('');
  const [manager, setManager] = useState('');
  const [opening, setOpening] = useState('0');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [counted, setCounted] = useState('');
  const [explanation, setExplanation] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [message, setMessage] = useState('יש להזין קוד קופאי של עמדת הדמו.');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [pending, setPending] = useState<Movement | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  const lastRevision = useRef(revision);
  const report = snapshot?.report;
  const start = agorot(opening);
  const movement = agorot(amount);
  const count = agorot(counted);
  const variance = report && count !== null ? count - report.expectedCash : null;

  async function send(command: Command) {
    if (running.current || !pinOK(pin)) return;
    running.current = true;
    setBusy(true);
    setManager('');
    setMessage('בודקים את מצב המשמרת…');
    const move = 'id' in command ? command : pending;
    if (move) setPending(move);
    try {
      let row: Snapshot;
      let recovered = false;
      try { row = await post(command, pin, manager); }
      catch {
        if (command.action === 'status' || !alive.current) throw Error();
        // Never repeat a write automatically. Check the stored report and audit first.
        recovered = true;
        row = await post({ action: 'status' }, pin, '');
      }
      if (!alive.current) return;
      setSnapshot(row);
      setUncertain(false);
      onAccess(row.state === 'new' ? '' : pin, row.state === 'open');
      const applied = move && row.audit.some(e => e.id === move.id && e.kind === move.action && e.amount === move.amount);
      if (applied || row.state === 'closed') {
        setPending(null);
        setAmount('');
        setReason('');
      }
      if (row.state === 'closed') setMessage('המשמרת סגורה. מוצג דוח הסגירה השמור.');
      else if (applied) setMessage('תנועת המזומן נרשמה.');
      else if (move) setMessage('התנועה לא נמצאה ביומן. בדקו את פרטי הפעולה ואת אישור המנהל לפני ניסיון חוזר.');
      else if (recovered) setMessage('מצב המשמרת שוחזר מהשרת. בדקו את הדוח לפני המשך.');
      else setMessage(row.state === 'open' ? 'המשמרת פתוחה.' : 'ממתינים לפתיחת המשמרת.');
    } catch {
      if (!alive.current) return;
      setUncertain(true);
      onAccess('', false);
      setMessage('לא ניתן לאמת את המשמרת. בדקו את קוד הקופאי ורעננו את המצב לפני המשך.');
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (lastRevision.current === revision || busy || !snapshot) return;
    lastRevision.current = revision;
    void send({ action: 'status' });
  }, [revision, busy, snapshot]);

  function moveCash(action: Movement['action']) {
    if (!movement || !reason.trim() || !pinOK(manager)) return;
    const id = pending?.id ?? 'move-' + window.crypto.randomUUID().replace(/-/g, '');
    void send({ action, id, amount: movement, reason: reason.trim() });
  }

  function field(id: string, label: string, value: string, change: (v: string) => void,
    kind: 'money' | 'pin' | 'text' = 'money', locked = false) {
    return <View style={s.field}>
      <Text style={s.text}>{label}</Text>
      <TextInput testID={id} accessibilityLabel={label} value={value} onChangeText={change}
        editable={!busy && !locked} secureTextEntry={kind === 'pin'} autoComplete="off" autoCorrect={false}
        keyboardType={kind === 'money' ? 'decimal-pad' : kind === 'pin' ? 'number-pad' : 'default'}
        maxLength={kind === 'pin' ? 8 : kind === 'text' ? 100 : 9} style={s.input} />
    </View>;
  }
  function button(id: string, title: string, press: () => void, disabled = false) {
    return <Pressable testID={id} accessibilityRole="button" onPress={press} disabled={busy || disabled}
      accessibilityState={{ disabled: busy || disabled }} style={[s.button,(busy || disabled) && s.disabled]}>
      <Text style={s.white}>{title}</Text>
    </Pressable>;
  }
  const moveDisabled = !movement || !reason.trim() || !pinOK(manager);
  return <View style={s.panel}>
    <Text style={s.heading}>משמרת דמו · סניף צפון</Text>
    <Text testID="shiftMessage" accessibilityLiveRegion="polite" style={s.text}>{message}</Text>
    {(!snapshot || uncertain) && field('shiftCashierPin','קוד קופאי',pin,setPin,'pin')}
    {button(snapshot ? 'shiftRefresh' : 'shiftLogin',snapshot ? 'רענון משמרת' : 'כניסה למשמרת',
      () => void send({ action:'status' }), !pinOK(pin))}
    {!uncertain && snapshot?.state === 'new' && <>
      {field('shiftOpening','יתרת פתיחה בשקלים',opening,setOpening)}
      {button('shiftOpen','פתיחת משמרת',() => start !== null && void send({action:'open',opening:start}),start === null)}
    </>}
    {!uncertain && report && <>
      <Text testID="shiftReport" style={s.heading}>{report.kind === 'Z' ? 'דוח סגירה Z' : 'דוח ביניים X'}</Text>
      <Text selectable testID="shiftReportId" style={s.text}>{report.id}</Text>
      <Text testID="shiftCount" style={s.text}>עסקאות {report.transactionCount}</Text>
      <Text testID="shiftCash" style={s.text}>מכירות במזומן {money(report.cashSales)}</Text>
      <Text testID="shiftCard" style={s.text}>מכירות באשראי {money(report.cardSales)}</Text>
      <Text style={s.text}>פתיחה {money(report.opening)} · הכנסה {money(report.cashIn)} · הוצאה {money(report.cashOut)}</Text>
      <Text testID="shiftExpected" style={s.heading}>מזומן צפוי {money(report.expectedCash)}</Text>
      {report.kind === 'Z' ? <>
        <Text style={s.text}>נספרו {money(report.counted!)}</Text>
        <Text testID="shiftVariance" style={s.text}>הפרש {money(report.variance!)}</Text>
        {report.reason && <Text style={s.text}>{report.reason}</Text>}
      </> : <>
        {button('shiftX','הפקת דוח X',() => void send({action:'X'}),!!pending)}
        <Text style={s.heading}>תנועת מזומן באישור מנהל</Text>
        {field('shiftAmount','סכום בשקלים',amount,setAmount,'money',!!pending)}
        {field('shiftReason','סיבת התנועה',reason,setReason,'text',!!pending)}
        {field('shiftManagerPin','קוד מנהל',manager,setManager,'pin')}
        {button('shiftIn','הכנסה למגירה',() => moveCash('in'),moveDisabled || pending?.action === 'out')}
        {button('shiftOut','הוצאה מהמגירה',() => moveCash('out'),moveDisabled || pending?.action === 'in' || (movement ?? 0) > report.expectedCash)}
        <Text style={s.heading}>סגירת משמרת</Text>
        {field('shiftCounted','מזומן שנספר בשקלים',counted,setCounted)}
        {variance !== null && variance !== 0 && <>
          <Text testID="shiftVariance" style={s.text}>הפרש {money(variance)}</Text>
          {field('shiftVarianceReason','הסבר להפרש בספירה',explanation,setExplanation,'text')}
        </>}
        {button('shiftZ','סגירה והפקת דוח Z',() => count !== null && void send({
          action:'Z',counted:count,reason:variance ? explanation.trim() : '',
        }),!!pending || count === null || (!!variance && !explanation.trim()))}
      </>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  panel:{gap:10,padding:16,borderRadius:16,backgroundColor:'#ffffff'},
  field:{gap:5},
  heading:{fontWeight:'700',fontSize:17,color:'#102e40',textAlign:'right'},
  text:{fontSize:15,lineHeight:21,color:'#385664',textAlign:'right'},
  input:{minHeight:44,borderWidth:1,borderColor:'#64748b',borderRadius:10,paddingHorizontal:12,fontSize:17,textAlign:'left',color:'#102e40'},
  button:{minHeight:44,justifyContent:'center',borderRadius:12,backgroundColor:'#0e6659',paddingHorizontal:10},
  disabled:{backgroundColor:'#64748b'},
  white:{fontWeight:'700',color:'#ffffff',textAlign:'center'},
});

import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

type DemoDocument = {
  id: string; kind: 'sale' | 'refund' | 'cancel'; orderId: string;
  cashAgorot: number; cardAgorot: number; totalAgorot: number;
};
type Snapshot = { documents: DemoDocument[]; netAgorot: number; closed: boolean };
const origin = 'http://127.0.0.1:8790';
const labels = { sale:'מכירה', refund:'זיכוי', cancel:'ביטול' };
const money = (amount: number) => (amount / 100).toFixed(2) + ' ₪';

function validate(row: Snapshot) {
  if (!Array.isArray(row?.documents) || typeof row.closed !== 'boolean' ||
      !Number.isSafeInteger(row.netAgorot)) throw Error();
  const ids = new Set<string>();
  for (const doc of row.documents) {
    if (!doc || !['sale','refund','cancel'].includes(doc.kind) ||
        typeof doc.id !== 'string' || !doc.id.trim() || ids.has(doc.id) ||
        typeof doc.orderId !== 'string' || !/^order_[A-Za-z0-9_-]{1,128}$/.test(doc.orderId) ||
        ![doc.cashAgorot,doc.cardAgorot,doc.totalAgorot].every(Number.isSafeInteger) ||
        doc.cashAgorot + doc.cardAgorot !== doc.totalAgorot) throw Error();
    ids.add(doc.id);
  }
  return row;
}

export function DemoDocuments({ cashierPin, revision }: { cashierPin: string; revision: number }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<AbortController | null>(null);

  // A sale, return or shift change invalidates the snapshot. Reload only on request.
  useEffect(() => {
    setSnapshot(null);
    setBusy(false);
    setFailed(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [cashierPin,revision]);

  async function load() {
    if (active.current || !/^\d{8}$/.test(cashierPin) || !__DEV__ || Platform.OS !== 'web' ||
        typeof window === 'undefined' || window.location.origin !== origin) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 30000);
    setSnapshot(null);
    setFailed(false);
    setBusy(true);
    try {
      for (let n=0; ; n++) {
        const response = await fetch(origin + '/documents', {
          method:'POST', credentials:'omit', mode:'same-origin', redirect:'error', cache:'no-store',
          headers:{ 'Content-Type':'application/json', 'X-POS-Demo':'cashier', 'X-Cashier-Pin':cashierPin },
          body:JSON.stringify({action:'status'}), signal:controller.signal,
        });
        if (response.status===409 && n<5) {
          await new Promise(resolve=>setTimeout(resolve,250*(n+1)));
          continue;
        }
        if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) throw Error();
        const row = validate(await response.json());
        if (active.current === controller) setSnapshot(row);
        break;
      }
    } catch {
      if (active.current === controller) setFailed(true);
    } finally {
      clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return <View style={s.panel}>
    <Pressable testID="docsLoad" accessibilityRole="button" disabled={busy}
      accessibilityState={{disabled:busy}} onPress={() => void load()} style={[s.button,busy && s.disabled]}>
      <Text style={s.white}>{busy ? 'טוענים מסמכים…' : 'מסמכי דמו'}</Text>
    </Pressable>
    {failed && <Text accessibilityRole="alert" style={s.error}>לא ניתן לאמת את המסמכים. נסו לטעון אותם שוב.</Text>}
    {snapshot && <>
      <Text style={s.heading}>לתרגול בלבד · ללא תוקף חשבונאי</Text>
      <Text testID="docsCount" style={s.text}>מסמכים {snapshot.documents.length}</Text>
      {!snapshot.documents.length && <Text style={s.text}>טרם נרשמו מסמכים בעמדה.</Text>}
      {snapshot.documents.map(doc => <View key={doc.id} style={s.document}>
        <Text style={s.heading}>{labels[doc.kind]} · {money(doc.totalAgorot)}</Text>
        <Text selectable style={s.id}>{doc.id}</Text>
        <Text selectable style={s.text}>הזמנה {doc.orderId}</Text>
        <Text style={s.text}>מזומן {money(doc.cashAgorot)} · אשראי מדומה {money(doc.cardAgorot)}</Text>
      </View>)}
      <Text testID="docsNet" style={s.heading}>נטו {money(snapshot.netAgorot)}</Text>
      {snapshot.closed && <Text testID="docsClosed" style={s.text}>התאמה לדוח Z הושלמה</Text>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  panel:{gap:10,padding:16,borderRadius:16,backgroundColor:'#fff'},
  document:{gap:5,padding:12,borderRadius:10,backgroundColor:'#f1f6f8'},
  text:{fontSize:15,lineHeight:22,color:'#385664',textAlign:'right'},
  heading:{fontSize:17,fontWeight:'700',color:'#102e40',textAlign:'right'},
  id:{fontSize:14,color:'#102e40',textAlign:'left'},
  button:{minHeight:44,justifyContent:'center',borderRadius:12,backgroundColor:'#0e6659',paddingHorizontal:10},
  disabled:{backgroundColor:'#64748b'},
  white:{fontWeight:'700',color:'#fff',textAlign:'center'},
  error:{fontSize:15,textAlign:'right',color:'#9f1818'},
});

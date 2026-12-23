import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { PilotReceipt } from '@/utils/inventory/pilotBook';
import { pilotCustomers, pilotProducts } from '@/utils/inventory/pilotCatalog';

const money = (amount: number) => '\u200e' + (amount / 100).toFixed(2) + ' ₪';
const products = new Map(pilotProducts.map(item => [item.id, item.name] as const));

export function PilotReceiptView({ receipt }: { receipt: PilotReceipt }) {
  if (!receipt.documentId) return null;
  return <Receipt key={receipt.documentId} receipt={receipt} />;
}

// Only the display changes. A failed print never reissues the document or resubmits the sale.
function Receipt({ receipt }: { receipt: PilotReceipt }) {
  const [mode, setMode] = useState<'original' | 'failed' | 'copy'>('original');
  const customer = receipt.customerId === 'guest' ? 'לקוח מזדמן' :
    pilotCustomers.find(c => c.id === receipt.customerId)?.name ?? 'לקוח בדיקה';
  const signature = receipt.signed ? 'חתימת דמו התקבלה' : receipt.delivered
    ? 'נמסר ללא חתימה' : receipt.credit ? 'ממתין לחתימה במסירה' : 'טרם נמסר';
  return (
    <View style={s.paper}>
      <Text style={s.badge}>הדמיה בלבד · ללא תוקף חשבונאי</Text>
      <Text style={s.title}>
        {receipt.credit ? 'חשבונית מס' : 'חשבונית מס־קבלה'} · {mode === 'copy' ? 'העתק' : 'מקור'}
      </Text>
      <Text selectable style={s.id}>{receipt.documentId}</Text>
      <Text style={s.text}>{customer}</Text>
      {receipt.lines.map(line => (
        <View key={line.id} style={s.line}>
          <Text style={s.text}>{products.get(line.id) ?? 'פריט בדיקה'}</Text>
          <View style={s.row}>
            <Text style={s.text}>{line.quantity} × {money(line.unitAgorot)}</Text>
            <Text style={s.text}>{money(line.quantity * line.unitAgorot)}</Text>
          </View>
        </View>
      ))}
      <Text style={[s.title, s.line]}>סכום המסמך {money(receipt.totalAgorot)}</Text>
      {receipt.returnedAgorot > 0 && <Text style={s.text}>החזרות לאחר ההפקה {money(receipt.returnedAgorot)}</Text>}
      {receipt.credit && (
        <Text style={s.text}>יתרה למסמך {money(receipt.totalAgorot - receipt.returnedAgorot - receipt.collectedAgorot)}</Text>
      )}
      <Text style={s.text}>{signature}</Text>
      {mode === 'failed' && (
        <Text accessibilityLiveRegion="polite" style={s.warning}>
          המדפסת מנותקת בהדמיה. המסמך נשמר ואפשר להציג העתק ללא חיוב נוסף.
        </Text>
      )}
      <View style={s.row}>
        <Pressable accessibilityRole="button" style={s.button} onPress={() => setMode('failed')}>
          <Text style={s.action}>דימוי כשל בהדפסה</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={s.button} onPress={() => setMode('copy')}>
          <Text style={s.action}>הצגת העתק</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  paper: { backgroundColor: '#fffdf6', borderWidth: 1, borderColor: '#d4dcd7', borderRadius: 12, padding: 14, gap: 8 },
  badge: { color: '#87511c', textAlign: 'center', fontWeight: '700' },
  title: { color: '#102e40', fontSize: 17, textAlign: 'right', fontWeight: '700' },
  id: { writingDirection: 'ltr', textAlign: 'right', color: '#395368', fontVariant: ['tabular-nums'] },
  line: { borderTopWidth: 1, borderColor: '#d4dcd7', paddingTop: 8, gap: 4 },
  row: { flexDirection: 'row-reverse', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6 },
  text: { color: '#173b4d', textAlign: 'right', fontSize: 15, writingDirection: 'rtl' },
  warning: { color: '#8b3c00', backgroundColor: '#ffecd8', textAlign: 'right', padding: 8 },
  button: { paddingHorizontal: 10, justifyContent: 'center', minHeight: 44, borderRadius: 8, backgroundColor: '#e1f1ee' },
  action: { color: '#075247', fontWeight: '700', textAlign: 'center' },
});

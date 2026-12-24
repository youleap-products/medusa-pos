import React from 'react';
import { TextInput, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { verifyStagingDraft, type StagingDraft } from '@/utils/payment/stagingClient';

export function StagingVerification({ draft, ready }: { draft: StagingDraft; ready: boolean }) {
  const [token, setToken] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const sending = React.useRef(false);
  const baseUrl = process.env.EXPO_PUBLIC_HYP_VERIFY_ORIGIN;
  async function check() {
    if (!ready || !baseUrl || sending.current || !token) return;
    sending.current = true;
    setBusy(true);
    setMessage('');
    setToken('');
    try {
      const result = await verifyStagingDraft({ baseUrl, bearer: token }, draft);
      setMessage('הטיוטה אומתה בסניף ' + result.branchId + ' בזמן הבדיקה. לא נשמר תשלום.');
    } catch {
      setMessage('האימות נכשל. יש לבדוק את החיבור, את הרשאת העמדה ואת הטיוטה העדכנית.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <View className="flex-1 justify-center gap-4 p-6">
      <Text className="text-right text-2xl">בדיקת טיוטה מול השרת</Text>
      <Text className="text-right">סביבת בדיקות בלבד · ללא חיוב או הפקת מסמך</Text>
      <Text className="text-right">{draft.lines.length} שורות · {(draft.totalAgorot / 100).toFixed(2)} ₪</Text>
      {!baseUrl ? <Text>כתובת שרת הבדיקות חסרה</Text> : !ready ?
        <Text>נדרשת טיוטה מעודכנת בשקלים ללא תשלום קודם או פעולה פתוחה.</Text> : (
        <>
          <Text className="text-right">יש להזין אסימון זמני לעמדה בלבד. אין להזין פרטי מסוף או מפתח ספק.</Text>
          <TextInput accessibilityLabel="אסימון זמני לעמדה" secureTextEntry autoComplete="off"
            autoCapitalize="none" autoCorrect={false} maxLength={256} editable={!busy}
            value={token} onChangeText={v => { setToken(v); setMessage(''); }}
            className="rounded-lg border p-3" />
          <Button onPress={check} disabled={!token || busy} isPending={busy}>אימות טיוטה</Button>
        </>
      )}
      {!!message && <Text className="text-right">{message}</Text>}
    </View>
  );
}

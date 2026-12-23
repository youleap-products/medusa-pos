import { useMedusaSdk } from '@/contexts/auth';
import {
  confirmed,
  demoShiftRoute,
  ils,
  parseCount,
  parseShift,
  plan,
  reasons,
  synchronize,
  type Reason,
  type ShiftIntent,
  type Snapshot,
} from '@/utils/shifts/demo-shift';
import { uuid } from 'expo-modules-core';
import { router, useFocusEffect } from 'expo-router';
import React from 'react';
import { TextInput, View } from 'react-native';
import { DemoHistory } from './lab/DemoHistory';
import { Button } from './ui/Button';
import { Text } from './ui/Text';

type Props = { clerk: string; location: string };
const line = { flexDirection: 'row' as const, justifyContent: 'space-between' as const, gap: 8 };
const buttonText = { open: 'Open shift', close: 'Close shift', variance: 'Record discrepancy' };
const hint = { open: 'Opening cash', close: 'Counted cash' };

function withLimit<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  return run(controller.signal).finally(() => clearTimeout(timeout));
}
function Report({ shift: s }: { shift: NonNullable<Snapshot['shift']> }) {
  const t = s.totals;
  const rows: [string, string][] = [
    ['Sales', String(t.sales)],
    ['Opening cash', ils(s.opening)],
    ['Cash received', ils(t.cash)],
    ['Card received', ils(t.card)],
    ['Cash refunds', ils(t.cashRefund)],
    ['Card refunds', ils(t.cardRefund)],
    ['Net sales', ils(t.cash + t.card - t.cashRefund - t.cardRefund)],
    ['Expected cash', ils(t.expected)],
  ];
  if (s.counted !== null) rows.push(['Counted cash', ils(s.counted)]);
  return (
    <>
      <Text className="text-lg font-bold">{s.closed ? 'Z · Closed shift' : 'X · Open shift'}</Text>
      <Text className="text-sm text-gray-500">Opened {new Date(s.openedAt).toLocaleString()}</Text>
      {rows.map(([label, value]) => (
        <View key={label} style={line}>
          <Text>{label}</Text>
          <Text className="font-semibold">{value}</Text>
        </View>
      ))}
      {s.closedAt && <Text>Closed {new Date(s.closedAt).toLocaleString()}</Text>}
      {s.report && (
        <Text selectable className="text-sm">
          Demo report {s.report}
        </Text>
      )}
      {s.variance && (
        <Text className="text-sm">
          Last discrepancy · {ils(s.variance.counted - s.variance.expected)} · {reasons[s.variance.reason]}
        </Text>
      )}
      {t.unresolved > 0 && (
        <Text className="font-semibold text-red-700">
          Reconciliation required ({t.unresolved}). Closing is blocked.
        </Text>
      )}
    </>
  );
}
export function DemoShiftPanel({ clerk, location }: Props) {
  const sdk = useMedusaSdk();
  const serial = React.useRef(0);
  const working = React.useRef(false);
  const pending = React.useRef<ShiftIntent | null>(null);
  const [data, setData] = React.useState<Snapshot>();
  const [history, setHistory] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [value, setValue] = React.useState('');
  const [reason, setReason] = React.useState<Reason | null>(null);
  const [review, setReview] = React.useState<ShiftIntent | null>(null);
  const refresh = React.useCallback(
    async (intent?: ShiftIntent) => {
      if (working.current) return;
      working.current = true;
      const revision = ++serial.current;
      if (intent) pending.current = intent;
      setBusy(true);
      setHistory(false);
      setData(undefined);
      setReview(null);
      setMessage('');
      setValue('');
      setReason(null);
      try {
        const { snapshot } = await synchronize(
          { clerk, location },
          () => withLimit((signal) => sdk.client.fetch(demoShiftRoute, { method: 'GET', signal, cache: 'no-store' })),
          intent
            ? {
                intent,
                send: (body) =>
                  withLimit((signal) => sdk.client.fetch(demoShiftRoute, { method: 'POST', body, signal })),
              }
            : undefined,
        );
        if (revision !== serial.current) return;
        setData(snapshot);
        if (pending.current) {
          const verified = confirmed(pending.current, snapshot);
          setMessage(
            verified
              ? 'Action confirmed by the server.'
              : 'Action unconfirmed. Check the latest report before continuing.',
          );
          pending.current = null;
        }
      } catch {
        if (revision === serial.current) setMessage('Cannot verify this shift. Refresh before taking any action.');
      } finally {
        if (revision === serial.current) {
          working.current = false;
          setBusy(false);
        }
      }
    },
    [clerk, location, sdk],
  );
  useFocusEffect(
    React.useCallback(() => {
      void refresh();
      return () => {
        serial.current++;
        setHistory(false);
        working.current = false;
        setReview(null);
        setData(undefined);
      };
    }, [refresh]),
  );
  const shift = data?.shift;
  const anchor = React.useMemo(
    () => (data && shift && data.clerk === clerk && data.location === location ? { ...data, shift } : null),
    [data, shift, clerk, location],
  );
  if (history && anchor)
    return (
      <DemoHistory key={JSON.stringify([clerk, location, shift?.id])} anchor={anchor} onExit={() => void refresh()} />
    );
  const amount = parseCount(value);
  const opening = !shift || shift.closed;
  const discrepancy = !!shift && !shift.closed && amount !== null && amount !== shift.totals.expected;
  const action = opening ? 'open' : discrepancy ? 'variance' : 'close';
  return (
    <View
      className="mb-6 gap-2 rounded-2xl border border-gray-200 bg-white p-4"
      style={{ width: '100%', maxWidth: 600, alignSelf: 'center' }}
    >
      <Text className="font-semibold text-blue-800">Demo register · 01</Text>
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
      {busy && <Text>Checking shift…</Text>}
      {data && (shift ? <Report shift={shift} /> : <Text className="text-lg font-bold">No open shift</Text>)}
      {data &&
        !shift?.totals.unresolved &&
        (review ? (
          <>
            <Text className="font-bold">
              {buttonText[review.action]} · {ils(review.amount)}
            </Text>
            {review.action === 'variance' && <Text>{reasons[review.reason]}. The shift will stay open.</Text>}
            <View style={line}>
              <Button variant="outline" className="flex-1" onPress={() => setReview(null)}>
                Back
              </Button>
              <Button className="flex-1" onPress={() => void refresh(review)}>
                Confirm {review.action}
              </Button>
            </View>
          </>
        ) : (
          <>
            <Text className="mt-1 font-semibold">{opening ? hint.open : hint.close} (ILS)</Text>
            <TextInput
              placeholder={opening ? 'Opening amount' : 'Counted amount'}
              accessibilityLabel={opening ? hint.open : hint.close}
              keyboardType="decimal-pad"
              value={value}
              onChangeText={(v) => {
                setValue(v);
                setReason(null);
              }}
              style={{ padding: 12, borderColor: '#94a3b8', borderWidth: 1, borderRadius: 10, fontSize: 18 }}
            />
            {value !== '' && amount === null && <Text>Enter an amount with up to two decimal places.</Text>}
            {discrepancy && (
              <>
                <Text>Difference {ils(amount! - shift.totals.expected)}. Recount or record a reason.</Text>
                <View className="flex-row flex-wrap gap-2">
                  {(Object.keys(reasons) as Reason[]).map((key) => (
                    <Button
                      key={key}
                      className="p-2"
                      textClassName="text-sm"
                      variant={reason === key ? 'solid' : 'outline'}
                      onPress={() => setReason(key)}
                    >
                      {reasons[key]}
                    </Button>
                  ))}
                </View>
              </>
            )}
            <Button
              disabled={busy || amount === null || (discrepancy && !reason)}
              onPress={() => setReview(plan(data, value, reason, () => uuid.v4()))}
            >
              {buttonText[action]}
            </Button>
          </>
        ))}
      {anchor && !busy && !review && !value && (
        <Button variant="outline" onPress={() => setHistory(true)}>
          Check closed reports
        </Button>
      )}
      <Button variant="outline" disabled={busy} onPress={() => void refresh()}>
        Refresh shift
      </Button>
    </View>
  );
}

// Do not create a payment marker if the fixture is offline or closed.
// The server checks again under lock before granting each simulated tender.
export function DemoCheckoutGate({ clerk, location, children }: Props & { children: React.ReactNode }) {
  const sdk = useMedusaSdk();
  const [state, setState] = React.useState<'checking' | 'closed' | 'open' | 'error'>('checking');
  const [version, setVersion] = React.useState(0);
  useFocusEffect(
    React.useCallback(() => {
      let active = true;
      setState('checking');
      void withLimit((signal) => sdk.client.fetch(demoShiftRoute, { method: 'GET', cache: 'no-store', signal }))
        .then((response) => parseShift(response, { clerk, location }).shift)
        .then((shift) => {
          if (active) setState(shift && !shift.closed ? 'open' : 'closed');
        })
        .catch(() => {
          if (active) setState('error');
        });
      return () => {
        active = false;
        setState('checking');
      };
    }, [sdk, clerk, location, version]),
  );
  if (state === 'open') return <>{children}</>;
  return (
    <Button
      className="flex-1"
      disabled={state === 'checking'}
      variant="outline"
      onPress={() => (state === 'closed' ? router.navigate('/settings') : setVersion((i) => i + 1))}
    >
      {state === 'checking' ? 'Checking shift…' : state === 'closed' ? 'Open shift in Settings' : 'Recheck shift'}
    </Button>
  );
}

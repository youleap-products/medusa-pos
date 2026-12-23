import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import {
  planRefund,
  planReconciliation,
  refundPath,
  syncRefund,
  type RefundIdentity,
  type RefundIntent,
  type RefundBook,
} from '@/utils/shifts/demo-refund';
import { allowDemoShifts, ils } from '@/utils/shifts/demo-shift';
import { authStorage, settingsStorage, demoRefundStorage } from '@/utils/storage';
import type { AdminOrder } from '@medusajs/types';
import { useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo-modules-core';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { TextInput, View } from 'react-native';

export function DemoRefund({ order }: { order: AdminOrder }) {
  const { medusaUrl, user } = useAuthenticated();
  const location = useSettings().data?.stock_location?.id;
  if (
    !allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    ) ||
    !location ||
    order.status !== 'completed' ||
    order.currency_code !== 'ils' ||
    !(
      Number(order.summary?.pending_difference) < 0 || ['partially_refunded', 'refunded'].includes(order.payment_status)
    )
  )
    return null;
  const payments = order.payment_collections?.flatMap((c) => c.payments ?? []) ?? [];
  const payment = payments[0];
  const customer = order.customer?.id;
  if (!customer || payments.length !== 1 || !payment?.id || payment.provider_id !== 'pp_system_default')
    return <Text>Demo refund unavailable. Check the original payment.</Text>;
  const scope = { sale: order.id, clerk: user.id, location, payment: payment.id, customer };
  return <RefundPanel key={JSON.stringify([medusaUrl, scope])} {...scope} />;
}

function RefundPanel({ sale, clerk, location, payment, customer }: RefundIdentity) {
  const sdk = useMedusaSdk();
  const { medusaUrl, apiKey } = useAuthenticated();
  const queries = useQueryClient();
  const [book, setBook] = React.useState<RefundBook>();
  const [busy, setBusy] = React.useState(false);
  const [value, setValue] = React.useState('');
  const [selected, setSelected] = React.useState('');
  const [review, setReview] = React.useState<RefundIntent>();
  const [message, setMessage] = React.useState('');
  const generation = React.useRef(0);
  const working = React.useRef(false);
  const approved = React.useRef<RefundIntent | null>(null);
  const refresh = React.useCallback(
    async (intent?: RefundIntent) => {
      if (working.current) return;
      if (intent && approved.current !== intent) return;
      const version = ++generation.current;
      approved.current = null;
      working.current = true;
      setBusy(true);
      setBook(undefined);
      setReview(undefined);
      setMessage('');
      setSelected('');
      setValue('');
      const stillActive = async () => {
        const [auth, settings] = await Promise.all([authStorage.load(), settingsStorage.load()]);
        return (
          version === generation.current &&
          auth.medusaUrl === medusaUrl &&
          auth.apiKey === apiKey &&
          settings.stock_location_id === location
        );
      };
      const request = async (body?: RefundIntent) => {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 12000);
        try {
          return await sdk.client.fetch(refundPath(sale), {
            ...(body ? { method: 'POST', body } : { method: 'GET', cache: 'no-store' as const }),
            signal: timeout.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      };
      try {
        const result = await syncRefund(
          { sale, clerk, location, payment, customer },
          {
            storage: demoRefundStorage(sale),
            read: () => request(),
            send: request,
            stillActive,
          },
          intent,
        );
        if (generation.current !== version) return;
        setBook(result.book);
        if (result.verified) {
          setMessage('Demo refund verified against the payment and order.');
          void queries.invalidateQueries({ queryKey: ['orders'] });
        }
      } catch {
        if (generation.current === version) setMessage('Refund not verified. Refresh the record before continuing.');
      } finally {
        if (generation.current === version) {
          working.current = false;
          setBusy(false);
        }
      }
    },
    [sale, clerk, location, payment, customer, medusaUrl, apiKey, sdk, queries],
  );
  useFocusEffect(
    React.useCallback(() => {
      void refresh();
      return () => {
        generation.current++;
        working.current = false;
        approved.current = null;
        setReview(undefined);
        setBook(undefined);
      };
    }, [refresh]),
  );
  const part = book?.parts.find((item) => item.ref === selected);
  const p = book?.pending;
  function preview(intent: RefundIntent | null) {
    if (!intent) return setMessage('Check the amount and the remaining balance for this payment.');
    approved.current = intent;
    setReview(intent);
    setMessage('');
  }
  return (
    <View className="mt-4 gap-3 rounded-xl border border-gray-200 p-4">
      <Text className="text-lg font-semibold">Demo refund · received return</Text>
      <Text className="text-sm text-gray-500">Simulation only. No terminal or accounting document.</Text>
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
      {book && (
        <>
          <Text>Order credit outstanding · {ils(book.balance)}</Text>
          {book.history.map((item) => (
            <Text key={item.id} selectable>
              {item.method} · {ils(item.amount)} · {item.reconciled ? 'reconciled' : 'verified'} · {item.refund}
            </Text>
          ))}
          {book.closed && <Text>Closed shift · read only</Text>}
          {p && (
            <Text>
              New refunds blocked · {p.method} · {ils(p.amount)}
            </Text>
          )}
          {p?.state === 'uncertain' && <Text>Payment outcome unknown. Check the original record. Do not retry.</Text>}
          {review ? (
            <View className="gap-2">
              <Text>
                {review.action === 'refund' ? 'Verify demo refund' : 'Match existing credit'} · {review.method} ·{' '}
                {ils(review.amount)}
              </Text>
              <Text selectable>Original part {review.part}</Text>
              {review.receipt && <Text selectable>Existing refund {review.receipt}</Text>}
              <Button onPress={() => void refresh(review)}>
                {review.action === 'refund' ? 'Confirm demo refund' : 'Confirm journal match'}
              </Button>
              <Button
                variant="outline"
                onPress={() => {
                  approved.current = null;
                  setReview(undefined);
                }}
              >
                Back
              </Button>
            </View>
          ) : (
            <>
              {p?.refund && !book.closed && (
                <>
                  <Text>
                    {p.state === 'posted'
                      ? 'Order entry already posted.'
                      : 'Payment already credited. Order entry missing.'}{' '}
                    Reconcile without sending another refund.
                  </Text>
                  <Button onPress={() => preview(planReconciliation(book))}>Review journal match</Button>
                </>
              )}
              {!book.closed && !p && book.balance > 0 && (
                <>
                  {book.parts.map((item, index) =>
                    item.refunded < item.amount ? (
                      <Button
                        key={item.ref}
                        variant={selected === item.ref ? 'solid' : 'outline'}
                        onPress={() => {
                          setSelected(item.ref);
                          setValue('');
                          setMessage('');
                        }}
                      >
                        {'Part ' +
                          (index + 1) +
                          ' · ' +
                          item.method +
                          ' · ' +
                          ils(item.amount - item.refunded) +
                          ' left'}
                      </Button>
                    ) : null,
                  )}
                  {part && (
                    <>
                      <TextInput
                        className="rounded-xl border border-gray-200 p-3"
                        placeholder="Demo refund amount"
                        accessibilityLabel="Demo refund amount"
                        keyboardType="decimal-pad"
                        value={value}
                        onChangeText={setValue}
                      />
                      <Button onPress={() => preview(planRefund(book, selected, value, () => uuid.v4()))}>
                        Review demo refund
                      </Button>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {!review && (
        <Button variant="outline" disabled={busy} onPress={() => void refresh()}>
          {busy ? 'Reading refund record…' : 'Refresh refund record'}
        </Button>
      )}
    </View>
  );
}

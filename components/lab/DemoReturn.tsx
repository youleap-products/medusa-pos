import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoShifts, ils } from '@/utils/shifts/demo-shift';
import {
  type ReturnIdentity,
  type ReturnRecord,
  type ReturnPlan,
  type Handover,
  handoverReviewPath,
  deliveryProof,
  matchHandover,
  type ReturnCommand,
  planReturn,
  returnPath,
  syncReturn,
} from '@/utils/shifts/demo-return';
import { authStorage, settingsStorage, demoReturnStorage } from '@/utils/storage';
import type { AdminOrder } from '@medusajs/types';
import { useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo-modules-core';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { View } from 'react-native';
import { DemoRefund } from './DemoRefund';

export function DemoReturn({ order }: { order: AdminOrder }) {
  const { medusaUrl, user } = useAuthenticated();
  const site = useSettings().data?.stock_location;
  if (process.env.EXPO_PUBLIC_POS_RETURN_LAB !== '1') return <DemoRefund order={order} />;
  if (
    !allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    ) ||
    order.status !== 'completed' ||
    order.currency_code !== 'ils' ||
    !site?.id
  )
    return null;
  const delivery = order.fulfillments?.[0];
  if (
    !delivery?.delivered_at ||
    order.fulfillments?.length !== 1 ||
    delivery.canceled_at ||
    delivery.location_id !== site.id
  )
    return null;
  const payments = order.payment_collections?.flatMap((c) => c.payments ?? []) ?? [];
  const payment = payments[0];
  const customer = order.customer?.id;
  if (!customer || !payment?.id || payment.provider_id !== 'pp_system_default' || payments.length !== 1) return null;
  const scope: ReturnIdentity = {
    sale: order.id,
    clerk: user.id,
    customer,
    location: site.id,
    fulfillment: delivery.id,
    payment: payment.id,
    amount: Number(payment.amount) * 100,
    lines: (order.items ?? []).map((x) => ({ id: x.id, quantity: x.quantity })),
  };
  return <ReturnPanel key={JSON.stringify([medusaUrl, scope])} scope={scope} site={site.name} order={order} />;
}

function ReturnPanel({ scope, site, order }: { scope: ReturnIdentity; site: string; order: AdminOrder }) {
  const sdk = useMedusaSdk();
  const { medusaUrl, apiKey } = useAuthenticated();
  const client = useQueryClient();
  const identity = React.useRef(scope).current;
  const [book, setBook] = React.useState<ReturnRecord>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [preview, setPreview] = React.useState<ReturnPlan>();
  const [canStop, setCanStop] = React.useState<ReturnCommand>();
  const delivered = order.fulfillments?.[0]?.delivered_at;
  const [proof, setProof] = React.useState<Handover>();
  const [agree, setAgree] = React.useState(false);
  const accepted = React.useRef<Handover | null>(null);
  const [stopped, setStopped] = React.useState(false);
  const generation = React.useRef(0);
  const working = React.useRef(false);
  const reviewed = React.useRef<ReturnPlan | null>(null);
  const refresh = React.useCallback(
    async (intent?: ReturnPlan, approved?: Handover) => {
      if (approved && accepted.current !== approved) return;
      if (working.current || (intent && reviewed.current !== intent)) return;
      const version = ++generation.current;
      reviewed.current = null;
      accepted.current = null;
      setProof(undefined);
      setAgree(false);
      working.current = true;
      setPreview(undefined);
      setBook(undefined);
      setCanStop(undefined);
      setStopped(false);
      setBusy(true);
      setError(false);
      const current = async () => {
        const [auth, settings] = await Promise.all([authStorage.load(), settingsStorage.load()]);
        return (
          version === generation.current &&
          auth.medusaUrl === medusaUrl &&
          auth.apiKey === apiKey &&
          settings.stock_location_id === identity.location
        );
      };
      const request = async (body?: ReturnCommand, attempt?: string, stop = false) => {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 12000);
        try {
          return await sdk.client.fetch(
            returnPath(identity.sale) + (attempt ? '?attempt=' + encodeURIComponent(attempt) : ''),
            {
              ...(body
                ? { method: 'POST', body: stop ? { ...body, action: 'stop_' + body.action } : body }
                : { method: 'GET', cache: 'no-store' as const }),
              signal: timeout.signal,
            },
          );
        } finally {
          clearTimeout(timer);
        }
      };
      const storage = demoReturnStorage(identity.sale);
      const delivery = async (body?: object) => {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 12000);
        try {
          return await sdk.client.fetch(handoverReviewPath(identity.sale), {
            ...(body ? { method: 'POST', body } : { method: 'GET', cache: 'no-store' as const }),
            signal: timeout.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      };
      const active = async () => (await storage.get()) === null && (await current());
      try {
        if (approved) await matchHandover(approved, { current: active, read: () => delivery(), send: delivery });
        const result = await syncReturn(
          identity,
          {
            read: () => request(),
            send: request,
            attempt: (id) => request(undefined, id),
            stop: (body) => request(body, undefined, true),
            current,
            store: demoReturnStorage(identity.sale),
          },
          intent,
        );
        if (version !== generation.current) return;
        setBook(result.book);
        setCanStop(result.canStop);
        setStopped(!!result.stopped);
        if (result.verified || intent) void client.invalidateQueries({ queryKey: ['orders'] });
      } catch (e) {
        if (!intent && !approved && delivered && e && typeof e === 'object' && 'status' in e && e.status === 409) {
          try {
            if (await active()) {
              const found = deliveryProof(await delivery(), identity, new Date(delivered).toISOString());
              if (found.state === 'recorded' && (await active())) {
                setProof(found);
                return;
              }
            }
          } catch {
            /* Keep the failed verification visible. */
          }
        }
        if (version === generation.current) setError(true);
      } finally {
        if (version === generation.current) {
          working.current = false;
          setBusy(false);
        }
      }
    },
    [identity, sdk, client, medusaUrl, apiKey, delivered],
  );
  useFocusEffect(
    React.useCallback(() => {
      void refresh();
      return () => {
        generation.current++;
        accepted.current = null;
        setProof(undefined);
        setAgree(false);
        working.current = false;
        reviewed.current = null;
        setPreview(undefined);
        setBook(undefined);
      };
    }, [refresh]),
  );
  const available = book?.state === 'available';
  const receiving = book?.state === 'requested';
  const received = !canStop && book?.state === 'received';
  const match = book?.state === 'match_request' || book?.state === 'match_receive';
  const count = identity.lines.reduce((n, x) => n + x.quantity, 0);
  function review() {
    if (!book) return;
    const intent = canStop ? { stop: canStop } : planReturn(book, () => uuid.v4());
    if (intent) {
      reviewed.current = intent;
      setPreview(intent);
    }
  }
  return (
    <>
      <View className="mt-4 gap-3 rounded-xl border border-gray-200 p-4">
        <Text className="text-lg font-semibold">Demo stock return</Text>
        <Text className="text-sm text-gray-500">Full return only · {site} · No automatic refund</Text>
        {busy && <Text>Checking return record…</Text>}
        {error && (
          <Text accessibilityLiveRegion="polite">Return not verified. Refresh the record before continuing.</Text>
        )}
        {proof && (
          <>
            <Text accessibilityLiveRegion="polite">
              Delivery recorded in Medusa. The register still needs verification.
            </Text>
            <Text>
              {site} · {count} unit(s) · {ils(proof.amount)} · {new Date(proof.delivered).toLocaleString()}
            </Text>
            <Text selectable>Fulfillment {proof.fulfillment}</Text>
            {agree ? (
              <>
                <Text>Match the existing handover without another delivery, payment or stock change?</Text>
                <Button onPress={() => void refresh(undefined, proof)}>Confirm handover match</Button>
                <Button
                  variant="outline"
                  onPress={() => {
                    accepted.current = null;
                    setAgree(false);
                  }}
                >
                  Back
                </Button>
              </>
            ) : (
              <Button
                onPress={() => {
                  accepted.current = proof;
                  setAgree(true);
                }}
              >
                Review recorded handover
              </Button>
            )}
          </>
        )}
        {book && (
          <>
            <Text>
              {count} unit(s) · {book.lines.length} line(s) · {ils(book.amount)}
            </Text>
            {book.returned && <Text selectable>Return {book.returned}</Text>}
            {stopped && (
              <Text accessibilityLiveRegion="polite">Attempt blocked. No stock operation was sent for that ID.</Text>
            )}
            {canStop && (
              <Text accessibilityLiveRegion="polite">
                Unconfirmed {canStop.action === 'request' ? 'return request' : 'stock receipt'} · {canStop.id.slice(-8)}
                . Verify before starting another action.
              </Text>
            )}
            {received && <Text accessibilityLiveRegion="polite">Stock received and verified</Text>}
            {receiving && <Text>Return requested. Stock has not been received.</Text>}
            {match && <Text>Existing movement found. Verify it without moving stock again.</Text>}
            {book.state === 'review' && <Text>Stock movement uncertain. Check with a manager. Do not retry.</Text>}
            {book.closed && <Text>Stock return · closed shift</Text>}
            {!book.closed &&
              (available || receiving || match || canStop) &&
              (preview ? (
                <>
                  {book.lines.map((line) => (
                    <Text key={line.id}>
                      {order.items?.find((x) => x.id === line.id)?.title} × {line.quantity} · {line.id.slice(-8)}
                    </Text>
                  ))}
                  <Text>
                    {canStop
                      ? 'Block this attempt only if it has not been issued? A delayed message will be rejected. No stock or money will move.'
                      : available
                        ? 'Request all items back? Stock stays unchanged.'
                        : receiving
                          ? 'Confirm all units are back at this stock location and undamaged.'
                          : 'Match the recorded operation only?'}
                  </Text>
                  <Button onPress={() => void refresh(preview)}>
                    {canStop
                      ? 'Block this attempt'
                      : available
                        ? 'Confirm return request'
                        : receiving
                          ? 'Confirm stock receipt'
                          : 'Confirm stock match'}
                  </Button>
                  <Button
                    variant="outline"
                    onPress={() => {
                      reviewed.current = null;
                      setPreview(undefined);
                    }}
                  >
                    Back
                  </Button>
                </>
              ) : (
                <Button onPress={review}>
                  {canStop
                    ? 'Review unissued attempt'
                    : available
                      ? 'Review full return'
                      : receiving
                        ? 'Review stock receipt'
                        : 'Review stock match'}
                </Button>
              ))}
          </>
        )}
        {!busy && !preview && !agree && (
          <Button variant="outline" onPress={() => void refresh()}>
            Refresh stock return
          </Button>
        )}
      </View>
      {received && <DemoRefund order={order} />}
    </>
  );
}

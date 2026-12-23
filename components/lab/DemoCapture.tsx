import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoShifts, ils } from '@/utils/shifts/demo-shift';
import { authStorage, draftOrderStorage, orderCompletionStorage, settingsStorage } from '@/utils/storage';
import { kv } from '@/utils/storage/kv';
import { cardJournal } from '@/utils/payment/card-journal';
import { demoReview } from '@/utils/payment/demo-review';
import { capturePath, checkCapture, type CaptureIdentity, type CaptureProof } from '@/utils/payment/demo-capture';
import type { AdminOrder } from '@medusajs/types';
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { View } from 'react-native';

function useCaptureLab() {
  const { medusaUrl } = useAuthenticated();
  return (
    process.env.EXPO_PUBLIC_POS_CAPTURE_LAB === '1' &&
    allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    )
  );
}
export function DemoCapture({ order, children }: { order: AdminOrder; children: React.ReactNode }) {
  const { medusaUrl, user } = useAuthenticated();
  const site = useSettings().data?.stock_location;
  const enabled = useCaptureLab();
  if (!enabled) return <>{children}</>;
  if (!['pending', 'completed'].includes(order.status) || order.currency_code !== 'ils' || order.fulfillments?.length)
    return null;
  const collection = order.payment_collections?.[0];
  const payment = collection?.payments?.[0];
  const pickup = order.metadata?.pos_shipping_option_id;
  if (
    !site ||
    order.payment_status !== 'captured' ||
    !order.customer?.id ||
    typeof pickup !== 'string' ||
    !collection?.id ||
    order.payment_collections?.length !== 1 ||
    collection.payments?.length !== 1 ||
    !payment?.id ||
    payment.provider_id !== 'pp_system_default' ||
    payment.amount !== order.total ||
    order.summary?.pending_difference !== 0
  )
    return <Text>Checkout not verified. Check the original order before taking payment.</Text>;
  const scope: CaptureIdentity = {
    sale: order.id,
    clerk: user.id,
    location: site.id,
    customer: order.customer.id,
    pickup,
    collection: collection.id,
    payment: payment.id,
    amount: Number(payment.amount) * 100,
    lines: (order.items ?? []).map((x) => ({ id: x.id, quantity: x.quantity })),
  };
  const identity = JSON.stringify(scope);
  return (
    <Review
      key={JSON.stringify([medusaUrl, identity, order.status])}
      identity={identity}
      completed={order.status === 'completed'}
      site={site.name}
    >
      {children}
    </Review>
  );
}

function Review({
  identity,
  completed,
  site,
  children,
}: {
  identity: string;
  completed: boolean;
  site: string;
  children: React.ReactNode;
}) {
  const scope: CaptureIdentity = React.useMemo(() => JSON.parse(identity), [identity]);
  const client = useQueryClient();
  const sdk = useMedusaSdk();
  const { medusaUrl, apiKey } = useAuthenticated();
  const [proof, setProof] = React.useState<CaptureProof>();
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [blocked, setBlocked] = React.useState(false);
  const approved = React.useRef<CaptureProof | null>(null);
  const version = React.useRef(0);
  const working = React.useRef(false);
  const check = React.useCallback(
    async (intent?: CaptureProof) => {
      if (working.current || (intent && approved.current !== intent)) return;
      approved.current = null;
      const epoch = ++version.current;
      const marker = orderCompletionStorage(scope.sale);
      const current = async () => {
        const [auth, settings] = await Promise.all([authStorage.load(), settingsStorage.load()]);
        return (
          epoch === version.current &&
          auth.medusaUrl === medusaUrl &&
          auth.apiKey === apiKey &&
          settings.stock_location_id === scope.location
        );
      };
      const request = async (body?: object) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          return await sdk.client.fetch(capturePath(scope.sale), {
            ...(body ? { method: 'POST', body } : { method: 'GET', cache: 'no-store' as const }),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      };
      working.current = true;
      setProof(undefined);
      setConfirm(false);
      setFailed(false);
      setBusy(true);
      setBlocked(false);
      try {
        const found = await checkCapture(scope, { current, read: () => request(), write: request }, intent);
        if (epoch !== version.current) return;
        if (found.state === 'completed') {
          try {
            const local = await marker.read();
            if (local) {
              const review = demoReview(kv, {
                origin: medusaUrl,
                draft: scope.sale,
                clerk: scope.clerk,
                location: scope.location,
              });
              if (!(await current()) || local.orderId !== scope.sale) throw Error('Local identity changed');
              const ticket = await review.matchedTicket(found.parts, async (path, headers) => {
                const abort = new AbortController();
                const timer = setTimeout(() => abort.abort(), 12000);
                try {
                  return await sdk.client.fetch(path, {
                    method: 'GET',
                    headers,
                    cache: 'no-store',
                    signal: abort.signal,
                  });
                } finally {
                  clearTimeout(timer);
                }
              });
              const same = async () =>
                local.orderId === scope.sale &&
                JSON.stringify(await marker.read()) === JSON.stringify(local) &&
                (await ticket.same()) &&
                (await current());
              if (!(await same())) throw Error('Another checkout is active');
              await cardJournal.releaseDemoParts(scope.sale, found.parts, same);
              if (!(await same())) throw Error('Checkout changed');
              await draftOrderStorage.clearIfCurrent(scope.sale);
              if (!(await same())) throw Error('Checkout changed');
              await ticket.clear();
              if (
                JSON.stringify(await marker.read()) !== JSON.stringify(local) ||
                !(await current()) ||
                (await review.blocked())
              )
                throw Error('Checkout changed');
              await marker.clear();
              void client.invalidateQueries({ queryKey: ['draft-order'] });
              void client.invalidateQueries({ queryKey: ['pos-order-completion', scope.sale] });
            }
          } catch {
            if (epoch === version.current) setBlocked(true);
          }
          if (!completed) void client.invalidateQueries({ queryKey: ['orders'] });
        }
        if (epoch === version.current) setProof(found);
      } catch {
        if (epoch === version.current) setFailed(true);
      } finally {
        if (epoch === version.current) {
          working.current = false;
          setBusy(false);
        }
      }
    },
    [apiKey, scope, client, sdk, medusaUrl, completed],
  );
  useFocusEffect(
    React.useCallback(() => {
      void check();
      return () => {
        version.current++;
        approved.current = null;
        working.current = false;
        setProof(undefined);
        setConfirm(false);
      };
    }, [check]),
  );
  if (completed && !busy && !failed && !blocked && proof?.state === 'completed') return <>{children}</>;
  const match = proof?.state === 'captured';
  return (
    <View className="my-4 gap-2">
      <Text className="text-lg font-semibold">Demo payment review</Text>
      <Text>Do not charge again. No card or cash action is available here.</Text>
      {busy && <Text>Checking the original payment…</Text>}
      {failed && <Text accessibilityLiveRegion="polite">Payment evidence unavailable. Refresh before continuing.</Text>}
      {blocked && <Text>Order completed. Local payment journal still requires review.</Text>}
      {proof && (
        <>
          <Text>
            {site} · {proof.lines.reduce((a, x) => a + x.quantity, 0)} unit(s) · {ils(proof.amount)}
          </Text>
          <Text>{proof.parts.map((x) => x.method + ' ' + ils(x.amount)).join(' · ')}</Text>
          <Text selectable>Capture {proof.capture}</Text>
          {proof.state === 'closing' && <Text>Completion unconfirmed. Do not repeat.</Text>}
          {proof.state === 'completed' && <Text>Order completion verified</Text>}
          {(match || proof.state === 'posted') && (
            <>
              <Text>
                {match
                  ? 'Medusa recorded the payment. The register record is missing.'
                  : 'Payment matched. The original order still needs completion.'}
              </Text>
              {confirm ? (
                <>
                  <Text>
                    {match
                      ? 'Record this existing payment and one demo document?'
                      : 'Complete the original paid order for pickup?'}
                  </Text>
                  <Button onPress={() => void check(proof)}>
                    {match ? 'Confirm payment match' : 'Confirm order completion'}
                  </Button>
                  <Button
                    variant="outline"
                    onPress={() => {
                      approved.current = null;
                      setConfirm(false);
                    }}
                  >
                    Back
                  </Button>
                </>
              ) : (
                <Button
                  onPress={() => {
                    approved.current = proof;
                    setConfirm(true);
                  }}
                >
                  {match ? 'Review captured payment' : 'Review paid order'}
                </Button>
              )}
            </>
          )}
        </>
      )}
      {!busy && !confirm && (
        <Button variant="outline" onPress={() => void check()}>
          Refresh payment evidence
        </Button>
      )}
    </View>
  );
}

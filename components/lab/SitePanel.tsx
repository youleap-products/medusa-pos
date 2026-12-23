import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoShifts, ils } from '@/utils/shifts/demo-shift';
import { authStorage, draftOrderStorage, settingsStorage } from '@/utils/storage';
import { useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import React from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { z } from 'zod/v4';

const channels = ['B2C', 'B2B'] as const;
type Channel = (typeof channels)[number];
type Scope = { clerk: string; location: string; salesChannel: string; region: string };
const shape = z.strictObject({
  channel: z.enum(channels),
  clerk: z.string().min(1),
  location: z.string().min(1),
  salesChannel: z.string().min(1),
  region: z.string().min(1),
  company: z.literal('synthetic-company').nullable(),
  shopper: z.string().min(1),
  customer: z.string().min(1),
  qty: z.union([z.literal(1), z.literal(2)]),
  cart: z
    .string()
    .regex(/^cart_[a-zA-Z0-9]+$/)
    .nullable(),
  draft: z
    .string()
    .regex(/^order_[a-zA-Z0-9]+$/)
    .nullable(),
  status: z.enum(['empty', 'saved', 'draft', 'review', 'paid']),
  unit: z.literal(100000),
  currency: z.literal('ils'),
});
type Proof = z.infer<typeof shape>;
function proof(data: unknown, c: Scope, channel: Channel): Proof {
  const p = shape.parse(data);
  if (
    p.channel !== channel ||
    p.clerk !== c.clerk ||
    p.location !== c.location ||
    p.salesChannel !== c.salesChannel ||
    p.region !== c.region ||
    (channel === 'B2B'
      ? !p.company || p.qty !== 2 || p.shopper !== p.customer
      : p.company !== null || p.qty !== 1 || p.shopper === p.customer) ||
    (p.status === 'empty' && (p.cart || p.draft)) ||
    (p.status === 'saved' && (!p.cart || p.draft)) ||
    (['paid', 'draft'].includes(p.status) && (!p.cart || !p.draft))
  )
    throw Error('Invalid site proof.');
  return p;
}

export default function SitePanel() {
  const { medusaUrl, user } = useAuthenticated();
  const { data } = useSettings();
  const location = data?.stock_location?.id;
  const salesChannel = data?.sales_channel?.id;
  const region = data?.region?.id;
  if (
    !location ||
    !salesChannel ||
    !region ||
    process.env.EXPO_PUBLIC_POS_SITE_LAB !== '1' ||
    !allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    )
  )
    return null;
  const scope = { clerk: user.id, location, salesChannel, region };
  return <Panel scope={scope} key={JSON.stringify([medusaUrl, scope])} />;
}

function Panel({ scope }: { scope: Scope }) {
  const sdk = useMedusaSdk();
  const client = useQueryClient();
  const { medusaUrl, apiKey } = useAuthenticated();
  const [visible, setVisible] = React.useState(false);
  const [channel, setChannel] = React.useState<Channel>('B2C');
  const [result, setResult] = React.useState<Proof>();
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [pointer, setPointer] = React.useState<string | null>(null);
  const epoch = React.useRef(0);
  const lock = React.useRef(false);
  const close = React.useCallback(() => {
    ++epoch.current;
    lock.current = false;
    setBusy(false);
    setResult(undefined);
    setMessage('');
    setVisible(false);
  }, []);
  useFocusEffect(
    React.useCallback(
      () => () => {
        close();
      },
      [close],
    ),
  );
  async function run(mode: Channel, action: 'read' | 'save' | 'start' | 'attach' = 'read') {
    if (lock.current) return;
    lock.current = true;
    const token = ++epoch.current;
    setBusy(true);
    setResult(undefined);
    setChannel(mode);
    setMessage('');
    setVisible(true);
    const current = async () => {
      const [auth, settings] = await Promise.all([authStorage.load(), settingsStorage.load()]);
      if (
        token !== epoch.current ||
        auth.medusaUrl !== medusaUrl ||
        auth.apiKey !== apiKey ||
        settings.stock_location_id !== scope.location ||
        settings.region_id !== scope.region ||
        settings.sales_channel_id !== scope.salesChannel
      )
        throw Error('Site context changed.');
    };
    const request = async (op: 'read' | 'save' | 'start') => {
      await current();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const data = await sdk.client.fetch('/admin/pos-demo-site', {
          method: 'POST',
          signal: controller.signal,
          body: { action: op, ...scope, channel: mode, ...(op === 'start' ? { cart: result?.cart } : {}) },
        });
        return proof(data, scope, mode);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      const before = await draftOrderStorage.get();
      if (action === 'start' && (before !== null || result?.status !== 'saved' || result.channel !== mode))
        throw Error('Draft occupied.');
      if (
        action === 'attach' &&
        (result?.status !== 'draft' ||
          result.channel !== mode ||
          !result.draft ||
          (before !== null && before !== result.draft))
      )
        throw Error('Draft changed.');
      const reply = action === 'save' || action === 'start' ? await request(action) : null;
      const next = await request('read');
      if (reply && (reply.cart !== next.cart || reply.draft !== next.draft || reply.status !== next.status))
        throw Error('Recheck site.');
      if (action === 'start' && next.cart !== result?.cart) throw Error('Different buyer.');
      let local = await draftOrderStorage.get();
      await current();
      if (action === 'attach') {
        const id = next.draft;
        if (
          !id ||
          next.status !== 'draft' ||
          result?.draft !== id ||
          next.cart !== result.cart ||
          (local !== null && local !== id) ||
          client.isMutating({ mutationKey: ['draft-order'] }) > 0
        )
          throw Error('Draft changed.');
        await draftOrderStorage.setIfEmpty(id);
        await client.invalidateQueries({ queryKey: ['draft-order'] });
        local = await draftOrderStorage.get();
        await current();
        if (local !== id) throw Error('Draft changed.');
        close();
        router.push('/cart');
        return;
      }
      if (token === epoch.current) {
        setResult(next);
        setPointer(local);
      }
    } catch {
      if (token === epoch.current) setMessage('Could not verify this site. Check the shift and cart, then refresh.');
    } finally {
      if (token === epoch.current) {
        setBusy(false);
        lock.current = false;
      }
    }
  }
  const occupied = pointer !== null && pointer !== result?.draft;
  return (
    <>
      <Button variant="outline" onPress={() => void run('B2C')}>
        Site checkout
      </Button>
      <Modal animationType="none" transparent visible={visible} onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: 'rgba(12,31,41,0.54)', justifyContent: 'center', padding: 14 }}>
          <ScrollView
            style={{
              backgroundColor: 'white',
              borderRadius: 18,
              width: '100%',
              maxWidth: 500,
              maxHeight: '95%',
              alignSelf: 'center',
              flexGrow: 0,
            }}
            contentContainerStyle={{ padding: 20, gap: 12 }}
          >
            <Text className="text-xl font-bold">Storefront · demo</Text>
            <Text>Buyer carts stay in Medusa. The cashier uses a separate draft for Demo Client.</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {channels.map((x) => (
                <Button
                  key={x}
                  className="flex-1"
                  variant={channel === x ? 'solid' : 'outline'}
                  disabled={busy}
                  onPress={() => void run(x)}
                >
                  {x}
                </Button>
              ))}
            </View>
            <Text className="font-bold">
              {channel === 'B2B' ? 'Company · synthetic-company' : 'Consumer · alternate buyer'}
            </Text>
            {busy ? <Text>Checking server records…</Text> : null}
            {message ? (
              <Text accessibilityLiveRegion="polite" className="text-red-700">
                {message}
              </Text>
            ) : null}
            {result && (
              <>
                {result.cart ? (
                  <Text>
                    Buyer cart · {result.qty} × {ils(result.unit)} · saved
                  </Text>
                ) : null}
                {result.status === 'empty' && (
                  <Button onPress={() => void run(channel, 'save')}>Save buyer cart</Button>
                )}
                {result.status === 'saved' && <Text>Register · 1 × {ils(result.unit)} · open shift required</Text>}
                {result.status === 'saved' && (
                  <Button disabled={occupied} onPress={() => void run(channel, 'start')}>
                    Start staff sale
                  </Button>
                )}
                {result.status === 'draft' && (
                  <Button disabled={occupied} onPress={() => void run(channel, 'attach')}>
                    View register cart
                  </Button>
                )}
                {occupied && <Text className="text-amber-800">Existing register cart preserved.</Text>}
                {result.status === 'review' && (
                  <Text className="text-amber-800">Review required. No payment confirmation.</Text>
                )}
                {result.status === 'paid' && <Text className="font-bold text-green-800">Paid · server verified</Text>}
              </>
            )}
            <Button disabled={busy} variant="outline" onPress={() => void run(channel)}>
              Refresh site status
            </Button>
            <Button variant="outline" onPress={close}>
              Close site checkout
            </Button>
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

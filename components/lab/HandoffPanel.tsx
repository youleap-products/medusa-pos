import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoShifts } from '@/utils/shifts/demo-shift';
import { authStorage, draftOrderStorage, settingsStorage } from '@/utils/storage';
import { kv } from '@/utils/storage/kv';
import { useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo-modules-core';
import { router } from 'expo-router';
import React from 'react';
import { Modal, ScrollView, TextInput, View } from 'react-native';

type Lane = 'self' | 'kiosk' | 'seller';
type Action = 'share' | 'status' | 'verify' | 'accept' | 'import' | 'exitStatus' | 'deliver';
type Proof = {
  ticket: string;
  lane: Lane;
  amount: number;
  quantity: number;
  barcode: string;
  location: string;
  clerk: string;
  state: 'ready' | 'seller' | 'buyer' | 'checking' | 'imported' | 'unpaid' | 'prepare' | 'exit' | 'delivered';
  draft?: string;
  number?: number;
  fulfillment?: string;
};
const choices: Record<Lane, string> = { kiosk: 'Kiosk transfer', self: 'Self-scan', seller: 'Seller basket' };
const token = /^(kiosk|self|seller):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const invalid = (): never => {
  throw Error('Unverified handoff');
};
const path = '/admin/pos-demo-lanes';

export default function HandoffPanel() {
  const { medusaUrl, user } = useAuthenticated();
  const site = useSettings().data?.stock_location?.id;
  if (
    process.env.EXPO_PUBLIC_POS_LANES_LAB !== '1' ||
    !site ||
    !allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    )
  )
    return null;
  return <Session key={[medusaUrl, user.id, site].join('/')} site={site} />;
}

function Session({ site }: { site: string }) {
  const sdk = useMedusaSdk();
  const { user, medusaUrl, apiKey } = useAuthenticated();
  const cache = useQueryClient();
  const [opened, open] = React.useState(false);
  const [busy, wait] = React.useState(false);
  const [failed, fail] = React.useState(false);
  const [mode, select] = React.useState<Lane>();
  const [item, setItem] = React.useState(false);
  const [code, setCode] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [proof, show] = React.useState<Proof>();
  const active = React.useRef(false);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const prefix = 'pos.lane.' + [medusaUrl, user.id, site].join('.').replace(/[^a-zA-Z0-9._-]/g, '_');
  function reset() {
    show(undefined);
    select(undefined);
    setItem(false);
    setCode('');
    fail(false);
  }
  async function check(action: Action, input = code) {
    if (active.current) return;
    active.current = true;
    wait(true);
    fail(false);
    const current = async () => {
      const [auth, settings] = await Promise.all([authStorage.load(), settingsStorage.load()]);
      if (
        !mounted.current ||
        auth.medusaUrl !== medusaUrl ||
        auth.apiKey !== apiKey ||
        settings.stock_location_id !== site
      )
        invalid();
    };
    const post = async <T,>(endpoint: string, body: object) => {
      await current();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 18000);
      try {
        const response = await sdk.client.fetch<T>(endpoint, {
          method: 'POST',
          body,
          signal: controller.signal,
          cache: 'no-store',
        });
        await current();
        return response;
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      await current();
      let station = await kv.get(prefix + '.station');
      if (!station) {
        station = uuid.v4();
        await kv.set(prefix + '.station', station);
      }
      if ((await kv.get(prefix + '.station')) !== station) invalid();
      const context = { location: site, station };
      const read = async (body: object) => {
        const r = await post<Proof>(path, { ...context, ...body });
        if (
          !r ||
          r.location !== site ||
          r.clerk !== user.id ||
          r.amount !== 100000 ||
          r.barcode !== '00123456' ||
          r.quantity !== 1 ||
          !token.test(r.lane + ':' + r.ticket)
        )
          invalid();
        return r;
      };
      if (action === 'exitStatus' || action === 'deliver') {
        if (!/^[1-9][0-9]{0,8}$/.test(number)) invalid();
        const lookup = async () => {
          const r = await read({ action: 'exitStatus', number: Number(number) });
          if (
            r.lane !== 'self' ||
            r.number !== Number(number) ||
            !r.draft ||
            !/^order_[a-zA-Z0-9]+$/.test(r.draft) ||
            !['unpaid', 'prepare', 'exit', 'delivered'].includes(r.state)
          )
            invalid();
          return r;
        };
        let found = await lookup();
        if (action === 'deliver' && found.state !== 'delivered') {
          if (
            !proof ||
            proof.state !== 'exit' ||
            found.state !== 'exit' ||
            found.ticket !== proof.ticket ||
            found.draft !== proof.draft ||
            !found.fulfillment ||
            found.fulfillment !== proof.fulfillment
          )
            invalid();
          const { draft, fulfillment, ticket } = found;
          // One explicit handover through the existing fenced pickup workflow. On a dropped reply, read only.
          try {
            await post('/admin/orders/' + draft + '/pos-demo-pickup', {
              location_id: site,
              fulfillment_id: fulfillment,
              confirm: true,
            });
          } catch {
            /* No automatic second write. */
          }
          found = await lookup();
          if (found.state !== 'delivered' || found.ticket !== ticket || found.draft !== draft) invalid();
        }
        show(found);
        return;
      }
      if (action === 'share') {
        if (!mode || !item) invalid();
        input = mode + ':' + uuid.v4();
        setCode(input);
      }
      if (action === 'status' && !input) input = (await kv.get(prefix + '.ticket')) || '';
      const parsed = token.exec(input) || invalid();
      const base = { lane: parsed[1], ticket: parsed[2], amount: 100000, quantity: 1, barcode: '00123456' };
      const match = async (v: object) => {
        const r = await read({ ...base, ...v });
        if (
          r.ticket !== base.ticket ||
          r.lane !== base.lane ||
          !['ready', 'seller', 'buyer', 'checking', 'imported'].includes(r.state)
        )
          invalid();
        return r;
      };
      if (action === 'import' && (await draftOrderStorage.get())) invalid();
      if (action === 'share' || action === 'import') await kv.set(prefix + '.ticket', input);
      const r = await match({ action, ...(action === 'share' || action === 'status' ? {} : { confirm: true }) });
      await kv.set(prefix + '.ticket', input);
      setCode(input);
      select(undefined);
      setItem(false);
      if (action === 'import') {
        const id = r.draft;
        if (r.state !== 'imported' || !id || !/^order_[a-zA-Z0-9]+$/.test(id ?? '')) return invalid();
        const { draft_order: order } = await sdk.admin.draftOrder.retrieve(id, {
          fields: 'id,currency_code,*items,*customer',
        });
        if (
          order.id !== id ||
          order.currency_code !== 'ils' ||
          order.items?.length !== 1 ||
          Number(order.items[0].quantity) !== 1 ||
          Number(order.items[0].unit_price) !== 1000
        )
          invalid();
        await current();
        if ((await kv.get(prefix + '.station')) !== station) invalid();
        await draftOrderStorage.setIfEmpty(id);
        if ((await draftOrderStorage.get()) !== id) invalid();
        await cache.invalidateQueries({ queryKey: ['draft-order'] });
        await current();
        if ((await draftOrderStorage.get()) !== id) invalid();
        setNumber(String(r.number));
        reset();
        open(false);
        router.push('/cart');
        return;
      }
      show(r);
    } catch {
      show(undefined);
      fail(true);
    } finally {
      active.current = false;
      if (mounted.current) wait(false);
    }
  }
  const button = (label: string, onPress: () => void, plain = false) => (
    <Button disabled={busy} onPress={onPress} variant={plain ? 'outline' : 'solid'}>
      {label}
    </Button>
  );
  return (
    <>
      {button(
        'Handoff lab',
        () => {
          reset();
          open(true);
        },
        true,
      )}
      <Modal
        visible={opened}
        transparent
        animationType="none"
        onRequestClose={() => {
          if (!active.current) open(false);
        }}
      >
        <View className="flex-1 justify-center bg-black/40 p-4">
          <View className="w-full max-w-xl self-center rounded-2xl bg-white p-5" style={{ maxHeight: '95%' }}>
            <ScrollView contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
              <Text className="text-2xl font-bold">Transfer a demo basket</Text>
              <Text>One synthetic unit · Demo Client · no live payments. Open a demo shift first.</Text>
              {!mode && !proof && (
                <>
                  <View className="flex-row flex-wrap gap-2">
                    {(Object.keys(choices) as Lane[]).map((l) => (
                      <Button
                        variant="outline"
                        key={l}
                        disabled={busy}
                        onPress={() => {
                          reset();
                          select(l);
                        }}
                      >
                        {choices[l]}
                      </Button>
                    ))}
                  </View>
                  <TextInput
                    editable={!busy}
                    placeholder="Shared basket code"
                    autoCapitalize="none"
                    value={code}
                    onChangeText={setCode}
                    className="rounded-lg border border-gray-300 p-3"
                  />
                  {button(code ? 'Read shared basket' : 'Resume last handoff', () => check('status'), true)}
                  <TextInput
                    editable={!busy}
                    placeholder="Self-scan order number"
                    value={number}
                    keyboardType="number-pad"
                    onChangeText={setNumber}
                    className="rounded-lg border border-gray-300 p-3"
                  />
                  {button('Check exit', () => check('exitStatus'), true)}
                </>
              )}
              {mode && !proof && (
                <>
                  <Text>{choices[mode]}</Text>
                  {mode === 'self' && <Text>Demo stock · manual branch selection</Text>}
                  {item ? (
                    <>
                      <Text>POS synthetic unit × 1 · ₪1,000.00</Text>
                      {button('Share basket', () => check('share'))}
                    </>
                  ) : (
                    button('Add 00123456', () => setItem(true))
                  )}
                </>
              )}
              {proof && (
                <>
                  <Text className="font-bold">{choices[proof.lane]} · 00123456 × 1 · ₪1,000.00</Text>
                  {['seller', 'buyer', 'ready', 'imported', 'checking'].includes(proof.state) && (
                    <>
                      <Text selectable>{proof.lane + ':' + proof.ticket}</Text>
                      {proof.lane === 'kiosk' && <Text>Kiosk reset · no guest details displayed</Text>}
                    </>
                  )}
                  {proof.state === 'seller' && button('Verify seller quote', () => check('verify'))}
                  {proof.state === 'buyer' && (
                    <>
                      <Text>Buyer simulation · final total requires explicit approval.</Text>
                      {button('Confirm buyer ₪1,000.00', () => check('accept'))}
                    </>
                  )}
                  {['ready', 'checking', 'imported'].includes(proof.state) &&
                    button('Open in Cart', () => check('import'))}
                  {proof.state === 'unpaid' && <Text>Payment pending · exit blocked</Text>}
                  {proof.state === 'prepare' && <Text>Paid · prepare pickup in Orders first</Text>}
                  {proof.state === 'exit' && button('Confirm single exit', () => check('deliver'))}
                  {proof.state === 'delivered' && <Text>Exit verified · delivered once</Text>}
                </>
              )}
              {failed && (
                <Text>Handoff unavailable. Check the current cart, shift and original ticket before continuing.</Text>
              )}
              {(mode || proof || failed) && button('Back to handoffs', reset, true)}
              {button('Close handoffs', () => open(false), true)}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

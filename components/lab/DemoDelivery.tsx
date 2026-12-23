import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { allowDemoDelivery, confirmedDelivery } from '@/utils/fulfillment/demo-delivery';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { settingsStorage } from '@/utils/storage';
import type { AdminOrder } from '@medusajs/types';
import { useQueryClient } from '@tanstack/react-query';
import React from 'react';
import { View } from 'react-native';

export function DemoDelivery({ order }: { order: AdminOrder }) {
  const { medusaUrl } = useAuthenticated();
  const sdk = useMedusaSdk();
  const client = useQueryClient();
  const location = useSettings().data?.stock_location;
  const [state, setState] = React.useState<'ready' | 'sending' | 'review' | 'done'>('ready');
  const sent = React.useRef(false);
  if (!allowDemoDelivery(simulatedTerminal, process.env.EXPO_PUBLIC_POS_PICKUP_LAB, medusaUrl)) return null;
  const item = order.fulfillments?.[0];
  if (
    !location ||
    !item?.id ||
    order.fulfillments?.length !== 1 ||
    item.location_id !== location.id ||
    item.canceled_at ||
    item.delivered_at ||
    order.status !== 'completed' ||
    order.payment_status !== 'captured' ||
    order.fulfillment_status !== 'fulfilled' ||
    order.currency_code !== 'ils' ||
    !item.shipping_option_id ||
    order.metadata?.pos_shipping_option_id !== item.shipping_option_id
  )
    return null;

  async function handOver() {
    if (sent.current || !location || !item) return;
    sent.current = true;
    setState('sending');
    try {
      if ((await settingsStorage.load()).stock_location_id !== location.id) throw new Error('Location changed');
      const result = await sdk.client.fetch('/admin/orders/' + order.id + '/pos-demo-pickup', {
        method: 'POST',
        body: { fulfillment_id: item.id, location_id: location.id, confirm: true },
      });
      if (!confirmedDelivery(result, order.id, item.id)) throw new Error('Unconfirmed delivery');
      setState('done');
      await client.invalidateQueries({ queryKey: ['orders'] });
    } catch {
      setState('review');
    }
  }

  return (
    <View className="mt-4 gap-2">
      <Text>Local simulation · {location.name}</Text>
      {state === 'review' ? (
        <>
          <Text>Check the pickup record before continuing.</Text>
          <Button variant="outline" onPress={() => void client.invalidateQueries({ queryKey: ['orders'] })}>
            Read pickup status
          </Button>
        </>
      ) : state === 'done' ? (
        <Text>Demo handover confirmed</Text>
      ) : (
        <Button disabled={state !== 'ready'} isPending={state === 'sending'} onPress={handOver}>
          Confirm demo handover
        </Button>
      )}
    </View>
  );
}

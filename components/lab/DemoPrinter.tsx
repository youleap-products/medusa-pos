import React from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useMedusaSdk } from '@/contexts/auth';
import { type Copy, type CopySource, receiptCopy } from '@/utils/hardware/receipt-copy';

export function DemoPrinter({ source }: { source: CopySource }) {
  const sdk = useMedusaSdk();
  const [status, setStatus] = React.useState<'offline' | 'checking' | 'failed' | 'sent'>('offline');
  const [paper, setPaper] = React.useState<Copy>();
  const { sale, amount, customer, clerk, location } = source;
  const run = React.useMemo(
    () =>
      receiptCopy(
        { sale, amount, customer, clerk, location },
        () => sdk.client.fetch('/admin/orders/' + sale + '/pos-demo-copy', { method: 'GET', cache: 'no-store' }),
        {
          reconnect: async () => true,
          printCopy: async (copy) => {
            setPaper(copy);
          },
        },
      ),
    [sdk, sale, amount, customer, clerk, location],
  );
  return (
    <View className="mb-3 rounded-xl border border-gray-300 p-3">
      <Text className="font-bold">{paper ? 'Simulated printer · copy ready' : 'Simulated printer · offline'}</Text>
      {paper ? (
        <>
          <Text>
            {paper.label} · ₪{(paper.amount / 100).toFixed(2)} · {paper.quantity} item(s)
          </Text>
          <Text className="text-xs">{paper.sale}</Text>
        </>
      ) : (
        <>
          <Text>Sale confirmed. No further payment needed.</Text>
          {status === 'failed' ? <Text>Could not verify the original receipt.</Text> : null}
          <Button
            className="mt-2"
            variant="outline"
            disabled={status === 'checking'}
            onPress={async () => {
              setStatus('checking');
              const result = await run();
              setStatus(result ? 'sent' : 'failed');
            }}
          >
            Reconnect and print demo copy
          </Button>
        </>
      )}
    </View>
  );
}

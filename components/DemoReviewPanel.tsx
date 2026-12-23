import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { useMedusaSdk } from '@/contexts/auth';
import type { DemoReview, DemoStatus } from '@/utils/payment/demo-review';
import * as React from 'react';
import { View } from 'react-native';

export function DemoReviewPanel({ review }: { review: DemoReview }) {
  const sdk = useMedusaSdk();
  const [revision, refresh] = React.useReducer((i: number) => i + 1, 0);
  const [snapshot, setSnapshot] = React.useState<{ review: DemoReview; revision: number; status: DemoStatus | null }>();

  React.useEffect(() => {
    let active = true;
    void review
      .read((url, headers) => sdk.client.fetch(url, { method: 'GET', headers }))
      .then((status) => {
        if (active) setSnapshot({ review, revision, status });
      });
    return () => {
      active = false;
    };
  }, [review, revision, sdk]);

  const busy = snapshot?.review !== review || snapshot.revision !== revision;
  const status = busy ? undefined : snapshot.status;
  return (
    <View className="w-full max-w-lg items-center gap-2 rounded-xl border border-gray-200 p-3">
      <Text className="text-lg font-bold">Last simulated payment action</Text>
      {busy ? (
        <Text>Checking the saved attempt…</Text>
      ) : status ? (
        <>
          <Text>
            {status.action} · ₪{(status.amount / 100).toFixed(2)}
          </Text>
          <Text className="font-bold">{status.result}</Text>
          <Text>{status.posting}</Text>
          <Text>{status.order}</Text>
        </>
      ) : (
        <Text>Cannot verify this attempt. Do not repeat the payment.</Text>
      )}
      <Button variant="outline" disabled={busy} onPress={refresh}>
        Refresh attempt status
      </Button>
    </View>
  );
}

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Text } from '@/components/ui/Text';
import React from 'react';
import { ScrollView, TextInput } from 'react-native';
import { managerResolution, type ManagerContext, type ManagerSend } from './ManagerFlow';

export function ManagerRemoval({
  context,
  send,
  onClose,
  onApproved,
}: {
  context: ManagerContext;
  send: ManagerSend;
  onClose: () => void;
  onApproved: (id: string) => void;
}) {
  const [id, setId] = React.useState('');
  const [pin, setPin] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [working, setWorking] = React.useState(false);
  const busy = React.useRef(false);
  const active = React.useRef(true);
  React.useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function act(phase: 'request' | 'approve' | 'reject') {
    if (!active.current || busy.current || message) return;
    busy.current = true;
    setWorking(true);
    setPin('');
    const reply = await managerResolution(send, context, phase, id ? { id, pin } : undefined);
    if (!active.current) return;
    if (reply?.state === 'approved') {
      active.current = false;
      onApproved(reply.id);
      return;
    }
    if (reply?.state === 'pending') setId(reply.id);
    else
      setMessage(
        reply?.state === 'denied'
          ? 'Removal declined. Card payment kept.'
          : 'Approval not verified. Card payment kept.',
      );
    setWorking(false);
    busy.current = false;
  }
  const close = () => {
    active.current = false;
    setPin('');
    onClose();
  };
  return (
    <Dialog visible onClose={close} title="Manager approval · demo" containerClassName="max-w-md">
      <ScrollView contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
        <Text className="text-lg font-semibold">Remove card payment · ₪{(context.amount / 100).toFixed(2)}</Text>
        <Text>Reason · Change payment method</Text>
        <Text>Only this card payment can be removed. The cashier stays signed in.</Text>
        {message ? (
          <Text accessibilityLiveRegion="polite" className="font-semibold">
            {message}
          </Text>
        ) : id ? (
          <>
            <Text>Training supervisor · Demo PIN 823571</Text>
            <TextInput
              accessibilityLabel="Demo supervisor PIN"
              placeholder="Demo supervisor PIN"
              value={pin}
              onChangeText={setPin}
              maxLength={6}
              keyboardType="number-pad"
              autoComplete="off"
              editable={!working}
              secureTextEntry
              className="rounded-lg border border-gray-300 px-3 py-3"
            />
            <Button disabled={working || !/^\d{6}$/.test(pin)} onPress={() => act('approve')}>
              Approve removal
            </Button>
            <Button variant="outline" disabled={working || !/^\d{6}$/.test(pin)} onPress={() => act('reject')}>
              Reject removal
            </Button>
          </>
        ) : (
          <Button disabled={working} onPress={() => act('request')}>
            Request manager approval
          </Button>
        )}
        <Button variant="outline" onPress={close}>
          Keep card payment
        </Button>
      </ScrollView>
    </Dialog>
  );
}

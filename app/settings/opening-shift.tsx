import { Button } from '@/components/ui/Button';
import { LayoutWithScroll } from '@/components/ui/Layout';
import { Text } from '@/components/ui/Text';
import { useAuthCtx } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { formatOpeningBalance, getOpeningBalancePrecision, parseOpeningBalance } from '@/utils/shifts/opening-balance';
import { router } from 'expo-router';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

export default function OpeningShiftScreen() {
  const { state } = useAuthCtx();
  const { data: settings } = useSettings();

  const location = settings?.stock_location?.name;
  const channel = settings?.sales_channel?.name;
  const currency = settings?.region?.currency_code;

  if (state.status !== 'authenticated' || !location || !channel || !currency) {
    return (
      <LayoutWithScroll>
        <Text className="mb-4 text-xl font-bold">Opening shift</Text>
        <Text className="mb-4">Sign in and finish setting up this register before reviewing an opening balance.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </LayoutWithScroll>
    );
  }

  return (
    <OpeningBalanceForm
      key={JSON.stringify([
        state.medusaUrl,
        state.user.id,
        settings?.stock_location?.id,
        settings?.sales_channel?.id,
        currency,
      ])}
      cashier={state.user.name}
      location={location}
      channel={channel}
      currency={currency}
    />
  );
}

function OpeningBalanceForm({
  cashier,
  location,
  channel,
  currency,
}: {
  cashier: string;
  location: string;
  channel: string;
  currency: string;
}) {
  const [input, setInput] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const fractionDigits = getOpeningBalancePrecision(currency);
  const openingBalance = parseOpeningBalance(input, fractionDigits);

  return (
    <LayoutWithScroll keyboardShouldPersistTaps="handled">
      <Text className="mb-4 text-xl font-bold">Opening shift</Text>
      <Text className="mb-4">Development preview. A shift can open once the register service is connected.</Text>
      <View className="mb-4 gap-1">
        <Text>Cashier {cashier}</Text>
        <Text>Stock location {location}</Text>
        <Text>Sales channel {channel}</Text>
      </View>
      <Text className="mb-2 font-semibold">Opening cash in {currency.toUpperCase()}</Text>
      <TextInput
        accessibilityLabel="Opening cash"
        className="mb-3 rounded-xl border border-gray-300 p-3 text-black"
        keyboardType="decimal-pad"
        onChangeText={(value) => {
          setInput(value);
          setReviewed(false);
        }}
        onSubmitEditing={() => setReviewed(true)}
        value={input}
      />
      <Button onPress={() => setReviewed(true)}>Review opening balance</Button>
      {reviewed && (
        <Text accessibilityLiveRegion="polite" className="mt-3">
          {openingBalance === null
            ? 'Enter a valid non-negative amount in the configured currency.'
            : `Counted opening cash ${formatOpeningBalance(openingBalance, fractionDigits, currency)}`}
        </Text>
      )}
      <Button className="mt-4" variant="outline" onPress={() => router.back()}>
        Back
      </Button>
    </LayoutWithScroll>
  );
}

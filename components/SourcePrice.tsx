import { Text } from '@/components/ui/Text';
import { sourcePrice } from '@/utils/payment/source-price';
import type { AdminOrderLineItem } from '@medusajs/types';
import { View } from 'react-native';

type PriceProps = {
  currency?: string;
  updating: boolean;
};

const format = (amount: number, currency: string) =>
  amount.toLocaleString('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });

export function LinePrice({ item, currency, updating }: PriceProps & { item: AdminOrderLineItem }) {
  if (updating) return <Text className="ml-auto text-sm text-gray-400">Updating…</Text>;
  const price = sourcePrice(item);
  if (!price || !currency) return <Text className="ml-auto text-sm">Price unavailable</Text>;
  return (
    <View className="ml-auto max-w-[45%] items-end gap-1">
      <Text className="text-right font-medium">{format(price.beforeTax, currency)}</Text>
      <Text className="text-right text-xs text-gray-500">Line before tax</Text>
      {(item.quantity > 1 || price.savings !== null) && Number.isFinite(item.unit_price) && (
        <Text className="text-right text-xs text-gray-500">
          {format(item.unit_price, currency)} each{item.is_tax_inclusive ? ' incl. tax' : ''}
        </Text>
      )}
      {price.savings !== null && (
        <Text className="text-right text-xs text-success-500">Saved {format(price.savings, currency)}</Text>
      )}
    </View>
  );
}

export function PriceBreakdown({
  order,
  currency,
  updating,
}: PriceProps & { order: Parameters<typeof sourcePrice>[0] }) {
  if (updating) return <Text className="text-sm text-gray-400">Updating prices…</Text>;
  const price = sourcePrice(order);
  if (!price || !currency) return <Text className="text-sm">Price breakdown unavailable</Text>;

  return (
    <View className="gap-1">
      {price.savings !== null && (
        <View className="flex-row justify-between">
          <Text className="text-sm text-success-500">Savings included</Text>
          <Text className="text-sm text-success-500">{format(price.savings, currency)}</Text>
        </View>
      )}
      <View className="flex-row justify-between">
        <Text className="text-sm text-gray-500">Before tax</Text>
        <Text className="text-sm">{format(price.beforeTax, currency)}</Text>
      </View>
      <View className="flex-row justify-between">
        <Text className="text-sm text-gray-500">Tax</Text>
        <Text className="text-sm">{format(price.tax, currency)}</Text>
      </View>
    </View>
  );
}

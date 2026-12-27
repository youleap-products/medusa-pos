import { Text } from '@/components/ui/Text';
import { sourcePrice } from '@/utils/payment/source-price';
import type { AdminOrderLineItem } from '@medusajs/types';
import { View } from 'react-native';

type PriceProps = {
  currency?: string;
  updating: boolean;
  locale?: 'en' | 'he';
};

const format = (amount: number, currency: string, locale: 'en' | 'he') =>
  amount.toLocaleString(locale === 'he' ? 'he-IL' : 'en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });

export function LinePrice({ item, currency, updating, locale = 'en' }: PriceProps & { item: AdminOrderLineItem }) {
  if (updating) return <Text className="ml-auto text-sm text-gray-400">{locale === 'he' ? 'מעדכן…' : 'Updating…'}</Text>;
  const price = sourcePrice(item);
  if (!price || !currency) return <Text className="ml-auto text-sm">{locale === 'he' ? 'מחיר לא זמין' : 'Price unavailable'}</Text>;
  return (
    <View className="ml-auto max-w-[45%] items-end gap-1">
      <Text className="text-right font-medium">{format(price.beforeTax, currency, locale)}</Text>
      <Text className="text-right text-xs text-gray-500">{locale === 'he' ? 'לפני מס' : 'Line before tax'}</Text>
      {(item.quantity > 1 || price.savings !== null) && Number.isFinite(item.unit_price) && (
        <Text className="text-right text-xs text-gray-500">
          {format(item.unit_price, currency, locale)}{locale === 'he' ? ' ליחידה' : ' each'}{item.is_tax_inclusive ? (locale === 'he' ? ' כולל מס' : ' incl. tax') : ''}
        </Text>
      )}
      {price.savings !== null && (
        <Text className="text-right text-xs text-success-500">{locale === 'he' ? 'חיסכון' : 'Saved'} {format(price.savings, currency, locale)}</Text>
      )}
    </View>
  );
}

export function PriceBreakdown({
  order,
  currency,
  updating,
  locale = 'en',
}: PriceProps & { order: Parameters<typeof sourcePrice>[0] }) {
  if (updating) return <Text className="text-sm text-gray-400">{locale === 'he' ? 'מעדכן מחירים…' : 'Updating prices…'}</Text>;
  const price = sourcePrice(order);
  if (!price || !currency) return <Text className="text-sm">{locale === 'he' ? 'פירוט המחיר לא זמין' : 'Price breakdown unavailable'}</Text>;

  return (
    <View className="gap-1">
      {price.savings !== null && (
        <View className="flex-row justify-between">
          <Text className="text-sm text-success-500">{locale === 'he' ? 'חיסכון כלול' : 'Savings included'}</Text>
          <Text className="text-sm text-success-500">{format(price.savings, currency, locale)}</Text>
        </View>
      )}
      <View className="flex-row justify-between">
        <Text className="text-sm text-gray-500">{locale === 'he' ? 'לפני מס' : 'Before tax'}</Text>
        <Text className="text-sm">{format(price.beforeTax, currency, locale)}</Text>
      </View>
      <View className="flex-row justify-between">
        <Text className="text-sm text-gray-500">{locale === 'he' ? 'מס' : 'Tax'}</Text>
        <Text className="text-sm">{format(price.tax, currency, locale)}</Text>
      </View>
    </View>
  );
}

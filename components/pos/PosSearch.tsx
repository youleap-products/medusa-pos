import { Search } from '@/components/icons/search';
import { TextInput, View } from 'react-native';

type PosSearchProps = {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
};

export function PosSearch({ value, onChangeText, placeholder }: PosSearchProps) {
  return (
    <View className="min-h-12 flex-1 flex-row items-center gap-3 rounded-xl border border-pos-border bg-white px-4">
      <Search size={20} color="#697586" />
      <TextInput
        accessibilityLabel={placeholder}
        className="min-h-12 flex-1 text-right text-base text-pos-ink"
        style={{ writingDirection: 'rtl' }}
        placeholder={placeholder}
        placeholderTextColor="#697586"
        value={value}
        onChangeText={onChangeText}
        inputMode="search"
      />
    </View>
  );
}

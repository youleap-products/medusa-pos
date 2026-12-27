import { posLayout } from '@/utils/catalog/pos-layout';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

export function usePosLayout() {
  const { width, height } = useSafeAreaFrame();
  return posLayout(width, height);
}

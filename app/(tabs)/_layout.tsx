import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCurrentDraftOrder } from '@/api/hooks/draft-orders';
import { HapticTab } from '@/components/HapticTab';
import { ClipboardList } from '@/components/icons/clipboard-list';
import { ScanBarcode } from '@/components/icons/scan-barcode';
import { Settings } from '@/components/icons/settings';
import { ShoppingCart } from '@/components/icons/shopping-cart';
import { Store } from '@/components/icons/store';
import { usePosLayout } from '@/hooks/usePosLayout';

export const unstable_settings = {
  initialRouteName: 'products',
  detachInactiveScreens: false,
};

export default function TabLayout() {
  const draftOrder = useCurrentDraftOrder();
  const layout = usePosLayout();
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      detachInactiveScreens={false}
      screenOptions={{
        tabBarPosition: layout.split ? 'right' : 'bottom',
        tabBarLabelPosition: 'below-icon',
        tabBarActiveTintColor: '#2663EB',
        tabBarInactiveTintColor: '#697586',
        tabBarActiveBackgroundColor: '#EDF3FF',
        tabBarInactiveBackgroundColor: '#FFFFFF',
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
        tabBarItemStyle: { minHeight: 48, borderRadius: 12, margin: 4 },
        tabBarStyle: layout.split
          ? { width: layout.railWidth, backgroundColor: '#FFFFFF', borderLeftColor: '#E6EBF1', paddingHorizontal: 4 }
          : { backgroundColor: '#FFFFFF', borderTopColor: '#E6EBF1', height: 68 + insets.bottom },
        headerShown: false,
        tabBarButton: HapticTab,
        animation: 'shift',
      }}
    >
      <Tabs.Screen
        name="products"
        options={{
          title: 'מכירה',
          tabBarIcon: ({ color }) => <Store size={20} color={color} />,
        }}
      />

      <Tabs.Screen
        name="orders"
        options={{
          title: 'הזמנות',
          tabBarIcon: ({ color }) => <ClipboardList size={20} color={color} />,
        }}
      />

      <Tabs.Screen
        name="scan"
        options={{
          title: 'סריקה',
          tabBarIcon: ({ color }) => <ScanBarcode size={20} color={color} />,
          tabBarStyle: { display: 'none' },
        }}
      />

      <Tabs.Screen
        name="cart"
        options={{
          title: 'סל',
          tabBarBadge:
            draftOrder.data && draftOrder.data.draft_order.items.length > 0
              ? draftOrder.data.draft_order.items.length
              : undefined,
          tabBarBadgeStyle: {
            maxWidth: 17.6,
            maxHeight: 17.6,
            fontSize: 9,
            aspectRatio: 1,
            backgroundColor: '#2663EB',
            fontWeight: '700',
          },
          tabBarIcon: ({ color }) => <ShoppingCart size={20} color={color} />,
        }}
      />

      <Tabs.Screen
        name="settings"
        options={{
          title: 'הגדרות',
          tabBarIcon: ({ color }) => <Settings size={20} color={color} />,
        }}
      />
    </Tabs>
  );
}

import { CartPanel } from '@/components/pos/CartPanel';
import { Layout } from '@/components/ui/Layout';
import { useNavigationState } from '@react-navigation/native';

export default function CartScreen() {
  // The tab is retained on wide displays for existing deep links; only the active
  // tab mounts the shared cart panel. Root-stack product/checkout modals do not
  // change the selected tab.
  const isCartTab = useNavigationState((state) => state.routes[state.index]?.name === 'cart');

  if (!isCartTab) return null;

  return (
    <Layout className="bg-pos-canvas pb-4">
      <CartPanel />
    </Layout>
  );
}

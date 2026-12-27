import { useAddToDraftOrder } from '@/api/hooks/draft-orders';
import { useVariantLookup } from '@/api/hooks/products';
import { X } from '@/components/icons/x';
import { Zap } from '@/components/icons/zap';
import { ZapOff } from '@/components/icons/zap-off';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { DemoHid } from '@/components/lab/DemoHid';
import { allowDemoDelivery } from '@/utils/fulfillment/demo-delivery';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { addVerifiedScan } from '@/utils/catalog/scan-cart';
import { getCameraControl, selectScanVariant, takeScanConfirmation } from '@/utils/catalog/scanner-control';
import {
  CatalogLookupError,
  getInitialScanSelection,
  getScanMatchLabel,
  VariantLookup,
  VariantMatch,
} from '@/utils/catalog/variant-lookup';
import { draftOrderStorage } from '@/utils/storage';
import { useIsFocused } from '@react-navigation/native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Keyboard, ScrollView, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { usePracticeCatalog, usePracticeAdd, scan, prepareScanned } from '@/components/lab/MigrationPractice';

type ScanResult = {
  migration: ReturnType<typeof usePracticeCatalog>;
  input: string;
  salesChannelId: string;
  matches: VariantMatch[];
  selectedId: string | null;
};

export default function ScanScreen() {
  const focused = useIsFocused();
  const migration = usePracticeCatalog();
  const practice = usePracticeAdd();
  const [permission, requestPermission] = useCameraPermissions();
  const { data: settings } = useSettings();
  const salesChannelId = settings?.sales_channel?.id;
  const sdk = useMedusaSdk();
  const { medusaUrl } = useAuthenticated();
  const showHid =
    __DEV__ &&
    process.env.EXPO_PUBLIC_POS_HID_LAB === '1' &&
    allowDemoDelivery(simulatedTerminal, process.env.EXPO_PUBLIC_POS_PICKUP_LAB, medusaUrl);
  const [checkingCart, setCheckingCart] = useState(false);
  const [inspectCart, setInspectCart] = useState(false);
  const lookup = useVariantLookup();
  const addToDraftOrder = useAddToDraftOrder({ retry: false });
  const [torch, setTorch] = useState(false);
  const [input, setInput] = useState('');
  const [cameraArmed, setCameraArmed] = useState(true);
  const [result, setDisplayedResult] = useState<ScanResult | null>(null);
  const selectedId = result?.selectedId;
  const [feedback, setFeedback] = useState<string | null>(null);
  const armedRef = useRef(true);
  const lookupInFlight = useRef(false);
  const addInFlight = useRef(false);
  const pendingResult = useRef<ScanResult | null>(null);

  function setResult(next: ScanResult | null) {
    pendingResult.current = next;
    setDisplayedResult(next);
  }

  function armCamera(armed: boolean) {
    armedRef.current = armed;
    setCameraArmed(armed);
  }

  async function findVariants(rawInput: string, source: VariantLookup['source']) {
    const term = rawInput.trim();
    if (inspectCart || !term || !focused || lookupInFlight.current || addInFlight.current) {
      return;
    }
    if (source === 'camera' && !armedRef.current) {
      return;
    }
    if (!salesChannelId) {
      setFeedback('Set up the register sales channel before searching.');
      return;
    }

    armCamera(false);
    Keyboard.dismiss();
    lookupInFlight.current = true;
    setResult(null);
    setFeedback(null);

    try {
      const matches = migration?.location
        ? await scan(migration, term)
        : await lookup.mutateAsync({ input: term, source, salesChannelId });
      setResult({ migration, input: term, matches, salesChannelId, selectedId: getInitialScanSelection(matches) });
    } catch (error) {
      setFeedback(error instanceof CatalogLookupError ? error.message : 'Catalog lookup failed. Try again.');
    } finally {
      lookupInFlight.current = false;
    }
  }

  async function addSelected() {
    if (!focused || !result || result !== pendingResult.current || addInFlight.current || lookupInFlight.current) {
      return;
    }
    if (salesChannelId !== result.salesChannelId || result.migration !== migration) {
      setResult(null);
      setFeedback('The register sales channel changed. Search again before adding an item.');
      return;
    }

    const match = result.matches.find(({ variant }) => variant.id === selectedId);
    if (!match || !takeScanConfirmation(pendingResult, result)) {
      return;
    }

    addInFlight.current = true;
    setCheckingCart(true);
    setFeedback(null);
    try {
      const variantId = migration?.location ? await prepareScanned(practice, migration, match) : match.variant.id;
      await addVerifiedScan(variantId, result.salesChannelId, {
        activeId: () => draftOrderStorage.get(),
        read: async (id) => {
          const { draft_order } = await sdk.admin.draftOrder.retrieve(id, {
            fields: '+sales_channel_id',
          });
          return draft_order;
        },
        add: async () => {
          const response = await addToDraftOrder.mutateAsync({ items: [{ quantity: 1, variant_id: variantId }] });
          return response.draft_order_preview?.id;
        },
      });
      setFeedback(`Added one ${match.product.title} to the cart.`);
    } catch {
      setInspectCart(true);
      setFeedback('Cart update unconfirmed. Check the cart before scanning again.');
    } finally {
      setResult(null);
      setCheckingCart(false);
      addInFlight.current = false;
    }
  }

  const busy = checkingCart || lookup.isPending || addToDraftOrder.isPending;
  const control = getCameraControl({
    granted: !!permission?.granted,
    focused,
    hasChannel: !!salesChannelId,
    busy: busy || inspectCart,
    armed: cameraArmed,
  });

  function toggleScanner() {
    // A frame or a second press can arrive before React renders the new state.
    if (!control || lookupInFlight.current || addInFlight.current || armedRef.current !== cameraArmed) {
      return;
    }
    if (control === 'pause') {
      armCamera(false);
      return;
    }
    Keyboard.dismiss();
    setFeedback(null);
    setResult(null);
    armCamera(true);
  }

  const labels = result?.matches.map(getScanMatchLabel) ?? [];
  const cameraEnabled = control === 'pause';

  return (
    <SafeAreaView className="flex-1 bg-black">
      <View className="flex-1 items-center justify-center">
        {permission?.granted && (
          <CameraView
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            facing="back"
            enableTorch={cameraEnabled && torch}
            onBarcodeScanned={cameraEnabled ? ({ data }) => void findVariants(data, 'camera') : undefined}
            barcodeScannerSettings={{
              barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code93', 'code39'],
            }}
            autofocus="on"
            active={cameraEnabled}
          />
        )}
        <View className="absolute left-0 right-0 top-0 z-10 flex-row justify-between px-6 py-3">
          <TouchableOpacity
            className="h-12 w-12 items-center justify-center"
            accessibilityLabel="Close scanner"
            onPress={() => router.back()}
          >
            <X size={32} color="white" />
          </TouchableOpacity>
          {cameraEnabled && (
            <TouchableOpacity
              className="h-12 w-12 items-center justify-center"
              accessibilityLabel="Toggle scanner light"
              onPress={() => setTorch((current) => !current)}
            >
              {torch ? <Zap size={26} color="white" /> : <ZapOff size={26} color="white" />}
            </TouchableOpacity>
          )}
        </View>
        {cameraEnabled && <View className="h-44 w-52 rounded-3xl border-2 border-white bg-white/20" />}
        {permission && !permission.granted && (
          <Button disabled={!permission.canAskAgain} onPress={() => void requestPermission()}>
            Enable camera
          </Button>
        )}
      </View>

      <View className="max-h-[70%] gap-3 rounded-t-3xl bg-white p-4">
        <View className="flex-row items-center gap-2">
          <TextInput
            className="flex-1 rounded-xl border border-gray-200 px-3 py-3 text-black"
            placeholder="Product name, SKU or barcode"
            accessibilityLabel="Product name, SKU or barcode"
            value={input}
            editable={!busy && !inspectCart}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onFocus={() => armCamera(false)}
            onChangeText={(value) => {
              setInput(value);
              setResult(null);
              setFeedback(null);
            }}
            onSubmitEditing={() => void findVariants(input, 'text')}
          />
          <Button
            isPending={lookup.isPending}
            disabled={!input.trim() || busy || inspectCart}
            onPress={() => void findVariants(input, 'text')}
          >
            Search
          </Button>
        </View>
        {showHid && focused && !inspectCart && !busy && (
          <DemoHid
            disabled={!salesChannelId}
            onArm={() => {
              armCamera(false);
              setInput('');
              setResult(null);
              setFeedback(null);
            }}
            onLookup={(value) => {
              setInput(value);
              void findVariants(value, 'text');
            }}
          />
        )}
        {feedback && <Text accessibilityLiveRegion="polite">{feedback}</Text>}
        {inspectCart && (
          <Button
            onPress={() => {
              router.push('/cart');
              setInspectCart(false);
              setFeedback(null);
            }}
          >
            Check cart
          </Button>
        )}
        {result && (
          <View className="max-h-64 shrink gap-2">
            {result.matches.length === 0 ? (
              <Text accessibilityLiveRegion="polite">No variant matches {result.input}.</Text>
            ) : (
              <>
                <Text className="font-bold">
                  {result.matches.length === 1 ? 'Confirm the variant' : 'Choose a variant'}
                </Text>
                <ScrollView keyboardShouldPersistTaps="handled">
                  {result.matches.map(({ variant }, index) => {
                    const label = labels[index];
                    const ambiguous = labels.indexOf(label) !== labels.lastIndexOf(label);

                    return (
                      <TouchableOpacity
                        key={variant.id}
                        className={`rounded-lg border p-3 ${selectedId === variant.id ? 'border-black bg-gray-100' : 'border-gray-200'}`}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: selectedId === variant.id }}
                        disabled={busy || ambiguous}
                        onPress={() => {
                          const next = selectScanVariant(pendingResult.current, result, variant.id);
                          if (next) {
                            setResult(next);
                          }
                        }}
                      >
                        <Text>{label}</Text>
                        {ambiguous && <Text>Find the full SKU or barcode to identify this variant.</Text>}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
                <Button isPending={checkingCart} disabled={!selectedId || busy} onPress={() => void addSelected()}>
                  Add one to cart
                </Button>
              </>
            )}
          </View>
        )}
        {control && (
          <Button variant="outline" onPress={toggleScanner}>
            {cameraEnabled ? 'Scan ready · Pause' : result || feedback ? 'Scan another code' : 'Resume scanner'}
          </Button>
        )}
      </View>
    </SafeAreaView>
  );
}

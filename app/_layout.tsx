import { terminalSetupComplete } from '@/utils/payment/terminal-setup';
// import 'react-native-reanimated';
import { AppStatusBar } from '@/components/AppStatusBar';
import '../global.css';

import { SplashScreenController } from '@/components/SplashScreenController';
import { toastConfig } from '@/config/toast';
import { AuthProvider, useAuthCtx } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { useCaspitConfig } from '@/hooks/useCaspitConfig';
import { useColorScheme } from '@/hooks/useColorScheme';
import { shouldDehydrateCheckoutQuery } from '@/utils/payment/order-completion-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { Stack } from 'expo-router';
import * as React from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Toast from 'react-native-toast-message';

// Each of these screens owns a React Native Modal. An extra browser dialog
// makes its portal inert, so only the native stack needs transparentModal.
const overlayPresentation = Platform.OS === 'web' ? 'card' : 'transparentModal';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 1000 * 60 * 60 * 24, // 24 hours
    },
  },
});

const asyncStoragePersister = createAsyncStoragePersister({
  storage: AsyncStorage,
});

function App() {
  const auth = useAuthCtx();
  const settings = useSettings();
  const caspitConfig = useCaspitConfig();

  const isSetupComplete =
    settings.isSuccess &&
    !!settings.data &&
    !!settings.data.sales_channel &&
    !!settings.data.region &&
    !!settings.data.stock_location &&
    terminalSetupComplete(caspitConfig.data?.terminalId);

  return (
    <Stack>
      <Stack.Protected guard={auth.state.status === 'authenticated' && isSetupComplete}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />

        <Stack.Screen name="checkout/[draftOrderId]" options={{ title: 'Checkout', headerShown: false }} />

        <Stack.Screen
          name="product-details"
          options={{
            presentation: overlayPresentation,
            title: 'Product Details',
            headerShown: false,
            animation: 'none',
            animationDuration: 0,
            gestureEnabled: false,
            fullScreenGestureShadowEnabled: false,
          }}
        />
        <Stack.Screen
          name="orders/[orderId]"
          options={{
            presentation: overlayPresentation,
            title: 'Order Details',
            headerShown: false,
            animation: 'none',
            animationDuration: 0,
            gestureEnabled: false,
            fullScreenGestureShadowEnabled: false,
          }}
        />
        <Stack.Screen
          name="customer-lookup"
          options={{
            presentation: overlayPresentation,
            title: 'Customer Lookup',
            headerShown: false,
            animation: 'none',
          }}
        />

        <Stack.Screen name="settings/stock-location" options={{ headerShown: false }} />

        <Stack.Screen name="settings/create-stock-location" options={{ headerShown: false }} />

        <Stack.Screen name="settings/region" options={{ headerShown: false }} />

        <Stack.Screen name="settings/create-region" options={{ headerShown: false }} />

        <Stack.Screen name="settings/sales-channel" options={{ headerShown: false }} />

        <Stack.Screen name="settings/create-sales-channel" options={{ headerShown: false }} />

        <Stack.Screen name="settings/terminal" options={{ headerShown: false }} />

        <Stack.Protected guard={__DEV__}>
          <Stack.Screen name="settings/opening-shift" options={{ headerShown: false }} />
        </Stack.Protected>

        <Stack.Screen name="+not-found" options={{ headerShown: false }} />
      </Stack.Protected>

      <Stack.Protected guard={auth.state.status === 'authenticated' && settings.isSuccess && !isSetupComplete}>
        <Stack.Screen name="setup-wizard" options={{ headerShown: false }} />
      </Stack.Protected>

      <Stack.Protected guard={auth.state.status === 'unauthenticated'}>
        <Stack.Screen name="login" options={{ headerShown: false }} />
      </Stack.Protected>

      <Stack.Screen options={{ headerShown: false }} name="index" />
    </Stack>
  );
}

export default function RootLayout() {
  const colorScheme = useColorScheme();

  return (
    <SafeAreaProvider>
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister: asyncStoragePersister,
          dehydrateOptions: { shouldDehydrateQuery: shouldDehydrateCheckoutQuery },
        }}
      >
        <AuthProvider>
          <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
            <SplashScreenController />
            <AppStatusBar />
            <GestureHandlerRootView>
              <KeyboardProvider>
                <App />
              </KeyboardProvider>
            </GestureHandlerRootView>
            <Toast config={toastConfig} position="bottom" />
          </ThemeProvider>
        </AuthProvider>
      </PersistQueryClientProvider>
    </SafeAreaProvider>
  );
}

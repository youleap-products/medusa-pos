import { Button } from '@/components/ui/Button';
import { Form } from '@/components/form/Form';
import { FormButton } from '@/components/form/FormButton';
import { TextField } from '@/components/form/TextField';
import { InfoBanner } from '@/components/InfoBanner';
import { LayoutWithKeyboardAvoidingScroll } from '@/components/ui/Layout';
import { Text } from '@/components/ui/Text';
import { useAuthCtx } from '@/contexts/auth';
import React, { useState } from 'react';
import { Platform, View } from 'react-native';
import * as z from 'zod/v4';

const isDev = process.env.EXPO_PUBLIC_APP_ENV === 'development';
const protocol = isDev ? 'http' : 'https';
const healthPath = process.env.EXPO_PUBLIC_HEALTH_PATH ?? 'health';

const normalizeUrl = (url: string): string => {
  if (!url) return url;
  return url.replace(/^https?:\/\//, '');
};

const validateMedusaUrl = async (url: string): Promise<boolean> => {
  if (Platform.OS === 'web') return true;

  try {
    const normalizedUrl = normalizeUrl(url);
    if (!normalizedUrl) return false;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new DOMException('Timeout', 'AbortError')), 10000);

    const response = await fetch(`${protocol}://${normalizedUrl}/${healthPath}`, {
      method: 'GET',
      signal: controller.signal,
      credentials: 'omit',
    });

    clearTimeout(timeoutId);

    const text = await response.text();
    return response.ok && text.trim().toLowerCase() === 'ok';
  } catch {
    return false;
  }
};

const loginSchema = z.object({
  medusaUrl: z
    .string()
    .min(1, 'Shop URL is required')
    .transform(normalizeUrl)
    .refine(
      async (url) => {
        if (!url) return false;
        try {
          new URL(`${protocol}://${url}`);
        } catch {
          return false;
        }
        return await validateMedusaUrl(url);
      },
      {
        message: 'Please enter a valid Medusa shop URL',
      },
    ),
  email: z.email('Please enter a valid email address').min(3, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

type LoginFormData = z.infer<typeof loginSchema>;

const PilotRegister = __DEV__ && process.env.EXPO_PUBLIC_HYP_PILOT === 'true'
  ? React.lazy(async () => ({ default: (await import('@/components/pilot/PilotRegister')).PilotRegister }))
  : null;

export default function LoginScreen() {
  const [pilot, setPilot] = useState(false);
  if (PilotRegister && pilot) {
    return (
      <React.Suspense fallback={<Text>טוענים את קופת ההדמיה…</Text>}>
        <PilotRegister onExit={() => setPilot(false)} />
      </React.Suspense>
    );
  }
  return <LoginForm onPilot={PilotRegister ? () => setPilot(true) : undefined} />;
}

function LoginForm({ onPilot }: { onPilot?: () => void }) {
  const auth = useAuthCtx();

  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (data: LoginFormData) => {
    setError(null);
    const fullUrl = `${protocol}://${data.medusaUrl}`;
    try {
      await auth.login(fullUrl, data.email, data.password);
    } catch (err: any) {
      setError(err?.message || 'Login failed. Please try again.');
    }
  };

  const defaultValues: Partial<LoginFormData> = {
    medusaUrl: auth.state.status !== 'loading' ? (auth.state.medusaUrl ?? '') : '',
    email: '',
    password: '',
  };

  return (
    <LayoutWithKeyboardAvoidingScroll>
      <View className="items-center">
        <View className="w-full max-w-xl gap-6">
          <Text className="text-4xl">Login</Text>
          {onPilot && (
            <Button variant="outline" onPress={onPilot} testID="openHypPilot">
              פתיחת קופת HYP להדמיה בלבד
            </Button>
          )}
          {error && <InfoBanner colorScheme="error">{error}</InfoBanner>}
          <Form
            key={auth.state.status === 'loading' ? 'loading' : 'form'}
            schema={loginSchema}
            onSubmit={handleLogin}
            defaultValues={defaultValues}
            className="gap-6"
          >
            <TextField
              name="medusaUrl"
              floatingPlaceholder
              placeholder="Shop URL"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              readOnly={auth.state.status === 'loading'}
              textContentType="URL"
              autoComplete="url"
              testID="loginShopUrl"
            />

            <TextField
              name="email"
              floatingPlaceholder
              placeholder="Email Address"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              readOnly={auth.state.status === 'loading'}
              textContentType="emailAddress"
              autoComplete="email"
              testID="loginEmail"
            />

            <TextField
              name="password"
              floatingPlaceholder
              placeholder="Password"
              secureTextEntry
              autoCapitalize="none"
              readOnly={auth.state.status === 'loading'}
              textContentType="password"
              autoComplete="password"
              testID="loginPassword"
            />

            <FormButton isPending={auth.state.status === 'loading'}>Sign In</FormButton>
          </Form>
        </View>
      </View>
    </LayoutWithKeyboardAvoidingScroll>
  );
}

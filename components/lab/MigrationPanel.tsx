import React from 'react';
import { Modal, View, TextInput, Platform, ScrollView } from 'react-native';
import Medusa from '@medusajs/js-sdk';
import { Text } from '@/components/ui/Text';
import { Button } from '@/components/ui/Button';
import { useAuthenticated } from '@/contexts/auth';
import { findCatalogVariants, getScanMatchLabel } from '@/utils/catalog/variant-lookup';

// No POS auth hooks, shared query cache, local storage or write endpoints for this catalog.
export default function MigrationPanel() {
  const { medusaUrl } = useAuthenticated();
  const [open, setOpen] = React.useState(false);
  if (Platform.OS !== 'web' || medusaUrl !== 'http://127.0.0.1:19662' || window.location.origin !== medusaUrl)
    return null;
  return (
    <>
      <Button variant="outline" onPress={() => setOpen(true)}>
        Migrationtest
      </Button>
      {open && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(false)}>
          <Catalog close={() => setOpen(false)} />
        </Modal>
      )}
    </>
  );
}
const base = '/migrationtest';
function revoke(id: string) {
  if (id)
    void fetch(base + '/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + id },
      redirect: 'error',
      keepalive: true,
    }).catch(() => {});
}
function Catalog({ close }: { close: () => void }) {
  const [online, setOnline] = React.useState(false);
  const [fixture, setFixture] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [channels, setChannels] = React.useState<{ id: string; name: string }[]>([]);
  const [channel, setChannel] = React.useState('');
  const [lookup, setLookup] = React.useState('');
  const [hits, setHits] = React.useState<string[]>([]);
  const [message, setMessage] = React.useState('');
  const live = React.useRef(true),
    lock = React.useRef(false),
    handle = React.useRef('');
  const sdk = React.useMemo(
    () =>
      new Medusa({
        baseUrl: window.location.origin + base,
        debug: false,
        auth: {
          type: 'jwt',
          jwtTokenStorageMethod: 'custom',
          storage: { getItem: () => handle.current, setItem: () => {}, removeItem: () => {} },
        },
      }),
    [],
  );
  async function run(fn: () => Promise<void>, fallback: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    setHits([]);
    try {
      await fn();
    } catch (e) {
      if (!live.current) return;
      const expired = !!handle.current && [401, 403].includes((e as { status?: number })?.status ?? 0);
      if (expired || !channels.length) {
        revoke(handle.current);
        handle.current = '';
        setChannels([]);
        setChannel('');
      }
      setMessage(expired ? 'Session ended · Sign in again' : fallback);
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  const check = () =>
    run(async () => {
      const r = await fetch(base + '/health', { cache: 'no-store', redirect: 'error' });
      if (!r.ok) throw Error();
      const info = await r.json();
      if (info.online !== true) throw Error();
      if (live.current) {
        setOnline(true);
        setFixture(info.synthetic === true);
      }
    }, 'Server unavailable. The local register is unchanged.');
  const initialCheck = React.useRef(check);
  React.useEffect(() => {
    live.current = true;
    void initialCheck.current();
    const leave = () => {
      revoke(handle.current);
      handle.current = '';
    };
    window.addEventListener('pagehide', leave);
    return () => {
      live.current = false;
      leave();
      window.removeEventListener('pagehide', leave);
    };
  }, []);
  const login = () =>
    run(async () => {
      const body = JSON.stringify({ email: email.trim(), password });
      setPassword('');
      const res = await fetch(base + '/session', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        redirect: 'error',
      });
      if (!res.ok) throw Error();
      const { handle: id } = await res.json();
      if (!id || typeof id !== 'string') throw Error();
      if (!live.current) {
        revoke(id);
        return;
      }
      handle.current = id;
      const { sales_channels: list } = await sdk.admin.salesChannel.list({ limit: 100, fields: 'id,name,is_disabled' });
      const options = list.filter((c) => !c.is_disabled);
      if (!options.length) throw Error();
      if (live.current) {
        setChannels(options);
        if (options.length === 1) setChannel(options[0].id);
      }
    }, 'Sign-in or channel access failed. Check the test account.');
  const search = () =>
    run(async () => {
      if (!channel || !lookup.trim()) throw Error();
      const rows = await findCatalogVariants(
        { input: lookup.trim(), source: 'text', salesChannelId: channel },
        (q) => sdk.admin.product.list(q),
        (q) => sdk.admin.productVariant.list(q),
      );
      if (!live.current) return;
      setHits(rows.map(getScanMatchLabel));
      if (!rows.length) setMessage('No matching variants in this sales channel.');
    }, 'Catalog lookup failed. Check the connection and retry.');
  return (
    <View className="flex-1 items-center justify-center bg-black/50 p-4">
      <View className="max-h-[94%] w-full max-w-xl gap-4 rounded-2xl bg-white p-6">
        <Text className="text-xl font-bold">{fixture ? 'Local catalog test' : 'Migrationtest · Medusa'}</Text>
        <Text>
          {online
            ? fixture
              ? 'Synthetic data only'
              : 'Online · migrationtest-rms.youleap.com'
            : 'Checking connection'}
        </Text>
        <Text>Read-only catalog · This window cannot change your sale.</Text>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View className="gap-3">
            {!online ? (
              <Button disabled={busy} onPress={check}>
                Retry connection
              </Button>
            ) : !channels.length ? (
              <>
                <TextInput
                  className="rounded-lg border border-gray-300 p-3"
                  placeholder="Test account email"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  value={email}
                  onChangeText={setEmail}
                />
                <TextInput
                  className="rounded-lg border border-gray-300 p-3"
                  secureTextEntry
                  placeholder="Test account password"
                  autoCapitalize="none"
                  editable={!busy}
                  value={password}
                  onChangeText={setPassword}
                />
                <Button disabled={!email.trim() || !password || busy} onPress={login}>
                  Open catalog
                </Button>
              </>
            ) : (
              <>
                <Text className="font-bold">Sales channel</Text>
                {channels.map((c) => (
                  <Button
                    key={c.id}
                    variant={channel === c.id ? 'solid' : 'outline'}
                    disabled={busy}
                    onPress={() => {
                      setChannel(c.id);
                      setHits([]);
                      setMessage('');
                    }}
                  >
                    {c.name}
                  </Button>
                ))}
                <TextInput
                  className="rounded-lg border border-gray-300 p-3"
                  editable={!busy && !!channel}
                  placeholder="Test barcode, SKU or name"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={lookup}
                  onChangeText={(v) => {
                    setLookup(v);
                    setHits([]);
                    setMessage('');
                  }}
                  onSubmitEditing={search}
                />
                <Button disabled={!lookup.trim() || !channel || busy} onPress={search}>
                  Find in catalog
                </Button>
                {hits.map((s, i) => (
                  <Text key={i} className="rounded-xl bg-gray-100 p-3">
                    {s}
                  </Text>
                ))}
              </>
            )}
            {busy ? <Text>Connecting…</Text> : message ? <Text accessibilityRole="alert">{message}</Text> : null}
          </View>
        </ScrollView>
        <Button variant="outline" onPress={close}>
          Close catalog
        </Button>
      </View>
    </View>
  );
}

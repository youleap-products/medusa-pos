import { useMedusaSdk } from '@/contexts/auth';
import {
  historyStart,
  historyUrl,
  ils,
  parseHistory,
  type HistoryCursor,
  type HistoryRecord,
  type Snapshot,
} from '@/utils/shifts/demo-shift';
import React from 'react';
import { View } from 'react-native';
import { Button } from '../ui/Button';
import { Text } from '../ui/Text';

const rows: [keyof HistoryRecord['recomputed'], string][] = [
  ['sales', 'Sales'],
  ['cash', 'Cash'],
  ['card', 'Card'],
  ['cashRefund', 'Cash refunds'],
  ['cardRefund', 'Card refunds'],
  ['expected', 'Expected cash'],
  ['unresolved', 'Unresolved'],
];
function Breakdown({ record }: { record: HistoryRecord }) {
  const { shift: s, recomputed, matched } = record;
  const rowStyle = { flexDirection: 'row' as const, gap: 4 };
  return (
    <>
      <Text selectable>Report {s.report}</Text>
      <Text>Closed {new Date(s.closedAt!).toLocaleString()}</Text>
      <Text>
        Opening {ils(s.opening)} · Counted {ils(s.counted!)}
      </Text>
      <Text
        accessibilityLiveRegion="polite"
        className={matched ? 'font-semibold text-green-800' : 'font-bold text-red-700'}
      >
        {matched ? 'Verified against register records.' : 'Reconciliation required. Saved report unchanged.'}
      </Text>
      <View style={rowStyle}>
        <Text className="flex-1 font-bold">Item</Text>
        <Text className="flex-1 text-right font-bold">Saved</Text>
        <Text className="flex-1 text-right font-bold">Rechecked</Text>
      </View>
      {rows.map(([key, label]) => {
        const format = key === 'sales' || key === 'unresolved' ? String : ils;
        const changed = s.totals[key] !== recomputed[key];
        return (
          <View key={key} style={rowStyle}>
            <Text className="flex-1">{label}</Text>
            <Text className="flex-1 text-right">{format(s.totals[key])}</Text>
            <Text className={changed ? 'flex-1 text-right font-bold text-red-700' : 'flex-1 text-right'}>
              {changed ? '≠ ' : ''}
              {format(recomputed[key])}
            </Text>
          </View>
        );
      })}
    </>
  );
}

type Props = { anchor: Snapshot & { shift: NonNullable<Snapshot['shift']> }; onExit: () => void };
export function DemoHistory({ anchor, onExit }: Props) {
  const sdk = useMedusaSdk();
  const [query, setQuery] = React.useState<{ cursor: HistoryCursor; seen: string[] }>(() => ({
    cursor: historyStart(anchor.shift),
    seen: [],
  }));
  const [result, setResult] = React.useState<HistoryRecord | null | 'loading' | 'failed'>('loading');
  const read = (cursor: HistoryCursor, seen: string[]) => {
    setResult('loading');
    setQuery({ cursor, seen });
  };
  React.useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      live = false;
      controller.abort();
      setResult('failed');
    }, 12000);
    async function lookup() {
      try {
        const response = await sdk.client.fetch(historyUrl(query.cursor), {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (live) setResult(parseHistory(response, anchor, query.cursor, query.seen));
      } catch {
        if (live) setResult('failed');
      } finally {
        clearTimeout(timeout);
      }
    }
    void lookup();
    return () => {
      live = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [anchor, query, sdk]);
  return (
    <View
      className="mb-6 gap-2 rounded-2xl border border-gray-200 bg-white p-4"
      style={{ width: '100%', maxWidth: 600, alignSelf: 'center' }}
    >
      <Text className="text-lg font-bold">Closed reports · Read only</Text>
      {result === 'loading' ? (
        <Text>Checking report…</Text>
      ) : result === 'failed' ? (
        <Text accessibilityLiveRegion="polite">Report unavailable. Check the register and try again.</Text>
      ) : !result ? (
        <Text>No earlier closed report.</Text>
      ) : (
        <>
          <Breakdown record={result} />
          {result.previous ? (
            <Button
              onPress={() =>
                read({ kind: 'report', key: result.previous!, until: result.shift.openedAt }, [
                  ...query.seen,
                  result.shift.report!,
                ])
              }
            >
              Previous report
            </Button>
          ) : (
            <Text>First closed report</Text>
          )}
        </>
      )}
      {result !== 'loading' && (
        <Button variant="outline" onPress={() => read(query.cursor, query.seen)}>
          Recheck report
        </Button>
      )}
      {query.seen.length > 0 && (
        <Button variant="outline" onPress={() => read(historyStart(anchor.shift), [])}>
          Latest closed report
        </Button>
      )}
      <Button variant="outline" onPress={onExit}>
        Back to register
      </Button>
    </View>
  );
}

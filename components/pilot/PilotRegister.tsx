import React, { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PilotOperations } from '@/components/hyp/PilotOperations';
import { pilotCustomers, pilotProducts } from '@/utils/inventory/pilotCatalog';
import { createPilotBook } from '@/utils/inventory/pilotBook';
import { changeQuantity, lookup, quote, type Quantities } from './registerCart';
import { DemoDocuments } from './DemoDocuments';
import { RegisterShift } from './RegisterShift';
import { MedusaCheckout, medusaDemo } from './MedusaCheckout';

function searchCatalog(value: string) {
  const result = lookup(value);
  if (!medusaDemo) return result;
  const products = result.products.filter(product => /^item-[123]$/.test(product.id));
  return { products, exact: result.exact && products.length > 0 };
}

const money = (amount: number) => (amount / 100).toFixed(2) + ' ₪';
const guest = { id: 'guest', name: 'לקוח מזדמן', credit: false };
const pageSize = 6;

function Action({ title, onPress, disabled, label }: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.action, disabled && s.disabled, pressed && s.pressed]}
    >
      <Text style={s.actionText}>{title}</Text>
    </Pressable>
  );
}

// This screen is mounted from the dev-only login shortcut. It owns only disposable demo data.
export function PilotRegister({ onExit }: { onExit: () => void }) {
  const [book] = useState(() => createPilotBook(pilotProducts, pilotCustomers));
  const [, refreshStock] = useReducer((version: number) => version + 1, 0);
  const [locked, setLocked] = useState(medusaDemo);
  const [access, setAccess] = useState({pin:'', open:false});
  const onAccess = useCallback((pin: string, open: boolean) => {
    setAccess({pin, open});
    if (!open) setLocked(true);
  }, []);
  const [refunds, refreshReport] = useReducer((n: number) => n + 1, 0);
  const [canceled, setCanceled] = useState(false);
  const [sold, setSold] = useState(false);
  const [quantities, setQuantities] = useState<Quantities>({});
  const [customerId, setCustomerId] = useState('guest');
  const [selecting, setSelecting] = useState(false);
  const [customerFilter, setCustomerFilter] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [message, setMessage] = useState('');
  const search = useRef<TextInput>(null);
  const wide = useWindowDimensions().width >= 840;
  const customer = pilotCustomers.find(c => c.id === customerId) ?? guest;
  const cart = useMemo(() => quote(customer.id, quantities), [customer.id, quantities]);
  const { products, exact } = useMemo(() => searchCatalog(query), [query]);
  const filteredCustomers = pilotCustomers.filter(c =>
    [c.name, c.id].some(field => field.toLowerCase().includes(customerFilter.trim().toLowerCase())),
  );
  const reset = useCallback(() => {
    setLocked(false);
    setQuantities({});
    setCustomerId('guest');
    setSelecting(false);
    setCustomerFilter('');
    setQuery('');
    setPage(0);
    setMessage('סל חדש. יש לבחור לקוח לעסקה הבאה.');
  }, []);

  React.useEffect(() => {
    if (!locked || Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => back.remove();
  }, [locked]);

  function selectCustomer(id: string) {
    if (locked) return;
    setCustomerId(id);
    setSelecting(false);
    setCustomerFilter('');
    setMessage('');
  }

  function availableFor(id: string) {
    const quantity = book.available(id);
    return medusaDemo ? Math.min(quantity, 2) : quantity;
  }

  function change(product: (typeof pilotProducts)[number], delta: 1 | -1) {
    if (locked) return;
    const stock = availableFor(product.id);
    if (delta > 0 && (quantities[product.id] ?? 0) >= stock) {
      setMessage(medusaDemo ? 'בתרגול ניתן להוסיף עד שתי יחידות מכל דגם.' : 'אין עוד יחידות זמינות להוספה.');
      return;
    }
    setQuantities(current => changeQuantity(current, product, delta, stock));
    setMessage((delta > 0 ? 'נוסף לסל · ' : 'הוסרה יחידה · ') + product.name);
    if (delta > 0 && query) {
      setQuery('');
      setPage(0);
      search.current?.focus();
    }
  }

  function submit(value: string) {
    if (locked || !value.trim()) return;
    const result = searchCatalog(value);
    if (result.exact && result.products.length === 1) {
      change(result.products[0], 1);
      return;
    }
    setPage(0);
    setMessage(result.products.length ? 'בחרו פריט מהרשימה כדי להוסיף אותו.' : 'הקוד לא זוהה. הסל נשאר ללא שינוי.');
  }

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
        <View style={s.row}>
          <View style={s.flex}>
            <Text style={s.heading}>קופת HYP · הדמיה</Text>
            <Text style={s.sub}>{medusaDemo ? 'חנות דמו מקומית · העסקה נשמרת גם לאחר יציאה' : 'נתונים לדוגמה בלבד · יציאה מאפסת את ההדמיה'}</Text>
          </View>
          <Action title="יציאה" disabled={locked && !medusaDemo} onPress={onExit} />
        </View>
        <View style={[s.columns, wide && s.wide]}>
          <View style={[s.panel, wide && s.flex]}>
            <Text style={s.title}>קטלוג</Text>
            <TextInput
              ref={search}
              style={s.field}
              testID="pilotSearch"
              accessibilityLabel="חיפוש בקטלוג או סריקת ברקוד"
              placeholder="שם, קטגוריה, מק״ט או ברקוד"
              placeholderTextColor="#586976"
              editable={!locked}
              autoCorrect={false}
              autoCapitalize="none"
              value={query}
              onChangeText={value => { setQuery(value); setPage(0); setMessage(''); }}
              onSubmitEditing={event => submit(event.nativeEvent.text)}
              submitBehavior="submit"
              returnKeyType="search"
            />
            <Text style={s.sub}>קוד מלא ו־Enter להוספה · נסו 729000100001 או 729000100002</Text>
            {exact && products.length > 1 && <Text style={s.warning}>הקוד משותף לכמה דגמים. בחרו את הדגם המבוקש.</Text>}
            {!products.length && <Text style={s.sub}>לא נמצאו פריטים</Text>}
            {!!message && <Text accessibilityLiveRegion="polite" style={s.notice}>{message}</Text>}
            {products.slice(page * pageSize, (page + 1) * pageSize).map(product => {
              const available = availableFor(product.id);
              const remaining = available - (quantities[product.id] ?? 0);
              return (
                <View key={product.id} style={s.line}>
                  <View style={s.flex}>
                    <Text style={s.name}>{product.name}</Text>
                    <Text style={s.sub}>{product.sku} · {money(product.unitAgorot)} · {medusaDemo ? 'מגבלת תרגול' : 'במלאי'} {available}</Text>
                  </View>
                  <Action
                    title={available === 0 ? 'אזל' : remaining <= 0 ? 'בסל' : 'הוספה'}
                    label={'הוספה לסל ' + product.name + ' ' + product.sku}
                    disabled={locked || remaining <= 0}
                    onPress={() => change(product, 1)}
                  />
                </View>
              );
            })}
            {products.length > pageSize && (
              <View style={s.row}>
                <Action title="הקודם" disabled={!page} onPress={() => setPage(page - 1)} />
                <Text style={[s.sub, s.flex]}>עמוד {page + 1} מתוך {Math.ceil(products.length / pageSize)}</Text>
                <Action title="הבא" disabled={(page + 1) * pageSize >= products.length} onPress={() => setPage(page + 1)} />
              </View>
            )}
          </View>
          <View style={[s.columns, wide && s.flex]}>
            <View style={s.panel}>
              <View style={s.row}>
                <Text style={[s.title, s.flex]}>{medusaDemo && customer.id === 'guest' ? 'טרם נבחר לקוח' : customer.name}</Text>
                <Action title={selecting ? 'סגירה' : 'בחירת לקוח'} onPress={() => setSelecting(!selecting)} disabled={locked} />
                {customer.id !== 'guest' && <Action title="ניקוי" label="ניקוי הלקוח" onPress={() => selectCustomer('guest')} disabled={locked} />}
              </View>
              {selecting && !locked && (
                <>
                  <TextInput
                    style={s.field}
                    accessibilityLabel="חיפוש לקוח"
                    placeholder="שם לקוח או מזהה"
                    placeholderTextColor="#586976"
                    value={customerFilter}
                    onChangeText={setCustomerFilter}
                    autoCorrect={false}
                  />
                  {!filteredCustomers.length && <Text style={s.sub}>לא נמצא לקוח</Text>}
                  {filteredCustomers.slice(0, 5).map(c => (
                    <Action key={c.id} title={c.name + ' · ' + c.id} onPress={() => selectCustomer(c.id)} />
                  ))}
                  {filteredCustomers.length > 5 && <Text style={s.sub}>מוצגות חמש תוצאות ראשונות. הקלידו עוד תווים לצמצום.</Text>}
                </>
              )}
              <Text style={s.sub}>סל מכירה · {cart.units} יחידות</Text>
              {!cart.units && <Text style={s.sub}>{customer.id === 'guest' ? 'הסל ריק' : 'הסל ריק. הלקוח שנבחר נשמר.'}</Text>}
              {cart.products.map(item => (
                <View key={item.id} style={s.line}>
                  <View style={s.flex}>
                    <Text style={s.name}>{item.name}</Text>
                    <Text style={s.sub}>{money(item.unitAgorot * quantities[item.id])}</Text>
                  </View>
                  <Action title="−" label={'הפחתה ' + item.name} disabled={locked} onPress={() => change(item, -1)} />
                  <Text style={s.name}>{quantities[item.id]}</Text>
                  <Action title="+" label={'הוספה ' + item.name} disabled={locked || quantities[item.id] >= availableFor(item.id)} onPress={() => change(item, 1)} />
                </View>
              ))}
              <Text style={s.heading}>{canceled ? 'בוטל בדמו' : sold ? 'שולם בדמו' : 'לתשלום'} {money(cart.totalAgorot)}</Text>
              {locked && !sold && !canceled && <Text style={s.warning}>{medusaDemo && !access.open ? 'נדרשת משמרת פתוחה למכירה.' : 'הסל נעול עד לסיום הטיפול בתשלום.'}</Text>}
            </View>
            {medusaDemo ? <>
              <RegisterShift onAccess={onAccess} revision={refunds + (sold || canceled ? 1 : 0)} />
              {!!access.pin && <DemoDocuments cashierPin={access.pin}
                revision={(refunds + (sold || canceled ? 1 : 0)) * 2 + Number(access.open)} />}
              {!!access.pin && <MedusaCheckout
              key={access.open ? 'active' : 'readonly'}
              onRefund={refreshReport}
              cashierPin={access.pin}
              shiftOpen={access.open}
              cart={{customerId:customer.id,lines:cart.lines,totalAgorot:cart.totalAgorot}}
              onLockChange={setLocked}
              onRestore={saved => {
                setCustomerId(saved.customerId);
                setQuantities(Object.fromEntries(saved.lines.map(line => [line.id,line.quantity])));
                setMessage('');
                setSold(saved.state === 'sold');
                setCanceled(saved.state === 'canceled');
              }}
            />}
            </> : <PilotOperations
              book={book}
              lines={cart.lines}
              customerId={customer.id}
              customerName={customer.name}
              totalAgorot={cart.totalAgorot}
              cartKey={cart.cartKey}
              onLockChange={setLocked}
              onStockChange={refreshStock}
              onComplete={reset}
            />}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f1f5f7' },
  body: { padding: 16, gap: 16, alignSelf: 'center', width: '100%', maxWidth: 1320 },
  columns: { gap: 14 },
  wide: { flexDirection: 'row-reverse', alignItems: 'flex-start' },
  flex: { flex: 1, minWidth: 0 },
  panel: { backgroundColor: '#fff', padding: 14, borderRadius: 16, gap: 10 },
  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  line: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, borderTopWidth: 1, borderColor: '#dfe9ed', paddingTop: 10 },
  heading: { textAlign: 'right', color: '#102e40', fontSize: 23, fontWeight: '800' },
  title: { textAlign: 'right', color: '#102e40', fontSize: 18, fontWeight: '700' },
  name: { textAlign: 'right', color: '#173b4d', fontSize: 16, fontWeight: '600' },
  sub: { textAlign: 'right', color: '#506572', fontSize: 14, lineHeight: 21 },
  notice: { textAlign: 'right', color: '#046b59', fontWeight: '600' },
  warning: { textAlign: 'right', color: '#92400e', backgroundColor: '#fff4d7', padding: 10, borderRadius: 8 },
  field: { borderWidth: 1, borderColor: '#869da8', borderRadius: 10, color: '#102e40', padding: 12, fontSize: 16, textAlign: 'right' },
  action: { minWidth: 44, minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0e6659', borderRadius: 10 },
  actionText: { color: 'white', fontSize: 15, fontWeight: '700' },
  disabled: { backgroundColor: '#64748b', opacity: 0.7 },
  pressed: { backgroundColor: '#11473f' },
});

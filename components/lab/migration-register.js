'use strict';
// React UI embedded into the isolated Expo preview's Products and Scan routes.
function createMigrationRegister(React, { useAuthenticated, useMedusaSdk, useAddToDraftOrder, draftOrderStorage }) {
  const h = React.createElement;
  const empty = { handle: '', channel: '', location: '' };
  let state = empty;
  const subscribers = new Set();
  const subscribe = (callback) => {
    subscribers.add(callback);
    return () => subscribers.delete(callback);
  };
  const setState = (next) => {
    state = next;
    for (const notify of subscribers) notify();
  };
  const useMigration = () =>
    React.useSyncExternalStore(
      subscribe,
      () => state,
      () => empty,
    );
  const inputStyle = {
    padding: '8px 10px',
    border: '1px solid #8b9bab',
    borderRadius: 6,
    background: 'white',
    font: 'inherit',
    color: '#162d44',
  };
  const wrap = {
    padding: 14,
    background: '#ecf6f7',
    border: '1px solid #b9d8df',
    borderRadius: 9,
    color: '#162d44',
    flexShrink: 0,
  };
  const line = { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' };
  const amountText = (amount) =>
    new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS' }).format(amount / 100);
  const choice = (state, product, variant) => ({ channel: state.channel, location: state.location, product, variant });
  const button = (label, onClick, disabled = false) =>
    h('button', { type: 'button', style: inputStyle, onClick, disabled }, label);
  const options = (first, values) => [
    h('option', { value: '', key: '' }, first),
    ...values.map((row) => h('option', { value: row.id, key: row.id }, row.name)),
  ];
  const fail = (message) => {
    throw new Error(message);
  };
  async function request(path, { query, handle = state.handle, body, apiKey, signal } = {}) {
    const headers = {};
    if (handle) headers.Authorization = 'Bearer ' + handle;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (apiKey) headers['X-Pos-Practice-Auth'] = 'Bearer ' + apiKey;
    const response = await fetch('/migrationtest/' + path + (query ? '?' + new URLSearchParams(query) : ''), {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      redirect: 'error',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401 && handle && state.handle === handle) setState(empty);
      fail(result.message || 'הפעולה לא הושלמה');
    }
    return result;
  }
  function Controls() {
    const current = useMigration();
    const [visible, setVisible] = React.useState(true);
    const [channels, setChannels] = React.useState([]);
    const [locations, setLocations] = React.useState([]);
    const [status, statusText] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    React.useEffect(() => {
      if (!current.handle) return;
      const abort = new AbortController();
      request('channels', { handle: current.handle, signal: abort.signal })
        .then((r) => setChannels(r.channels))
        .catch((e) => {
          if (!abort.signal.aborted) statusText(e.message);
        });
      return () => abort.abort();
    }, [current.handle]);
    React.useEffect(() => {
      setLocations([]);
      if (!current.channel) return;
      const abort = new AbortController();
      request('locations', { handle: current.handle, query: { channel: current.channel }, signal: abort.signal })
        .then((r) => setLocations(r.locations))
        .catch((e) => {
          if (!abort.signal.aborted) statusText(e.message);
        });
      return () => abort.abort();
    }, [current.handle, current.channel]);
    const login = async (event) => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      const input = { email: String(data.get('email')), password: String(data.get('password')) };
      form.reset();
      setBusy(true);
      statusText('');
      try {
        const { handle } = await request('session', { body: input });
        setState({ ...empty, handle });
      } catch (e) {
        statusText(e.message);
      } finally {
        setBusy(false);
      }
    };
    const logout = () => {
      if (current.handle) void request('logout', { handle: current.handle, body: {} }).catch(() => {});
      setState(empty);
      setVisible(false);
      statusText('');
    };
    return h(
      'section',
      { dir: 'rtl', style: wrap, 'aria-label': 'מקור מוצרים' },
      h(
        'div',
        { style: line },
        h('strong', null, 'מקור מוצרים'),
        button(
          visible || current.handle ? 'קטלוג תרגול מקומי' : 'חיבור מוצרים מ־Migrationtest',
          visible || current.handle ? logout : () => setVisible(true),
        ),
      ),
      visible && !current.handle
        ? h(
            'form',
            { style: { ...line, marginTop: 8 }, onSubmit: login },
            h('input', {
              name: 'email',
              type: 'email',
              required: true,
              placeholder: 'אימייל חשבון בדיקה',
              'aria-label': 'אימייל חשבון בדיקה',
              autoComplete: 'username',
              style: inputStyle,
            }),
            h('input', {
              name: 'password',
              type: 'password',
              required: true,
              placeholder: 'סיסמת חשבון בדיקה',
              'aria-label': 'סיסמת חשבון בדיקה',
              autoComplete: 'current-password',
              style: inputStyle,
            }),
            h('button', { disabled: busy, style: inputStyle }, 'התחברות ל־Migrationtest'),
          )
        : null,
      current.handle
        ? h(
            'div',
            { style: { ...line, marginTop: 8 } },
            h(
              'label',
              null,
              'ערוץ מכירה ',
              h(
                'select',
                {
                  style: inputStyle,
                  value: current.channel,
                  onChange: (e) => {
                    statusText('');
                    setState({ ...current, channel: e.target.value, location: '' });
                  },
                },
                options('בחרו ערוץ', channels),
              ),
            ),
            h(
              'label',
              null,
              'מיקום מלאי ',
              h(
                'select',
                {
                  style: inputStyle,
                  value: current.location,
                  disabled: !current.channel,
                  onChange: (e) => {
                    statusText('');
                    setState({ ...current, location: e.target.value });
                  },
                },
                options('בחרו מיקום', locations),
              ),
            ),
            h('span', null, 'קטלוג לקריאה בלבד · העסקאות מדומות'),
          )
        : null,
      status ? h('div', { role: 'status' }, status) : null,
    );
  }

  function usePracticeAdd() {
    const auth = useAuthenticated();
    const sdk = useMedusaSdk();
    const add = useAddToDraftOrder({ retry: false });
    return {
      async prepare(selection, amount, current) {
        if (state !== current) fail('בחירת הערוץ או המיקום השתנתה. בחרו שוב את המוצר.');
        const { variantId } = await request('practice-item', {
          handle: current.handle,
          apiKey: auth.apiKey,
          body: { ...selection, expectedAmount: amount },
        });
        if (state !== current) fail('הקטלוג השתנה. בחרו שוב את המוצר.');
        const draft = await draftOrderStorage.get();
        if (draft) {
          const { draft_order } = await sdk.admin.draftOrder.retrieve(draft, { fields: '+items.variant_id' });
          if (draft_order.items?.some((item) => item.variant_id !== variantId))
            fail('יש מוצר אחר בסל. סיימו או נקו את הסל לפני הוספת מק״ט בדיקה אחר.');
        }
        return variantId;
      },
      async add(variantId) {
        return add.mutateAsync({ items: [{ quantity: 1, variant_id: variantId }] });
      },
    };
  }

  function ProductsGrid({ current }) {
    const practice = usePracticeAdd();
    const [input, setInput] = React.useState('');
    const [search, setSearch] = React.useState({ term: '', offset: 0 });
    const [results, setResults] = React.useState(null);
    const [item, setItem] = React.useState(null);
    const [details, setDetails] = React.useState(null);
    const [feedback, setFeedback] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const adding = React.useRef(false);
    React.useEffect(() => {
      const controller = new AbortController();
      setResults(null);
      setItem(null);
      setDetails(null);
      setFeedback('');
      request('items', {
        handle: current.handle,
        signal: controller.signal,
        query: { channel: current.channel, location: current.location, q: search.term, offset: search.offset },
      })
        .then(setResults)
        .catch((e) => {
          if (!controller.signal.aborted) setFeedback(e.message);
        });
      return () => controller.abort();
    }, [current, search]);
    React.useEffect(() => {
      if (!item) return;
      const controller = new AbortController();
      setDetails(null);
      setFeedback('');
      request('variant', { handle: current.handle, signal: controller.signal, query: item })
        .then(setDetails)
        .catch((e) => {
          if (!controller.signal.aborted) setFeedback(e.message);
        });
      return () => controller.abort();
    }, [current, item]);
    async function add() {
      if (adding.current || !details || !item) return;
      adding.current = true;
      setBusy(true);
      setFeedback('');
      try {
        const local = await practice.prepare(item, details.amount, current);
        await practice.add(local);
        setFeedback('המוצר נוסף לסל התרגול. עברו ל־Cart להמשך.');
      } catch (e) {
        setFeedback(e.message || 'ההוספה לא אומתה. בדקו את הסל לפני ניסיון חוזר.');
      } finally {
        adding.current = false;
        setBusy(false);
      }
    }
    return h(
      'main',
      {
        dir: 'rtl',
        'aria-label': 'מוצרי Migrationtest',
        style: { height: '100%', minHeight: 0, overflow: 'auto', padding: '4px 2px', color: '#162d44' },
      },
      h(
        'form',
        {
          style: line,
          onSubmit: (e) => {
            e.preventDefault();
            setSearch({ term: input.trim(), offset: 0 });
          },
        },
        h('input', {
          type: 'search',
          placeholder: 'חיפוש לפי שם, מק״ט או ברקוד',
          value: input,
          style: { ...inputStyle, minWidth: 250 },
          'aria-label': 'חיפוש מוצר או מק״ט',
          onChange: (e) => setInput(e.target.value),
        }),
        h('button', { type: 'submit', style: inputStyle }, 'חיפוש'),
      ),
      feedback ? h('p', { role: 'status' }, feedback) : null,
      details
        ? h(
            'section',
            { style: { ...wrap, marginTop: 8 }, 'aria-label': 'מוצר נבחר' },
            h('strong', null, details.title + ' · ' + details.variantTitle + ' · ' + amountText(details.amount)),
            h(
              'p',
              null,
              details.stock === null ? 'מלאי אינו מנוהל למוצר זה' : 'מלאי זמין במיקום שנבחר: ' + details.stock,
            ),
            button('הוספה לסל התרגול', add, busy || details.stock === 0),
          )
        : null,
      results
        ? h(
            'div',
            {
              style: {
                display: 'grid',
                gap: 10,
                gridTemplateColumns: 'repeat(auto-fit, minmax(225px, 1fr))',
                paddingTop: 10,
              },
            },
            ...results.products.map((p) =>
              h(
                'article',
                { key: p.id, style: wrap },
                h('strong', null, p.title),
                ...p.variants.map((v) =>
                  h(
                    'div',
                    { key: v.id, style: { marginTop: 8 } },
                    button(
                      [v.title, v.sku, v.amount === null ? '' : amountText(v.amount)].filter(Boolean).join(' · '),
                      () => setItem(choice(current, p.id, v.id)),
                      busy,
                    ),
                  ),
                ),
              ),
            ),
          )
        : !feedback
          ? h('p', { role: 'status' }, 'טוען מוצרים…')
          : null,
      results?.products.length === 0 ? h('p', null, 'לא נמצאו מוצרים בערוץ הזה') : null,
      results && (results.more || search.offset > 0)
        ? h(
            'div',
            { style: line },
            button(
              'עמוד קודם',
              () => setSearch({ ...search, offset: Math.max(0, search.offset - 24) }),
              search.offset === 0 || busy,
            ),
            button('עמוד הבא', () => setSearch({ ...search, offset: search.offset + 24 }), !results.more || busy),
          )
        : null,
    );
  }

  async function scan(current, term) {
    const { products } = await request('items', {
      handle: current.handle,
      query: { channel: current.channel, location: current.location, q: term, scan: '1' },
    });
    return products.flatMap((p) =>
      p.variants.map((variant) => ({
        product: { id: p.id, title: p.title },
        variant,
        exactCode: true,
      })),
    );
  }
  async function prepareScanned(practice, current, match) {
    const selection = choice(current, match.product.id, match.variant.id);
    const details = await request('variant', { handle: current.handle, query: selection });
    return practice.prepare(selection, details.amount, current);
  }
  return { Controls, ProductsGrid, useMigration, usePracticeAdd, scan, prepareScanned };
}
module.exports = { createMigrationRegister };

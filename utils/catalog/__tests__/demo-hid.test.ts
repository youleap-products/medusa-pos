import { advance, emptyRead, type Read, type Stroke } from '../demo-hid';
const decode = (events: Stroke[]) => events.reduce<Read>(advance, emptyRead);
const keys = (list: string[]) => list.map((code) => ({ code }));
const text = ['KeyP', 'KeyO', 'KeyS', 'Minus', 'KeyS', 'KeyY', 'KeyN', 'Minus', 'Digit0', 'Digit0', 'Digit1'];
const numeric = '00123456'.split('').map((n) => 'Digit' + n);
test.each(['Enter', 'NumpadEnter'])('a physical scan preserves the two leading zeroes with %s', (end) => {
  expect(decode(keys([...numeric, end]))).toEqual({ state: 'fixture', value: '00123456' });
});
test('letters use physical positions independent of keyboard layout or case', () => {
  const actual = keys([...text, 'Enter']).map((e, i) => ({ ...e, key: 'פםד-דטמ-001'[i] }));
  expect(decode(actual)).toEqual({ state: 'fixture', value: 'POS-SYN-001' });
  const caps = keys([...text, 'Enter']).flatMap((e) =>
    e.code.startsWith('Key') ? [{ code: 'ShiftLeft' }, { ...e, shiftKey: true }] : [e],
  );
  expect(decode(caps)).toEqual({ state: 'fixture', value: 'POS-SYN-001' });
});
test('diagnostic label cannot become a sale', () => {
  expect(decode(keys([...text.slice(0, -1), 'Digit2', 'Enter']))).toEqual({ state: 'control', value: 'POS-SYN-002' });
});
test('no lookup before a complete suffix', () => {
  expect(decode(keys(text)).state).toBe('reading');
});
test.each([
  ['Backslash', 'Minus', 'Minus', 'Digit0', 'Digit0', 'Digit1'],
  ['Minus', 'Minus', 'Digit0', 'Digit0', 'Digit1'],
  ['Tab'],
  ['Unidentified'],
  ['KeyP', ...text],
  numeric.slice(1),
  [...numeric, 'Digit0'],
  [...text, 'Tab'],
  [...text, 'Enter'],
  ['Backspace', ...numeric],
])('no guess or partial match %#', (...codes) => {
  expect(decode(keys([...codes, 'Enter']))).toEqual({ state: 'invalid', value: '' });
});
test.each(['isComposing', 'altKey', 'metaKey', 'ctrlKey', 'repeat', 'shiftKey'])(
  'rejects unsupported %s input',
  (key) => {
    const input = keys([...numeric, 'Enter']).map((item, i) => (i === 2 ? { ...item, [key]: true } : item));
    expect(decode(input).state).toBe('invalid');
  },
);

// Explicitly armed, single-label keyboard-wedge exercise. Use physical keys
// rather than translating Hebrew text. Never infer a missing key or submit a
// partial match. The production search field is deliberately left untouched.
export type Stroke = {
  code: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
};
export type Read = { state: 'reading' | 'invalid' | 'fixture' | 'control'; value: string };
export const emptyRead: Read = { state: 'reading', value: '' };
const invalid: Read = { state: 'invalid', value: '' };
export function advance(read: Read, event: Stroke): Read {
  if (read.state !== 'reading' || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing)
    return invalid;
  const { code } = event;
  if (code === 'ShiftLeft' || code === 'ShiftRight') return read;
  if (code === 'Enter' || code === 'NumpadEnter') {
    if (read.value === 'POS-SYN-002') return { state: 'control', value: read.value };
    if (read.value === '00123456' || read.value === 'POS-SYN-001') return { state: 'fixture', value: read.value };
    return invalid;
  }
  let piece = '';
  if (/^Key[A-Z]$/.test(code)) piece = code.slice(3);
  else if (!event.shiftKey && /^(Digit|Numpad)[0-9]$/.test(code)) piece = code.slice(-1);
  else if (!event.shiftKey && (code === 'Minus' || code === 'NumpadSubtract')) piece = '-';
  if (!piece || read.value.length >= 11) return invalid;
  return { state: 'reading', value: read.value + piece };
}

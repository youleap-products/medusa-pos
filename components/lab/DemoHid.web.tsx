import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { advance, emptyRead } from '@/utils/catalog/demo-hid';
import React from 'react';
import { View } from 'react-native';
import type { HidProps } from './DemoHid';

// Focus only on explicit activation. No global keyboard listener or persistence.
export function DemoHid({ onLookup, onArm, disabled }: HidProps) {
  const [armed, setArmed] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const read = React.useRef(emptyRead);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = React.useRef(false);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  function end(text: string) {
    active.current = false;
    clearTimeout(timer.current);
    read.current = emptyRead;
    setArmed(false);
    setMessage(text);
  }
  function start() {
    onArm();
    setMessage('');
    active.current = true;
    read.current = emptyRead;
    setArmed(true);
  }
  function key(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!active.current || disabled) return;
    if (e.key === 'Tab' || e.key === 'Escape') return end('Scanner paused.');
    if (!e.ctrlKey && !e.metaKey) e.preventDefault();
    e.stopPropagation();
    clearTimeout(timer.current);
    read.current = advance(read.current, {
      code: e.code,
      repeat: e.repeat,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      isComposing: e.nativeEvent.isComposing,
    });
    const { state, value } = read.current;
    if (state === 'fixture') {
      end('Keyboard scan · ' + value);
      onLookup(value);
    } else if (state === 'control') end('Control label read · 002 is not a product.');
    else if (e.code === 'Enter' || e.code === 'NumpadEnter') end('Incomplete or unknown label. No lookup sent.');
    else timer.current = setTimeout(() => end('No complete scan. Check the scanner Enter suffix.'), 1700);
  }
  return (
    <View className="gap-2">
      {armed ? (
        <input
          aria-label="Demo physical scanner"
          readOnly
          autoFocus
          disabled={disabled}
          value="Scan one test label here"
          style={{
            textAlign: 'center',
            color: '#064c47',
            background: '#e2fbf4',
            fontSize: 17,
            padding: 12,
            borderRadius: 8,
            border: '2px solid #117269',
          }}
          onKeyDown={key}
          onPaste={(e) => {
            e.preventDefault();
            end('Scan directly without pasting.');
          }}
          onBlur={() => {
            if (active.current) end('Scanner paused.');
          }}
        />
      ) : (
        <Button disabled={disabled} variant="outline" onPress={start}>
          Use USB or Bluetooth scanner · demo
        </Button>
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}

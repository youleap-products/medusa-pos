type CameraStatus = {
  granted: boolean;
  focused: boolean;
  hasChannel: boolean;
  busy: boolean;
  armed: boolean;
};

export function getCameraControl({ granted, focused, hasChannel, busy, armed }: CameraStatus) {
  if (!granted || !focused || !hasChannel || busy) {
    return null;
  }
  return armed ? 'pause' : 'resume';
}

// Bind confirmation to the displayed choice. Replacing the result invalidates
// queued Add presses for the previous size, even before the next render.
export function selectScanVariant<T extends { selectedId: string | null }>(
  pending: T | null,
  displayed: T,
  selectedId: string,
) {
  return pending === displayed ? { ...displayed, selectedId } : null;
}

// A queued press can outlive the cart request. Consume the actual lookup
// result before sending, even if the cart response later proves inconclusive.
export function takeScanConfirmation<T extends object>(pending: { current: T | null }, result: T): boolean {
  if (pending.current !== result) {
    return false;
  }
  pending.current = null;
  return true;
}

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

// A queued press can outlive the cart request. Consume the actual lookup
// result before sending, even if the cart response later proves inconclusive.
export function takeScanConfirmation<T extends object>(pending: { current: T | null }, result: T): boolean {
  if (pending.current !== result) {
    return false;
  }
  pending.current = null;
  return true;
}

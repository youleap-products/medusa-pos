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

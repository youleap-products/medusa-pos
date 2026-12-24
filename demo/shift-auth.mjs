// Local synthetic identities, valid only for this running north register.
// The server creates one instance at startup. No PIN is stored in the shift ledger.
import {randomInt, timingSafeEqual} from 'node:crypto';
import {performance} from 'node:perf_hooks';

const attempts = 5;
const cooldownMs = 30_000;

export function createShiftAuth({now = () => performance.now()} = {}) {
  const issued = new Set();
  function issue() {
    let pin;
    do { pin = String(randomInt(100_000_000)).padStart(8,'0'); } while (issued.has(pin));
    issued.add(pin);
    return pin;
  }
  // The south manager is a negative fixture and has no privileges in this branch.
  const pins = Object.freeze({cashier:issue(), manager:issue(), south:issue()});

  function verifier(id, pin) {
    const expected = Buffer.from(pin);
    let failures = 0;
    let blockedUntil = 0;
    return candidate => {
      const at = now();
      const valid = typeof candidate === 'string' && candidate.length === 8 && /^[0-9]{8}$/.test(candidate);
      const supplied = valid ? Buffer.from(candidate) : Buffer.alloc(8);
      const match = timingSafeEqual(expected, supplied);
      if (at < blockedUntil) throw Error('SHIFT_ACCESS_DENIED');
      if (!match || !valid) {
        if (++failures === attempts) {
          blockedUntil = at + cooldownMs;
          failures = 0;
        }
        throw Error('SHIFT_ACCESS_DENIED');
      }
      failures = 0;
      return id;
    };
  }

  const auth = {
    cashier:verifier('cashier-north', pins.cashier),
    manager:verifier('manager-north', pins.manager),
  };
  // Keep PIN handoff explicit. Serializing the auth object must not publish the PINs.
  return Object.freeze(Object.defineProperty(auth,'pins',{value:pins}));
}

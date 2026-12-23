import type { PaymentResult } from '../../types';

// Caspit SmartRetail 1.53 §19. Command 012 success means a matching record
// was found. The enclosed EMV_Output carries a separate transaction result.
export const validQueryReference = (id: string) =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,19}$/.test(id) && id.toUpperCase() !== 'LAST';

type Element = { name: string; children: Element[]; value: string };

// Only accept the device's bounded, plain element format. Avoid scanning
// receipt text for approval tags and never return raw terminal content.
function decode(input: string, rootName: string): Element {
  if (!input || input.length > 262144) throw Error();
  const xml = input.replace(/^\s*<\?xml [^<>?]*\?>/, '').trim();
  const root: Element = { name: '', children: [], value: '' };
  const stack = [root];
  const tokens = /<([A-Za-z_][\w.-]*)>|<\/([A-Za-z_][\w.-]*)>|([^<]+)/gy;
  let i = 0;
  while (i < xml.length) {
    const token = tokens.exec(xml);
    if (!token || stack.length > 24) throw Error();
    i = tokens.lastIndex;
    const parent = stack[stack.length - 1];
    if (token[1]) {
      const el: Element = { name: token[1], children: [], value: '' };
      parent.children.push(el);
      stack.push(el);
    } else if (token[2]) {
      if (token[2] !== parent.name || (parent.children.length && parent.value)) throw Error();
      stack.pop();
    } else parent.value += token[3].trim();
  }
  if (stack.length !== 1 || root.value || root.children.length !== 1) throw Error();
  return one(root, rootName);
}
function one(parent: Element, name: string): Element {
  const rows = parent.children.filter(el => el.name === name);
  if (rows.length !== 1) throw Error();
  return rows[0];
}
function value(parent: Element, name: string): string {
  const el = one(parent, name);
  if (!el.value || el.children.length) throw Error();
  return el.value;
}

export function readChargeObservation(request: string, response: string, expectedAgorot?: number): PaymentResult {
  const review = { success: false, errorCode: 'REVIEW' };
  try {
    if (!expectedAgorot || !Number.isSafeInteger(expectedAgorot) || expectedAgorot < 1) return review;
    const sent = decode(request, 'Request');
    const reply = decode(response, 'Response');
    if (value(sent, 'Command') !== '012' || !validQueryReference(value(sent, 'Xfield'))) return review;
    for (const key of ['Command', 'TerminalId', 'TermNo', 'RequestId', 'Xfield']) {
      if (value(sent, key) !== value(reply, key)) return review;
    }
    // 10049 can also mean the batch has already been transmitted to Shva.
    if (value(reply, 'ResultCode') !== '0') return review;
    const payment = one(reply, 'EMV_Output');
    if (!['1', '001'].includes(value(payment, 'Command'))) return review;
    for (const [key, expected] of Object.entries({
      ResultCode: '0', Status: '0', AshStatus: '0', Mti: '100', TranType: '1',
      Currency: '376', Amount: String(expectedAgorot),
    })) if (value(payment, key) !== expected) return review;
    for (const key of ['TerminalId', 'TermNo', 'Xfield']) {
      if (payment.children.some(el => el.name === key) && value(payment, key) !== value(sent, key)) return review;
    }
    const uid = value(payment, 'Uid');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(uid)) return review;
    // The attempt journal stores observedUid only and keeps the draft blocked.
    return { success: true, uid };
  } catch {
    return review;
  }
}

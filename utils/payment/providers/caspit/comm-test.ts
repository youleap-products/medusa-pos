import { SaxesParser } from 'saxes';
import type { VerifyResult } from '../../types';
import type { CaspitWireConfig } from './caspit-xml';

// Only a flat Response is defined for communication tests (SmartRetail §16.2).
// Reject malformed and ambiguous XML without echoing any response data to the UI.
function readFields(xml: string): Map<string, string> {
  const fields = new Map<string, string>();
  const parser = new SaxesParser();
  let depth = 0;
  let text = '';
  function invalid(): never {
    throw new Error('Invalid communication test response');
  }
  if (typeof xml !== 'string' || xml.length > 65536 || xml.includes('<!')) invalid();
  parser.on('processinginstruction', invalid);
  parser.on('opentag', tag => {
    depth++;
    if (depth > 2 || (depth === 1 && tag.name !== 'Response')) invalid();
    if (Object.keys(tag.attributes).length > 0 || fields.has(tag.name)) invalid();
    text = '';
  });
  parser.on('text', chunk => {
    if (depth === 2) text += chunk;
    else if (chunk.trim()) invalid();
  });
  parser.on('closetag', tag => {
    if (depth === 2) fields.set(tag.name, text.trim());
    depth--;
  });
  parser.write(xml).close();
  return fields;
}

export function parseCommTest(xml: string, config: CaspitWireConfig, requestId: string): VerifyResult {
  const invalid: VerifyResult = {
    ok: false, code: 'UNKNOWN', message: 'Could not confirm this terminal check. Verify the device and retry.',
  };
  let fields: Map<string, string>;
  try {
    fields = readFields(xml);
  } catch {
    return invalid;
  }
  const matches = [
    ['Command', '003'], ['TerminalId', config.terminalId], ['TermNo', config.termNo], ['RequestId', requestId],
  ];
  // A rejected terminal ID can be reported before all fields are echoed.
  if (matches.some(([key, expected]) => fields.has(key) && fields.get(key) !== expected)) return invalid;
  if (fields.get('ResultCode') === '10003') {
    return { ok: false, code: 'WRONG_TERMINAL_ID', message: 'Terminal rejected this ID.' };
  }
  if (fields.get('ResultCode') !== '0' || matches.some(([key]) => !fields.has(key))) return invalid;

  // §16.2 has a different name AND polarity from the old local CheckShvaResult summary.
  // An alternate field alone cannot establish a successful check.
  const status = fields.get('ShvaCommStatus');
  if (status === '0') {
    return { ok: false, code: 'SHVA_UNREACHABLE', message: 'Terminal reached. Shva connection failed.' };
  }
  if (status === '1' && !fields.has('CheckShvaResult')) return { ok: true };
  return { ok: false, code: 'SHVA_UNVERIFIED', message: 'Terminal reached. Shva connectivity has not been confirmed.' };
}

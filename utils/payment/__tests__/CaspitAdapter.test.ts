import { CaspitAdapter } from '../providers/caspit/CaspitAdapter';

// Mock react-native so tests run without a device
jest.mock('react-native', () => ({
  NativeModules: {
    IntentBridge: {
      sendIntent: jest.fn(),
    },
  },
  Platform: {
    OS: 'android',
  },
}));

// Mock storage so the adapter can resolve the terminal config in tests
jest.mock('@/utils/storage', () => ({
  caspitStorage: {
    loadConfig: jest.fn().mockResolvedValue({ terminalId: '0880381', verified: true }),
  },
}));

import { NativeModules, Platform } from 'react-native';
const mockSendIntent = NativeModules.IntentBridge.sendIntent as jest.Mock;

const APPROVED_XML = [
  '<Response>',
  '<ResultCode>0</ResultCode>',
  '<Status>0</Status>',
  '<AshStatus>0</AshStatus>',
  '<Uid>12345678901234567890123</Uid>',
  '<AuthManpikNo>654321</AuthManpikNo>',
  '<Pan>000400XXXXXX1234</Pan>',
  '<CardName>Visa Gold</CardName>',
  '</Response>',
].join('');

const DECLINED_XML = [
  '<Response>',
  '<ResultCode>0</ResultCode>',
  '<Status>0</Status>',
  '<AshStatus>4</AshStatus>',
  '</Response>',
].join('');

beforeEach(() => {
  jest.clearAllMocks();
  (Platform as any).OS = 'android';
});

describe('CaspitAdapter.charge', () => {
  it('calls sendIntent with charge XML and returns parsed result', async () => {
    mockSendIntent.mockResolvedValue(APPROVED_XML);
    const adapter = new CaspitAdapter();
    const result = await adapter.charge({ amount: 10000, orderId: 'order-001' });

    expect(mockSendIntent).toHaveBeenCalledTimes(1);
    const sentXml: string = mockSendIntent.mock.calls[0][0];
    expect(sentXml).toContain('<Command>001</Command>');
    expect(sentXml).toContain('<TranType>1</TranType>');
    expect(sentXml).toContain('<Amount>10000</Amount>');
    expect(sentXml).toContain('<Xfield>order-001</Xfield>');

    expect(result.success).toBe(true);
    expect(result.uid).toBe('12345678901234567890123');
    expect(result.authManpikNo).toBe('654321');
  });

  it('returns failure when terminal declines', async () => {
    mockSendIntent.mockResolvedValue(DECLINED_XML);
    const adapter = new CaspitAdapter();
    const result = await adapter.charge({ amount: 10000, orderId: 'order-001' });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('ASH_4');
  });

  it('returns CANCELLED when user presses Back (Kotlin rejects)', async () => {
    const cancelled = Object.assign(new Error('User cancelled'), { code: 'CANCELLED' });
    mockSendIntent.mockRejectedValue(cancelled);
    const adapter = new CaspitAdapter();
    const result = await adapter.charge({ amount: 10000, orderId: 'order-001' });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('CANCELLED');
  });

  it('returns TIMEOUT on JS-side timeout', async () => {
    jest.useFakeTimers();
    mockSendIntent.mockImplementation(() => new Promise(() => {})); // never resolves

    const adapter = new CaspitAdapter();
    const chargePromise = adapter.charge({ amount: 10000, orderId: 'order-001' });

    // Flush microtasks (getCaspitConfig) then advance clock past the 100 s timeout
    await jest.runAllTimersAsync();
    const result = await chargePromise;

    jest.useRealTimers();

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('TIMEOUT');
  });

  it('returns PLATFORM_UNSUPPORTED on non-Android', async () => {
    (Platform as any).OS = 'ios';
    const adapter = new CaspitAdapter();
    const result = await adapter.charge({ amount: 10000, orderId: 'order-001' });
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('PLATFORM_UNSUPPORTED');
  });

  it('returns INVALID_XFIELD when orderId > 19 chars', async () => {
    const adapter = new CaspitAdapter();
    const result = await adapter.charge({ amount: 10000, orderId: '01234567890123456789' }); // 20 chars
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('INVALID_XFIELD');
  });
});

describe('CaspitAdapter.refund', () => {
  it('sends refund XML with TranType 53', async () => {
    mockSendIntent.mockResolvedValue(APPROVED_XML);
    const adapter = new CaspitAdapter();
    await adapter.refund({ amount: 5000, xfield: 'refund-001' });

    const sentXml: string = mockSendIntent.mock.calls[0][0];
    expect(sentXml).toContain('<TranType>53</TranType>');
    expect(sentXml).toContain('<Xfield>refund-001</Xfield>');
  });
});

describe('CaspitAdapter.void', () => {
  it('sends void XML with Mti 400 and OriginalUid', async () => {
    mockSendIntent.mockResolvedValue(APPROVED_XML);
    const adapter = new CaspitAdapter();
    await adapter.void({
      originalUid: '12345678901234567890123',
      xfield: 'void-001',
      amount: 10000,
      creditTerms: '1',
      tranType: '1',
    });

    const sentXml: string = mockSendIntent.mock.calls[0][0];
    expect(sentXml).toContain('<Mti>400</Mti>');
    expect(sentXml).toContain('<OriginalUid>12345678901234567890123</OriginalUid>');
    expect(sentXml).toContain('<Xfield>void-001</Xfield>');
  });
});

describe('CaspitAdapter.getStatus', () => {
  it('sends query XML with Command 012 and the given Xfield', async () => {
    mockSendIntent.mockResolvedValue(APPROVED_XML);
    const adapter = new CaspitAdapter();
    await adapter.getStatus('order-001');

    const sentXml: string = mockSendIntent.mock.calls[0][0];
    expect(sentXml).toContain('<Command>012</Command>');
    expect(sentXml).toContain('<Xfield>order-001</Xfield>');
  });
});

describe('CaspitAdapter.verifyConfig (SmartRetail 1.53 §16)', () => {
  const candidate = { terminalId: '0000123' };
  const verify = () => new CaspitAdapter().verifyConfig(candidate);
  function reply(shva: string, change: (xml: string) => string = xml => xml) {
    mockSendIntent.mockImplementationOnce(async (request: string) => {
      const echo = request.match(/<RequestId>\d+<\/RequestId>/)?.[0];
      return change(
        '<Response><Command>003</Command><TerminalId>0000123</TerminalId><TermNo>001</TermNo>' +
        echo + '<ResultCode>0</ResultCode>' + shva + '</Response>'
      );
    });
  }
  const online = '<ShvaCommStatus>1</ShvaCommStatus>';

  it('probes the terminal and Shva once, without a financial command', async () => {
    reply(online);
    expect(await verify()).toEqual({ ok: true });
    expect(mockSendIntent).toHaveBeenCalledTimes(1);
    const request = mockSendIntent.mock.calls[0][0];
    expect(request).toContain('<Command>003</Command>');
    expect(request).toContain('<CheckShva>1</CheckShva>');
    expect(request).not.toMatch(/<(Amount|Mti|TranType|Xfield)>/i);
  });

  it.each([
    ['0', 'SHVA_UNREACHABLE'],
    ['9', 'SHVA_UNVERIFIED'],
    ['', 'SHVA_UNVERIFIED'],
    ['2', 'SHVA_UNVERIFIED'],
  ])('distinguishes Shva status "%s" from success', async (status, code) => {
    reply('<ShvaCommStatus>' + status + '</ShvaCommStatus>');
    expect(await verify()).toMatchObject({ ok: false, code });
  });

  it.each(['', '<CheckShvaResult>0</CheckShvaResult>', '<ShvaCommStatus/>'])(
    'keeps the terminal unverified without the vendor status (%#)', async fields => {
      reply(fields);
      expect(await verify()).toMatchObject({ ok: false, code: 'SHVA_UNVERIFIED' });
    }
  );

  it.each([
    ['<Command>003</Command>', '<Command>001</Command>'],
    ['<TermNo>001</TermNo>', '<TermNo>002</TermNo>'],
    ['<TerminalId>0000123</TerminalId>', '<TerminalId>0000124</TerminalId>'],
    ['<RequestId>', '<RequestId>999'],
    ['<ResultCode>0</ResultCode>', '<ResultCode>0</ResultCode><ResultCode>2</ResultCode>'],
    [online, online + '<ShvaCommStatus>0</ShvaCommStatus>'],
    [online, online + '<CheckShvaResult>1</CheckShvaResult>'],
    [online, '<Other>' + online + '</Other>'],
    [online, '<!--' + online + '-->'],
    ['</Response>', ''],
    ['<Response>', '<!DOCTYPE Response><Response>'],
  ])('does not accept a mismatched or ambiguous response (%#)', async (from, to) => {
    reply(online, xml => xml.replace(from, to));
    expect(await verify()).toMatchObject({ ok: false });
  });

  it('retains the wrong terminal ID explanation', async () => {
    mockSendIntent.mockResolvedValueOnce('<Response><ResultCode>10003</ResultCode></Response>');
    expect(await verify()).toMatchObject({ ok: false, code: 'WRONG_TERMINAL_ID' });
  });

  it('does not expose an unexpected reply in the user message', async () => {
    mockSendIntent.mockResolvedValueOnce('<Response><ResultCode>private-test-data</ResultCode></Response>');
    const result = await verify();
    expect(result).toMatchObject({ ok: false, code: 'UNKNOWN' });
    expect(JSON.stringify(result)).not.toContain('private-test-data');
  });

  it('does not send an invalid candidate to the Android app', async () => {
    const result = await new CaspitAdapter().verifyConfig({ terminalId: '12' });
    expect(result).toMatchObject({ ok: false, code: 'WRONG_TERMINAL_ID' });
    expect(mockSendIntent).not.toHaveBeenCalled();
  });

  it('distinguishes an unlinked native bridge from an absent payment app', async () => {
    const send = NativeModules.IntentBridge.sendIntent;
    try {
      NativeModules.IntentBridge.sendIntent = undefined;
      expect(await verify()).toMatchObject({ ok: false, code: 'BRIDGE_UNAVAILABLE' });
    } finally {
      NativeModules.IntentBridge.sendIntent = send;
    }
  });
});

it.each(['resolved', 'cancelled'])('releases the terminal timeout after a %s probe', async outcome => {
  jest.useFakeTimers();
  try {
    const baseline = jest.getTimerCount();
    if (outcome === 'resolved') mockSendIntent.mockResolvedValueOnce('<Response><ResultCode>10003</ResultCode></Response>');
    else mockSendIntent.mockRejectedValueOnce({ code: 'CANCELLED' });
    await new CaspitAdapter().verifyConfig({ terminalId: '0000123' });
    expect(jest.getTimerCount()).toBe(baseline);
  } finally {
    jest.useRealTimers();
  }
});

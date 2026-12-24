import { NativeModules, Platform } from 'react-native';
import type {
  PaymentProvider,
  ChargeParams,
  RefundParams,
  VoidParams,
  PaymentResult,
  ProviderConfigSchema,
  ConfigValues,
  VerifyResult,
} from '../../types';
import {
  buildChargeXml,
  buildRefundXml,
  buildVoidXml,
  buildQueryXml,
  buildCommTestXml,
  type CaspitWireConfig,
} from './caspit-xml';
import { parseCommTest } from './comm-test';
import { readChargeObservation, validQueryReference } from './caspit-query';
import { parseResponse } from './caspit.parser';
import { caspitStorage } from '@/utils/storage';

const { IntentBridge } = NativeModules;

const TIMEOUT_MS = 100_000;
const VERIFY_TIMEOUT_MS = 15_000;

export const CASPIT_CONFIG_SCHEMA: ProviderConfigSchema = {
  fields: [
    {
      key: 'terminalId',
      label: 'Terminal ID (מסוף)',
      helper: '7-digit merchant number printed on your Caspit terminal',
      placeholder: '0880381',
      keyboardType: 'number-pad',
      validate: (v) => {
        if (!/^\d{7}$/.test(v)) return 'Must be exactly 7 digits';
        return null;
      },
    },
  ],
};

function assertAndroid(): void {
  if (Platform.OS !== 'android') {
    throw Object.assign(new Error('Payment terminal only available on Android'), {
      code: 'PLATFORM_UNSUPPORTED',
    });
  }
}

async function getCaspitConfig(): Promise<CaspitWireConfig> {
  const { terminalId } = await caspitStorage.loadConfig();
  if (!terminalId) {
    throw Object.assign(new Error('Caspit terminal not configured'), {
      code: 'CONFIG_MISSING',
    });
  }
  return { terminalId, termNo: '001' };
}

async function sendWithTimeout(xml: string, timeoutMs = TIMEOUT_MS): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('Terminal timeout'), { code: 'TIMEOUT' })),
      timeoutMs
    );
  });
  try {
    return await Promise.race([IntentBridge.sendIntent(xml), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function handleError(err: any): PaymentResult {
  return {
    success: false,
    errorCode: err.code ?? 'UNKNOWN',
    errorMessage: err.message,
  };
}

export class CaspitAdapter implements PaymentProvider {
  async charge(params: ChargeParams): Promise<PaymentResult> {
    try {
      assertAndroid();
      const config = await getCaspitConfig();
      const xml = buildChargeXml(params, config);
      const rawXml = await sendWithTimeout(xml);
      const result = parseResponse(rawXml);
      return result;
    } catch (err: any) {
      return handleError(err);
    }
  }

  async refund(params: RefundParams): Promise<PaymentResult> {
    try {
      assertAndroid();
      const config = await getCaspitConfig();
      return parseResponse(await sendWithTimeout(buildRefundXml(params, config)));
    } catch (err: any) {
      return handleError(err);
    }
  }

  async void(params: VoidParams): Promise<PaymentResult> {
    try {
      assertAndroid();
      const config = await getCaspitConfig();
      return parseResponse(await sendWithTimeout(buildVoidXml(params, config)));
    } catch (err: any) {
      return handleError(err);
    }
  }

  async getStatus(xfield: string, expectedAgorot?: number): Promise<PaymentResult> {
    try {
      assertAndroid();
      const config = await getCaspitConfig();
      if (!validQueryReference(xfield)) return { success: false, errorCode: 'REVIEW' };
      const request = buildQueryXml(xfield, config);
      const reply = await sendWithTimeout(request);
      return readChargeObservation(request, reply, expectedAgorot);
    } catch (err: any) {
      return handleError(err);
    }
  }

  async verifyConfig(candidate: ConfigValues): Promise<VerifyResult> {
    try {
      assertAndroid();
    } catch {
      return { ok: false, code: 'NOT_INSTALLED', message: 'Not running on Android' };
    }

    if (typeof IntentBridge?.sendIntent !== 'function') {
      return { ok: false, code: 'BRIDGE_UNAVAILABLE', message: 'This build cannot open the Android terminal bridge.' };
    }
    if (typeof candidate.terminalId !== 'string' || !/^\d{7}$/.test(candidate.terminalId)) {
      return { ok: false, code: 'WRONG_TERMINAL_ID', message: 'Enter a 7-digit terminal ID.' };
    }

    const config: CaspitWireConfig = { terminalId: candidate.terminalId, termNo: '001' };
    const id = Date.now().toString();
    const xml = buildCommTestXml(config, id);

    let rawXml: string;
    try {
      rawXml = await sendWithTimeout(xml, VERIFY_TIMEOUT_MS);
    } catch (err: any) {
      if (err?.code === 'TIMEOUT') {
        return { ok: false, code: 'TIMEOUT', message: 'No response from terminal within 15 seconds' };
      }
      if (err?.code === 'CANCELLED') {
        return { ok: false, code: 'UNKNOWN', message: 'Verification cancelled by user' };
      }
      if (err?.code === 'NOT_INSTALLED') {
        return { ok: false, code: 'NOT_INSTALLED', message: 'Caspit app not found on this device.' };
      }
      return { ok: false, code: 'UNKNOWN', message: 'Could not complete the check. Check the Caspit app and terminal.' };
    }
    return parseCommTest(rawXml, config, id);
  }
}

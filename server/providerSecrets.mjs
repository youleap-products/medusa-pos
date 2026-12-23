// Server-only. Pass a parsed Secrets Manager SecretString for each requested check.
// Return values contain credentials. Keep them in memory, out of logs and process.env.
import { createHypInquiry } from './hyp.mjs';

const invalid = () => { throw Error('PROVIDER_SANDBOX_SECRETS_INVALID'); };

// Accept exactly one flat record of string fields. Never copy arbitrary keys or
// evaluate getters. Keep exceptions independent of secret names and values.
function sandboxRecord(input, fields) {
  try {
    const keys = ['environment', ...fields];
    if (!input || typeof input !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(input)) ||
        Reflect.ownKeys(input).length !== keys.length) invalid();
    const record = Object.create(null);
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(input, key);
      const value = field?.value;
      if (!field?.enumerable || typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) invalid();
      record[key] = value;
    }
    if (record.environment !== 'sandbox') invalid();
    return record;
  } catch {
    invalid();
  }
}

export function hypSecret(input) {
  const hyp = sandboxRecord(input, [
    'sandboxUrl', 'terminalNumber', 'username', 'password', 'cgUid', 'tranId', 'amountAgorot',
  ]);
  // The factory enforces the same UAT host and terminal allowlist as staging.
  // Do not invoke the returned inquiry function here.
  try { createHypInquiry(hyp); } catch { invalid(); }
  if (![hyp.cgUid, hyp.tranId].every(id => /^\d{1,20}$/.test(id)) ||
      !/^[1-9]\d{0,15}$/.test(hyp.amountAgorot) || !Number.isSafeInteger(Number(hyp.amountAgorot))) invalid();

  return Object.freeze({
    POS_MODE: 'sandbox',
    HYP_UAT_URL: hyp.sandboxUrl,
    HYP_TEST_TERMINAL: hyp.terminalNumber,
    HYP_TEST_USER: hyp.username,
    HYP_TEST_PASSWORD: hyp.password,
    HYP_TEST_CG_UID: hyp.cgUid,
    HYP_TEST_TRAN_ID: hyp.tranId,
    HYP_TEST_AMOUNT_AGOROT: hyp.amountAgorot,
  });
}

export function rivhitSecret(input) {
  // Rivhit uses a shared host and token format. The secret owner must confirm
  // that this account is a test account before setting the second marker.
  const rivhit = sandboxRecord(input, ['apiToken', 'testAccountConfirmed']);
  if (rivhit.testAccountConfirmed !== 'yes' ||
      !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(rivhit.apiToken)) invalid();
  return Object.freeze({
    POS_MODE: 'sandbox',
    RIVHIT_TEST_API_TOKEN: rivhit.apiToken,
    RIVHIT_TEST_ACCOUNT_CONFIRMED: rivhit.testAccountConfirmed,
  });
}

export function providerSecrets(hyp, rivhit) {
  return Object.freeze({ ...hypSecret(hyp), ...rivhitSecret(rivhit) });
}

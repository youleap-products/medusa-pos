import { verifyStagingDraft, type StagingDraft } from '../stagingClient';

const config = { baseUrl: 'https://register.example.test', bearer: 'register-test-only' };
const draft: StagingDraft = {
  draftId: 'draft_1', currency: 'ILS', totalAgorot: 100000, customerId: null,
  lines: [{ id: 'line_1', quantity: 2, unitAgorot: 50000 }],
};
const result = { verified: true, draftId: draft.draftId, totalAgorot: draft.totalAgorot, branchId: 'branch_1' };
const url = config.baseUrl + '/v1/verify';
function reply(data: unknown = result, changes = {}) {
  return {
    url, status: 200, redirected: false, headers: { get: () => 'application/json; charset=utf-8' },
    json: async () => data, ...changes,
  } as unknown as Response;
}

test('verifies the exact displayed draft without forwarding extra customer, provider or register fields', async () => {
  const fetchImpl = jest.fn(async () => reply({ ...result, extra: 'discard' }));
  const rich = { ...draft, email: 'discard', lines: [{ ...draft.lines[0], label: 'discard' }] };
  expect(await verifyStagingDraft({ ...config, fetchImpl }, rich)).toEqual(result);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({
    method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: expect.objectContaining({ Authorization: 'Bearer ' + config.bearer }),
    body: JSON.stringify(draft),
  }));
});

test('rejects invalid endpoints, credentials and malformed draft snapshots before sending', async () => {
  const fetchImpl = jest.fn(async () => reply());
  for (const baseUrl of ['http://register.example.test', 'https://a@b.test', 'https://a.test?x', 'https://a.test/path']) {
    await expect(verifyStagingDraft({ ...config, fetchImpl, baseUrl }, draft)).rejects.toThrow('STAGING_DRAFT_UNVERIFIED');
  }
  await expect(verifyStagingDraft({ ...config, fetchImpl, bearer: 'x\r\ny' }, draft)).rejects.toThrow();
  for (const changes of [{ totalAgorot: 0.99 }, { lines: [] }, { customerId: '' }, { lines: [...draft.lines, ...draft.lines] }]) {
    await expect(verifyStagingDraft({ ...config, fetchImpl }, { ...draft, ...changes })).rejects.toThrow();
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('a changed draft, wrong total, redirect, error or unverified response fails closed', async () => {
  for (const response of [
    reply({ ...result, draftId: 'other' }), reply({ ...result, verified: false }),
    reply({ ...result, totalAgorot: 99999 }), reply({ ...result, branchId: '' }),
    reply(null), reply(result, { status: 409 }), reply(result, { redirected: true }),
    reply(result, { url: 'https://unexpected.example.test/v1/verify' }),
    reply(result, { headers: { get: () => 'text/html' } }),
  ]) {
    await expect(verifyStagingDraft({ ...config, fetchImpl: async () => response }, draft))
      .rejects.toThrow('STAGING_DRAFT_UNVERIFIED');
  }
});

test('transport failures are redacted and never retried', async () => {
  const fetchImpl = jest.fn(async () => { throw Error('provider secret ' + config.bearer); });
  await expect(verifyStagingDraft({ ...config, fetchImpl }, draft)).rejects.toEqual(Error('STAGING_DRAFT_UNVERIFIED'));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

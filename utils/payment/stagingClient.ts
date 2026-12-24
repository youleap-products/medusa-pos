// Register session only. The caller supplies a trusted gateway origin and short-lived
// register bearer. Never put provider tokens or a register bearer into Expo config.
export type StagingDraft = {
  draftId: string;
  currency: 'ILS';
  totalAgorot: number;
  customerId: string | null;
  lines: readonly { id: string; quantity: number; unitAgorot: number }[];
};

export type VerifiedDraft = {
  verified: true;
  draftId: string;
  totalAgorot: number;
  branchId: string;
};

type Settings = {
  baseUrl: string;
  bearer: string;
  fetchImpl?: typeof fetch;
};

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);

function endpoint(baseUrl: string) {
  // Require an origin only, so URL parsing cannot silently discard a path or userinfo.
  const parts = typeof baseUrl === 'string' &&
    /^(https?):\/\/([a-zA-Z0-9.\-]+)(?::(\d{1,5}))?\/?$/.exec(baseUrl);
  if (!parts) throw Error();
  const [, protocol, hostname, port] = parts;
  const localTest = process.env.NODE_ENV === 'test' && ['127.0.0.1', 'localhost'].includes(hostname);
  if (protocol !== 'https' && !localTest) throw Error();
  if (port && (+port < 1 || +port > 65535)) throw Error();
  const defaultPort = protocol === 'https' ? 443 : 80;
  const suffix = port && +port !== defaultPort ? ':' + Number(port) : '';
  return protocol + '://' + hostname.toLowerCase() + suffix + '/v1/verify';
}

function requestFor({ draftId, currency, totalAgorot, customerId, lines }: StagingDraft) {
  if (!validId(draftId) || currency !== 'ILS' || !Number.isSafeInteger(totalAgorot) || totalAgorot < 1 ||
      !(customerId === null || validId(customerId)) || !Array.isArray(lines) || !lines.length) throw Error();
  const seen = new Set<string>();
  // Rebuild the payload so a richer cart object cannot forward contact or payment details.
  const items = lines.map(({ id, quantity, unitAgorot }) => {
    if (!validId(id) || seen.has(id) || !Number.isSafeInteger(quantity) || quantity < 1 ||
        !Number.isSafeInteger(unitAgorot) || unitAgorot < 0) throw Error();
    seen.add(id);
    return { id, quantity, unitAgorot };
  });
  // Discounts and taxes are validated against Medusa's final total on the server.
  return { draftId, currency, totalAgorot, customerId, lines: items };
}

// A successful result verifies the displayed draft only. It does not claim or approve a payment.
export async function verifyStagingDraft(config: Settings, draft: StagingDraft): Promise<VerifiedDraft> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const { baseUrl, bearer, fetchImpl = fetch } = config;
    const url = endpoint(baseUrl);
    if (typeof bearer !== 'string' || !/^[A-Za-z0-9._~+\/-]+=*$/.test(bearer)) throw Error();
    const request = requestFor(draft);
    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 15000);
    const response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (response.status !== 200 || response.redirected || response.url !== url ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) throw Error();
    const result = await response.json();
    if (controller.signal.aborted || result?.verified !== true || result.draftId !== request.draftId ||
        result.totalAgorot !== request.totalAgorot || !validId(result.branchId)) throw Error();
    return { verified: true, draftId: request.draftId, totalAgorot: request.totalAgorot, branchId: result.branchId };
  } catch {
    // Upstream diagnostics can contain identifying information. Do not echo them or retry.
    throw new Error('STAGING_DRAFT_UNVERIFIED');
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

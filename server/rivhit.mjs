// Server-only. The URL is shared by all accounts, so supply the verified test account's
// token from server configuration. Never expose it through an EXPO_PUBLIC_* variable.
// https://rivhit-api.readme.io/docs/test-enviornment-rivhit
// https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/help/operations/GetDocumentTypeList
const endpoint = 'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/Document.TypeList';
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const typeCode = n => Number.isInteger(n) && n >= 0 && n <= 999;
const positive = n => Number.isSafeInteger(n) && n > 0;

// The provider's diagnostics and upstream transport errors can contain sensitive fields.
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// Document.TypeList uses HTTP POST for a read operation. No fallback endpoint or retry.
export async function checkRivhitConnection({ apiToken, fetchImpl = globalThis.fetch } = {}) {
  if (typeof apiToken !== 'string' || !uuid.test(apiToken)) fail('RIVHIT_TEST_TOKEN_REQUIRED');
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ api_token: apiToken }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    fail(error?.name === 'TimeoutError' ? 'RIVHIT_TIMEOUT' : 'RIVHIT_UNREACHABLE');
  }
  if (response.status === 401 || response.status === 403) fail('RIVHIT_AUTH_FAILED');
  if (response.status !== 200) fail('RIVHIT_HTTP_ERROR');
  let result;
  try {
    result = await response.json();
  } catch {
    fail('RIVHIT_INVALID_RESPONSE');
  }
  if (!Number.isInteger(result?.error_code)) fail('RIVHIT_INVALID_RESPONSE');
  if (result.error_code !== 0) fail('RIVHIT_API_ERROR');
  const rows = result.data?.document_type_list;
  if (!Array.isArray(rows)) fail('RIVHIT_INVALID_RESPONSE');
  const seen = new Set();
  const documentTypes = rows.map(row => {
    if (!typeCode(row?.document_type) || seen.has(row.document_type) ||
        typeof row.is_invoice_receipt !== 'boolean' || typeof row.is_accounting !== 'boolean' ||
        typeof row.price_include_vat !== 'boolean') fail('RIVHIT_INVALID_RESPONSE');
    seen.add(row.document_type);
    return {
      documentType: row.document_type,
      invoiceReceipt: row.is_invoice_receipt,
      accounting: row.is_accounting,
      priceIncludesVat: row.price_include_vat,
    };
  });
  return { ok: true, documentTypes };
}

// Local preview only. Use the merchant's confirmed type IDs. A tax invoice and a
// credit note may have identical flags, so inferring the invoice code is unsafe.
// https://www.rivhit.co.il/wp-content/uploads/2022/03/rivhit_api_rest.pdf#page=23
export function mapPilotDocument(receipt, documentTypes, mapping) {
  if (typeof receipt?.credit !== 'boolean' || typeof receipt.id !== 'string' || !receipt.id.trim() ||
      receipt.documentId !== (receipt.credit ? 'DEMO-INV-' : 'DEMO-REC-') + receipt.id ||
      !positive(receipt.totalAgorot) || !Array.isArray(receipt.lines) || !receipt.lines.length)
    fail('RIVHIT_INVALID_PILOT_DOCUMENT');
  if (receipt.returnedAgorot !== 0) fail('RIVHIT_RETURN_REQUIRES_REVIEW');
  const kind = receipt.credit ? 'invoice' : 'invoiceReceipt';
  const code = mapping?.[kind];
  const matches = Array.isArray(documentTypes) ? documentTypes.filter(t => t?.documentType === code) : [];
  if (!typeCode(code) || mapping.invoice === mapping.invoiceReceipt || matches.length !== 1 ||
      matches[0].accounting !== true || matches[0].invoiceReceipt !== !receipt.credit ||
      typeof matches[0].priceIncludesVat !== 'boolean') fail('RIVHIT_MAPPING_REQUIRED');
  let sum = 0;
  const ids = new Set();
  const lines = receipt.lines.map(line => {
    if (typeof line?.id !== 'string' || !line.id.trim() || ids.has(line.id) ||
        !positive(line.quantity) || !positive(line.unitAgorot)) fail('RIVHIT_INVALID_PILOT_DOCUMENT');
    ids.add(line.id);
    sum += line.quantity * line.unitAgorot;
    return { itemId: line.id, quantity: line.quantity, unitAgorot: line.unitAgorot };
  });
  if (sum !== receipt.totalAgorot) fail('RIVHIT_INVALID_PILOT_DOCUMENT');
  return {
    previewOnly: true, reference: receipt.documentId, kind, documentType: code,
    priceIncludesVat: matches[0].priceIncludesVat, currency: 'ILS', totalAgorot: sum, lines,
  };
}

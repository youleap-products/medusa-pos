// Standalone, manual connectivity check for the vendor's shared test account.
// No tenant configuration, documents, customer fields, or local credentials used.
import { checkRivhitConnection } from './rivhit.mjs';

try {
  const doc = await fetch('https://rivhit-api.readme.io/docs/test-enviornment-rivhit',
    { redirect:'error',signal:AbortSignal.timeout(12000) });
  if (!doc.ok) throw Error();
  const html = await doc.text();
  const tokens = [...html.matchAll(/<code[^>]*>([0-9a-f-]{36})<\/code>/gi)];
  if (tokens.length !== 1 || !html.includes('This specific test account') ||
      !html.includes('Using the API in Test Mode') || !html.includes('API_TOKEN')) throw Error();
  const { documentTypes } = await checkRivhitConnection({apiToken:tokens[0][1]});
  const invoiceReceipt = documentTypes.some(t => t.invoiceReceipt && t.accounting);
  console.log(JSON.stringify({account:'public-test',documentTypes:documentTypes.length,invoiceReceipt}));
  if (!invoiceReceipt) process.exitCode = 1;
} catch (error) {
  console.error(/^RIVHIT_[A-Z_]+$/.test(error?.code) ? error.code : 'TEST_DOCUMENTATION_UNAVAILABLE');
  process.exitCode = 1;
}

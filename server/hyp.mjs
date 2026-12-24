// Server-only CreditGuard XML inquiry. The vendor assigns the UAT host; no default endpoint.
// https://www.creditguard.co.il/wp-content/uploads/2020/06/CG-Gateway-Redirect-API-1.pdf
// https://www.creditguard.co.il/wp-content/uploads/2019/07/Inquire-Transactions-XML-API.pdf
// https://www.creditguard.co.il/wp-content/uploads/2019/01/inquireTransactions.pdf
// An observation on one transaction cannot certify settlement or release a register lock.
const uid = value => typeof value === 'string' && /^\d{1,20}$/.test(value);
const unknown = reason => ({ status: 'unknown', reason });
const statuses = ['Authorized', 'Captured', 'Settled', 'Transmitted', 'Transferred',
  'Pending', 'Rejected', 'Cancelled', 'Error', 'Other'];
const limit = 256 * 1024;

async function readReply(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw Error('oversize');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

// Narrow XML subset for the documented gateway response, with no entity expansion,
// directives, mixed content or nested markup in scalar fields. Never return raw XML.
function parse(xml) {
  const root = { children: [], text: '' };
  const stack = [root];
  const input = xml.replace(/^\s*<\?xml\s+[^<>?]*\?>/, '');
  const token = /([^<]+)|<\/(\w+)\s*>|<([A-Za-z_][\w.-]*)(?:\s+[\w.-]+=(?:"[^"<>]*"|'[^'<>]*'))*\s*(\/?)>/y;
  let offset = 0;
  while (offset < input.length) {
    const m = token.exec(input);
    if (!m || stack.length > 24) throw Error('invalid xml');
    offset = token.lastIndex;
    const parent = stack.at(-1);
    if (m[1]) parent.text += m[1].trim();
    else if (m[2]) {
      if (parent.name !== m[2] || (parent.text && parent.children.length)) throw Error('invalid structure');
      stack.pop();
    } else {
      const item = { name: m[3], children: [], text: '' };
      parent.children.push(item);
      if (!m[4]) stack.push(item);
    }
  }
  if (stack.length !== 1 || root.text || root.children.length !== 1) throw Error('incomplete');
  return root;
}

function child(parent, name) {
  const fields = parent.children.filter(field => field.name === name);
  if (fields.length !== 1) throw Error('ambiguous');
  return fields[0];
}

function inspect(xml, terminal, family, target, amount) {
  const response = child(child(parse(xml), 'ashrait'), 'response');
  if (child(response, 'command').text !== 'inquireTransactions' || child(response, 'result').text !== '000')
    return unknown('query-failed');
  const inquiry = child(response, 'inquireTransactions');
  const rows = child(inquiry, 'transactions').children;
  const count = child(child(inquiry, 'totals'), 'totalMatch').text;
  if (!rows.length || String(rows.length) !== count) return unknown('incomplete');
  const seen = new Set();
  let match;
  for (const row of rows) {
    const id = child(row, 'tranId').text;
    if (row.name !== 'transaction' || !uid(id) || seen.has(id) ||
        child(row, 'cgUid').text !== family || child(row, 'terminalNumber').text !== terminal)
      return unknown('mismatch');
    seen.add(id);
    if (id === target) match = row;
  }
  if (!match || child(match, 'currency').text !== 'ILS' || child(match, 'total').text !== String(amount))
    return unknown('mismatch');
  const reported = child(match, 'financialStatus').text;
  const financialStatus = statuses.find(value => value === reported || value.toUpperCase() === reported);
  if (!financialStatus || child(match, 'status').text !== '000') return unknown('unconfirmed');
  return { status: 'observed', financialStatus, amountAgorot: amount, currency: 'ILS' };
}

// Bind a verified test account once in server configuration. Callers cannot change
// its destination, terminal, command or credentials. Never use a production account.
export function createHypInquiry({ environment, sandboxUrl, terminalNumber, username, password,
  fetchImpl = globalThis.fetch } = {}) {
  if (environment !== 'sandbox' || typeof sandboxUrl !== 'string' ||
      !/^https:\/\/cg(?:mpi)?uat\d*\.creditguard\.co\.il\/xpo\/Relay$/.test(sandboxUrl) ||
      typeof terminalNumber !== 'string' || !/^\d{7,10}$/.test(terminalNumber) ||
      ![username, password].every(v => typeof v === 'string' && v.trim()))
    throw Error('HYP_SANDBOX_CONFIG_REQUIRED');

  return async ({ cgUid, tranId, amountAgorot } = {}) => {
    if (!uid(cgUid) || !uid(tranId) || !Number.isSafeInteger(amountAgorot) || amountAgorot <= 0)
      return unknown('invalid-reference');
    const xml = '<ashrait><request><version>2000</version><language>ENG</language><dateTime/><requestId/>' +
      '<command>inquireTransactions</command><inquireTransactions>' +
      '<terminalNumber>' + terminalNumber + '</terminalNumber><cgUid>' + cgUid + '</cgUid>' +
      '</inquireTransactions></request></ashrait>';
    try {
      const response = await fetchImpl(sandboxUrl, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ user: username, password, int_in: xml }).toString(),
      });
      if (response.redirected || response.status !== 200) return unknown('http');
      return inspect(await readReply(response), terminalNumber, cgUid, tranId, amountAgorot);
    } catch (error) {
      return unknown(['TimeoutError', 'AbortError'].includes(error?.name) ? 'timeout' : 'unavailable');
    }
  };
}

// Staging only. The caller derives the branch and register from authenticated
// configuration and verifies a fresh Medusa draft before claiming it.
// One row per branch/draft, shared across registers and tender methods. The
// reference belongs to that draft. No expiry or client-controlled resolution.
const validId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(x);
function fail(code) {
  throw Object.assign(new Error(code), {code});
}
function key(input) {
  if (!validId(input?.branchId) || !validId(input?.draftId)) fail('INVALID_REQUEST');
  return {pk:{S:input.branchId + ':' + input.draftId}};
}

export function createClaims({client,table,PutItemCommand,GetItemCommand}) {
  if (typeof client?.send !== 'function' || typeof table !== 'string' ||
      !/^[A-Za-z0-9_.-]{3,255}$/.test(table) || typeof PutItemCommand !== 'function' ||
      typeof GetItemCommand !== 'function') fail('INVALID_STAGING_CONFIG');

  async function read(Key) {
    let response;
    try {
      response = await client.send(new GetItemCommand({TableName:table,Key,ConsistentRead:true}));
    } catch { fail('LEDGER_UNAVAILABLE'); }
    if (!response || typeof response !== 'object' || Array.isArray(response)) fail('LEDGER_UNAVAILABLE');
    const item = response.Item;
    if (item !== undefined && (item?.pk?.S !== Key.pk.S || item?.status?.S !== 'pending'))
      fail('LEDGER_UNAVAILABLE');
    return item;
  }

  async function claim(input) {
    const Key = key(input);
    const {registerId,attemptId,method,amountAgorot,totalAgorot} = input;
    if (!validId(registerId) || !validId(attemptId) || !['cash','card'].includes(method) ||
        !Number.isSafeInteger(amountAgorot) || !Number.isSafeInteger(totalAgorot) ||
        amountAgorot <= 0 || amountAgorot > totalAgorot) fail('INVALID_REQUEST');
    const item = {
      ...Key, registerId:{S:registerId}, attemptId:{S:attemptId}, method:{S:method},
      amountAgorot:{N:String(amountAgorot)}, totalAgorot:{N:String(totalAgorot)}, status:{S:'pending'},
    };
    try {
      await client.send(new PutItemCommand({
        TableName:table, Item:{...item,createdAt:{S:new Date().toISOString()}},
        ConditionExpression:'attribute_not_exists(pk)',
      }));
      return {acquired:true,status:'pending'};
    } catch (error) {
      // A timeout can also occur after a successful write. Never infer
      // acquisition from an uncertain response or from seeing a previous row.
      if (error?.name !== 'ConditionalCheckFailedException') fail('LEDGER_UNAVAILABLE');
    }
    const existing = await read(Key);
    if (!existing) fail('LEDGER_UNAVAILABLE');
    for (const [field, value] of Object.entries(item)) {
      const kind = Object.hasOwn(value,'N') ? 'N' : 'S';
      if (existing[field]?.[kind] !== value[kind]) fail('CLAIM_BLOCKED');
    }
    return {acquired:false,status:'pending'};
  }

  async function status(input) {
    const blocked = !!(await read(key(input)));
    return {blocked,status:blocked ? 'pending' : 'empty'};
  }
  return {claim,status};
}

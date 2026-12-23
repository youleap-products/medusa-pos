// One synthetic north shift per fixture. Only the authenticated server calls run().
// In particular, the order and tender come from Medusa reconciliation, never the browser.
import { DatabaseSync } from 'node:sqlite';
import { createPilotShift } from '../utils/shifts/pilotShift.ts';

const manager = 'manager-north';

function requireValid(ok) {
  if (!ok) throw Error('INVALID_SHIFT_COMMAND');
}

function command(input) {
  requireValid(input && typeof input === 'object' && !Array.isArray(input));
  const {action,opening,id,amount,reason,approverId,orderId,cashAgorot,cardAgorot,counted} = input;
  const exact = (...keys) => requireValid(Object.keys(input).length === keys.length + 1 &&
    ['action',...keys].every(key=>Object.hasOwn(input,key)));
  const note = () => {
    requireValid(typeof reason === 'string' && reason.length <= 240 && !/[\x00-\x1f\x7f]/.test(reason));
    return reason.trim();
  };
  // Validate before serialization so malformed retry amounts never alias valid records.
  const money = n => requireValid(Number.isSafeInteger(n) && n >= 0);
  // Canonical key order for retry comparisons.
  switch (action) {
    case 'open':
      exact('opening');
      money(opening);
      return {action,opening};
    case 'in':
    case 'out':
      exact('id','amount','reason','approverId');
      requireValid(typeof id === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(id) && approverId === manager);
      money(amount);
      return {action,id,amount,approverId,reason:note()};
    case 'sale':
      exact('orderId','cashAgorot','cardAgorot');
      requireValid(typeof orderId === 'string' && /^order_[A-Za-z0-9_-]{1,128}$/.test(orderId));
      money(cashAgorot);
      money(cardAgorot);
      return {action,orderId,cashAgorot,cardAgorot};
    case 'X':
      exact();
      return {action};
    case 'Z':
      exact('counted',...(Object.hasOwn(input,'reason') ? ['reason'] : []));
      money(counted);
      return {action,counted,reason:reason === undefined ? '' : note()};
    default:
      throw Error('INVALID_SHIFT_COMMAND');
  }
}

function apply(shift, event) {
  switch (event.action) {
    case 'open':
      return shift.open(event.opening);
    case 'sale':
      return shift.sale(event.orderId,event.cashAgorot,event.cardAgorot);
    case 'in':
    case 'out': {
      const request = {kind:event.action,id:event.id,amount:event.amount};
      const grant = shift.approve(event.approverId,request,event.reason);
      return shift.move(request,grant);
    }
    case 'X':
      return shift.x();
    case 'Z':
      return shift.close(event.counted,event.reason);
  }
}

export function createShiftLedger(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS north_shift_v1(
      seq INTEGER PRIMARY KEY,
      event_key TEXT NOT NULL UNIQUE,
      at INTEGER NOT NULL,
      payload TEXT NOT NULL,
      final_report TEXT
    ) STRICT;
  `);
  const entries = db.prepare('SELECT * FROM north_shift_v1 ORDER BY seq');
  const insert = db.prepare('INSERT INTO north_shift_v1(event_key,at,payload,final_report) VALUES(?,?,?,?)');

  function evaluate(next) {
    let at = 0;
    const shift = createPilotShift({
      branchId:'north', registerId:'demo-north', operatorId:'cashier-north',
      approvers:[{id:manager,branchId:'north',role:'manager'}],
      now:()=>at,
    });
    const rows = entries.all();
    let report;
    for (const [index,row] of rows.entries()) {
      at = row.at;
      const event = command(JSON.parse(row.payload));
      report = apply(shift,event);
      if (row.seq !== index+1 || row.payload !== JSON.stringify(event) ||
          row.final_report !== (event.action === 'Z' ? JSON.stringify(report) : null))
        throw Error('SHIFT_HISTORY_MISMATCH');
    }
    if (next) {
      // X is an interim snapshot: repeated reads without a new movement reuse its ID.
      const last = rows.at(-1);
      const key = next.action === 'sale' ? 'sale:'+next.orderId :
        next.id ? 'move:'+next.id :
        next.action === 'X' ? (report?.kind === 'X' ? last.event_key : 'X:'+rows.length) : next.action;
      const recorded = rows.find(row=>row.event_key === key);
      const payload = JSON.stringify(next);
      if (recorded) {
        if (recorded.payload !== payload) throw Error('SHIFT_RETRY_CONFLICT');
      } else {
        at = Math.max(at,Date.now());
        report = apply(shift,next);
        insert.run(key,at,payload,next.action === 'Z' ? JSON.stringify(report) : null);
      }
    }
    // A view must not generate a persisted X or modify the approval log.
    const audit = shift.audit();
    const state = shift.isOpen() ? 'open' : report?.kind === 'Z' ? 'closed' : 'new';
    return {state,report:report ?? (state === 'open' ? shift.x() : null),audit};
  }

  function run(input) {
    const next = command(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = evaluate(next);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {run,view:()=>evaluate(),close:()=>db.close()};
}

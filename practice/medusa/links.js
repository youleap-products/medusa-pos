const {Modules,ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const s=require('./seed.json')
exports.default=async({container:c})=>{
 const db=c.resolve(K.PG_CONNECTION),links=c.resolve(K.LINK)
 const set=await db('fulfillment_set').where({name:'Synthetic pickup'}).first()
 await links.create([{[Modules.STOCK_LOCATION]:{stock_location_id:s.location},[Modules.FULFILLMENT]:{fulfillment_set_id:set.id}},
 {[Modules.STOCK_LOCATION]:{stock_location_id:s.location},[Modules.FULFILLMENT]:{fulfillment_provider_id:'manual_manual'}}])
 await db.raw('create table qa_pos.register (order_id text primary key, state text not null, actor text not null, amount integer not null, parts jsonb not null, doc jsonb, payment text unique)')
 await db.raw('create table qa_pos.receipts (uid text primary key, order_id text references qa_pos.register(order_id))')
 await db.raw('create table qa_pos.owners (draft text primary key, clerk text not null, session text not null, parts jsonb not null, version integer not null, pending boolean not null default false)')
 await db.raw(`alter table qa_pos.owners add column active uuid, add column qty integer not null, add column line text not null, add column sealed boolean not null default false, add column review boolean not null default false`)
 await db.raw(`create table qa_pos.attempts (
   id uuid primary key, lookup uuid unique not null, draft text not null, clerk text not null, session uuid not null, operation text not null,
   part jsonb not null, state text not null default 'reserved', uid text, result_count integer,
   created_at timestamptz not null default now(), changed_at timestamptz not null default now(),
   check (operation in ('take','remove')), check (state in ('reserved','unknown','approved','declined','review')))`)
 await db.raw("create unique index unique_take_uid on qa_pos.attempts(uid) where operation='take' and uid is not null")
 await db.raw("create unique index single_active on qa_pos.attempts(draft) where state in ('reserved','unknown')")
 await db.raw("create table qa_pos.draft_writes (draft text primary key, id uuid not null, created_at timestamptz not null default now())")
 await db.raw(`create table qa_pos.shifts (
    id uuid primary key, clerk text not null, site text not null, opening int not null, counted int, totals jsonb,
    opened timestamptz not null default now(), closed timestamptz, check(opening>=0), check(counted>=0))`)
 await db.raw("create unique index single_open_shift on qa_pos.shifts (site) where closed is null")
 await db.raw("alter table qa_pos.owners add column shift_id uuid references qa_pos.shifts(id)")
 await db.raw(`create table qa_pos.refund_attempts (
    id uuid primary key, shift_id uuid not null references qa_pos.shifts(id), sale text not null references qa_pos.register(order_id),
    part uuid not null, method text not null, amount int not null, prior int not null, actor text not null,
    state text not null default 'pending', refund_id text unique, created_at timestamptz not null default now(),
    check (amount>0 and prior>=0), check(method in ('card','cash')), check(state in ('pending','review','refunded')))`)
 await db.raw(`alter table qa_pos.refund_attempts
    add column seq bigint generated always as identity unique,
    add column payment text not null, add column return_id text not null,
    add column reconciled boolean not null default false,
    add constraint confirmed_ref check ((state='refunded')=(refund_id is not null))`)
 await db.raw("create unique index single_unresolved_refund on qa_pos.refund_attempts(sale) where state<>'refunded'")
 await db.raw("create unique index synthetic_note on refund(note) where note like 'qa-refund:%'")
 await db.raw(`alter table qa_pos.shifts add column seq bigint generated always as identity unique,
     add column previous uuid references qa_pos.shifts(id), add column report uuid unique,
     add column station text not null default 'demo-01',
     add constraint complete_close check ((closed is null and counted is null and totals is null and report is null)
       or (closed is not null and counted is not null and totals is not null and report is not null))`)
 await db.raw(`create table qa_pos.variances (
     id uuid primary key, shift_id uuid not null references qa_pos.shifts(id), seq bigint generated always as identity unique,
     actor text not null, counted int not null, expected int not null, reason text not null,
     recorded timestamptz not null default clock_timestamp(), check(counted>=0 and expected>=0 and counted<>expected),
     check(reason in ('recount','cash_change','unexplained')))`)
 await db.raw("alter table qa_pos.owners add column lines jsonb not null check (jsonb_typeof(lines)='array' and jsonb_array_length(lines)>0)")
 await db.raw(`create table qa_pos.capture_intents(
   sale text primary key references qa_pos.register(order_id), collection text not null unique,
   shift_id uuid not null references qa_pos.shifts(id), clerk text not null, site text not null,
   customer text not null, pickup text not null, amount integer not null check (amount>0), lines jsonb not null,
   parts jsonb not null, created timestamptz not null default clock_timestamp(),
   recorded timestamptz, completing timestamptz, check(completing is null or recorded is not null))`)
 await db.raw(`create table qa_pos.pickup_attempts(
    sale text primary key references qa_pos.register(order_id), actor text not null, location text not null,
    status text not null default 'pending' check(status in ('pending','confirmed','review')),
    fulfillment_id text unique, created_at timestamptz not null default now(),
    check((status='confirmed')=(fulfillment_id is not null)))`)
 await db.raw(`create table qa_pos.stock_returns(
   sale text primary key references qa_pos.register(order_id),
   shift_id uuid not null references qa_pos.shifts(id), clerk text not null,
   customer text not null, payment text not null unique, fulfillment text not null unique,
   location text not null, lines jsonb not null, amount int not null check(amount>0),
   request_id uuid unique not null, receipt_id uuid unique, return_id text unique,
   state text not null check(state in ('opening','requested','receiving','received','review')),
   opened timestamptz default clock_timestamp() not null,
   updated timestamptz default clock_timestamp() not null,
   check (receipt_id is null or receipt_id<>request_id),
   check (state in ('opening','review') or return_id is not null),
   check (state='review' or (state in ('receiving','received'))=(receipt_id is not null)))`)
 await db.raw(`create table qa_pos.stock_events(id uuid primary key, sale text not null references qa_pos.stock_returns(sale), action text not null check(action in ('request','receive')), unique(sale,action))`)
 // A command admitted for dispatch must be issued exactly once, or permanently
 // blocked. A delayed HTTP request cannot reuse an abandoned identifier.
 await db.raw(`create table qa_pos.stock_dispatch(
   id uuid primary key, sale text not null references qa_pos.register(order_id),
   shift_id uuid not null references qa_pos.shifts(id),
   command jsonb not null, state text not null check(state in ('waiting','issued','stopped')),
   created timestamptz not null default clock_timestamp(), updated timestamptz not null default clock_timestamp(),
   check(command->>'id' = id::text and command->>'sale' = sale and command->>'shift' = shift_id::text),
   check(command->>'action' in ('request','receive')))`)
 await db.raw("create unique index one_queued_return on qa_pos.stock_dispatch(sale) where state='waiting'")
 // An independent simulator ledger: one result per command, one reversal per charge.
 await db.raw(`create table qa_pos.terminal_events (
   attempt uuid primary key references qa_pos.attempts(id), draft text not null,
   shift_id uuid not null references qa_pos.shifts(id), reference uuid not null references qa_pos.attempts(id),
   operation text not null check(operation in ('take','remove')), amount int not null check (amount>0),
   uid text not null check(uid ~ '^mock-uid-[0-9]{1,24}$'), context jsonb not null,
   created_at timestamptz not null default clock_timestamp(), check ((operation='take')=(reference=attempt)),
   unique (reference,operation), unique(uid,operation))`)
 await db.raw("create sequence qa_pos.mock_terminal_uid start 70000001")
 await require('./manager').install(db)
 console.log('PASS pickup, ledger and duplicate reference constraint')
}

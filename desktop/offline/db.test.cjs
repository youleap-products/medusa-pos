'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {openEncryptedDb,openLocalEncryptedStore}=require('./db.cjs');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'you-pos-encrypted-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('actual SQLCipher pages and WAL conceal synthetic canary; wrong key cannot overwrite; reopen restores commit',async t=>{
  const dir=fixture(t);
  const filename=path.join(dir,'register.sqlite');
  const key=randomBytes(32);
  const canary='synthetic-customer-catalog-and-outbox-needle-12345678';
  let db=await openEncryptedDb(filename,key,{create:true});
  try {
    assert.match(db.versions.cipher,/^4\.(?:1[4-9]|[2-9][0-9])\./);
    await db.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY,payload TEXT NOT NULL);');
    await db.run('INSERT INTO sample VALUES(?,?)',[1,canary]);
    assert.equal((await db.get('SELECT payload FROM sample WHERE id=1')).payload,canary);
    for(const name of ['register.sqlite','register.sqlite-wal','register.sqlite-shm']){
      const bytes=fs.readFileSync(path.join(dir,name));
      assert.equal(bytes.includes(Buffer.from(canary)),false,name);
      if(name==='register.sqlite')assert.notEqual(bytes.subarray(0,15).toString(),'SQLite format 3');
    }
  } finally { await db.close(); }
  const original=fs.readFileSync(filename);
  await assert.rejects(openEncryptedDb(filename,randomBytes(32)),/OFFLINE_DB_LOCKED_OR_INVALID/);
  assert.deepEqual(fs.readFileSync(filename),original);
  await assert.rejects(openEncryptedDb(filename,key,{create:true}),/OFFLINE_DB_IDENTITY_MISMATCH/);
  db=await openEncryptedDb(filename,key);
  try {
    assert.equal((await db.get('SELECT payload FROM sample WHERE id=1')).payload,canary);
    await db.exec('BEGIN IMMEDIATE');
    await db.run('INSERT INTO sample VALUES(?,?)',[2,'uncommitted']);
    await db.exec('ROLLBACK');
    assert.equal((await db.get('SELECT count(*) AS n FROM sample')).n,1);
  } finally {await db.close();key.fill(0);}
});

test('key/DB identity fails closed; only explicit synthetic enrollment may create wrapped key and DB',async t=>{
  const directory=fixture(t);
  // Synthetic OS key-store double. Does not assert DPAPI/Keychain runtime behavior.
  const wrapped=Buffer.from('opaque-test-os-wrapper');
  let keyInOsDouble;
  const safeStorage={
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async key=>{keyInOsDouble=key;return wrapped;},
    decryptStringAsync:async bytes=>{assert.deepEqual(bytes,wrapped);return {result:keyInOsDouble};},
  };
  const config={directory,safeStorage,platform:'win32'};
  await assert.rejects(openLocalEncryptedStore(config),/OFFLINE_ENROLLMENT_REQUIRED/);
  const db=await openLocalEncryptedStore({...config,provision:true});
  await db.exec("CREATE TABLE durable(value TEXT); INSERT INTO durable VALUES ('synthetic');");
  await db.close();
  assert.deepEqual(fs.readFileSync(path.join(directory,'register-key.wrap')),wrapped);
  await assert.rejects(openLocalEncryptedStore({...config,provision:true}),/OFFLINE_ALREADY_ENROLLED/);
  const resumed=await openLocalEncryptedStore(config);
  assert.equal((await resumed.get('SELECT value FROM durable')).value,'synthetic');
  await resumed.close();
  fs.renameSync(path.join(directory,'register-key.wrap'),path.join(directory,'missing-key.wrap'));
  const stored=fs.readFileSync(path.join(directory,'register.sqlite'));
  await assert.rejects(openLocalEncryptedStore({...config,provision:true}),/OFFLINE_DB_IDENTITY_MISMATCH/);
  assert.deepEqual(fs.readFileSync(path.join(directory,'register.sqlite')),stored);
});

test('refuse unavailable or plaintext OS key protection before enrollment',async t=>{
  const directory=fixture(t);
  const safeStorage={isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async()=>{throw Error('must not wrap')},decryptStringAsync:async()=>{},
    getSelectedStorageBackend:()=> 'basic_text'};
  await assert.rejects(openLocalEncryptedStore({directory,safeStorage,provision:true,platform:'linux'}),/KEYSTORE_UNAVAILABLE/);
  assert.deepEqual(fs.readdirSync(directory),[]);
});

test('maintenance export creates a separately encrypted recoverable backup',async t=>{
  const dir=fixture(t), key=randomBytes(32), backupKey=randomBytes(32);
  const db=await openEncryptedDb(path.join(dir,'active.sqlite'),key,{create:true});
  const backup=path.join(dir,'backup.sqlite'),canary='synthetic-backup-secret-9182736';
  try {
    await db.exec('CREATE TABLE records(payload TEXT);');
    await db.run('INSERT INTO records VALUES (?)',[canary]);
    await db.exportBackup(backup,backupKey);
    assert.equal(fs.readFileSync(backup).includes(Buffer.from(canary)),false);
    await assert.rejects(db.exportBackup(backup,backupKey),/BACKUP_EXISTS/);
  } finally {await db.close();}
  await assert.rejects(openEncryptedDb(backup,key),/OFFLINE_DB_LOCKED_OR_INVALID/);
  const restored=await openEncryptedDb(backup,backupKey);
  try {assert.equal((await restored.get('SELECT payload FROM records')).payload,canary);}
  finally {await restored.close();key.fill(0);backupKey.fill(0);}
});

test('existing DB never opens with non-regular WAL, SHM or journal sidecars',async t=>{
  const dir=fixture(t),filename=path.join(dir,'register.sqlite'),key=randomBytes(32);
  const db=await openEncryptedDb(filename,key,{create:true});await db.close();
  const target=path.join(dir,'unrelated.txt');fs.writeFileSync(target,'untouched');
  for(const suffix of ['-wal','-shm','-journal']){
    const sidecar=filename+suffix;
    fs.symlinkSync(target,sidecar);
    await assert.rejects(openEncryptedDb(filename,key),/OFFLINE_STORAGE_UNSAFE_PATH/);
    assert.equal(fs.readFileSync(target,'utf8'),'untouched');
    fs.unlinkSync(sidecar);
  }
  key.fill(0);
});

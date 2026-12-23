'use strict';

// Native SQLCipher only. No plain SQLite fallback, no raw key on disk.
// This module runs in the local engine/main process, never in the renderer.
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');

function versionAtLeast(value, minimum) {
  const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)(?:\s|$)/.exec(value || '');
  if (!m) return false;
  const parts = m.slice(1).map(Number);
  for (let i=0;i<3;i++) {
    if (parts[i] !== minimum[i]) return parts[i] > minimum[i];
  }
  return true;
}

function requireDriver() {
  // This pinned binding is supported on Linux/macOS; its absence on Windows
  // is a release blocker, not permission to silently open an unencrypted DB.
  try { return require('@journeyapps/sqlcipher'); }
  catch { throw Error('SQLCIPHER_NATIVE_UNAVAILABLE'); }
}

function regularFile(filename) {
  try {
    const stat=fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('OFFLINE_STORAGE_UNSAFE_PATH');
    return stat;
  } catch (e) {
    if(e.code==='ENOENT') return null;
    throw e;
  }
}

async function openEncryptedDb(filename, key, {create=false}={}) {
  if (!Buffer.isBuffer(key) || key.length!==32) throw Error('OFFLINE_KEY_REQUIRED');
  const driver=requireDriver();
  const original=regularFile(filename);
  if (create && original || !create && !original) throw Error('OFFLINE_DB_IDENTITY_MISMATCH');
  for (const suffix of ['-wal','-shm','-journal']) {
    const sidecar=regularFile(filename+suffix);
    if (!original && sidecar) throw Error('OFFLINE_DB_IDENTITY_MISMATCH');
  }
  if (original?.size===0) throw Error('OFFLINE_DB_EMPTY_OR_INCOMPLETE');
  if (create) {
    // Refuse pre-existing data. Permission is set before SQLCipher opens the file.
    fs.closeSync(fs.openSync(filename,'wx',0o600));
  }
  const raw=await new Promise((resolve,reject)=>{
    const handle=new driver.Database(filename,driver.OPEN_READWRITE,(err)=>err?reject(Error('OFFLINE_DB_OPEN_FAILED')):resolve(handle));
  });
  const exec=sql=>new Promise((resolve,reject)=>raw.exec(sql,err=>err?reject(err):resolve()));
  const get=(sql,params=[])=>new Promise((resolve,reject)=>raw.get(sql,params,(err,row)=>err?reject(err):resolve(row)));
  const all=(sql,params=[])=>new Promise((resolve,reject)=>raw.all(sql,params,(err,rows)=>err?reject(err):resolve(rows)));
  const run=(sql,params=[])=>new Promise((resolve,reject)=>raw.run(sql,params,function(err){
    if(err) reject(err); else resolve({changes:this.changes,lastID:this.lastID});
  }));
  const close=()=>new Promise((resolve,reject)=>raw.close(err=>err?reject(err):resolve()));
  try {
    // The raw-key literal is constructed solely from a 32-byte validated key.
    // Never log SQL or the wrapped/clear key; retain evidence on failure.
    await exec(`PRAGMA key = "x'${key.toString('hex')}'";`);
    const cipher=(await get('PRAGMA cipher_version'))?.cipher_version;
    const sqlite=(await get('SELECT sqlite_version() AS version'))?.version;
    if (!versionAtLeast(cipher,[4,14,0]) || !versionAtLeast(sqlite,[3,51,3])) throw Error('SQLCIPHER_WAL_PATCH_REQUIRED');
    await get('SELECT count(*) AS tables FROM sqlite_master'); // forced decryption
    const integrity=await all('PRAGMA quick_check');
    if (integrity.length!==1 || Object.values(integrity[0])[0]!=='ok') throw Error('OFFLINE_DB_INTEGRITY_FAILED');
    if (create) {
      // Ensure the new DB has encrypted contents even before the schema is provisioned.
      await exec('CREATE TABLE pos_cipher_boot_v1 (version INTEGER NOT NULL); INSERT INTO pos_cipher_boot_v1 VALUES (1);');
    } else if ((await get('SELECT version FROM pos_cipher_boot_v1'))?.version!==1) {
      throw Error('OFFLINE_DB_FORMAT_UNRECOGNIZED');
    }
    const wal=await get('PRAGMA journal_mode=WAL');
    if (wal?.journal_mode!=='wal') throw Error('OFFLINE_DB_WAL_REQUIRED');
    await exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000; PRAGMA cipher_memory_security=ON;');
    if ((await get('PRAGMA synchronous'))?.synchronous!==2 ||
        (await get('PRAGMA foreign_keys'))?.foreign_keys!==1 ||
        (await get('PRAGMA temp_store'))?.temp_store!==2) throw Error('OFFLINE_DB_DURABILITY_REQUIRED');
    // Maintenance-only: engine must be quiesced/serialized by its caller. SQLCipher
    // exports to a *separately keyed* attached DB, never to a plaintext file.
    async function exportBackup(destination,backupKey) {
      if(!Buffer.isBuffer(backupKey)||backupKey.length!==32)throw Error('OFFLINE_BACKUP_KEY_REQUIRED');
      if(regularFile(destination)) throw Error('OFFLINE_BACKUP_EXISTS');
      fs.closeSync(fs.openSync(destination,'wx',0o600));
      let attached=false;
      try {
        await run('ATTACH DATABASE ? AS pos_backup KEY ?',[destination,"x'"+backupKey.toString('hex')+"'"]);
        attached=true;
        await get("SELECT sqlcipher_export('pos_backup') AS exported");
        await exec('DETACH DATABASE pos_backup');
        attached=false;
        // Opening with the destination key verifies encryption, marker, and
        // integrity; production recovery policy must retain a wrapped key.
        const check=await openEncryptedDb(destination,backupKey);
        await check.close();
      } catch {
        if(attached)await exec('DETACH DATABASE pos_backup').catch(()=>{});
        throw Error('OFFLINE_BACKUP_NOT_VERIFIED');
      }
    }
    return {run,get,all,exec,close,exportBackup,versions:{cipher,sqlite}};
  } catch {
    await close().catch(()=>{});
    throw Error('OFFLINE_DB_LOCKED_OR_INVALID'); // never leak SQL/key/contents
  }
}

// OS-backed wrapping for one installation. A missing, unreadable, or partial
// key+DB pair is preserved and never silently replaced. No store fallback.
async function openLocalEncryptedStore({directory,safeStorage,provision=false,platform=process.platform}) {
  const folder=fs.lstatSync(directory,{throwIfNoEntry:false});
  if (!folder) {
    if(!provision) throw Error('OFFLINE_ENROLLMENT_REQUIRED');
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
  } else if (!folder.isDirectory() || folder.isSymbolicLink()) throw Error('OFFLINE_STORAGE_UNSAFE_PATH');
  // Check native support before writing a key.
  requireDriver();
  const available=typeof safeStorage?.isAsyncEncryptionAvailable==='function' &&
    await safeStorage.isAsyncEncryptionAvailable();
  if (!available || typeof safeStorage.encryptStringAsync!=='function' ||
      typeof safeStorage.decryptStringAsync!=='function') throw Error('OFFLINE_OS_KEYSTORE_UNAVAILABLE');
  if (platform==='linux' && !['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(safeStorage.getSelectedStorageBackend?.()))
    throw Error('OFFLINE_OS_KEYSTORE_UNAVAILABLE');

  const filename=path.join(directory,'register.sqlite');
  const keyFile=path.join(directory,'register-key.wrap');
  const dbPresent=regularFile(filename);
  const keyPresent=regularFile(keyFile);
  for (const suffix of ['-wal','-shm','-journal']) {
    const sidecar=regularFile(filename+suffix);
    if (!dbPresent && sidecar) throw Error('OFFLINE_DB_IDENTITY_MISMATCH');
  }
  if (!!dbPresent!==!!keyPresent) throw Error('OFFLINE_DB_IDENTITY_MISMATCH');
  if (!dbPresent && !provision) throw Error('OFFLINE_ENROLLMENT_REQUIRED');
  if (dbPresent && provision) throw Error('OFFLINE_ALREADY_ENROLLED');
  let key;
  try {
    if (provision) {
      key=randomBytes(32);
      const wrapped=await safeStorage.encryptStringAsync(key.toString('hex'));
      if (!Buffer.isBuffer(wrapped) || wrapped.length<1) throw Error('OFFLINE_KEY_WRAP_FAILED');
      const fd=fs.openSync(keyFile,'wx',0o600);
      try { fs.writeFileSync(fd,wrapped); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      // Make the key file durable before creating its DB. An interrupted
      // enrollment is quarantined, never followed by a replacement database.
      if (platform!=='win32') {
        const dirFd=fs.openSync(directory,'r');
        try {fs.fsyncSync(dirFd);} finally {fs.closeSync(dirFd);}
      }
    } else {
      const decrypted=await safeStorage.decryptStringAsync(fs.readFileSync(keyFile));
      if (!decrypted || !/^[0-9a-f]{64}$/.test(decrypted.result) || decrypted.shouldReEncrypt)
        throw Error('OFFLINE_KEY_RECOVERY_REQUIRED');
      key=Buffer.from(decrypted.result,'hex');
    }
    return await openEncryptedDb(filename,key,{create:provision});
  } finally { key?.fill(0); }
}

module.exports={openEncryptedDb,openLocalEncryptedStore};

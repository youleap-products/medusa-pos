'use strict'
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: sleep } = require('node:timers/promises')
const origin = 'http://127.0.0.1:19993'
const name = 'youleap-pos-electron-102'
const volume = 'youleap-pos-electron-data-102'
const image = 'sha256:a33e51793b634b0255a49f9442eb89f06358c793df22cdbff6f2be4fb03b83bc'
const digest = 'ee16829e6ddbed13b3293fe865e9613690c6c743d0953192f151306d996619f6'
const mount = '/home/ubuntu/pos-data'
const error = code => { throw new Error(code) }
async function verify(file) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== digest) error('archive')
}
function ready() {
  return new Promise(resolve => {
    const req = http.get(origin + '/ready', {agent:false}, res => {
      if (res.statusCode !== 200 || !/^application\/json\b/i.test(res.headers['content-type']||'')) {
        res.destroy(); return resolve(false)
      }
      let body = ''
      res.on('error', () => resolve(false))
      res.on('data', chunk => { body += chunk; if(body.length > 512) { res.destroy(); resolve(false) } })
      res.on('end', () => {
        try {
          const data = JSON.parse(body)
          resolve(data.build === 'youleap-pos-unified' && data.mode === 'simulation')
        } catch { resolve(false) }
      })
    })
    const timer = setTimeout(() => req.destroy(new Error('timeout')), 3500)
    req.on('close', () => clearTimeout(timer))
    req.on('error', () => resolve(false))
  })
}
function validContainer(c) {
  const ports = c?.HostConfig?.PortBindings
  const p = ports?.['19993/tcp']
  const m = c?.Mounts
  return c?.Name === '/'+name && c.Image === image && c.HostConfig?.Privileged === false &&
    Object.keys(ports||{}).length===1 && p?.length===1 && p[0].HostIp==='127.0.0.1' && p[0].HostPort==='19993' &&
    m?.length===1 && m[0].Type==='volume' && m[0].Name===volume && m[0].Destination===mount &&
    c.Config?.Labels?.['com.youleap.pos']==='windows-lab-102'
}
async function docker(...args) {
  if(process.platform!=='win32') error('docker')
  const program = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files','Docker','Docker','resources','bin','docker.exe')
  if (!fs.existsSync(program)) error('docker')
  const env = { ...process.env }
  for(const key of Object.keys(env)) if(/^DOCKER_/i.test(key)) delete env[key]
  const {stdout} = await promisify(execFile)(program,['--host','npipe:////./pipe/docker_engine',...args],{
    windowsHide:true, env, timeout:args[0]==='load'?600000:args[0]==='info'?15000:90000,maxBuffer:2097152
  })
  return stdout.trim()
}
async function checkDocker(run=docker){
  return await run('info','--format','{{.OSType}}').catch(()=>null)==='linux'
}
function createService(file,run=docker,check=ready,validate=verify,wait=sleep) {
  async function inspect(){
    const found = await run('container','ls','-a','--filter','name=^/'+name+'$','--format','{{.Names}}')
    if(!found) return null
    if(found!==name) error('conflict')
    const c = JSON.parse(await run('container','inspect',name))[0]
    if(!validContainer(c)) error('conflict')
    return c
  }
  async function start(notify) {
    notify('docker')
    if(!await checkDocker(run)) error('docker')
    let c = await inspect()
    if(!c) {
      if(await run('image','inspect','--format','{{.Id}}',image).catch(()=>null)!==image) {
        notify('verify')
        try { await validate(file) } catch { error('archive') }
        notify('load')
        await run('load','--input',file)
        if(await run('image','inspect','--format','{{.Id}}',image)!==image) error('archive')
      }
      notify('create')
      await run('create','--pull=never','--platform','linux/amd64','--name',name,
        '--label','com.youleap.pos=windows-lab-102','--cap-drop','ALL','--security-opt','no-new-privileges',
        '--stop-timeout','60','-p','127.0.0.1:19993:19993','--mount','type=volume,source='+volume+',target='+mount,image)
      c = await inspect()
      if(!c) error('create')
    }
    if(!c.State.Running) await run('start',c.Id).catch(()=>error('port'))
    notify('warm')
    const end = Date.now()+900000
    while(Date.now()<end) {
      const current = await inspect()
      if(!current?.State?.Running || current.Id!==c.Id) error('stopped')
      if(await check()) return
      await wait(2000)
    }
    error('timeout')
  }
  async function stop() {
    const c=await inspect()
    if(c?.State?.Running) await run('stop','-t','60',c.Id)
  }
  return {start,stop}
}
module.exports = {checkDocker,origin,createService,ready,validContainer,verify,image,volume,name,digest}

// The host owns the practice server. The VM only uses its loopback forward.
function createForwardedService(check = ready) {
  return {
    async start(notify) {
      notify('vm-check');
      if (!await check()) throw Error('vm-unavailable');
    },
    async stop() {
      throw Error('vm-host-owned');
    },
  };
}
module.exports.createForwardedService = createForwardedService;

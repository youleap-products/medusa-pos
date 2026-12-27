'use strict'
const http=require('node:http'),path=require('node:path'),fs=require('node:fs')
const port=Number(process.env.POS_PREVIEW_PORT || 19885)
const localHosts=new Set(['127.0.0.1:'+port])
const apiPort=Number(process.env.POS_PRACTICE_PORT || 19886)
const backend='http://127.0.0.1:'+apiPort
const migration=require('./catalog-bridge.cjs')({practice:backend,fixturePort:Number(process.env.POS_FIXTURE_PORT || 19888),fixture:process.env.POS_CATALOG_FIXTURE!=='0',bridgeKeyPath:path.join(__dirname,'transfer/catalog-bridge-key')})
const root=path.resolve(__dirname,'../../dist')
const deskDir=path.resolve(__dirname,'../desk')
const transfer=path.resolve(__dirname,'transfer')
if(!fs.existsSync(path.join(root,'index.html')))throw Error('Run bash practice/build-web.sh first')
const sample=JSON.parse(fs.readFileSync(path.join(transfer,'seed.json')))
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.ico':'image/x-icon','.ttf':'font/ttf','.woff':'font/woff','.woff2':'font/woff2'}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function ready(){
 for(let i=0;i<180;i++){
  try {if((await fetch(backend+'/health',{signal:AbortSignal.timeout(2000),redirect:'error'})).ok)return}catch{}
  await delay(1000)
 }
 throw Error('Local Medusa did not become ready')
}
function json(res,data){res.setHeader('Content-Type',types['.json']);res.end(JSON.stringify(data))}
function fail(res,status){if(!res.headersSent)res.statusCode=status;res.end()}
async function handle(req,res){
 res.setHeader('Cache-Control','private, no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Referrer-Policy','same-origin')
 res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'")
 if(!localHosts.has(req.headers.host))return fail(res,403)
 const origin='http://'+req.headers.host
 if(req.headers.origin && req.headers.origin!==origin)return fail(res,403)
 const url=new URL(req.url,origin)
 if(url.origin!==origin)return fail(res,403)
 const p=url.pathname
 if(p==='/ready' && req.method==='GET'){
   const ok=(await fetch(backend+'/health',{redirect:'error',signal:AbortSignal.timeout(2000)})).ok
   return ok?json(res,{build:'youleap-pos-unified',mode:'simulation'}):fail(res,503)
 }
 if(req.headers['sec-fetch-site']==='cross-site')return fail(res,403)
 if(req.method!=='GET'&&req.headers.origin!==origin)return fail(res,403)
 if(p.startsWith('/migrationtest/'))return migration(req,res,url)
 if(p==='/desk/session'&&req.method==='POST'){
   if(req.headers['x-pos-local']!=='demo')return fail(res,403)
   const email='clerk@example.invalid'
   const response=await fetch(backend+'/auth/user/emailpass',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:fs.readFileSync(path.join(transfer,'private-test-pass'),'utf8').trim()})})
   if(!response.ok)return fail(res,503)
   const {token}=await response.json()
   if(!token)return fail(res,503)
   return json(res,{apiKey:token,userEmail:email,medusaUrl:origin,region_id:sample.region,sales_channel_id:sample.channel,stock_location_id:sample.location})
 }
 if(p==='/admin/pos-demo-catalog-import')return fail(res,403)
 if(p.startsWith('/admin/')||p.startsWith('/auth/')){
   const headers={accept:'application/json'}
   for(const key of ['authorization','content-type','x-pos-demo-session','x-pos-terminal-attempt','x-pos-review-key','x-pos-review-location','x-pos-review-attempt']){
     if(req.headers[key])headers[key]=req.headers[key]
   }
   const forward=http.request({hostname:'127.0.0.1',port:apiPort,path:p+url.search,method:req.method,headers},reply=>{
     res.statusCode=reply.statusCode
     if(reply.headers['content-type'])res.setHeader('Content-Type',reply.headers['content-type'])
     reply.pipe(res)
   })
   forward.on('error',()=>fail(res,502))
   req.pipe(forward)
   return
 }
 if(req.method!=='GET')return fail(res,405)
 const desk={'/local':'start.html','/desk/enter.js':'enter.js','/desk/scanner':'scanner.html','/desk/labels.png':'labels.png'}
 let file
 if(Object.hasOwn(desk,p))file=path.join(deskDir,desk[p])
 else{
   const candidate=path.resolve(root,'.'+decodeURIComponent(p))
   if(candidate!==root&&!candidate.startsWith(root+'/'))return fail(res,403)
   file=[candidate,candidate+'.html',root+'/index.html'].find(f=>fs.statSync(f,{throwIfNoEntry:false})?.isFile())
 }
 const ext=path.extname(file)
 res.setHeader('Content-Type',types[ext]||'application/octet-stream')
 if(ext==='.html'&&file.startsWith(root+'/')){
   const html=fs.readFileSync(file,'utf8')
   return res.end(html.replace('</head>','<style>body #root{height:calc(100% - 26px)}.labtop{height:26px;display:flex;justify-content:center;align-items:center;gap:18px;font:600 13px system-ui,sans-serif;color:#fff;background:#1e3450}.labtop a{color:#fff}</style></head>').replace(/<body[^>]*>/,'$&<div class="labtop" dir="rtl" lang="he">Youleap · סביבת תרגול מקומית · ללא חיוב אמיתי<a href="/desk/scanner" target="_blank" rel="noopener">בדיקת סורק</a><a href="/local">כניסה מחדש</a></div>'))
 }
 fs.createReadStream(file).on('error',()=>fail(res,404)).pipe(res)
}
ready().then(()=>http.createServer((req,res)=>{handle(req,res).catch(()=>fail(res,503))}).listen(port,'127.0.0.1',()=>console.log('Youleap POS preview listening on '+port))).catch(e=>{console.error(e.message);process.exitCode=1})

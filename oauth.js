import {registerClient,startAuthorization,exchangeAuthorization} from '@modelcontextprotocol/sdk/client/auth.js'
import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,dirname} from 'node:path'

const store=join(homedir(),'.more-t3-code','oauth.dpapi')
const scope='orchestration:read orchestration:operate'
function ps(script,input='') {
  return new Promise((resolve,reject)=>{
    const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';"+script],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    let result=''
    const fail=()=>reject(Error('windows_oauth_helper_failed'))
    p.stdout.setEncoding('utf8')
    p.stdout.on('data',b=>{result+=b})
    p.on('error',fail)
    p.on('close',code=>code?fail():resolve(result.trim()))
    p.stdin.on('error',fail)
    p.stdin.end(input)
  })
}
export async function dpapi(data,decrypt=false) {
  return ps("Add-Type -AssemblyName System.Security;$x=[Console]::In.ReadToEnd();"+
    (decrypt?"$b=[Convert]::FromBase64String($x);[Console]::Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))":
    "$b=[Text.Encoding]::UTF8.GetBytes($x);[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')))"),data)
}
export async function discover() {
  if(process.platform!=='win32') throw Error('windows_oauth_required')
  const raw=await ps("if($env:T3CODE_CLI_PATH){& $env:T3CODE_CLI_PATH mcp url --json}else{& t3.cmd mcp url --json}")
  const url=new URL(JSON.parse(raw).url)
  if(url.protocol!=='https:'||!url.hostname.endsWith('.t3coderelay.com')||
    url.pathname!=='/mcp'||url.username||url.password||url.search||url.hash||url.port)
    throw Error('unsupported_t3_endpoint')
  return url
}
async function strictFetch(input,init) {
  return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(15000)})
}
export async function metadataFor(url) {
  const [r,m]=await Promise.all(['/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-authorization-server']
    .map(async path=>(await strictFetch(new URL(path,url))).json()))
  if(r.resource!==url.href||!r.authorization_servers.includes(url.origin)||m.issuer!==url.origin||
    !m.code_challenge_methods_supported.includes('S256')||
    !['registration_endpoint','authorization_endpoint','token_endpoint'].every(k=>new URL(m[k]).origin===url.origin))
    throw Error('oauth_metadata_mismatch')
  return m
}
export async function cached() {
  let blob
  try {blob=await readFile(store,'utf8')} catch(e) {if(e.code==='ENOENT') return null;throw e}
  const url=await discover()
  const data=JSON.parse(await dpapi(blob,true))
  if(data.endpoint!==url.href||Date.now()+10000>=data.expiry) throw Error('oauth_login_required')
  return {url,token:data.access}
}
export function callback(url,state,issuer) {
  if(url.pathname!=='/callback'||url.searchParams.get('state')!==state) return null
  if(url.searchParams.get('iss')!==issuer||url.searchParams.has('error')||!url.searchParams.get('code'))
    throw Error('oauth_denied_or_invalid_issuer')
  return url.searchParams.get('code')
}
let active=false
async function persist(url,t) {
  const expiry=t.expires_in==null?Number.MAX_SAFE_INTEGER:Date.now()+1000*t.expires_in
  const encrypted=await dpapi(JSON.stringify({endpoint:url.href,access:t.access_token,expiry}))
  await mkdir(dirname(store),{recursive:true})
  const tmp=store+'.'+randomBytes(10).toString('hex')
  await writeFile(tmp,encrypted,{flag:'wx',mode:0o600})
  await rename(tmp,store)
}
export async function login({resolveUrl=discover,openBrowser=href=>ps('Start-Process -FilePath ([Console]::In.ReadToEnd())',href),save=persist}={}) {
  if(active) throw Error('oauth_pending')
  active=true
  const state=randomBytes(32).toString('hex')
  const server=createServer()
  let timer
  try {
    const url=await resolveUrl(),metadata=await metadataFor(url)
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
    const redirectUrl='http://127.0.0.1:'+server.address().port+'/callback'
    const clientInformation=await registerClient(url.origin,{metadata,fetchFn:strictFetch,clientMetadata:{
      client_name:'More T3 Code Tools',redirect_uris:[redirectUrl],grant_types:['authorization_code'],
      response_types:['code'],token_endpoint_auth_method:'none'}})
    const {authorizationUrl,codeVerifier}=await startAuthorization(url.origin,
      {metadata,clientInformation,redirectUrl,scope,state,resource:url})
    const code=await new Promise((ok,fail)=>{
      timer=setTimeout(()=>fail(Error('oauth_timeout')),300000)
      server.on('request',(req,res)=>{
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Referrer-Policy','no-referrer')
        try {
          const value=req.method==='GET'&&req.headers.host===new URL(redirectUrl).host&&
            callback(new URL(req.url,redirectUrl),state,url.origin)
          if(!value) return res.writeHead(400).end('Invalid callback')
          res.end('Response received. Return to T3 Code for verification.')
          ok(value)
        } catch(e) {res.writeHead(400).end('Authorization failed');fail(e)}
      })
      openBrowser(authorizationUrl.href).catch(fail)
    })
    const t=await exchangeAuthorization(url.origin,{metadata,clientInformation,authorizationCode:code,
      codeVerifier,redirectUri:redirectUrl,resource:url,fetchFn:strictFetch})
    if(t.token_type.toLowerCase()!=='bearer'||!t.access_token) throw Error('oauth_token_invalid')
    await save(url,t)
    return {status:'authorized'}
  } finally {active=false;clearTimeout(timer);server.close()}
}

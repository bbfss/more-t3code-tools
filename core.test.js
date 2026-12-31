import test from 'node:test'
import assert from 'node:assert/strict'
import {select,route} from './route.js'
import {family} from './family.js'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const machine={cpuUsedPercent:25,cpuCount:8,memoryAvailableGb:4,memoryTotalGb:8}
const row={sampledAt:100000,environmentId:'a',projectId:'p',compatible:true,status:'reachable',machine}
test('auto filters and priority',()=>{
  for(const change of [{weight:0},{compatible:false},{sampledAt:84999},{status:'offline'},
    ...[{cpuUsedPercent:null},{cpuUsedPercent:95},{memoryAvailableGb:.4}].map(m=>({machine:{...machine,...m}}))])
    assert.equal(select([{...row,...change}],100000),undefined)
  assert.equal(select([row,{...row,weight:100,alwaysOn:false}],100000).score,150)
})
for(const local of [true,false]) test('async target local='+local,async()=>{
  const calls=[]
  const call=async(name,args)=>{
    calls.push([name,args])
    return {t3_environment_links:{environmentId:'a',links:[{environmentId:'b',status:'reachable',access:'auto'}]},
      t3_environment_read:{machine},orchestrator_capabilities:{inheritedProviderInstanceId:'session',inheritedModel:'test-model',providers:[
        {providerInstanceId:'session',canRunChildTask:true,models:[{id:'test-model'}]}]},
      t3_thread_list:{projectId:'p',currentThreadId:'root'},t3_project_list:{projects:[{id:'p'}]},
      delegate_task:{taskId:'test',status:'starting'}}[name]
  }
  const config={a:{projectId:'p',weight:local?50:0},b:{projectId:'p',weight:local?0:50}}
  assert.equal((await route(call,config,{task:'x'})).status,'preview')
  assert(!calls.some(([n])=>n==='delegate_task'))
  await route(call,config,{task:'x',dryRun:false,clientRequestId:'one'})
  const [n,args]=calls.at(-1)
  assert.equal(n,'delegate_task')
  assert.equal(args.mode,'async')
  assert.deepEqual(args.target,local?{}:{environmentId:'b',projectId:'p'})
  assert.equal(args.target.environmentId,local?undefined:'b')
})
const root={environmentId:'a',threadId:'1'}
function fixture(fail){
  const ops=[],saved=new Map()
  const send=async({action,threadId:t,environmentId:e})=>{
    const base={environmentId:e,threadId:t}
    if(action==='preview') return {...base,remote:t==='3'?[]:[{environmentId:e+'b',threadId:String(+t+1)}],
      required:fail==='git'?['worktree']:[],children:fail==='race'&&ops.includes('children1')?['new']:[]}
    ops.push(action+t)
    return {...base,status:action==='schedule'?'scheduled_detached_delete':'completed',
      nativeVerified:fail!=='native',threadId:fail==='id'?'other':t}
  }
  const log={read:x=>saved.get(x.threadId),save:(x,r)=>saved.set(x.threadId,r)}
  return {ops,run:async(dryRun=false)=>{
    const {plans}=await family(root,send,{dryRun:true},log)
    if(fail==='changed') plans.at(-1).children.push('other')
    return family(root,send,{dryRun,approvedPlans:plans},log)
  }}
}
test('remote postorder, parent scheduled last',async()=>{
  const f=fixture()
  await f.run(true);assert.deepEqual(f.ops,[])
  await f.run()
  assert.deepEqual(f.ops,['children3','remote3','children2','remote2','children1','schedule1'])
})
for(const reason of ['native','id','git','race','changed']) test('preserve root on '+reason,async()=>{
  const f=fixture(reason)
  await assert.rejects(f.run())
  assert(!f.ops.includes('schedule1'))
})
test('stdio discovery and fail closed',async()=>{
  const c=new Client({name:'test',version:'1'})
  await c.connect(new StdioClientTransport({command:process.execPath,args:['server.js'],env:{...process.env,T3_MCP_URL:'https://invalid.invalid/',T3CODE_THREAD_ID:''}}))
  try {
    assert.equal((await c.listTools()).tools.length,10)
    for(const [name,args] of [['auto_delegate',{task:'test'}],['deletefamily',{threadId:'other'}]])
      assert.equal((await c.callTool({name,arguments:args})).isError,true)
  } finally {await c.close()}
})

import {callback,dpapi} from './oauth.js'
test('OAuth callback rejects wrong state, issuer, denial and missing code',()=>{
  const origin='https://example.test'
  const read=query=>callback(new URL('/callback?'+query,origin),'expected',origin)
  assert.equal(read('state=wrong&code=fake'),null)
  assert.throws(()=>read('state=expected&iss=https://other.test&code=fake'))
  assert.throws(()=>read('state=expected&iss=https://example.test&error=access_denied'))
  assert.throws(()=>read('state=expected&iss=https://example.test'))
  assert.equal(read('state=expected&iss=https://example.test&code=fake'),'fake')
})
test('Windows DPAPI round trip',{skip:process.platform!=='win32'},async()=>{
  const cipher=await dpapi('sample-data')
  assert(!cipher.includes('sample-data'))
  assert.equal(await dpapi(cipher,true),'sample-data')
})
import {login} from './oauth.js'
import {createHash} from 'node:crypto'
test('OAuth registration, loopback callback, PKCE exchange and redacted result',async t=>{
  const original=globalThis.fetch
  const issuer='https://example.test'
  const url=new URL('/mcp',issuer)
  let challenge,stored=false
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const dest=new URL(input)
    assert.equal(dest.origin,issuer)
    if(dest.pathname.includes('protected-resource')) return Response.json({
      resource:url.href,authorization_servers:[issuer]})
    if(dest.pathname.includes('authorization-server')) return Response.json({issuer,
      authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',
      registration_endpoint:issuer+'/register',response_types_supported:['code'],
      code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']})
    if(dest.pathname==='/register') return Response.json({...JSON.parse(init.body),client_id:'test'},{status:201})
    assert.equal(dest.pathname,'/token')
    const body=new URLSearchParams(init.body)
    assert.equal(body.get('code'),'fixture')
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),challenge)
    return Response.json({access_token:'dummy',token_type:'Bearer',expires_in:60})
  })
  const result=await login({resolveUrl:async()=>url,openBrowser:async href=>{
    const params=new URL(href).searchParams
    challenge=params.get('code_challenge')
    const dest=new URL(params.get('redirect_uri'))
    assert.equal(dest.hostname,'127.0.0.1')
    dest.search=new URLSearchParams({code:'fixture',state:params.get('state'),iss:issuer})
    const r=await original(dest)
    assert.equal(r.status,200)
  },save:async(u,tokens)=>{stored=u.href===url.href&&tokens.access_token==='dummy'}})
  assert.deepEqual(result,{status:'authorized'})
  assert(stored)
})
import {discoverDevices,prepare,mergeLoad} from './native.js'
const registry={a:{projectId:'p'},b:{projectId:'q'}}
const live=discoverDevices('a',registry,()=>[{environmentId:'b',status:'reachable',urls:['private'],access:'auto'}])
const context={projectId:'p',environmentId:'a',rows:[row,{...row,environmentId:'b',projectId:'q',machine:{...machine,cpuCount:16}}]}
const args={context,task:'sample',clientRequestId:'request',dryRun:false}
test('native bridge returns a single unsubmitted request, never leaks link URLs',()=>{
  assert(!JSON.stringify(live).includes('private'))
  const r=prepare(registry,'a',live,args,100000)
  assert.equal(r.submitted,false)
  assert.deepEqual(r.next.arguments.target,{environmentId:'b',projectId:'q'})
  assert.equal(r.next.arguments.clientRequestId,'request')
  assert.equal(r.next.arguments.mode,'async')
  const local=prepare(registry,'a',live,{...args,environmentId:'a'},100000)
  assert.deepEqual(local.next.arguments.target,{})
  assert(!('projectId' in local.target))
})
test('native bridge rejects stale snapshots, mismatched projects and unknown remote links',()=>{
  assert.throws(()=>prepare(registry,'a',live,args,120000),/no_compatible_target/)
  assert.throws(()=>prepare(registry,'b',live,args,100000),/source_project_mismatch/)
  assert.throws(()=>prepare(registry,'a',discoverDevices('a',registry,()=>{throw Error()}),{...args,environmentId:'b'},100000))
  assert.throws(()=>prepare(registry,'a',live,{...args,clientRequestId:''},100000))
})
test('native preparation exposes an explicit login recovery signal instead of treating it as quota exhaustion',()=>{
  const context={
    projectId:'p',environmentId:'a',sourceBound:true,accountMode:'auto',
    account:{driverKind:'mock',model:'tiny',options:{speed:'fast'}},
    loginRequired:[{environmentId:'a',providerInstanceId:'revoked',reason:'authorization_revoked'}],
    rows:[{environmentId:'a',projectId:'p',status:'reachable',compatible:false,
      loginRequired:[{providerInstanceId:'revoked',reason:'authorization_revoked'}]}]
  }
  const r=prepare({a:{projectId:'p'}},'a',discoverDevices('a',{a:{projectId:'p'}},()=>[]),
    {context,task:'read',dryRun:true})
  assert.equal(r.status,'login_required')
  assert.equal(r.submitted,false)
  assert.deepEqual(r.loginRequired,[{
    environmentId:'a',providerInstanceId:'revoked',reason:'authorization_revoked'
  }])
  assert(!r.next)
})
test('native preparation blocks a pinned channel whose provider is marked for login recovery',()=>{
  const registry={a:{projectId:'p'}}
  const context={
    projectId:'p',environmentId:'a',sourceBound:true,accountMode:'inherit',
    overrides:{driverKind:'mock',providerInstanceId:'revoked',model:'tiny',options:{speed:'fast'}},
    loginRequired:[{environmentId:'a',providerInstanceId:'revoked',reason:'authorization_revoked'}],
    rows:[{environmentId:'a',projectId:'p',status:'reachable',compatible:true,
      providerInstanceIds:['revoked']}]
  }
  const r=prepare(registry,'a',discoverDevices('a',registry,()=>[]),
    {context,task:'read',dryRun:false,clientRequestId:'pinned'})
  assert.equal(r.status,'login_required')
  assert.equal(r.submitted,false)
  assert(!r.next)
})
test('remote metrics remain distinct from process coverage',()=>{
  const r=mergeLoad('a',[{environmentId:'a',processes:[]},{environmentId:'b',error:'snapshot_unavailable'}],context,registry,100000)
  assert.equal(r.devices[1].cpuCount,16)
  assert.equal(r.devices[1].processError,'processes_unavailable')
  assert.equal(r.partial,true)
})
import {prepareProcessProbe} from './native.js'
test('process probe is scoped, bounded, and cannot dispatch itself',()=>{
  const r=prepareProcessProbe(registry,'a',live,context,'b',5,100000)
  assert.equal(r.submitted,false)
  assert.deepEqual(r.next.arguments.target,{environmentId:'b',projectId:'q'})
  assert.match(r.next.arguments.task,/pid=,rss=,comm=/)
  assert.throws(()=>prepareProcessProbe(registry,'a',live,context,'b',31,100000))
  assert.throws(()=>prepareProcessProbe(registry,'a',live,context,'a',5,100000))
  assert.throws(()=>prepareProcessProbe(registry,'a',live,context,'b',5,120000))
})

import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
const collect=runInNewContext(readFileSync('skills/more-t3code-dashboard/context.js','utf8')+'\ncollectContext')
function host(provider,model,source={inheritedProviderInstanceId:'parent',inheritedModel:'alpha'}) {
  return async (name,params={})=>{
    switch(name) {
      case 'devices': return live
      case 't3_environment_links': return {environmentId:'a',links:[live.devices[1]]}
      case 't3_thread_list': return {currentThreadId:'root',projectId:'p'}
      case 't3_project_list': return {projects:[{id:'q'}]}
      case 't3_environment_read': return {machine}
      case 'orchestrator_capabilities':
        if(!params.search) return source
        return {inheritedProviderInstanceId:'other',inheritedModel:'beta',providers:[
          {providerInstanceId:provider,canRunChildTask:true,models:[{id:model,
            options:[{id:'reasoningEffort',values:['high']}]}]}]}
      default: assert.fail(name)
    }
  }
}
async function sample(call,override) {
  const tools=new Proxy({},{get:(_,name)=>async params=>({
    structuredContent:await call(name.split('__').at(-1),params)
  })})
  return JSON.parse(JSON.stringify(await collect(tools,override)))
}
test('skill and bridge use the originating session, including explicit user choices',async()=>{
  for(const overrides of [undefined,{providerInstanceId:'other',model:'beta',options:{reasoningEffort:'high'}}]) {
    const call=host(overrides?.providerInstanceId??'parent',overrides?.model??'alpha')
    const ctx=await sample(call,overrides)
    assert.equal(ctx.rows.filter(r=>r.compatible).length,2)
    const expected={environmentId:'b',projectId:'q',...overrides}
    assert.deepEqual(prepare(registry,'a',live,{...args,context:ctx,environmentId:'b'}).next.arguments.target,expected)
    assert.deepEqual(prepareProcessProbe(registry,'a',live,ctx,'b',3).next.arguments.target,expected)
    assert.deepEqual((await route(call,registry,{task:'x',environmentId:'b',overrides})).target,expected)
  }
})
test('missing inheritance, other accounts and wrong models cannot silently reroute',async()=>{
  for(const call of [host('other','alpha'),host('parent','beta'),host('parent','alpha',{})]) {
    const ctx=await sample(call)
    assert.equal(ctx.rows.length,2)
    assert(ctx.rows.every(r=>!r.compatible))
    assert.throws(()=>prepare(registry,'a',live,{...args,context:ctx}),/no_compatible_target/)
    assert.throws(()=>prepareProcessProbe(registry,'a',live,ctx,'b',5),/no_compatible_target/)
    await assert.rejects(route(call,registry,{task:'x'}),/no_compatible_target/)
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,writeFileSync,existsSync,rmSync,chmodSync} from 'node:fs'
import {execFile,execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {createFrameReader,refreshT3Limits,readPeerLimits} from './cleanup/ws-rpc.js'
import {remoteAccountSnapshot} from './accounts.js'
import {runInNewContext} from 'node:vm'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {discoverDevices,prepare,mergeLoad,loadIds,prepareProcessProbe} from './native.js'
import {select,route} from './route.js'
import {monitorDir,snapshot,tokens} from './monitor.js'
import {root,installSkills,registration,skills} from './install.js'
import {collectContext} from './skills/more-t3code-dashboard/context.js'

const ids=['desk','mini','server','lab-a','lab-b']
const key='example.test/team/tool'
const project=(id,canonicalKey=key)=>({id,title:'Work',repositoryIdentity:{canonicalKey}})
const metrics={cpuCount:8,cpuUsedPercent:10,memoryAvailableGb:8,memoryTotalGb:16}
const cap={providerInstanceId:'demo',driverKind:'mock',canRunChildTask:true,canRunCrossProviderChildTask:true,
  models:[{id:'tiny',options:[{id:'speed',values:['fast',false]}]}]}
const baseConfig=Object.fromEntries(ids.slice(0,3).map(id=>[id,{projectId:'p-'+id}]))
const task={task:'Read only',clientRequestId:'fixture',dryRun:false}

function fixture({config={},local=ids[0],members=ids,change=()=>{},cli=true}={}) {
  const links=members.filter(id=>id!==local).map(environmentId=>({
    environmentId,label:'Device',status:'reachable',access:'auto',urls:['private-url'],lastError:'private-message'
  }))
  const state={links,config,local,calls:[],thread:{projectId:'p-'+local,currentThreadId:'root'},
    source:{inheritedProviderInstanceId:'demo',inheritedModel:'tiny',inheritedOptions:[{id:'speed',value:'fast'}],
      providers:[structuredClone(cap)]},
    projects:Object.fromEntries(members.map(id=>[id,[[project('p-'+id)]]])),
    providers:Object.fromEntries(members.map(id=>[id,[structuredClone(cap)]])),
    machines:Object.fromEntries(members.map((id,i)=>[id,{...metrics,cpuCount:8+i,extra:'private-metric'}]))
  }
  change(state)
  const inventory=discoverDevices(local,config,()=>{if(!cli) throw Error('no_cli');return state.links})
  async function call(name,args={}) {
    state.calls.push([name,args])
    const id=args.environmentId??local
    if(state.reject?.(name,id)) throw Error('unavailable')
    switch(name) {
      case 'devices': return inventory
      case 'account_snapshot': return {environmentId:id,checkedAt:new Date().toISOString(),accounts:[]}
      case 't3_environment_links': return {environmentId:local,links:state.links}
      case 't3_thread_list': return state.thread
      case 'orchestrator_capabilities': return args.search?{providers:state.providers[id]}:state.source
      case 't3_project_list': {
        const pages=state.projects[id],i=args.cursor??0
        return {projects:pages[i],nextCursor:state.cycle?0:i+1<pages.length?i+1:null}
      }
      case 't3_environment_read': return {environmentId:state.wrongMachine??id,machine:state.machines[id]}
      default: assert.fail('Unexpected action '+name)
    }
  }
  const tools=new Proxy({},{get:(_,name)=>async params=>({structuredContent:await call(name.split('__').at(-1),params)})})
  return {state,inventory,tools,call,collect:(id,overrides={})=>collectContext(tools,overrides,{environmentId:id}),
    native:(context,environmentId)=>prepare(config,local,inventory,{...task,context,environmentId}),
    bridge:(environmentId,overrides)=>route(call,config,{task:task.task,environmentId,overrides})}
}

test('first use with one device and no mappings needs no project search or alternate account',async()=>{
  const f=fixture({members:['desk']})
  const ctx=await f.collect()
  assert.equal(ctx.rows.length,1)
  assert.equal(ctx.rows[0].projectMatch,'current')
  assert.deepEqual(f.native(ctx).target,{})
  assert.deepEqual((await f.bridge()).target,{})
  assert(!f.state.calls.some(([n])=>n==='t3_project_list'||n==='delegate_task'))
})

for(const id of ids) test('five-device routing from a fresh installation to '+id,async()=>{
  const f=fixture()
  const ctx=await f.collect(id)
  const target=id==='desk'?{}:{environmentId:id,projectId:'p-'+id}
  assert.equal(ctx.rows.length,1)
  assert.equal(ctx.rows[0].environmentId,id)
  const plan=f.native(ctx)
  assert.deepEqual(plan.target,target)
  assert.equal(plan.submitted,false)
  assert.deepEqual(plan.next.arguments.target,target)
  assert.deepEqual((await f.bridge(id)).target,target)
  if(id!=='desk') assert.deepEqual(prepareProcessProbe({},'desk',f.inventory,ctx,id,5).target,target)
  assert(f.state.calls.every(([n,args])=>!args.environmentId||args.environmentId===id))
  assert(!f.state.calls.some(([n])=>n==='delegate_task'))
  assert(!/private-|example\.test/.test(JSON.stringify(ctx)))
})

for(const best of ['lab-a','lab-b']) test('legacy pins plus automatic selection of '+best,async()=>{
  const f=fixture({config:baseConfig,change:s=>{s.machines[best].cpuCount=32}})
  const ctx=await f.collect()
  assert.equal(ctx.rows.length,5)
  assert.equal(ctx.rows.filter(r=>r.compatible).length,5)
  assert.deepEqual(ctx.rows.map(r=>r.projectMatch),['current','configured','configured','repository','repository'])
  assert.equal(f.native(ctx).environmentId,best)
  assert.equal((await f.bridge()).environmentId,best)
  for(const id of ids) assert.equal(f.native(ctx,id).environmentId,id)
})

test('either new device can be the source, with independent IDs and directories',async()=>{
  for(const local of ids.slice(-2)) {
    const f=fixture({local,config:baseConfig})
    const ctx=await f.collect()
    assert.equal(ctx.rows.filter(r=>r.compatible).length,5)
    assert.deepEqual(f.native(ctx,local).target,{})
    assert.equal(f.native(ctx,'desk').projectId,'p-desk')
    assert.equal((await f.bridge('mini')).projectId,'p-mini')
  }
})

test('legacy explicit project pairs work for non-Git workspaces with unrelated titles',async()=>{
  const f=fixture({config:baseConfig,change:s=>{
    s.projects.desk=[[{id:'p-desk',title:'Primary'}]]
    s.projects.mini=[[{id:'other',title:'Primary'}],[{id:'p-mini',title:'Secondary'}]]
  }})
  const ctx=await f.collect()
  assert.equal(f.native(ctx,'mini').projectId,'p-mini')
  assert.equal((await f.bridge('mini')).projectId,'p-mini')
  assert.throws(()=>f.native(ctx,'lab-a'),/no_compatible_target/)
  assert.equal(ctx.rows.find(r=>r.environmentId==='lab-b').reason,'project_unmapped')
})

test('a unique, active repository identity wins across pages, never a title or a path',async()=>{
  const f=fixture({change:s=>{
    s.projects.desk=[[project('irrelevant','other')],[project('p-desk')]]
    s.projects['lab-a']=[[{...project('first','other'),workspaceRoot:'same-folder'},
      {...project('gone'),deletedAt:'past'}],[{...project('archive'),archivedAt:'past'},project('second')]]
  }})
  const ctx=await f.collect('lab-a')
  assert.equal(f.native(ctx).projectId,'second')
  assert.equal((await f.bridge('lab-a')).projectId,'second')
  assert.equal(f.state.calls.filter(([n,p])=>n==='t3_project_list'&&p.cursor===1).length,4)
})

const unsafe=[
  ['same title, path or project id alone',s=>{s.projects.mini=[[{id:'p-desk',title:'Work',workspaceRoot:'/workspace'}]]}],
  ['duplicate repository on later page',s=>s.projects.mini.push([project('other')])],
  ['same upstream, different fork',s=>{s.projects.mini[0][0].repositoryIdentity.origin={canonicalKey:'another'}}],
  ['local repository identity absent',s=>{delete s.projects.desk[0][0].repositoryIdentity}],
  ['archived destination',s=>{s.projects.mini[0][0].archivedAt='past'}],
  ['deleted destination',s=>{s.projects.mini[0][0].deletedAt='past'}],
  ['project list permission denied',s=>{s.reject=n=>n==='t3_project_list'}],
  ['cursor loop',s=>{s.cycle=true}],
  ['read-only link',s=>{s.links[0].access='read-only'}],
  ['unrecognized access',s=>{s.links[0].access='unexpected'}],
  ['missing access',s=>{delete s.links[0].access}],
  ['offline',s=>{s.links[0].status='unreachable'}],
  ['expired link',s=>{s.links[0].expiresAt='2001-01-01T00:00:00Z'}],
  ['wrong provider instance',s=>{s.providers.mini[0].providerInstanceId='other'}],
  ['different driver',s=>{s.providers.mini[0].driverKind='other'}],
  ['no delegation privilege',s=>{s.providers.mini[0].canRunChildTask=false}],
  ['duplicate provider',s=>s.providers.mini.push(structuredClone(cap))],
  ['wrong model',s=>{s.providers.mini[0].models[0].id='other'}],
  ['unsupported inherited setting',s=>{s.providers.mini[0].models[0].options=[]}],
  ['missing model inventory',s=>{s.reject=(n,id)=>n==='orchestrator_capabilities'&&id==='mini'}],
  ['missing session settings',s=>{s.source={}}],
  ['no bound thread',s=>{s.thread.currentThreadId=null}],
  ['wrong machine response',s=>{s.wrongMachine='server'}],
  ['unreadable machine',s=>{s.reject=(n,id)=>n==='t3_environment_read'&&id==='mini'}],
  ['invalid machine fields',s=>{s.machines.mini.memoryAvailableGb='NaN'}]
]
for(const [name,change] of unsafe) test('explicit device stops on '+name,async()=>{
  const f=fixture({change})
  const ctx=await f.collect('mini')
  assert(!ctx.rows[0].compatible)
  assert.throws(()=>f.native(ctx),/no_compatible_target|source_project_mismatch/)
  await assert.rejects(f.bridge('mini'),/no_compatible_target|source_project_mismatch/)
  assert(!f.state.calls.some(([n])=>n==='delegate_task'))
})

test('an explicit choice stays pinned through load, ranking and preparation',async()=>{
  const f=fixture()
  const ctx=await f.collect('lab-a')
  assert.throws(()=>f.native(ctx,'lab-b'),/target_mismatch/)
  assert.throws(()=>loadIds('desk',f.inventory,{context:ctx,environmentId:'mini'}),/target_mismatch/)
  assert.deepEqual(loadIds('desk',f.inventory,{all:true,context:ctx}),['lab-a'])
  assert.deepEqual(loadIds('desk',f.inventory,{all:true,environmentId:'lab-b'}),['lab-b'])
  assert.throws(()=>f.native(ctx,''),/target_mismatch/)
  await assert.rejects(f.collect('  '),/invalid_environment/)
  const full=await f.collect()
  assert.equal(select(full.rows,Date.now(),'mini').environmentId,'mini')
  assert.equal(select(full.rows,Date.now(),'missing'),undefined)
  assert.equal(select(full.rows.map(r=>({...r,access:'read-only'}))),undefined)
  const unknown=await f.collect('not-linked')
  assert.throws(()=>f.native(unknown),/no_compatible_target/)
  await assert.rejects(f.bridge('not-linked'),/no_compatible_target/)
})

test('unverified CLI links never authorize a remote request, but metrics survive',async()=>{
  const f=fixture({cli:false})
  const ctx=await f.collect()
  assert.equal(f.inventory.source,'configuration')
  assert.equal(ctx.rows.length,5)
  assert(ctx.rows.every(r=>r.machine))
  assert.equal(ctx.rows.filter(r=>r.compatible).length,1)
  assert.throws(()=>f.native(ctx,'lab-a'),/no_compatible_target/)
  assert.deepEqual(loadIds('desk',f.inventory,{context:ctx,all:true}),ids)
  const rows=ids.map(environmentId=>({environmentId,error:'snapshot_unavailable'}))
  const load=mergeLoad('desk',rows,ctx,{},Date.now())
  assert(load.partial)
  assert(load.devices.every(r=>r.cpuCount>0&&r.processError==='processes_unavailable'))
  assert.throws(()=>mergeLoad('desk',rows,ctx,{},Date.now()+20000),/snapshot_unavailable/)
  assert.throws(()=>loadIds('mini',f.inventory,{context:ctx}),/source_project_mismatch/)
})

test('unbound identity, duplicate links and malformed CLI data do not become live targets',()=>{
  const links=[{environmentId:'mini',status:'reachable',access:'auto'}]
  let called=false
  const unbound=discoverDevices(null,baseConfig,()=>{called=true})
  assert(!called)
  assert.equal(unbound.error,'environment_unbound')
  assert(unbound.devices.every(d=>d.status==='unknown'&&!d.local))
  for(const list of [{},[...links,...links],[null],[{environmentId:'desk'}]])
    assert.equal(discoverDevices('desk',baseConfig,()=>list).source,'configuration')
})

test('native checks live access again and rejects fabricated or mismatched project mappings',async()=>{
  const f=fixture()
  const ctx=await f.collect('lab-a')
  const row=ctx.rows[0]
  const live=structuredClone(f.inventory)
  live.devices.find(x=>x.environmentId==='lab-a').access='read-only'
  assert.throws(()=>prepare({},'desk',live,{...task,context:ctx}),/no_compatible_target/)
  assert.throws(()=>f.native({...ctx,rows:[{...row,projectMatch:'configured'}]}),/no_compatible_target/)
  assert.throws(()=>f.native({...ctx,sourceBound:false}),/source_project_mismatch/)
  assert.throws(()=>f.native({...ctx,rows:[row,row]}),/duplicate_environment/)
  assert.throws(()=>f.native({...ctx,rows:[{...row,sampledAt:Date.now()-16000}]}),/no_compatible_target/)
  assert.throws(()=>f.native({...ctx,rows:[{...row,sampledAt:Date.now()+12000}]}),/no_compatible_target/)
  assert.throws(()=>prepare({desk:{projectId:'elsewhere'}},'desk',f.inventory,{...task,context:ctx}),
    /source_project_mismatch/)
  for(const config of [{mini:{projectId:'unknown'}},{...baseConfig,mini:{projectId:'unknown'}}]) {
    const chosen=fixture({config})
    const sample=await chosen.collect('mini')
    assert.throws(()=>chosen.native(sample),/no_compatible_target/)
    await assert.rejects(chosen.bridge('mini'),/no_compatible_target/)
  }
})

test('explicit model settings must be supported, including false and intentionally empty options',async()=>{
  const f=fixture()
  for(const overrides of [{options:{speed:'unknown'}},{options:{other:'fast'}},{driverKind:'wrong'}]) {
    const ctx=await f.collect('mini',overrides)
    assert.throws(()=>f.native(ctx),/no_compatible_target/)
    await assert.rejects(f.bridge('mini',overrides),/no_compatible_target/)
  }
  for(const overrides of [{options:{}},{options:{speed:false}},{model:'tiny',driverKind:'mock'}]) {
    const ctx=await f.collect('mini',overrides)
    const expected={environmentId:'mini',projectId:'p-mini',...overrides}
    assert.deepEqual(f.native(ctx).target,expected)
    assert.deepEqual((await f.bridge('mini',overrides)).target,expected)
  }
})

test('CLI source mismatch and read-only environments still expose safe telemetry',async()=>{
  const f=fixture({config:{desk:{projectId:'different'}}})
  const ctx=await f.collect()
  assert(!ctx.sourceBound)
  assert(ctx.rows.every(r=>!r.compatible&&r.machine))
  assert.throws(()=>f.native(ctx),/source_project_mismatch/)
  await assert.rejects(f.bridge(),/source_project_mismatch/)
  const limited=fixture({change:s=>{s.links[0].access='read-only'}})
  const sample=await limited.collect()
  assert(sample.rows.find(r=>r.environmentId==='mini').machine)
  assert(!limited.state.calls.some(([name,a])=>name==='t3_project_list'&&a.environmentId==='mini'))
})

test('Windows, macOS and Linux monitor defaults are independent, overrides and missing data work',()=>{
  assert.equal(monitorDir({APPDATA:'Roaming'},'win32','base'),join('Roaming','Token Monitor'))
  assert.equal(monitorDir({},'win32','base'),join('base','AppData','Roaming','Token Monitor'))
  assert.equal(monitorDir({APPDATA:'ignore'},'darwin','base'),join('base','Library','Application Support','Token Monitor'))
  assert.equal(monitorDir({XDG_CONFIG_HOME:'xdg'},'linux','base'),join('xdg','Token Monitor'))
  assert.equal(monitorDir({},'linux','base'),join('base','.config','Token Monitor'))
  assert.equal(monitorDir({TOKEN_MONITOR_DIR:'explicit'},'linux','base'),'explicit')
  assert.throws(()=>tokens(join(root,'missing-fixture','never-created')),/token_monitor_unavailable/)
})

test('a failed OS process command still yields system metrics',async()=>{
  const sample=await snapshot(3,async()=>{throw Error('permission denied')})
  assert.equal(sample.processError,'processes_unavailable')
  assert.equal(sample.processes,undefined)
  assert(Number.isFinite(sample.memoryTotalGb))
  for(const invalid of [0,31,1.5,'1']) await assert.rejects(snapshot(invalid),/invalid_limit/)
})

function scratch(t) {
  const dir=mkdtempSync(join(tmpdir(),'morety3code test '))
  t.after(()=>{
    if(dir.startsWith(join(tmpdir(),'morety3code test '))) rmSync(dir,{recursive:true,force:true})
  })
  return dir
}

test('install in paths with spaces, repeat safely, and load the standalone skill context',async t=>{
  const dir=join(scratch(t),'my skills')
  assert.deepEqual(installSkills(dir).add,skills)
  assert(!existsSync(dir))
  assert.equal(installSkills(dir,{apply:true}).add.length,9)
  assert.deepEqual(installSkills(dir,{apply:true}).unchanged,skills)
  assert.equal(readdirSync(dir).length,9)
  const helper=readFileSync(join(dir,'more-t3code-dashboard','context.js'),'utf8')
  const load=runInNewContext(helper+'\ncollectContext')
  const sample=await load(fixture().tools)
  assert.equal(sample.rows.filter(r=>r.compatible).length,5)
  assert.equal(registration.name,'more-t3-code')
  assert.equal(registration.server.args.length,1)
  assert.equal(registration.server.command,process.execPath)
  const out=execFileSync(process.execPath,[join(root,'install.js'),'--skills-dir',dir,'--apply'],{encoding:'utf8',cwd:dir})
  assert(out.includes('t3_mcp_server_update'))
  assert(out.includes(JSON.stringify(registration.server.args[0])))
})

test('a single same-name skill conflict prevents every write, including on an upgrade',t=>{
  const dir=scratch(t),file=join(dir,'more-t3code-delete-session-family','SKILL.md')
  mkdirSync(join(dir,'more-t3code-delete-session-family'))
  writeFileSync(file,'another package')
  assert.deepEqual(installSkills(dir,{apply:true}).conflicts,['more-t3code-delete-session-family'])
  assert.deepEqual(readdirSync(dir),['more-t3code-delete-session-family'])
  assert.equal(readFileSync(file,'utf8'),'another package')
})

function stdioClient(t) {
  const c=new Client({name:'isolated-check',version:'1'})
  t.after(()=>c.close())
  return c
}

async function stdio(t,dir,extra={},{cwd=tmpdir(),client=stdioClient(t)}={}) {
  const {command,args}=registration.server
  const env={T3CODE_HOME:dir,T3CODE_CLI_PATH:join(dir,'unavailable-cli'),T3CODE_THREAD_ID:'',
    TOKEN_MONITOR_DIR:join(dir,'missing'),T3_MCP_URL:'',MORE_T3_CONFIG:'',...extra}
  await client.connect(new StdioClientTransport({command,args,cwd,env,stderr:'ignore'}))
  return async(name,params={})=>{
    const result=await client.callTool({name,arguments:params})
    if(result.structuredContent) return result.structuredContent
    try {return JSON.parse(result.content[0].text)}
    catch {throw Error(name+'_schema_rejected')}
  }
}

test('stdio works without a runtime, private mappings, TokenMonitor, SSH or global CLI',async t=>{
  const dir=scratch(t)
  const config=join(dir,'empty config.json')
  writeFileSync(config,'{}')
  const call=await stdio(t,dir,{MORE_T3_CONFIG:config})
  const inventory=await call('devices')
  assert.equal(inventory.error,'environment_unbound')
  assert.deepEqual(inventory.devices,[])
  const load=await call('device_load')
  assert(load.partial&&load.devices[0].local&&load.devices[0].memoryTotalGb>0)
  assert.equal((await call('token_usage')).error,'token_monitor_unavailable')
  assert.equal((await call('device_load',{environmentId:'unknown'})).error,'environment_unbound')
  assert.equal((await call('auto_delegate',{task:'preview'})).error,'native_context_required')
  assert(!existsSync(join(dir,'missing')))
})

test('a malformed private mapping blocks routing with no raw error data',async t=>{
  const dir=scratch(t),path=join(dir,'invalid config.json')
  writeFileSync(path,'{"broken":"do-not-display"')
  const call=await stdio(t,dir,{MORE_T3_CONFIG:path})
  assert.deepEqual(await call('devices'),{error:'invalid_configuration'})
  assert.deepEqual(await call('auto_delegate',{task:'x'}),{error:'invalid_configuration'})
})

test('real stdio with a fake CLI discovers five devices, loads unconfigured metrics and prepares without submission',async t=>{
  const dir=scratch(t),f=fixture()
  const cli=join(dir,process.platform==='win32'?'fake t3.cmd':'fake t3')
  const mappings=join(dir,'my config.json')
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk\n')
  writeFileSync(mappings,'\uFEFF{}')
  const linksFile=join(dir,'links.json')
  writeFileSync(linksFile,JSON.stringify(f.state.links))
  writeFileSync(cli,process.platform==='win32'?
    '@echo off\r\nif not "%*"=="environment list --json" exit /b 2\r\ntype "%~dp0links.json"\r\n':
    '#!/bin/sh\n[ "$*" = "environment list --json" ] || exit 2\ncat "$T3CODE_HOME/links.json"\n')
  chmodSync(cli,0o700)
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:cli,MORE_T3_CONFIG:mappings})
  const inventory=await call('devices')
  assert.equal(inventory.source,'t3_cli')
  assert.deepEqual(inventory.devices.map(x=>x.environmentId),ids)
  assert(!JSON.stringify(inventory).includes('private-'))
  const ctx=await f.collect()
  const load=await call('device_load',{context:ctx,all:true})
  assert.equal(load.devices.length,5)
  assert(load.partial)
  assert(load.devices.slice(1).every(d=>d.cpuCount>0&&d.processError==='processes_unavailable'))
  for(const id of ids.slice(-2)) {
    const context=await f.collect(id)
    const result=await call('auto_delegate',{...task,context})
    assert.equal(result.submitted,false)
    assert.equal(result.status,'native_dispatch_required')
    assert.deepEqual(result.next.arguments.target,{environmentId:id,projectId:'p-'+id})
    const sample=await call('device_load',{context,all:true})
    assert.deepEqual(sample.devices.map(d=>d.environmentId),[id])
  }
  const context=await f.collect('lab-b')
  const preview=await call('prepare_process_probe',{environmentId:'lab-b',context,limit:2})
  assert.equal(preview.submitted,false)
  assert.equal(preview.target.environmentId,'lab-b')
  assert.equal((await call('auto_delegate',{...task,context,environmentId:'mini'})).error,'target_mismatch')
  f.state.links.at(-1).access='read-only'
  writeFileSync(linksFile,JSON.stringify(f.state.links))
  assert.equal((await call('auto_delegate',{...task,context})).error,'no_compatible_target')
  const fresh=await f.collect()
  assert.equal((await call('select_device',{rows:fresh.rows,environmentId:'mini'})).selected.environmentId,'mini')
})

test('the collector accepts a text-only tool transport and never forwards repository URLs',async()=>{
  const f=fixture({change:s=>{
    for(const pages of Object.values(s.projects))
      pages[0][0].repositoryIdentity.locator={remoteUrl:'private-locator'}
  }})
  const tools=new Proxy({},{get:(_,name)=>async params=>({
    content:[{type:'text',text:JSON.stringify((await f.tools[name](params)).structuredContent)}]
  })})
  const context=await collectContext(tools)
  assert.equal(context.rows.filter(r=>r.compatible).length,5)
  assert(!JSON.stringify(context).includes('private-'))
})

test('synthetic Token Monitor data is aggregated without account or stream names',t=>{
  const dir=scratch(t)
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const db=new DatabaseSync(join(dir,'limits-history.sqlite'))
  try {
    db.exec("CREATE TABLE streams(id TEXT,account TEXT,failed INTEGER);"+
      "CREATE TABLE runs(id INTEGER,stream TEXT,value REAL,unit TEXT,balance REAL,reset INTEGER,until INTEGER);"+
      "INSERT INTO streams VALUES('stream-one','fictional-A',0),('stream-two','fictional-B',1);"+
      "INSERT INTO runs VALUES(1,'stream-one',1,'pp',3,5,10),(2,'stream-one',2,'pp',4,6,11),(3,'stream-two',3,'pp',5,7,11)")
  } finally {db.close()}
  const data=tokens(dir)
  assert.equal(data.archiveError,'archive_unavailable')
  assert.equal(data.limits.length,2)
  assert.equal(new Set(data.limits.map(r=>r.accountAlias)).size,2)
  assert.equal(data.limits.find(r=>r.failed===0).value,2)
  assert(!/fictional-|stream-(one|two)/.test(JSON.stringify(data)))
})

test('zero weight, lost permissions and a missing explicit config file cannot silently change device',async t=>{
  const f=fixture({config:{'lab-a':{weight:0}}})
  const ctx=await f.collect('lab-a')
  assert.throws(()=>f.native(ctx),/no_compatible_target/)
  await assert.rejects(f.bridge('lab-a'),/no_compatible_target/)
  const dir=scratch(t),file=join(dir,'not present.json')
  const call=await stdio(t,dir,{MORE_T3_CONFIG:file})
  assert.equal((await call('devices')).error,'invalid_configuration')
  assert(!existsSync(file))
})

function mockRpc(server,authorization,handle) {
  server.on('upgrade',(req,socket)=>{
    const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    assert.equal(req.headers.authorization,authorization)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n')
    socket.on('data',createFrameReader({
      onClose:()=>socket.end(),onPing:()=>{},onError:assert.fail,
      onTextMessage(raw) {
        const {id,tag,payload}=JSON.parse(raw)
        const send=event=>{
          if(socket.destroyed) return
          const frame=Buffer.from(JSON.stringify(event))
          const header=frame.length<126?[129,frame.length]:[129,126,frame.length>>8,frame.length&255]
          socket.write(Buffer.concat([Buffer.from(header),frame]))
        }
        const chunk=(...values)=>send({_tag:'Chunk',requestId:id,values})
        const exit=handle(tag,payload,chunk)
        if(!exit) return
        if(tag==='subscribeServerConfig') chunk({type:'compactSnapshot',config:exit.value})
        else send({_tag:'Exit',requestId:id,exit})
      }
    }))
  })
}

// Exercise the actual CLI -> loopback RPC -> cache read path without a user's T3 installation.
async function quotaServer(t,dir,links=[]) {
  const cli=join(dir,process.platform==='win32'?'mock t3.cmd':'mock t3')
  const script=join(dir,'cli.cjs')
  writeFileSync(cli,process.platform==='win32'?'@echo off\r\n@"'+process.execPath+'" "%~dp0cli.cjs" %*\r\n':
    '#!/bin/sh\nexec "'+process.execPath+'" "$T3CODE_HOME/cli.cjs" "$@"\n')
  chmodSync(cli,0o700)
  writeFileSync(join(dir,'links.json'),JSON.stringify(links))
  writeFileSync(script,`
    const args=process.argv.slice(2)
    const fs=require('node:fs')
    if(args[0]==='environment') console.log(fs.readFileSync(require('node:path').join(__dirname,'links.json'),'utf8'))
    else {
      fs.appendFileSync(require('node:path').join(__dirname,'actions'),JSON.stringify(args)+'\\n')
      if(args[2]==='issue') console.log(JSON.stringify({sessionId:'test-session',token:'test-only'}))
    }`)
  const state={cli,requests:0,skip:[],actions:()=>readFileSync(join(dir,'actions'),'utf8').trim().split('\n').map(s=>JSON.parse(s))}
  const server=createServer()
  mockRpc(server,'Bearer test-only',(tag,payload)=>{
    if(tag==='peerLinks.pairClient') return {_tag:'Success',value:state.pair(payload)}
    assert.equal(tag,'server.refreshProviders')
    assert.deepEqual(payload,{limitsOnly:true,fresh:true})
    state.requests++
    if(state.stall) return
    state.onRefresh?.()
    if(!state.fail) for(const name of readdirSync(join(dir,'caches'))) {
      if(state.skip.includes(name)) continue
      const path=join(dir,'caches',name),c=JSON.parse(readFileSync(path))
      c.usageLimits.checkedAt=new Date().toISOString()
      writeFileSync(path,JSON.stringify(c))
    }
    return state.fail?{_tag:'Failure',cause:'private-message'}:{_tag:'Success',value:{providers:[]}}
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  state.url='http://127.0.0.1:'+server.address().port
  writeFileSync(join(dir,'userdata','server-runtime.json'),JSON.stringify({origin:state.url}))
  return state
}

function combinedFixture(t) {
  const dir=scratch(t),home=process.env.T3CODE_HOME
  process.env.T3CODE_HOME=dir
  t.after(()=>{if(home===undefined) delete process.env.T3CODE_HOME;else process.env.T3CODE_HOME=home})
  mkdirSync(join(dir,'caches'))
  const config={desk:{accounts:{mode:'auto'}},mini:{instanceMap:{a:'east',b:'west'}}}
  const codex=id=>({...cap,driverKind:'codex',providerInstanceId:id})
  const f=fixture({config,members:['desk','mini'],change:s=>{
    s.source.providers=[codex('demo')]
    s.providers.desk=['a','b'].map(codex)
    s.providers.mini=['east','west'].map(codex)
  }})
  const date=ms=>new Date(Date.now()+ms).toISOString()
  const window=(minutes,used,until=24)=>({windowDurationMins:minutes,usedPercent:used,resetsAt:date(until*3600000)})
  const save=(id,windows,extra={})=>writeFileSync(join(dir,'caches',id+'.json'),JSON.stringify({
    driver:'codex',instanceId:id,enabled:true,installed:true,status:'ready',
    auth:{status:'authenticated',email:'private@example.invalid',workspaceId:id.repeat(8)+'-workspace',
      label:'ChatGPT Business Subscription'},models:[{slug:'tiny'}],
    usageLimits:{checkedAt:date(-1000),windows},...extra
  }))
  save('a',[window(300,94,1),window(10080,65)])
  save('b',[window(300,25,4),window(10080,36)])
  const quote=(id,short,weekly=36)=>({agent:'codex',plan:'team',readAt:date(-500),
    user:'private@example.invalid · Team'+(id==='a'?'':' · '+id.repeat(8)),
    windows:[{name:'5 hours',used:short,remaining:100-short,resetsAt:date(3600000)},
      {name:'7 days',used:weekly,remaining:100-weekly,resetsAt:date(86400000)}]})
  // Existing clients sent only capability IDs and explicit private mappings.
  const collect=async(environmentId,overrides={})=>{
    const {accountSnapshots,...legacy}=await collectContext(f.tools,overrides,{delegate:true,environmentId})
    if(legacy.account) delete legacy.account.driverKind
    return legacy
  }
  const choose=(context,accounts,params={})=>prepare(config,'desk',f.inventory,{context,...params},Date.now(),accounts)
  return {...f,config,dir,save,window,quote,collect,choose,date}
}

test('recommendation pairs device and mapped account and keeps the exact target for dispatch',async t=>{
  const {collect,choose,quote,tools}=combinedFixture(t)
  const context=await collect(undefined,{options:{speed:false}})
  const quotas=[quote('a',100),quote('b',84,13)]
  assert.equal(context.accountMode,'auto')
  const preview=choose(context,quotas)
  assert.equal(preview.status,'preview')
  assert.deepEqual(preview.target,{environmentId:'mini',projectId:'p-mini',providerInstanceId:'west',
    driverKind:'codex',model:'tiny',options:{speed:false}})
  assert.equal(preview.account.plan,'team')
  assert.equal(preview.account.source,'magpie')
  assert.deepEqual(preview.account.windows.map(w=>w.remainingPercent),[16,87])
  assert(!JSON.stringify(preview).includes('private@'))
  const actual=choose(context,quotas,{...task,expectedTarget:preview.target})
  assert.deepEqual(actual.next.arguments.target,preview.target)
  assert.equal(actual.submitted,false)
  const changed=choose(context,[quote('a',3),quote('b',84,100)],{...task,expectedTarget:preview.target})
  assert.equal(changed.status,'selection_changed')
  assert(!changed.next)
  assert.equal(choose(await collect('desk'),quotas).target.providerInstanceId,'b')
  assert.deepEqual(choose(await collect('desk',{providerInstanceId:'a'})).target,
    {model:'tiny',options:{speed:'fast'},providerInstanceId:'a'})
  assert.equal((await collectContext(tools)).accountMode,'inherit')
})

test('unknown, incomplete, expired and exhausted subscriptions cannot silently fall back',async t=>{
  const {collect,choose,quote,config,date,save,window}=combinedFixture(t)
  const context=await collect('mini')
  const a=quote('a',40),b=quote('b',40)
  for(const rows of [[a],[a,a],[{...a,windows:a.windows.slice(0,1)},quote('b',100)],
    [{...a,readAt:date(-3600000)},quote('b',100)],[{...a,error:'expired'},quote('b',100)]])
    assert.throws(()=>choose(context,rows),/quota_unavailable/)
  assert.throws(()=>choose(context,[quote('a',100),quote('b',50,100)]),/quota_exhausted/)
  save('a',[window(300,100),window(10080,50)])
  assert.equal(choose(context,[a,b]).target.providerInstanceId,'west')
  config.desk.accounts.magpiePath='missing'
  assert.throws(()=>choose(context),/quota_unavailable/)
  config.mini.instanceMap={}
  assert.equal(choose(context,[a,b]).status,'account_probe_required')
})

test('filters capabilities and ranks subscription reset time before device score, spreading parallel work',async t=>{
  const {collect,choose,save,window,state,config}=combinedFixture(t)
  state.providers.mini=[state.providers.mini[1]]
  const context=await collect()
  const first=choose(context)
  assert.equal(first.target.providerInstanceId,'a')
  assert.equal(first.environmentId,'desk')
  const next=choose(context,undefined,{usedProviderInstanceIds:first.usedProviderInstanceIds})
  assert.equal(next.target.providerInstanceId,'west')
  assert.equal(next.environmentId,'mini')
  assert.equal(next.account.reused,false)
  save('a',[window(300,50)])
  assert.equal(choose(context).target.providerInstanceId,'west')
  state.providers.mini[0].canRunCrossProviderChildTask=false
  assert.equal(choose(await collect()).environmentId,'desk')
  delete config.mini.instanceMap
  assert.equal(choose(context,undefined,{environmentId:'mini'}).status,'account_probe_required')
})

test('MCP prompts for re-login even when a healthy channel is selected',async t=>{
  const {dir,config,collect,save,state,tools}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const path=join(dir,'config.json')
  writeFileSync(path,JSON.stringify(config))
  const rpc=await quotaServer(t,dir,state.links)
  const client=stdioClient(t)
  const call=await stdio(t,dir,{MORE_T3_CONFIG:path,T3CODE_CLI_PATH:rpc.cli},{client})
  assert.equal((await call('account_snapshot')).loginRecoveryPrompt,undefined)
  const message='Your refresh token was revoked. private@example.invalid'
  save('revoked',[],{status:'error',message})
  state.providers.desk.push({...state.providers.desk[0],providerInstanceId:'revoked',
    canRunChildTask:false,constraints:[message]})
  const snap=await call('account_snapshot')
  assert.match(snap.loginRecoveryPrompt,/重新登录/)
  assert.equal(snap.loginRequired[0].reason,'authorization_revoked')
  const context=await collect('desk')
  const raw=await client.callTool({name:'auto_delegate',arguments:{task:'preview',context}})
  const preview=raw.structuredContent
  assert.deepEqual(JSON.parse(raw.content[0].text),preview)
  assert.equal(Object.keys(preview)[0],'loginRecoveryPrompt')
  assert.equal(preview.target.providerInstanceId,'a')
  assert.deepEqual(preview.loginRequired,[{environmentId:'desk',providerInstanceId:'revoked',
    reason:'authorization_revoked'}])
  assert(!JSON.stringify(preview).includes('private@example.invalid'))
  const pinned=await collect('desk',{providerInstanceId:'b'})
  const dispatch=await call('auto_delegate',{...task,context:pinned})
  assert.equal(dispatch.next.arguments.target.providerInstanceId,'b')
  assert(!JSON.stringify(dispatch.next).includes('loginRecoveryPrompt'))
  const changed=await call('auto_delegate',{...task,context,expectedTarget:dispatch.target})
  assert.equal(changed.status,'selection_changed')
  const blocked=await call('auto_delegate',{...task,context:await collect('desk',{providerInstanceId:'revoked'})})
  assert.equal(blocked.status,'login_required',JSON.stringify(blocked))
  assert(!blocked.next)
  const pending=await call('auto_delegate',{...task,context:await collectContext(tools,{},{delegate:true})})
  assert.equal(pending.status,'account_probe_required')
  for(const r of [preview,dispatch,changed,blocked,pending])
    assert.equal(r.loginRecoveryPrompt,snap.loginRecoveryPrompt)
})

test('stdio supports automatic account selection, target pin and no dispatch on quota errors',async t=>{
  const {dir,config,collect,save,window}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const path=join(dir,'config.json')
  writeFileSync(path,JSON.stringify(config))
  const rpc=await quotaServer(t,dir)
  const call=await stdio(t,dir,{MORE_T3_CONFIG:path,T3CODE_CLI_PATH:rpc.cli})
  assert.equal((await call('devices')).accountMode,'auto')
  const context=await collect('desk')
  const preview=await call('auto_delegate',{task:'preview',context})
  assert.equal(preview.target.providerInstanceId,'a')
  const result=await call('auto_delegate',{...task,context,expectedTarget:preview.target})
  assert.deepEqual(result.next.arguments.target,preview.target)
  save('a',[window(300,100),window(10080,66)])
  const changed=await call('auto_delegate',{...task,context,expectedTarget:preview.target})
  assert.equal(changed.status,'selection_changed')
  assert(!changed.next)
  save('b',[window(300,20),window(10080,100)])
  assert.equal((await call('auto_delegate',{...task,context})).error,'quota_exhausted')
  assert.equal(rpc.requests,4)
})

test('a successful T3 refresh cannot lend old quota to a provider that did not update',async t=>{
  const {dir,collect,save,window,date}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const rpc=await quotaServer(t,dir)
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:rpc.cli})
  const context=await collect('desk')
  save('b',[],{usageLimits:{checkedAt:date(-3600000),windows:[window(300,40,4),window(10080,20)]}})
  rpc.skip=['a.json']
  const result=await call('auto_delegate',{...task,context})
  assert.equal(result.account.eligibleCount,1)
  assert.equal(result.target.providerInstanceId,'b')
  rpc.skip.push('b.json')
  const blocked=await call('auto_delegate',{...task,context})
  assert.equal(blocked.error,'quota_unavailable_refresh_and_recollect')
  assert(!blocked.next)
  const snap=await call('account_snapshot',{driverKind:'codex'})
  assert(snap.accounts.every(a=>a.checkedAt===null&&!a.windows.length))
})

test('a failed native refresh stops dispatch and revokes the scoped read session',async t=>{
  const {dir,collect}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const rpc=await quotaServer(t,dir)
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:rpc.cli})
  rpc.fail=true
  const context=await collect('desk')
  assert.deepEqual(await call('auto_delegate',{...task,context}),{error:'quota_refresh_failed'})
  assert.deepEqual(await call('account_snapshot'),{error:'quota_refresh_failed'})
  const actions=rpc.actions()
  assert.deepEqual(actions.map(a=>a[2]),['issue','revoke','issue','revoke'])
  assert.deepEqual(actions[0].slice(5),['--scope','orchestration:read','--ttl','1m','--json'])
  assert.equal(actions[1][3],'test-session')
  rpc.fail=false
  assert.equal((await call('auto_delegate',{...task,context})).account.eligibleCount,2)
})

test('refresh stays on loopback and closes a stalled request without disclosing its output',async t=>{
  const {dir}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  const rpc=await quotaServer(t,dir)
  const refresh=url=>refreshT3Limits({url,baseDir:dir,cli:rpc.cli,timeoutMs:150})
  for(const url of ['http://other.invalid','http://localhost@remote.invalid','http://user@127.0.0.1'])
    await assert.rejects(refresh(url),/^Error: quota_refresh_failed$/)
  assert(!existsSync(join(dir,'actions')))
  rpc.stall=true
  await assert.rejects(refresh(rpc.url),/^Error: quota_refresh_failed$/)
  assert.deepEqual(rpc.actions().map(a=>a[2]),['issue','revoke'])
})

test('failed local refresh leaves only verified remote candidates, never an old local reading',async t=>{
  const {state,tools}=combinedFixture(t)
  state.reject=name=>name==='account_snapshot'
  await assert.rejects(collectContext(tools,{},{environmentId:'desk',delegate:true}),/quota_refresh_failed/)
  const {rows}=await collectContext(tools,{},{delegate:true})
  assert.equal(rows[0].compatible,false)
  assert.equal(rows[0].reason,'quota_refresh_failed')
  assert.equal(rows[1].compatible,true)
})

test('an ineligible unmapped workspace cannot lend its quota to a sibling',async t=>{
  const {state,collect,config,quote,choose}=combinedFixture(t)
  // Only b can run the model. The unsuffixed quote belongs to a.
  state.providers.desk[0].models=[]
  delete config.mini.instanceMap.a
  const context=await collect('desk')
  assert.deepEqual(context.rows[0].providerInstanceIds,['b'])
  assert.throws(()=>choose(context,[quote('a',5)]),/quota_unavailable/)
  const confirmed=choose(context,[quote('a',5),quote('b',88)])
  assert.equal(confirmed.target.providerInstanceId,'b')
  assert.equal(confirmed.account.windows[0].remainingPercent,12)
})

test('personal weekly-only subscription stays distinct from a team under the same login',async t=>{
  const {collect,choose,quote,save,window}=combinedFixture(t)
  const context=await collect('desk')
  save('a',[window(10080,32)],{auth:{status:'authenticated',email:'private@example.invalid',
    workspaceId:'personal',label:'ChatGPT Pro 100 Subscription'}})
  const pro={...quote('a',0),user:'private@example.invalid',plan:'prolite',
    windows:[quote('a',0,32).windows[1]]}
  const candidate=choose(context,[pro,quote('b',100)])
  assert.equal(candidate.target.providerInstanceId,'a')
  assert.equal(candidate.account.plan,'prolite')
  assert.deepEqual(candidate.account.windows.map(w=>[w.windowDurationMins,w.remainingPercent]),[[10080,68]])
  assert.equal(choose(context,[pro,quote('b',10)]).target.providerInstanceId,'b')
})

test('Magpie configuration does not fall back to the cached allowance when the CLI is unavailable',async t=>{
  const {dir,config,collect}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  config.desk.accounts.magpiePath=join(dir,'missing-magpie')
  const path=join(dir,'config.json')
  writeFileSync(path,JSON.stringify(config))
  const call=await stdio(t,dir,{MORE_T3_CONFIG:path})
  const result=await call('auto_delegate',{...task,context:await collect('desk')})
  assert.equal(result.error,'quota_unavailable_refresh_and_recollect')
  assert(!result.next)
})

test('an explicit Codex source still works without a local T3 runtime in a multi-driver query',async t=>{
  // On Windows the subprocess must release its working directory before fixture cleanup.
  const client=stdioClient(t)
  const {dir,config,quote,save,window}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const data=JSON.stringify([quote('a',14),quote('b',10)])
  writeFileSync(join(dir,'accounts'),'console.log('+JSON.stringify(data)+')')
  config.desk.accounts.magpiePath=process.execPath
  const path=join(dir,'config.json')
  writeFileSync(path,JSON.stringify(config))
  const call=await stdio(t,dir,{MORE_T3_CONFIG:path},{cwd:dir,client})
  const codex=await call('account_snapshot')
  assert.equal(codex.accounts.length,2)
  assert(codex.accounts.every(a=>a.source==='magpie'))
  assert.equal(codex.warning,undefined)
  save('c',[window(300,20)],{driver:'other'})
  const mixed=await call('account_snapshot')
  assert.equal(mixed.warning,'quota_refresh_failed')
  assert.deepEqual(mixed.accounts,codex.accounts)
  assert.deepEqual(await call('account_snapshot',{driverKind:'other'}),{error:'quota_refresh_failed'})
})

test('one subscription across machines and aliases keeps all devices but only one allowance',async t=>{
  const {state,config,save,window,collect,choose}=combinedFixture(t)
  const auth={email:'PRIVATE@example.invalid',workspaceId:'aaaaaaaa-workspace',
    label:'ChatGPT Business Subscription',status:'authenticated'}
  save('alias',[window(300,20,1),window(10080,8)],{auth})
  // The other machine names the same subscription differently.
  config.mini.instanceMap={alias:'east',b:'west'}
  const context=await collect()
  const pick=choose(context)
  assert.equal(pick.account.eligibleCount,2)
  assert.equal(pick.target.providerInstanceId,'east')
  assert.equal(pick.environmentId,'mini')
  const another=choose(context,undefined,{usedProviderInstanceIds:pick.usedProviderInstanceIds})
  assert.equal(another.target.providerInstanceId,'west')
  assert.equal(another.account.reused,false)
  const repeated=choose(context,undefined,{usedProviderInstanceIds:['a','alias','b']})
  assert.equal(repeated.account.reused,true)
  assert.equal(repeated.usedProviderInstanceIds.length,2)
  state.machines.mini.cpuUsedPercent=99
  const local=choose(await collect())
  assert.equal(local.environmentId,'desk')
  assert.equal(local.target.providerInstanceId,'a')
  save('alias',[window(300,100),window(10080,15)],{auth})
  const only=choose(context)
  assert.equal(only.target.providerInstanceId,'west')
  assert.equal(only.account.eligibleCount,1)
})

test('account_snapshot returns local anonymous subscription identities only',async t=>{
  const dir=scratch(t),old=process.env.T3CODE_HOME
  process.env.T3CODE_HOME=dir
  t.after(()=>{if(old===undefined)delete process.env.T3CODE_HOME;else process.env.T3CODE_HOME=old})
  mkdirSync(join(dir,'caches'))
  writeFileSync(join(dir,'caches','codex-a.json'),JSON.stringify({
    driver:'codex',instanceId:'codex-a',enabled:true,installed:true,status:'ready',auth:{status:'authenticated',
      email:'Private@Example.invalid',workspaceId:'team-a',label:'ChatGPT Business Subscription'},
    usageLimits:{checkedAt:new Date().toISOString(),windows:[{id:'session',kind:'session',
      windowDurationMins:300,usedPercent:20,resetsAt:new Date(Date.now()+3600000).toISOString()}]}
  }))
  const {localAccountSnapshot}=await import('./accounts.js')
  writeFileSync(join(dir,'caches','codex-a-alias.json'),JSON.stringify({
    driver:'codex',instanceId:'codex-a-alias',enabled:true,installed:true,status:'ready',auth:{status:'authenticated',
      email:'PRIVATE@example.invalid',workspaceId:'team-a',label:'ChatGPT Business Subscription'},
    usageLimits:{checkedAt:new Date(Date.now()+1000).toISOString(),windows:[]}
  }))
  writeFileSync(join(dir,'caches','antigravity-a.json'),JSON.stringify({
    driver:'antigravity',instanceId:'antigravity-a',enabled:true,installed:true,status:'ready',auth:{status:'authenticated',
      email:'PRIVATE@example.invalid',profileId:'gemini-a',label:'Gemini Team'},
    usageLimits:{checkedAt:new Date().toISOString(),windows:[]}
  }))
  const result=await localAccountSnapshot()
  assert.equal(result.source,'local_t3_cache')
  assert.equal(result.accounts.length,2)
  assert(result.accounts.some(a=>a.driver==='antigravity'))
  assert.match(result.accounts[0].fingerprint,/^[a-f0-9]{24}$/)
  assert(result.accounts.every(a=>typeof a.providerInstanceId==='string'))
  assert.equal(result.accounts.find(a=>a.driver==='codex').plan,'team')
  assert(!JSON.stringify(result).includes('Private@Example'))
  assert(!JSON.stringify(result).includes('team-a'))
})

test('account_snapshot reports revoked installed channels separately from usable subscriptions',async t=>{
  const dir=scratch(t),old=process.env.T3CODE_HOME
  process.env.T3CODE_HOME=dir
  t.after(()=>{if(old===undefined)delete process.env.T3CODE_HOME;else process.env.T3CODE_HOME=old})
  mkdirSync(join(dir,'caches'))
  writeFileSync(join(dir,'caches','codex-revoked.json'),JSON.stringify({
    driver:'codex',instanceId:'codex-revoked',enabled:true,installed:true,status:'error',
    message:'Your access token could not be refreshed because your refresh token was revoked.',
    auth:{status:'unknown',workspaceId:'team-revoked',label:'ChatGPT Team Subscription',
      email:'private@example.invalid'}
  }))
  const {localAccountSnapshot}=await import('./accounts.js')
  const result=await localAccountSnapshot({},'desk','codex')
  assert.deepEqual(result.accounts,[])
  assert.deepEqual(result.loginRequired,[{
    driver:'codex',providerInstanceId:'codex-revoked',reason:'authorization_revoked'
  }])
  assert(!JSON.stringify(result).includes('private@example.invalid'))
  assert(!JSON.stringify(result).includes('team-revoked'))
})

test('peer snapshots deduplicate across names and keep every compatible alias without instanceMap',async t=>{
  const {collect,choose,config,state}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  delete config.mini.instanceMap
  const peer=await localAccountSnapshot({},'mini')
  const [first,second]=peer.accounts
  first.providerInstanceId='hidden'
  first.providerInstanceIds=['hidden','west']
  second.providerInstanceId='east'
  second.providerInstanceIds=['east']
  const context={...await collect(),accountSnapshots:[peer]}
  const selected=choose(context)
  assert.equal(selected.target.providerInstanceId,'west')
  assert.equal(selected.account.eligibleCount,2)
  assert.equal(selected.account.fingerprint,first.fingerprint)
  assert.equal(selected.environmentId,'mini')
  const next=choose(context,undefined,{usedProviderInstanceIds:selected.usedProviderInstanceIds})
  assert.equal(next.target.providerInstanceId,'east')
  assert.equal(next.account.reused,false)
  const onDesk=choose(await collect('desk'),undefined,{usedProviderInstanceIds:selected.usedProviderInstanceIds})
  assert.equal(onDesk.target.providerInstanceId,'b')
  state.machines.mini.cpuUsedPercent=99
  assert.equal(choose({...await collect(),accountSnapshots:[peer]}).environmentId,'desk')
})

test('a busy device cannot hide exhausted quotas shared with other devices',async t=>{
  const {tools,choose,config,state,save,window}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  delete config.mini.instanceMap
  const peer=await localAccountSnapshot({},'mini')
  for(const [i,a] of peer.accounts.entries()) {
    a.providerInstanceId=i?'west':'east'
    a.providerInstanceIds=[a.providerInstanceId]
    a.windows[0].usedPercent=100
  }
  state.machines.mini.cpuUsedPercent=99
  const context=await collectContext(tools,{},{delegate:true,accountSnapshots:[peer]})
  assert.throws(()=>choose(context,undefined,task),/quota_exhausted/)
  peer.accounts.pop()
  const result=choose(context)
  assert.equal(result.account.eligibleCount,1)
  assert.equal(result.target.providerInstanceId,'b')
  // A local quota still applies when only the remote can run the task.
  state.machines.mini.cpuUsedPercent=0
  state.machines.desk.cpuUsedPercent=99
  peer.accounts[0].windows[0].usedPercent=10
  save('a',[window(300,100),window(10080,50)])
  const remote=await collectContext(tools,{},{delegate:true,accountSnapshots:[peer]})
  assert.throws(()=>choose(remote,undefined,task),/quota_exhausted/)
})

test('verified remote exhaustion survives a subsequent failure to read machine metrics',async t=>{
  const {tools,choose,state}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  const peer=await localAccountSnapshot({},'mini')
  for(const a of peer.accounts) a.windows[0].usedPercent=100
  state.reject=(name,id)=>id==='mini'&&name==='t3_environment_read'
  const context=await collectContext(tools,{},{delegate:true,accountSnapshots:[peer]})
  assert.equal(context.rows[1].reason,'snapshot_unavailable')
  assert.equal(context.rows[1].compatible,false)
  assert.throws(()=>choose(context,undefined,task),/quota_exhausted/)
  // A missing machine snapshot cannot create a route for a remote-only subscription.
  peer.accounts[0].fingerprint='1'.repeat(24)
  peer.accounts[0].windows[0].usedPercent=1
  const result=choose(context)
  assert.equal(result.environmentId,'desk')
  assert.equal(result.account.eligibleCount,1)
})

test('all aliases retain active model and provider pool limits when a newer reading omits them',async t=>{
  const {save,window,date,state,tools,choose}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  const driver='antigravity'
  const record=(id,age,windows)=>save(id,[],{driver,
    auth:{status:'authenticated',type:'oauth-personal',email:'private@example.invalid'},
    models:['tiny','gemini-demo','claude-demo'].map(slug=>({slug})),usageLimits:{checkedAt:date(age),windows}})
  state.source.providers[0].driverKind=driver
  for(const providers of Object.values(state.providers)) for(const p of providers) {
    p.driverKind=driver
    p.models=['tiny','gemini-demo','claude-demo'].map(id=>({...cap.models[0],id}))
  }
  const collect=(model,filter={environmentId:'desk'})=>collectContext(tools,{model},{delegate:true,...filter})
  record('a',-2000,[{...window(300,100),modelIds:['tiny']}])
  record('b',-1000,[window(300,20)])
  const tiny=await collect('tiny')
  assert.throws(()=>choose(tiny,undefined,task),/quota_exhausted/)
  const peer=await localAccountSnapshot({},'mini',driver)
  peer.accounts[0].providerInstanceId='west'
  peer.accounts[0].providerInstanceIds=['west']
  record('a',-2000,[{...window(300,100),modelIds:['tiny'],resetsAt:date(-1000)}])
  assert.equal(choose(tiny).account.windows[0].remainingPercent,80)
  const remote=await collect('tiny',{environmentId:'mini',accountSnapshots:[peer]})
  assert.throws(()=>choose(remote,undefined,task),/quota_exhausted/)
  record('a',-2000,[{...window(10080,100),id:'3p-weekly'}])
  assert.equal(choose(await collect('gemini-demo')).account.eligibleCount,1)
  const claude=await collect('claude-demo')
  assert.throws(()=>choose(claude,undefined,task),/quota_exhausted/)
})

test('Codex quota blocks follow the model across aliases, Magpie and peer snapshots',async t=>{
  const {tools,choose,state,save,window,quote}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  state.providers.desk=state.providers.desk.slice(0,1)
  const local=await collectContext(tools,{},{delegate:true,environmentId:'desk'})
  const windows=[window(300,10),window(10080,50)]
  const scoped=model=>({...window(60,100),modelIds:[model]})
  save('a',[...windows,scoped('other')])
  assert.equal(choose(local).target.providerInstanceId,'a')
  assert.equal(choose(local,[quote('a',25),quote('b',25)]).account.windows[0].remainingPercent,75)
  const auth={email:'PRIVATE@example.invalid',workspaceId:'aaaaaaaa-workspace',
    label:'ChatGPT Business Subscription',status:'authenticated'}
  save('alias',[...windows,scoped('tiny')],{auth})
  assert.throws(()=>choose(local,[quote('a',25),quote('b',25)]),/quota_exhausted/)
  const peer=await localAccountSnapshot({},'mini')
  const a=peer.accounts.find(a=>a.providerInstanceId==='a')
  peer.accounts=[{...a,providerInstanceId:'east',providerInstanceIds:['east']}]
  save('a',windows)
  save('alias',windows,{auth})
  const remote=await collectContext(tools,{},{delegate:true,environmentId:'mini',accountSnapshots:[peer]})
  assert.throws(()=>choose(remote),/quota_exhausted/)
})

test('peer-only subscriptions, same-name channels and changed login on a pinned target',async t=>{
  const {collect,choose,config,state,dir,window}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  const peer=await localAccountSnapshot({},'mini')
  const [a]=peer.accounts
  peer.accounts=[{...a,fingerprint:'0'.repeat(24),windows:[window(300,18,0.5),window(10080,70)]}]
  state.providers.mini[0].providerInstanceId='a'
  config.mini.instanceMap={b:'a'}
  const context={...await collect(),accountSnapshots:[peer]}
  const preview=choose(context)
  assert.equal(preview.account.eligibleCount,3)
  assert.equal(preview.environmentId,'mini')
  assert.equal(preview.target.providerInstanceId,'a')
  assert.equal(preview.account.windows[0].remainingPercent,82)
  const local=choose(context,undefined,{usedProviderInstanceIds:preview.usedProviderInstanceIds})
  assert.equal(local.environmentId,'desk')
  assert.equal(local.target.providerInstanceId,'a')
  for(const id of ['a','b']) rmSync(join(dir,'caches',id+'.json'))
  const pinned={...task,expectedTarget:preview.target,expectedAccountFingerprint:preview.account.fingerprint}
  assert.equal(choose(context,undefined,pinned).status,'native_dispatch_required')
  peer.accounts[0].fingerprint='1'.repeat(24)
  const changed=choose(context,undefined,pinned)
  assert.equal(changed.status,'selection_changed')
  assert(!changed.next)
})

test('stale, conflicting, exhausted and missing peer identity cannot dispatch',async t=>{
  const {collect,choose,config,date}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  const peer=await localAccountSnapshot({},'mini')
  const ctx=await collect('mini')
  const local=peer.accounts[0]
  peer.accounts=[{...local,providerInstanceIds:['west'],providerInstanceId:'west'}]
  const choosePeer=(...accountSnapshots)=>choose({...ctx,accountSnapshots},undefined,task)
  assert.throws(()=>choosePeer({...peer,checkedAt:date(-121000)}),/snapshot_invalid/)
  assert.throws(()=>choosePeer(peer,peer),/snapshot_invalid/)
  assert.throws(()=>choosePeer({...peer,accounts:[...peer.accounts,...peer.accounts]}),/snapshot_invalid/)
  assert.throws(()=>choosePeer({...peer,accounts:[]}),/account_unavailable/)
  assert.throws(()=>choosePeer({...peer,accounts:[{...peer.accounts[0],checkedAt:date(-3600000)}]}),/quota_unavailable/)
  assert.throws(()=>choosePeer({...peer,accounts:[{...peer.accounts[0],full:true}]}),/quota_exhausted/)
  delete config.mini.instanceMap
  assert.equal(choosePeer({...peer,environmentId:'other'}).status,'account_probe_required')
  const result=choose(await collect(),undefined,task)
  assert.equal(result.submitted,false)
  assert.deepEqual(result.missingAccountSnapshots,['mini'])
  assert(!result.next)
  assert.deepEqual(choose(await collect()).missingAccountSnapshots,['mini'])
})

async function linkedFixture(t) {
  const f=combinedFixture(t)
  const {dir,date,state}=f
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const local=await quotaServer(t,dir)
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:local.cli})
  const provider=JSON.parse(readFileSync(join(dir,'caches','a.json')))
  const remote={id:'mini',exchanges:0,pairings:0,requests:[],providers:[
    {...provider,instanceId:'east'},{...provider,instanceId:'alias'},
    {...provider,instanceId:'west',message:'refresh token revoked: private-details'}
  ]}
  const server=createServer(async(req,res)=>{
    if(req.url==='/.well-known/t3/environment') {
      assert.equal(req.headers.authorization,undefined)
      if(remote.redirect) return res.writeHead(302,{location:'/wrong'}).end()
      return res.end(JSON.stringify({environmentId:remote.id}))
    }
    assert.equal(req.url,'/oauth/token')
    assert.equal(req.method,'POST')
    let raw=''
    for await(const chunk of req) raw+=chunk
    const form=new URLSearchParams(raw)
    assert.equal(form.get('scope'),'orchestration:read')
    assert.equal(form.get('subject_token'),'private-bootstrap')
    assert.equal(form.get('grant_type'),'urn:ietf:params:oauth:grant-type:token-exchange')
    remote.exchanges++
    res.end(JSON.stringify({token_type:'Bearer',access_token:'private-client',expires_in:600,
      scope:remote.scope??'orchestration:read'}))
  })
  mockRpc(server,'Bearer private-client',(tag,payload,chunk)=>{
    remote.requests.push(tag)
    if(tag==='server.probe') return {_tag:'Success',value:{serverTime:date(remote.skew??0)}}
    if(tag==='server.refreshProviders') {
      assert.deepEqual(payload,{limitsOnly:true,fresh:true})
      if(remote.fail) return {_tag:'Failure',cause:'private-reason'}
      if(!remote.stale) provider.usageLimits.checkedAt=date(remote.skew??0)
      if(remote.slow) return
      return {_tag:'Success',value:{providers:[]}}
    }
    assert.equal(tag,'subscribeServerConfig')
    assert(payload.workspaceSnapshotsOnDemand&&payload.providerCatalogsOnDemand&&payload.modelCapabilityProfiles)
    remote.onSnapshot?.(chunk)
    return {_tag:'Success',value:{environment:{environmentId:remote.configId??remote.id},
      providers:remote.providers,settings:{sensitive:'private-config'}}}
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const url='http://127.0.0.1:'+server.address().port
  const link={environmentId:'mini',access:'full-access',linkedAt:date(-60000),status:'reachable',urls:[url]}
  const setLinks=(...links)=>{
    state.links=links
    writeFileSync(join(dir,'links.json'),JSON.stringify(links))
  }
  local.pair=payload=>{
    assert.deepEqual(payload,{environmentId:'mini'})
    remote.pairings++
    const target={environmentId:'mini',urls:[remote.url??url]}
    return remote.reason?{...target,type:'unsupported',reason:remote.reason}:
      {...target,type:'credential',credential:'private-bootstrap',expiresAt:date(30000)}
  }
  const tools=new Proxy(f.tools,{get:(target,name)=>['devices','account_snapshot'].includes(name.split('__').at(-1))
    ?async args=>({structuredContent:await call(name.split('__').at(-1),args)}):target[name]})
  const query=()=>call('account_snapshot',{environmentId:'mini'})
  return {...f,call,link,local,remote,query,setLinks,tools}
}

test('running MCP discovers a new T3 link and routes on the peer without SSH, a map or a model call',async t=>{
  const {call,link,setLinks,tools,local,remote,query}=await linkedFixture(t)
  assert.equal((await call('devices')).devices.length,1)
  assert.deepEqual(await query(),{error:'peer_not_linked'})
  setLinks(link)
  const inventory=await call('devices')
  assert.equal(inventory.devices[1].accountTransport,'t3')
  assert(!JSON.stringify(inventory).includes('127.0.0.1'))
  const context=await collectContext(tools,{},{delegate:true})
  const [sample]=context.accountSnapshots
  assert.equal(sample.source,'linked_t3')
  assert.equal(sample.accounts.length,1)
  assert.deepEqual(sample.accounts[0].providerInstanceIds,['east','alias'])
  assert.deepEqual(sample.loginRequired,[{providerInstanceId:'west',driver:'codex',reason:'authorization_revoked'}])
  assert(!/private|workspace|@|127\.0\.0\.1/.test(JSON.stringify(sample)))
  const preview=await call('auto_delegate',{task:'preview',context})
  assert.equal(preview.status,'preview')
  assert.equal(preview.environmentId,'mini')
  assert.equal(preview.target.providerInstanceId,'east')
  assert.equal(preview.account.eligibleCount,2)
  assert.equal(preview.missingAccountSnapshots,undefined)
  const next=await call('auto_delegate',{...task,context,expectedTarget:preview.target})
  assert.equal(next.status,'native_dispatch_required')
  assert(!/private|fingerprint|windows|accountSnapshots/.test(JSON.stringify(next.next)))
  assert.deepEqual(remote.requests,['server.probe','server.refreshProviders','subscribeServerConfig'])
  assert(local.actions().some(args=>args.includes('access:write')&&args.includes('1m')))
  assert.equal(local.actions().filter(args=>args[2]==='revoke').length,local.requests+remote.pairings)
  remote.providers[0].usageLimits.windows[0].usedPercent=71
  assert.equal((await query()).accounts[0].windows[0].usedPercent,71)
  assert.equal(remote.exchanges,1)
  assert.equal(remote.pairings,2)
  assert.equal(remote.requests.length,6)
  const [a,b]=await Promise.all([query(),call('account_snapshot',{environmentId:'mini',driverKind:'other'})])
  assert.equal(a.accounts.length,1)
  assert.deepEqual(b.accounts,[])
  assert.equal(remote.requests.length,9)
  setLinks()
  assert.deepEqual(await query(),{error:'peer_not_linked'})
  setLinks(link)
  assert.equal((await query()).accounts.length,1)
  assert.equal(remote.exchanges,2)
  assert.equal(remote.pairings,4)
})

test('revoking the link on the target stops a cached client even if the descriptor still answers',async t=>{
  const {link,remote,query,setLinks,tools,call}=await linkedFixture(t)
  setLinks(link)
  const saved=await query()
  assert.equal(saved.source,'linked_t3')
  remote.reason='refused'
  assert.deepEqual(await query(),{error:'peer_access_denied'})
  const context=await collectContext(tools,{},{delegate:true,accountSnapshots:[saved]})
  assert.deepEqual(context.accountSnapshots,[])
  assert.equal(context.rows[1].reason,'peer_access_denied')
  assert.equal((await call('auto_delegate',{...task,context})).status,'account_probe_required')
  assert.equal(remote.exchanges,1)
  assert.equal(remote.requests.length,3)
})

test('T3 clock skew and a stale exhausted alias do not mask the current allowance',async t=>{
  const {link,setLinks,remote,tools,call,date,window}=await linkedFixture(t)
  setLinks(link)
  remote.providers[1].usageLimits={checkedAt:date(-60000),windows:[window(300,100),window(10080,100)]}
  for(const skew of [10000,-10000]) {
    remote.skew=skew
    const ctx=await collectContext(tools,{},{delegate:true,environmentId:'mini'})
    const a=ctx.accountSnapshots[0].accounts[0]
    assert(!a.full)
    assert(Date.parse(a.checkedAt)<=Date.now()&&Date.parse(a.checkedAt)>Date.now()-8000)
    assert.equal(a.windows[0].resetsAt,remote.providers[0].usageLimits.windows[0].resetsAt)
    const preview=await call('auto_delegate',{task:'preview',context:ctx})
    assert.equal(preview.target.providerInstanceId,'east')
    assert.equal(preview.account.windows[0].remainingPercent,6)
  }
})

test('all keeps usable devices and distinguishes offline, expired, reduced access and discovery failure',async t=>{
  const {link,call,query,setLinks,remote,date,dir}=await linkedFixture(t)
  setLinks(link,{...link,environmentId:'down',status:'unreachable'},
    {...link,environmentId:'old',expiresAt:date(-1000)},{...link,environmentId:'low',access:'auto'})
  const all=await call('account_snapshot',{all:true})
  assert.equal(all.partial,true)
  assert.deepEqual(all.devices.map(d=>d.error??d.environmentId),
    ['desk','mini','peer_unreachable','peer_expired','peer_access_denied'])
  assert.equal(all.loginRequired[0].environmentId,'mini')
  assert.equal(remote.pairings,1)
  const subset=await call('account_snapshot',{environmentIds:['old','down','unknown']})
  assert.deepEqual(subset.devices.map(d=>d.error),['peer_expired','peer_unreachable','peer_not_linked'])
  assert.equal(remote.pairings,1)
  assert.deepEqual(await call('account_snapshot',{environmentIds:['mini','mini']}),{error:'invalid_environment_selection'})
  setLinks({...link,access:'approval-required'})
  assert.deepEqual(await query(),{error:'peer_access_denied'})
  setLinks({...link,access:'read-only'})
  assert.deepEqual(await query(),{error:'peer_access_denied'})
  setLinks(link,link)
  assert.deepEqual(await query(),{error:'link_discovery_failed'})
  rmSync(join(dir,'links.json'))
  const failed=await call('account_snapshot',{all:true})
  assert.equal(failed.warning,'link_discovery_failed')
  assert.equal(failed.devices.length,1)
  assert.equal(failed.devices[0].accounts.length,2)
  assert.equal(remote.exchanges,1)
})

test('T3 pairing checks permission, origin, environment and granted scope before reading providers',async t=>{
  const {setLinks,link,remote,query}=await linkedFixture(t)
  setLinks(link)
  remote.reason='version'
  assert.deepEqual(await query(),{error:'peer_version_unsupported'})
  remote.reason='refused'
  assert.deepEqual(await query(),{error:'peer_access_denied'})
  delete remote.reason
  remote.url='http://insecure.invalid'
  assert.deepEqual(await query(),{error:'peer_origin_unavailable'})
  delete remote.url
  remote.id='another'
  assert.deepEqual(await query(),{error:'target_mismatch'})
  remote.id='mini'
  remote.redirect=true
  assert.deepEqual(await query(),{error:'peer_unreachable'})
  assert.equal(remote.exchanges,0)
  remote.redirect=false
  remote.scope='orchestration:read access:write'
  assert.deepEqual(await query(),{error:'peer_authorization_failed'})
  assert.equal(remote.requests.length,0)
  delete remote.scope
  remote.configId='another'
  assert.deepEqual(await query(),{error:'target_mismatch'})
  delete remote.configId
  remote.fail=true
  assert.deepEqual(await query(),{error:'quota_refresh_failed'})
})

test('late Antigravity limits reach local and peer snapshots without a second refresh',async t=>{
  const {setLinks,link,remote,local,call,save,date,window}=await linkedFixture(t)
  setLinks(link)
  const agent={driver:'antigravity',auth:{type:'oauth-personal',status:'authenticated',email:'person@example.invalid'}}
  const old={checkedAt:date(-10000),windows:[window(300,99)]}
  const current=()=>({checkedAt:date(0),windows:[window(300,12)]})
  save('agy',[],{...agent,usageLimits:old})
  local.skip=['agy.json']
  local.onRefresh=()=>{
    const timer=setTimeout(()=>save('agy',[],{...agent,usageLimits:current()}),350)
    t.after(()=>clearTimeout(timer))
  }
  const agy={...remote.providers[0],...agent,instanceId:'remote-agy',usageLimits:old}
  remote.providers.push(agy)
  remote.onSnapshot=chunk=>setTimeout(()=>{
    agy.usageLimits=current()
    chunk({type:'settingsUpdated'},{type:'providerStatuses',payload:{providers:remote.providers}})
  },100)
  const result=await call('account_snapshot',{all:true,driverKind:'antigravity'})
  assert.equal(result.partial,false)
  assert.deepEqual(result.devices.map(d=>d.accounts[0]?.windows[0]?.usedPercent),[12,12])
  assert.equal(local.requests,1)
  assert.deepEqual(remote.requests,['server.probe','server.refreshProviders','subscribeServerConfig'])
})

test('an unpublished background reading stays unknown while fresh providers remain available',async t=>{
  const {link,setLinks,remote,query}=await linkedFixture(t)
  setLinks(link)
  remote.providers.push({...remote.providers[0],driver:'antigravity',instanceId:'delayed',
    auth:{type:'oauth-personal',status:'authenticated',email:'delayed@example.invalid'},
    usageLimits:structuredClone(remote.providers[0].usageLimits)})
  const result=await query()
  assert.equal(result.accounts.find(a=>a.driver==='codex').windows.length,2)
  const delayed=result.accounts.find(a=>a.driver==='antigravity')
  assert.equal(delayed.checkedAt,null)
  assert.deepEqual(delayed.windows,[])
  assert.equal(delayed.full,false)
  assert.deepEqual(remote.requests,['server.probe','server.refreshProviders','subscribeServerConfig'])
})

test('a slow peer returns only the accounts that refreshed during the current call',async t=>{
  const {remote,link}=await linkedFixture(t)
  remote.slow=true
  const read=()=>readPeerLimits({url:link.urls[0],token:'private-client',timeoutMs:250})
  const fresh=remoteAccountSnapshot(await read())
  assert.equal(fresh.warning,'quota_refresh_incomplete')
  assert.equal(fresh.accounts[0].windows.length,2)
  remote.stale=true
  const stale=await read()
  assert.throws(()=>remoteAccountSnapshot(stale),/quota_refresh_failed/)
})

test('stale peer limits, duplicate instances and a missing local cache cannot invent quota',async t=>{
  const {setLinks,link,remote,query,call,tools,dir}=await linkedFixture(t)
  setLinks(link)
  remote.stale=true
  const stale=await query()
  assert.deepEqual(stale.accounts[0].windows,[])
  assert.equal(stale.accounts[0].checkedAt,null)
  remote.stale=false
  remote.providers.push(remote.providers[0])
  assert.deepEqual(await query(),{error:'peer_unverified'})
  remote.providers.pop()
  rmSync(join(dir,'caches'),{recursive:true})
  const context=await collectContext(tools,{},{delegate:true,environmentId:'mini'})
  const preview=await call('auto_delegate',{task:'preview',context})
  assert.equal(preview.target.providerInstanceId,'east')
  setLinks({...link,access:'auto'})
  assert.equal((await call('auto_delegate',{...task,context})).next,undefined)
})

test('automatic SSH peer collection checks environment and does not probe on inheritance',async t=>{
  const {tools,inventory,choose,config}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  const peer=await localAccountSnapshot({},'mini')
  config.mini={ssh:['fixture']}
  inventory.devices.find(d=>!d.local).accountPeer=true
  peer.accounts.forEach((a,i)=>{a.providerInstanceId=i?'west':'east';a.providerInstanceIds=[a.providerInstanceId]})
  let probes=0
  const native=new Proxy(tools,{get:(t,k)=>k.endsWith('__account_snapshot')?async args=>{
    if(!args.environmentId) return t[k](args)
    probes++
    assert.equal(args.environmentId,'mini')
    return {structuredContent:peer}
  }:t[k]})
  const collect=()=>collectContext(native,{},{delegate:true})
  await collectContext(native)
  assert.equal(probes,0)
  assert.equal(choose(await collect()).environmentId,'mini')
  assert.equal(probes,1)
  const saved={...peer,checkedAt:new Date(0).toISOString()}
  const latest=await collectContext(native,{},{delegate:true,accountSnapshots:[saved]})
  assert.equal(probes,2)
  assert.deepEqual(latest.accountSnapshots,[peer])
  peer.environmentId='another'
  const failed=await collect()
  assert.equal(failed.rows[1].reason,'account_snapshot_unavailable')
  assert.equal(choose(failed).environmentId,'desk')
  assert.deepEqual(choose(failed).missingAccountSnapshots,['mini'])
  assert.equal(choose(failed,undefined,task).status,'account_probe_required')
})

test('generic credentials stay opaque, scoped and separate from unavailable providers',async t=>{
  const {save,window,dir,state,tools,choose}=combinedFixture(t)
  const {localAccountSnapshot}=await import('./accounts.js')
  for(const id of ['a','b','disabled','unknown']) save(id,[],{
    driver:'demo-api',enabled:id!=='disabled',auth:{status:'authenticated',label:'sensitive',endpoint:'private-origin'},
    usageLimits:{checkedAt:new Date(Date.now()-1000).toISOString(),
      credentialFingerprint:id==='unknown'?undefined:'private-value',windows:[
        {...window(300,15),modelIds:['tiny']},{...window(300,100),modelIds:['other']}]} })
  writeFileSync(join(dir,'caches','auth.json'),'{}')
  const snap=await localAccountSnapshot()
  assert.equal(snap.unidentifiedCount,1)
  assert.deepEqual((await localAccountSnapshot({magpiePath:'missing'},'desk','demo-api')).accounts,snap.accounts)
  assert.equal(snap.accounts.length,1)
  assert.deepEqual(snap.accounts[0].providerInstanceIds,['a','b'])
  assert(!/private-|sensitive|credentialFingerprint|disabled|auth.json/.test(JSON.stringify(snap)))
  state.source.providers[0].driverKind='demo-api'
  for(const p of state.providers.desk) p.driverKind='demo-api'
  const context=await collectContext(tools,{},{delegate:true,environmentId:'desk'})
  const result=choose(context)
  assert.equal(result.target.driverKind,'demo-api')
  assert.equal(result.account.eligibleCount,1)
  assert.equal(result.account.windows[0].remainingPercent,85)
})

test('stdio account_snapshot and auto_delegate round trip without account mappings',async t=>{
  const {dir,config,state,tools}=combinedFixture(t)
  delete config.mini.instanceMap
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const {cli}=await quotaServer(t,dir,state.links)
  const conf=join(dir,'config.json')
  writeFileSync(conf,JSON.stringify(config))
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:cli,MORE_T3_CONFIG:conf})
  const snap=await call('account_snapshot')
  assert.equal(snap.environmentId,'desk')
  assert.deepEqual((await call('account_snapshot',{driverKind:'other'})).accounts,[])
  assert(!JSON.stringify(snap).includes('@'))
  assert.equal((await call('account_snapshot',{environmentId:'mini'})).error,'peer_access_denied')
  snap.environmentId='mini'
  for(const [i,a] of snap.accounts.entries()) {
    a.providerInstanceId=i?'west':'east'
    a.providerInstanceIds=[a.providerInstanceId]
  }
  const context=await collectContext(tools,{},{delegate:true,accountSnapshots:[snap]})
  const result=await call('auto_delegate',{task:'preview',context})
  assert.equal(result.target.providerInstanceId,'east')
  assert.equal(result.account.eligibleCount,2)
  assert.equal(result.environmentId,'mini')
  const dispatch=await call('auto_delegate',{...task,context,expectedTarget:result.target,
    expectedAccountFingerprint:result.account.fingerprint})
  assert.equal(dispatch.status,'native_dispatch_required')
  assert.deepEqual(dispatch.next.arguments.target,result.target)
  assert(!/fingerprint|private-|accountSnapshots|windows/.test(JSON.stringify(dispatch.next)))
  const repeat=await call('auto_delegate',{...task,clientRequestId:'second',context})
  assert.equal(repeat.status,'account_probe_required')
  assert.deepEqual(repeat.missingAccountSnapshots,['mini'])
  assert(!repeat.next)
  const fresh=await call('account_snapshot',{driverKind:'codex'})
  snap.checkedAt=fresh.checkedAt
  snap.accounts.forEach((a,i)=>{a.checkedAt=fresh.accounts[i].checkedAt})
  const next=await call('auto_delegate',{...task,clientRequestId:'second',context})
  assert.equal(next.status,'native_dispatch_required')
})

test('new collectors never use an old mapping in place of an unverified peer',async t=>{
  const {tools,choose}=combinedFixture(t)
  const context=await collectContext(tools,{},{delegate:true})
  assert.deepEqual(context.accountSnapshots,[])
  const {accountSnapshots,...omitted}=context
  assert.equal(choose(omitted,undefined,task).status,'account_probe_required')
  const preview=choose(context)
  assert.equal(preview.environmentId,'desk')
  assert.deepEqual(preview.missingAccountSnapshots,['mini'])
  const result=choose(context,undefined,task)
  assert.equal(result.status,'account_probe_required')
  assert(!result.next)
})

test('read-only worker verifies its own environment before emitting the snapshot',async t=>{
  const {dir}=combinedFixture(t)
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const rpc=await quotaServer(t,dir)
  const run=environmentId=>{
    const result=promisify(execFile)(process.execPath,[join(root,'server.js'),'--peer'],{
      env:{...process.env,T3CODE_HOME:dir,T3CODE_CLI_PATH:rpc.cli,MORE_T3_CONFIG:''},encoding:'utf8'
    })
    result.child.stdin.end(JSON.stringify({action:'account_snapshot',environmentId}))
    return result
  }
  await assert.rejects(run('mini'))
  assert.equal(rpc.requests,0)
  assert.equal(JSON.parse((await run('desk')).stdout).accounts.length,2)
  assert.equal(rpc.requests,1)
})

test('agent setup installs nine commands under the active profile without copying session data', t=>{
  const home=join(scratch(t),'User Area')
  const env={...process.env,HOME:home,USERPROFILE:home,CODEX_HOME:join(home,'custom codex'),
    CLAUDE_CONFIG_DIR:join(home,'custom claude'),GEMINI_HOME:join(home,'custom gemini'),
    T3CODE_HOME:join(home,'T3 profile'),T3CODE_CLI_PATH:join(home,'local bin','t3'),
    T3CODE_THREAD_ID:'never-persist-this-thread',T3_MCP_TOKEN:'never-persist-this-secret'}
  const setup=(...args)=>JSON.parse(execFileSync(process.execPath,
    [join(root,'install.js'),'--json',...args],{env,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}))
  const clients=[
    ['codex',join(env.CODEX_HOME,'skills')],['claude',join(env.CLAUDE_CONFIG_DIR,'skills')],
    ['antigravity',join(env.GEMINI_HOME,'config','skills')],['opencode',join(home,'.agents','skills')]
  ]
  for(const [driver,dir] of clients) {
    const preview=setup('--check','--client',driver)
    assert.equal(preview.skillsDir,dir)
    assert.equal(preview.applied,false)
    assert(!existsSync(dir))
    assert.equal(preview.add.length,9)
    assert(preview.add.includes('more-t3code-auto-delegate-task'))
    assert(!JSON.stringify(preview).includes('never-persist'))
    assert.deepEqual(preview.registration.server.env,{T3CODE_HOME:env.T3CODE_HOME,T3CODE_CLI_PATH:env.T3CODE_CLI_PATH})
    assert.equal(setup('--apply','--client',driver).applied,true)
    assert.deepEqual(setup('--client',driver,'--apply').unchanged,skills)
    for(const name of skills) assert(existsSync(join(dir,name,'SKILL.md')))
  }
  const existing=join(clients[0][1],skills[0],'SKILL.md')
  writeFileSync(existing,'custom content')
  assert.throws(()=>setup('--client','codex','--apply'),err=>{
    const out=JSON.parse(err.stdout)
    return !out.registration&&!out.applied&&out.conflicts[0]===skills[0]
  })
  assert.equal(readFileSync(existing,'utf8'),'custom content')
  const other=join(home,'preview only')
  assert.throws(()=>setup('--check','--apply','--skills-dir',other))
  assert(!existsSync(other))
})

test('fresh native sessions refresh before measuring load without a config, Magpie or SSH',async t=>{
  const {dir,tools,inventory,state}=combinedFixture(t)
  delete inventory.accountMode
  mkdirSync(join(dir,'userdata'))
  writeFileSync(join(dir,'userdata','environment-id'),'desk')
  const rpc=await quotaServer(t,dir)
  const call=await stdio(t,dir,{T3CODE_CLI_PATH:rpc.cli})
  const service={mcp__t3_code__t3_environment_links:async()=>({structuredContent:{environmentId:'desk',links:[]}})}
  for(const name of ['t3_thread_list','orchestrator_capabilities','t3_environment_read'])
    service['mcp__t3_code__'+name]=tools['mcp__t3_code__'+name]
  for(const name of ['devices','device_load','account_snapshot','auto_delegate'])
    service['mcp__my_tools__'+name]=async args=>({structuredContent:await call(name,args)})
  const collect=(overrides={},filter={})=>collectContext(service,overrides,{delegate:true,...filter})
  const context=await collect()
  assert.equal(rpc.requests,1)
  assert(Date.parse(context.localQuotaAt)<=context.rows[0].sampledAt)
  assert.equal(context.accountMode,'auto')
  assert.equal(context.account.driverKind,'codex')
  assert.equal(context.rows.length,1)
  assert(context.sourceBound)
  const preview=await call('auto_delegate',{context,task:'dry-run'})
  assert.equal(rpc.requests,1)
  assert.equal(preview.status,'preview')
  assert.equal(preview.account.source,'t3')
  assert.equal(preview.account.eligibleCount,2)
  assert.equal(preview.target.providerInstanceId,'a')
  assert.equal(preview.next,undefined)
  const second=await call('auto_delegate',{context,task:'again',usedProviderInstanceIds:preview.usedProviderInstanceIds})
  assert.equal(rpc.requests,2)
  assert.equal(second.target.providerInstanceId,'b')
  const pinned=await collect({providerInstanceId:'b'})
  assert(!pinned.account)
  assert.equal((await call('auto_delegate',{context:pinned,task:'pinned'})).target.providerInstanceId,'b')
  state.providers.desk.push({...state.source.providers[0]})
  const inherited=await collect({},{accountMode:'inherit'})
  assert.deepEqual((await call('auto_delegate',{context:inherited,task:'inherited'})).target,{})
  const duplicate={...service}
  for(const [name,fn] of Object.entries(service)) if(name.startsWith('mcp__my_tools__'))
    duplicate[name.replace('my_tools','other_tools')]=fn
  await assert.rejects(collectContext(duplicate),/ambiguous_more_t3_server/)
})

test('different T3 hosts can expose scoped or flat tools and raw results', async()=>{
  const f=fixture()
  const more={devices:async()=>f.inventory}
  for(const name of ['account_snapshot','auto_delegate','device_load'])
    more[name]=()=>assert.fail('unexpected '+name)
  for(const tools of [{'more-t3-code':more},{...more}]) {
    for(const name of ['t3_thread_list','t3_environment_links','t3_project_list','orchestrator_capabilities','t3_environment_read'])
      tools[name]=args=>f.call(name,args)
    const context=await collectContext(tools)
    assert(context.sourceBound)
    assert.equal(context.rows.filter(row=>row.compatible).length,ids.length)
  }
})

test('an explicit inherit policy, fixed channel and telemetry never switch the account',async()=>{
  const {tools}=fixture({config:{desk:{accounts:{mode:'inherit'}}}})
  const native=await collectContext(tools,{},{delegate:true})
  assert(!native.account)
  assert(!native.accountSnapshots)
  assert(!native.rows[0].providerInstanceIds)
  const forced=await collectContext(tools,{},{delegate:true,accountMode:'auto'})
  assert.equal(forced.accountMode,'auto')
  assert.equal(forced.account.driverKind,'mock')
  assert(!(await collectContext(fixture().tools)).account)
  const ctx=await collectContext(fixture().tools,{providerInstanceId:'demo'},{delegate:true})
  assert(!ctx.account)
})

test('new users can merge different remote channel names by subscription without any mapping',async t=>{
  const {tools,inventory,dir,state}=combinedFixture(t)
  delete inventory.accountMode
  const {localAccountSnapshot}=await import('./accounts.js')
  const peer=await localAccountSnapshot({},'mini')
  for(const [i,entry] of peer.accounts.entries()) {
    entry.providerInstanceId=i?'west':'east'
    entry.providerInstanceIds=[entry.providerInstanceId]
  }
  assert(!existsSync(join(dir,'devices.json')))
  const ctx=await collectContext(tools,{},{delegate:true,accountSnapshots:[peer]})
  const decision=prepare({},state.local,inventory,{context:ctx,task:'preview'})
  assert.equal(decision.target.providerInstanceId,'east')
  assert.equal(decision.account.eligibleCount,2)
  assert.equal(decision.account.source,'t3')
  assert.equal(decision.environmentId,'mini')
  const incomplete=await collectContext(tools,{},{delegate:true})
  const blocked=prepare({},state.local,inventory,{...task,context:incomplete})
  assert.equal(blocked.status,'account_probe_required')
  assert.equal(blocked.submitted,false)
  assert.deepEqual(blocked.missingAccountSnapshots,['mini'])
  assert(!blocked.next)
})

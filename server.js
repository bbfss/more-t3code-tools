import {login} from './oauth.js'
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {z} from 'zod'
import {readFileSync,existsSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {parseCliArgs,callTool} from 't3-delete-sessions/src/server.js'
import {snapshot,tokens} from './monitor.js'
import {family,localCleaner} from './family.js'
import {discoverDevices,prepare,mergeLoad,prepareProcessProbe} from './native.js'
import {route,select,withHost,hostStatus} from './route.js'

const path=process.env.MORE_T3_CONFIG||new URL('./devices.json',import.meta.url)
const config=existsSync(path)?JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')):{}
const identity=async()=> (await callTool('inspect_target',{},parseCliArgs(['--auto-local']))).environment_id
const overrides=z.strictObject({
  driverKind:z.string().trim().min(1).optional(),
  providerInstanceId:z.string().trim().min(1).optional(),
  model:z.string().trim().min(1).optional(),
  options:z.record(z.string(),z.union([z.string(),z.boolean()])).optional()
}).optional()
const context=z.object({
  overrides,
  environmentId:z.string().min(1),projectId:z.string().min(1),
  rows:z.array(z.object({
    environmentId:z.string().min(1),projectId:z.string().min(1),compatible:z.boolean(),
    sampledAt:z.number().int(),machine:z.object({cpuCount:z.number(),cpuUsedPercent:z.number().nullable(),
      memoryAvailableGb:z.number(),memoryTotalGb:z.number(),diskFreeGb:z.number().nullable().optional(),
      pressure:z.object({memory:z.string(),cpu:z.string(),io:z.string(),disk:z.string()}).optional()})
  })).max(100)
})
const limit=z.number().int().min(1).max(30).default(5)
async function worker(q) {
  if(q.environmentId!==await identity()) throw Error('target_mismatch')
  if(q.action==='snapshot') return snapshot(limit.parse(q.limit))
  if(!['preview','children','remote'].includes(q.action)) throw Error('invalid_peer_request')
  return localCleaner(q)
}
function peer(q) {
  const args=config[q.environmentId]?.ssh
  if(!Array.isArray(args)||!args.length) throw Error('peer_not_configured')
  return new Promise((resolve,reject)=>{
    const p=spawn('ssh',['-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oConnectTimeout=12',...args],
      {windowsHide:true,stdio:['pipe','pipe','ignore']})
    p.stdout.setEncoding('utf8')
    let data=''
    const timer=setTimeout(()=>p.kill(),90000)
    p.stdout.on('data',buf=>{data+=buf;if(data.length>2000000)p.kill()})
    const fail=()=>reject(Error('peer_unverified'))
    p.on('error',fail)
    p.stdin.on('error',fail)
    p.on('close',code=>{
      clearTimeout(timer)
      try {if(code===0) return resolve(JSON.parse(data))} catch {}
      fail()
    })
    p.stdin.end(JSON.stringify(q))
  })
}
if(process.argv[2]==='--peer') {
  try {
    const data=await worker(JSON.parse(readFileSync(0,'utf8')))
    process.stdout.write(JSON.stringify(data))
  } catch {process.exitCode=1}
} else {
  const server=new McpServer({name:'more-t3-code',version:'0.2.1'})
  function tool(name,description,inputSchema,fn,readOnlyHint=true) {
    server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint,
      destructiveHint:name==='deletefamily'}},async args=>{
      try {
        const data=await fn(args)
        return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]}
      } catch(e) {
        const code=/^[a-z][a-z_]{2,70}$/.test(e.message)?e.message:'operation_failed'
        return {isError:true,content:[{type:'text',text:JSON.stringify({error:code})}]}
      }
    })
  }
  let pending=false,lastError
  tool('oauth_status','Check T3 authorization and required tools without exposing credentials.',{},async()=>{
    if(pending) return {status:'awaiting_browser'}
    if(lastError) {const err=lastError;lastError=undefined;throw err}
    return hostStatus()
  })
  tool('oauth_login','Start Windows browser authorization only on request. Check oauth_status after consent.',{},()=>{
    if(!pending) {
      pending=true
      lastError=undefined
      login().catch(error=>{lastError=error}).finally(()=>{pending=false})
    }
    return {status:'starting_or_pending',next:'oauth_status'}
  },false)
  tool('token_usage','Local TokenMonitor archive totals and latest quota samples. pp is percentage points. No account names.',{},()=>tokens())
  tool('devices','Check live T3 CLI link status and project mapping. No browser login.',{},
    async()=>discoverDevices(await identity(),config))
  tool('device_load','CPU, memory, free disk and top processes by RSS. Local by default. all queries configured peers.',
    {environmentId:z.string().optional(),all:z.boolean().default(false),context:context.optional(),limit},async a=>{
      const id=await identity()
      const ids=a.all?[...new Set([id,...Object.keys(config)])]:[a.environmentId||id]
      const receivedAt=Date.now()
      const rows=await Promise.all(ids.map(async environmentId=>{
        try {return {environmentId,...await (id===environmentId?snapshot(a.limit):
          peer({environmentId,action:'snapshot',limit:a.limit}))}}
        catch {return {environmentId,error:'snapshot_unavailable'}}
      }))
      return mergeLoad(id,rows,a.context,config,receivedAt)
    })
  tool('prepare_process_probe','Prepare one read-only native child for a device without SSH. Does not submit it. Inherits session settings unless explicitly requested in context.overrides. Requires fresh T3 context.',
    {environmentId:z.string().min(1),context,limit},async a=>{
      const id=await identity()
      return prepareProcessProbe(config,id,discoverDevices(id,config),a.context,a.environmentId,a.limit)
    })
  tool('select_device','Rank recent compatible T3 snapshots. Does not dispatch.',
    {rows:z.array(z.object({environmentId:z.string(),projectId:z.string(),status:z.string(),
      compatible:z.boolean(),sampledAt:z.number(),weight:z.number().optional(),alwaysOn:z.boolean().optional(),
      machine:z.object({cpuCount:z.number(),cpuUsedPercent:z.number().nullable(),memoryAvailableGb:z.number(),
        memoryTotalGb:z.number()})}))},({rows})=>{
      const selected=select(rows)
      if(!selected) throw Error('no_compatible_target')
      return {selected}
    })
  tool('auto_delegate','Inherit session provider, model and options. Explicit overrides belong in context.overrides or top-level overrides for bridge only. Pass fresh native T3 context to prepare a delegate_task without login. native_dispatch_required is NOT submitted. Only an explicitly configured thread-bound bridge can submit directly.',
    {overrides,context:context.optional(),task:z.string().trim().min(1),title:z.string().optional(),environmentId:z.string().optional(),
      dryRun:z.boolean().default(true),clientRequestId:z.string().min(1).optional()},
    async a=>{
      if(a.context) {
        if(a.overrides) throw Error('use_context_overrides')
        const id=await identity()
        return prepare(config,id,discoverDevices(id,config),a)
      }
      if(!process.env.T3_MCP_URL) throw Error('native_context_required')
      return withHost(call=>route(call,config,a))
    },false)
  tool('deletefamily','Only on explicit request. Preview by default. Remote descendants first, then local children and detached self-delete.',
    {dryRun:z.boolean().default(true),confirmGit:z.boolean().default(false),threadId:z.string().min(1)},async a=>{
      const id=await identity()
      if(!id||a.threadId!==process.env.T3CODE_THREAD_ID) throw Error('current_thread_unbound')
      return family({environmentId:id,threadId:a.threadId},q=>q.environmentId===id?localCleaner(q):peer(q),a)
    },false)
  await server.connect(new StdioServerTransport())
}

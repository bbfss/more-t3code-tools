import {localAccountSnapshot,remoteAccountSnapshot,readQuotas,refreshQuotas} from './accounts.js'
import {forgetUnlinkedPeers,peerProviders} from './peer-quota.js'
import {linkedStatus,writable} from './skills/more-t3code-dashboard/context.js'
import {login} from './oauth.js'
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {z} from 'zod'
import {readFileSync,existsSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {snapshot,tokens} from './monitor.js'
import {family,localCleaner,nativeFamily} from './family.js'
import {discoverDevices,linkedEnvironments,prepare,mergeLoad,loadIds,prepareProcessProbe} from './native.js'
import {route,select,withHost,hostStatus} from './route.js'
import pkg from './package.json' with {type:'json'}

const idSchema=z.string().trim().min(1)
const path=process.env.MORE_T3_CONFIG||new URL('./devices.json',import.meta.url)
const accountMode=z.enum(['auto','inherit'])
const mappings=z.record(idSchema,z.object({
  accounts:z.object({mode:accountMode.default('inherit'),magpiePath:idSchema.optional(),
    resetHours:z.number().nonnegative().optional(),creditHours:z.number().nonnegative().optional(),
    maxAgeMinutes:z.number().positive().optional()}).optional(),
  instanceMap:z.record(idSchema,idSchema).refine(m=>new Set(Object.values(m)).size===Object.keys(m).length).optional(),
  label:z.string().optional(),projectId:idSchema.optional(),weight:z.number().optional(),
  alwaysOn:z.boolean().optional(),ssh:z.array(z.string()).optional()
}))
function readConfig() {
  try {
    if(!existsSync(path)&&!process.env.MORE_T3_CONFIG) return {}
    return mappings.parse(JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')))
  } catch {return null}
}
const config=readConfig()
async function identity(optional=false) {
  let id
  const home=process.env.T3CODE_HOME||join(homedir(),'.t3')
  try {id=readFileSync(join(home,'userdata','environment-id'),'utf8').trim()}
  catch {}
  if(!id&&!optional) throw Error('environment_unbound')
  return id||null
}
const overrides=z.strictObject({
  driverKind:z.string().trim().min(1).optional(),
  providerInstanceId:z.string().trim().min(1).optional(),
  model:z.string().trim().min(1).optional(),
  options:z.record(z.string(),z.union([z.string(),z.boolean()])).optional()
}).optional()
// Offline or read-only devices may have no project or metrics. select() excludes
// incomplete rows without discarding the usable machines in the same sample.
const row=z.object({
  providerInstanceIds:z.array(idSchema).optional(),
  loginRequired:z.array(z.strictObject({providerInstanceId:idSchema,reason:z.enum([
    'authorization_revoked','login_expired','login_required'
  ])})).optional(),
  environmentId:idSchema,projectId:idSchema.optional(),compatible:z.boolean(),
  status:z.string().optional(),access:z.string().optional(),
  projectMatch:z.enum(['current','configured','repository']).optional(),
  sampledAt:z.number().int().optional(),machine:z.object({
    cpuCount:z.number(),cpuUsedPercent:z.number().nullable(),
    memoryAvailableGb:z.number(),memoryTotalGb:z.number(),diskFreeGb:z.number().nullable().optional(),
    pressure:z.object({memory:z.string(),cpu:z.string(),io:z.string(),disk:z.string()}).optional()
  }).optional()
})
const fingerprint=z.string().regex(/^[a-f0-9]{24}$/)
const loginRecoveryPrompt='已检测到需要重新登录的渠道。刷新令牌被撤销或失效时，刷新额度无法恢复登录。即使已选中其他账号，也要主动告知用户 loginRequired 中的设备、渠道和原因。暂停使用失效渠道，按宿主授权规则发起或续接一次官方登录恢复，避免重复派发。仅查询或预览时只提醒。需本人验证时立即说明操作入口。恢复后在原设备核对账号、工作区和额度。'
const accountSnapshot=z.strictObject({
  loginRecoveryPrompt:z.string().optional(),
  warning:z.enum(['quota_refresh_failed','quota_refresh_incomplete']).optional(),
  environmentId:idSchema,source:z.enum(['local_t3_cache','linked_t3']),checkedAt:idSchema,unidentifiedCount:z.number().int().nonnegative(),
  loginRequired:z.array(z.strictObject({driver:idSchema,providerInstanceId:idSchema,reason:z.enum([
    'authorization_revoked','login_expired','login_required'
  ])})).optional(),
  accounts:z.array(z.strictObject({
    fingerprint,driver:idSchema,providerInstanceId:idSchema,providerInstanceIds:z.array(idSchema).min(1),
    plan:idSchema.optional(),source:z.enum(['t3','magpie']).optional(),checkedAt:idSchema.nullable(),
    full:z.boolean(),blockedWindows:z.array(z.strictObject({id:idSchema.optional(),
      modelIds:z.array(idSchema).optional(),resetsAt:idSchema})).optional(),
    credits:z.strictObject({availableCount:z.number(),nextExpiresAt:idSchema.optional()}).optional(),
    windows:z.array(z.strictObject({id:idSchema.optional(),kind:idSchema.optional(),
      windowDurationMins:z.number().optional(),usedPercent:z.number(),resetsAt:idSchema.optional(),
      zeroSpendCap:z.boolean().optional(),modelIds:z.array(idSchema).optional()}))
  }))
})
const context=z.object({
  localQuotaAt:idSchema.optional(),
  loginRequired:z.array(z.strictObject({environmentId:idSchema,providerInstanceId:idSchema,
    reason:z.enum(['authorization_revoked','login_expired','login_required'])})).optional(),
  accountSnapshots:z.array(accountSnapshot).optional(),
  accountMode:accountMode.optional(),
  account:z.strictObject({driverKind:idSchema.optional(),model:idSchema,options:z.record(idSchema,z.union([z.string(),z.boolean()]))}).optional(),
  overrides,environmentId:idSchema,projectId:idSchema.optional(),sourceBound:z.boolean().optional(),
  requestedEnvironmentId:idSchema.optional(),rows:z.array(row).max(1000)
})
const limit=z.number().int().min(1).max(30).default(5)
let preparedQuota
async function refreshedSnapshot(id,driverKind) {
  const policy=config?.[id]?.accounts
  let startedAt
  try {startedAt=await refreshQuotas(policy,driverKind)}
  catch(error) {
    if(driverKind||!policy?.magpiePath) throw error
    const codex=await localAccountSnapshot(policy,id,'codex')
    if(!codex.accounts.length) throw error
    return {...codex,warning:'quota_refresh_failed'}
  }
  const snapshot=await localAccountSnapshot(policy,id,driverKind,startedAt)
  if(startedAt) preparedQuota={id,driverKind,startedAt,checkedAt:snapshot.checkedAt}
  return snapshot
}

async function delegationQuotas(id,ctx) {
  if(!ctx.account) return
  const driver=ctx.account.driverKind??'codex'
  const policy=config[id]?.accounts
  if(driver==='codex'&&policy?.magpiePath&&ctx.rows.some(row=>row.compatible&&
     (row.environmentId===id||!ctx.accountSnapshots&&config[row.environmentId]?.instanceMap))) return readQuotas(policy)
  // The collector refreshes before sampling machine load. Consume that local read once.
  // A direct MCP request or a reused context must get its own refresh.
  const prior=preparedQuota
  if(prior&&prior.id===id&&prior.driverKind===driver&&prior.checkedAt===ctx.localQuotaAt&&
     Date.now()-Date.parse(prior.checkedAt)<=120000) {
    preparedQuota=undefined
    ctx.refreshStartedAt=prior.startedAt
  } else if(ctx.rows.some(row=>row.compatible&&(row.environmentId===id||
    !ctx.accountSnapshots&&!ctx.account.driverKind&&config[row.environmentId]?.instanceMap))) {
    ctx.refreshStartedAt=await refreshQuotas(policy,driver)
  }
}

// A native peer probe can cover preview and one dispatch, never a second task.
const usedPeerReads=new Map()
function prepareDelegation(id,inventory,args,accounts) {
  const ctx=args.context
  if(ctx.accountSnapshots) ctx.accountSnapshots=ctx.accountSnapshots.filter(s=>{
    const last=usedPeerReads.get(s.environmentId)
    return last===undefined||Date.parse(s.checkedAt)>last
  })
  const result=prepare(config,id,inventory,args,Date.now(),accounts)
  if(ctx.account&&result.status==='native_dispatch_required') {
    for(const s of ctx.accountSnapshots??[]) {
      if(ctx.rows.some(row=>row.environmentId===s.environmentId&&row.compatible))
        usedPeerReads.set(s.environmentId,Date.parse(s.checkedAt))
    }
  }
  return result
}
async function worker(q) {
  if(!config) throw Error('invalid_configuration')
  if(q.environmentId!==await identity()) throw Error('target_mismatch')
  if(q.action==='account_snapshot') return refreshedSnapshot(q.environmentId,idSchema.optional().parse(q.driverKind))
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
async function linkedSnapshot(link,driverKind) {
  if(!link) throw Error('peer_not_linked')
  const {environmentId}=link
  const status=linkedStatus(link)
  if(status!=='reachable') throw Error(status==='expired'?'peer_expired':'peer_unreachable')
  if(!writable(link.access)) throw Error('peer_access_denied')
  const result=config?.[environmentId]?.ssh?.length
    ?await peer({environmentId,driverKind,action:'account_snapshot'})
    :remoteAccountSnapshot(await peerProviders(link),driverKind)
  if(result?.environmentId!==environmentId) throw Error('target_mismatch')
  const parsed=accountSnapshot.safeParse(result)
  if(!parsed.success) throw Error('peer_unverified')
  return parsed.data
}

function errorCode(e) {
  return /^[a-z][a-z_]{2,70}$/.test(e?.message)?e.message:'operation_failed'
}

async function queryAccounts({environmentId,environmentIds,driverKind,all}) {
  if(environmentIds&&(all||environmentId||new Set(environmentIds).size!==environmentIds.length))
    throw Error('invalid_environment_selection')
  const id=await identity(true)
  if(environmentId===id||!environmentId&&!all&&!environmentIds) return refreshedSnapshot(id,driverKind)
  if(!id) throw Error('environment_unbound')
  const links=linkedEnvironments(id)
  forgetUnlinkedPeers(links??[])
  if(environmentId) {
    if(!links) throw Error('link_discovery_failed')
    return linkedSnapshot(links.find(l=>l.environmentId===environmentId),driverKind)
  }
  const byId=new Map(links?.map(link=>[link.environmentId,link]))
  const targets=environmentIds??[id,...byId.keys()]
  const devices=await Promise.all(targets.map(async environmentId=>{
    try {
      if(environmentId===id) return await refreshedSnapshot(id,driverKind)
      if(!links) throw Error('link_discovery_failed')
      return await linkedSnapshot(byId.get(environmentId),driverKind)
    } catch(e) {return {environmentId,error:errorCode(e)}}
  }))
  const loginRequired=devices.flatMap(d=>(d.loginRequired??[]).map(issue=>({environmentId:d.environmentId,...issue})))
  return {environmentId:id,devices,partial:!links||devices.some(d=>d.error||d.warning),
    ...!links?{warning:'link_discovery_failed'}:{},...loginRequired.length?{loginRequired}:{}}
}

if(process.argv[2]==='--peer') {
  try {
    const data=await worker(JSON.parse(readFileSync(0,'utf8')))
    process.stdout.write(JSON.stringify(data))
  } catch {process.exitCode=1}
} else {
  const server=new McpServer({name:'more-t3-code',version:pkg.version})
  function tool(name,description,inputSchema,fn,readOnlyHint=true) {
    server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint,
      destructiveHint:name==='deletefamily'}},async args=>{
      try {
        if(!config&&!['token_usage','oauth_login','oauth_status','select_device','account_snapshot'].includes(name))
          throw Error('invalid_configuration')
        const result=await fn(args)
        const data=result.loginRequired?.length
          ?{loginRecoveryPrompt,loginRequired:result.loginRequired,...result}
          :result
        return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]}
      } catch(e) {
        const code=errorCode(e)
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
  tool('account_snapshot','Refresh pseudonymous quota windows. Local by default. Use all for current T3 links, environmentId for one device or environmentIds for a subset. Full-access links automatically authorize a read-only T3 client. Explicit SSH peers are preserved.',
    {environmentId:idSchema.optional(),environmentIds:z.array(idSchema).min(1).max(1000).optional(),
      driverKind:idSchema.optional(),all:z.boolean().default(false)},queryAccounts,false)

  tool('devices','Check live T3 CLI link status and project mapping. No browser login.',{},
    async()=>discoverDevices(await identity(true),config))
  tool('device_load','CPU, memory, free disk and top processes by RSS. Local by default. all includes linked devices. An explicit device limits the request.',
    {environmentId:idSchema.optional(),all:z.boolean().default(false),context:context.optional(),limit},async a=>{
      const id=await identity(true)
      if(!id) {
        if(a.environmentId||a.context) throw Error('environment_unbound')
        const local=await snapshot(a.limit)
        return {devices:[{...local,local:true}],partial:true,warning:'environment_unbound'}
      }
      const inventory=a.all&&!a.environmentId&&!a.context?.requestedEnvironmentId?
        discoverDevices(id,config):{devices:[]}
      const ids=loadIds(id,inventory,a)
      const rows=await Promise.all(ids.map(async environmentId=>{
        try {
          if(id===environmentId) return {environmentId,...await snapshot(a.limit)}
          const row=a.context?.rows.find(r=>r.environmentId===environmentId)
          const link=inventory.devices.find(d=>d.environmentId===environmentId)
          const status=row?.status??link?.status
          if(status&&status!=='reachable'&&status!=='unknown')
            return {environmentId,status,error:'snapshot_unavailable'}
          return {environmentId,...await peer({environmentId,action:'snapshot',limit:a.limit})}
        }
        catch {return {environmentId,error:'snapshot_unavailable'}}
      }))
      return mergeLoad(id,rows,a.context,config)
    })
  tool('prepare_process_probe','Prepare one read-only native child for a device without SSH. Does not submit it. Inherits session settings unless explicitly requested in context.overrides. Requires fresh T3 context.',
    {environmentId:idSchema,context,limit},async a=>{
      const id=await identity()
      return prepareProcessProbe(config,id,discoverDevices(id,config),a.context,a.environmentId,a.limit)
    })
  tool('select_device','Rank recent compatible T3 snapshots. Does not dispatch.',
    {environmentId:idSchema.optional(),rows:z.array(row.extend({
      weight:z.number().optional(),alwaysOn:z.boolean().optional()
    }))},({rows,environmentId})=>{
      const selected=select(rows,Date.now(),environmentId)
      if(!selected) throw Error('no_compatible_target')
      return {selected}
    })
  tool('auto_delegate','Use collectContext(tools, overrides, {delegate:true}) to choose a device and a compatible account together. Pass verified peer snapshots in context.accountSnapshots. account_probe_required is unsubmitted. Preview includes the chosen channel, plan and quota windows. Explicit overrides belong in context.overrides or top-level overrides for bridge only. Pass fresh native T3 context to prepare a delegate_task without login. native_dispatch_required is NOT submitted. Only an explicitly configured thread-bound bridge can submit directly.',
    {expectedTarget:z.record(z.string(),z.unknown()).optional(),expectedAccountFingerprint:fingerprint.optional(),accountMode:accountMode.optional(),usedProviderInstanceIds:z.array(idSchema).optional(),
      overrides,context:context.optional(),task:z.string().trim().min(1),title:z.string().optional(),environmentId:idSchema.optional(),
      dryRun:z.boolean().default(true),clientRequestId:z.string().min(1).optional()},
    async a=>{
      if(a.context) {
        if(a.overrides) throw Error('use_context_overrides')
        const id=await identity()
        const accounts=await delegationQuotas(id,a.context)
        return prepareDelegation(id,discoverDevices(id,config),a,accounts)
      }
      if(a.expectedTarget||a.expectedAccountFingerprint) throw Error('native_context_required')
      if(a.accountMode==='auto') throw Error('bridge_auto_account_unsupported')
      if(!process.env.T3_MCP_URL) throw Error('native_context_required')
      return withHost(call=>route(call,config,a))
    },false)
  const endpoint=z.object({environmentId:idSchema,threadId:idSchema})
  const record=z.record(z.string(),z.unknown())
  tool('deletefamily','Preview the bound family. remote_pending requires host delegation and verified receipts. SSH is optional.',
    {dryRun:z.boolean().default(true),confirmGit:z.boolean().default(false),threadId:idSchema,
      transport:z.enum(['native','ssh']).default('native'),approvedLocal:record.optional(),
      approvedPlans:z.array(record).optional(),
      remoteReceipts:z.array(record).optional(),workers:z.array(endpoint).optional(),
      attempts:z.array(z.object({environmentId:idSchema,threadId:idSchema.optional(),
        providerInstanceId:idSchema,status:idSchema})).optional(),
      candidates:z.array(z.object({environmentId:idSchema,providerInstanceId:idSchema,model:idSchema,
        options:z.record(z.string(),z.union([z.string(),z.boolean()])).optional(),sampledAt:z.number(),reachable:z.boolean(),
        writable:z.boolean(),canRunChildTask:z.boolean(),modelSupported:z.boolean(),
        signedIn:z.boolean(),quotaAvailable:z.boolean(),cleanupAvailable:z.boolean()})).optional()},async a=>{
      const id=await identity()
      if(!id||a.threadId!==process.env.T3CODE_THREAD_ID) throw Error('current_thread_unbound')
      if(a.transport==='native') return nativeFamily({environmentId:id,threadId:a.threadId},a)
      return family({environmentId:id,threadId:a.threadId},q=>q.environmentId===id?localCleaner(q):peer(q),a)
    },false)
  await server.connect(new StdioServerTransport())
}

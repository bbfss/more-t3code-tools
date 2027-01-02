import {execFile} from 'node:child_process'
import {readdirSync,readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,isAbsolute} from 'node:path'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual,promisify} from 'node:util'
import {resolveT3Cli} from './cleanup/platform.js'
import {refreshT3Limits} from './cleanup/ws-rpc.js'

const hour=3600000
const unavailable='quota_unavailable_refresh_and_recollect'

const t3Home=()=>process.env.T3CODE_HOME||join(homedir(),'.t3')

export function localT3() {
  const baseDir=t3Home()
  const {origin}=JSON.parse(readFileSync(join(baseDir,'userdata','server-runtime.json'),'utf8'))
  return {cli:resolveT3Cli(process.env.T3CODE_CLI_PATH||'t3'),baseDir,url:origin}
}

// Share only a refresh that is still running. Sequential requests always query T3 again.
let refreshing
export async function refreshQuotas(policy,driverKind) {
  if(policy?.magpiePath&&(driverKind==='codex'||!driverKind&&
    ![...instances().records.values()].some(c=>c.driver!=='codex'&&ready(c)))) return
  if(!refreshing) {
    try {
      refreshing=refreshT3Limits({...localT3(),readProviders:()=>[...instances().records.values()]})
        .finally(()=>{refreshing=undefined})
    } catch {throw Error('quota_refresh_failed')}
  }
  return refreshing
}

// Optional, explicit Codex quota source for installations that configured it.
export async function readQuotas(policy) {
  if(!policy?.magpiePath) return
  if(!isAbsolute(policy.magpiePath)) throw Error(unavailable)
  try {
    const {stdout}=await promisify(execFile)(policy.magpiePath,['accounts','codex','--json'],
      {encoding:'utf8',windowsHide:true,timeout:10000})
    const data=JSON.parse(stdout.replace(/^\uFEFF/,''))
    if(Array.isArray(data)&&data.length) return data
  } catch {}
  throw Error(unavailable)
}

function instances(optional=false) {
  const dir=join(t3Home(),'caches')
  const records=new Map(),workspaces=new Map()
  let files
  try {files=readdirSync(dir,{withFileTypes:true})} catch {
    if(optional) return {records,workspaces}
    throw Error('account_cache_unavailable_refresh_and_recollect')
  }
  for(const file of files) {
    const id=file.name.slice(0,-5)
    if(!file.isFile()||!file.name.endsWith('.json')||id.toLowerCase()==='auth') continue
    try {
      const c=JSON.parse(readFileSync(join(dir,file.name),'utf8'))
      if(typeof c.driver!=='string'||c.instanceId!==id) continue
      records.set(id,c)
      // Ineligible instances can still disambiguate a subscription. Keep only their workspace IDs.
      if(c.driver==='codex'&&fingerprint(c)) {
        const key=subscriptionKey(c)
        if(!workspaces.has(key)) workspaces.set(key,new Set())
        workspaces.get(key).add(c.auth.workspaceId)
      }
    } catch {}
  }
  return {records,workspaces}
}

function subscription(label='') {
  const plan=/^ChatGPT (Business|Team|Plus|Pro 100|Pro Lite|Pro|Free|Enterprise)\b/i.exec(label)?.[1].toLowerCase()
  if(plan==='business') return 'team'
  if(plan==='pro 100'||plan==='pro lite') return 'prolite'
  return plan
}

function subscriptionKey(c) {
  return JSON.stringify([c.auth.email.trim().toLowerCase(),subscription(c.auth.label)])
}

// A personal subscription and multiple team workspaces may share an email.
// Magpie disambiguates additional teams with a workspace ID prefix.
function matchAccount(c,accounts,workspaces) {
  const plan=subscription(c.auth.label)
  if(!plan) return
  const matches=accounts.filter(a=>a?.agent==='codex'&&a.plan===plan&&
    typeof a.user==='string'&&a.user.split(' · ')[0].trim().toLowerCase()===c.auth.email.trim().toLowerCase())
  const suffix=a=>a.user.split(' · ')[2]
  const assigned=new Map()
  let plain
  for(const a of matches) {
    const prefix=suffix(a)
    if(!prefix) {
      if(plain) return
      plain=a
      continue
    }
    const ids=[...workspaces].filter(id=>id.startsWith(prefix))
    if(ids.length!==1||assigned.has(ids[0])) return
    assigned.set(ids[0],a)
  }
  if(assigned.has(c.auth.workspaceId)) return assigned.get(c.auth.workspaceId)
  if(workspaces.size-assigned.size===1) return plain
}

function limits(c,accounts,workspaces) {
  if(!accounts) return {...c.usageLimits,source:'t3',plan:subscription(c.auth.label)}
  const a=matchAccount(c,accounts,workspaces)
  if(!a||a.error||a.cached||!Array.isArray(a.windows)) return
  if(a.windows.some(w=>!w||!Number.isFinite(w.used)||w.remaining!==100-w.used)) return
  const windows=a.windows.map(w=>({
    windowDurationMins:{'5 hours':300,'7 days':10080}[w.name],
    usedPercent:w.used,resetsAt:w.resetsAt
  }))
  // A missing window must not hide an exhausted short or weekly allowance.
  for(const w of c.usageLimits?.windows??[]) {
    if(w.modelIds?.length) windows.push(w)
    else if(!windows.some(v=>!v.modelIds?.length&&v.windowDurationMins===w.windowDurationMins)) return
  }
  return {checkedAt:a.readAt,source:'magpie',plan:a.plan,windows}
}

function sample(c,accounts,workspaces) {
  const cache=c.usageLimits
  const credits=cache?.resetCredits
  if(c.zeroSpendCap||cache?.zeroSpendCap||credits?.zeroSpendCap) return {full:true}
  if(cache?.unavailable||cache?.needsUsageAccess) return
  const data=limits(c,accounts,workspaces)
  if(!Array.isArray(data?.windows)) return
  return {...data,credits}
}

function rank(snapshot,policy,now,driver,model) {
  const applies=w=>{
    if(w?.modelIds?.length) return w.modelIds.includes(model)
    if(driver==='antigravity'&&/^gemini-/.test(model)) return !w?.id?.startsWith('3p-')
    if(driver==='antigravity'&&/^(claude|gpt)-/.test(model)) return !w?.id?.startsWith('gemini-')
    return true
  }
  if(snapshot?.full||snapshot?.blockedWindows?.some(w=>applies(w)&&Date.parse(w.resetsAt)>now)) return {full:true}
  const {checkedAt,source,plan,credits}=snapshot??{}
  const windows=snapshot?.windows?.filter(applies)
  const age=now-Date.parse(checkedAt)
  if(!(age>=0&&age<=(policy.maxAgeMinutes??15)*60000)||!Array.isArray(windows)||!windows.length) return
  if(['team','plus','prolite'].includes(plan)&&!windows.some(w=>w?.windowDurationMins===10080)) return
  if(['team','plus'].includes(plan)&&!windows.some(w=>w?.windowDurationMins===300)) return
  let at=Infinity,reason
  const remaining=[]
  for(const w of windows) {
    const reset=Date.parse(w?.resetsAt)
    const minutes=w?.windowDurationMins
    const monthly=w?.kind==='monthly'&&w.id==='individual'&&minutes===undefined
    if(!Number.isFinite(w?.usedPercent)||w.usedPercent<0||w.usedPercent>100||!(reset>now)||
       !monthly&&!(Number.isInteger(minutes)&&minutes>0)) return
    if(w.usedPercent===100||w.zeroSpendCap) return {full:true}
    remaining.push({windowDurationMins:minutes,remainingPercent:100-w.usedPercent,resetsAt:w.resetsAt})
    if(reset-now<=(policy.resetHours??2)*hour&&reset<at) {at=reset;reason='quota_reset'}
  }
  const expiry=Date.parse(credits?.nextExpiresAt)
  if(credits?.availableCount>0&&expiry>now&&expiry-now<=(policy.creditHours??48)*hour&&expiry<at) {
    at=expiry
    reason='credit_expiry'
  }
  const short=windows.some(w=>w.windowDurationMins===300)
  return {tier:reason?0:short?1:2,at,details:{source,plan,checkedAt,windows:remaining,
    reason:reason??(short?'five_hour':'long_window')}}
}

function fingerprint(c) {
  const auth=c?.auth
  const email=typeof auth?.email==='string'?auth.email.trim().toLowerCase():''
  const driver=c?.driver?.trim().toLowerCase()
  const workspace=driver==='codex'?auth?.workspaceId:
    auth?.workspaceId??auth?.profileId??(auth?.type==='oauth-personal'?'personal':undefined)
  if(!driver) return
  // A credential may rotate. Prefer the signed-in account and never collapse Codex workspaces.
  const credential=c.usageLimits?.credentialFingerprint
  let identity
  if(email&&typeof workspace==='string'&&workspace.trim()) identity=['account',email,workspace.trim()]
  else if(driver!=='codex'&&typeof credential==='string'&&credential.trim()) identity=['credential',credential.trim()]
  else return
  return createHash('sha256').update(JSON.stringify([driver,auth?.endpoint??'',...identity])).digest('hex').slice(0,24)
}

function ready(c) {
  return c?.enabled===true&&c.installed===true&&c.status==='ready'&&c.auth?.status==='authenticated'&&!loginReason(c)
}

// T3 can leave a provider record installed while its refresh token has been
// revoked. Keep this signal separate from quota readiness so the host can
// route recovery instead of silently treating the account as missing.
function loginReason(c) {
  const auth=c?.auth??{}
  const text=[c?.message,c?.error,auth.message,auth.error,auth.status,c?.status]
    .filter(v=>typeof v==='string').join(' ').toLowerCase()
  if(/refresh[_ ]token[^\n]*(revok|invalid)|token[^\n]*(revok|invalid)[^\n]*refresh/.test(text))
    return 'authorization_revoked'
  if(/required[ _-]*login|login[ _-]*(required|expired)|sign[ _-]*in[^\n]*(again|required)|authorization[^\n]*(expired|revok)|access[ _-]*token[^\n]*(expired|revok)/.test(text))
    return /expired/.test(text)?'login_expired':'login_required'
}

function loginRequired(records,driverKind) {
  const issues=[]
  for(const [id,c] of records) {
    if(driverKind&&c.driver!==driverKind||c.enabled!==true||c.installed!==true) continue
    const reason=loginReason(c)
    if(reason&&safeProviderId(id)) issues.push({driver:c.driver,providerInstanceId:id,reason})
  }
  return issues
}

function safeProviderId(id) {
  return typeof id==='string'&&id.trim().length>0&&id.length<=160&&!/[\x00-\x1f@/\\]/.test(id)
}

function latest(previous,next) {
  if(previous?.full||!next) return previous
  if(!next.full&&previous?.windows?.length&&!next.windows.length) return previous
  if(next.full||!previous||Date.parse(next.checkedAt)>Date.parse(previous.checkedAt)) return next
  return previous
}

function groupedRecords(records,workspaces,accounts,now,refreshStartedAt) {
  const groups=new Map()
  for(const [id,c] of records) {
    if(!ready(c)) continue
    const key=fingerprint(c)
    if(!key) continue
    const codex=c.driver==='codex'
    const snapshot=sample(c,codex?accounts:undefined,codex?workspaces.get(subscriptionKey(c)):undefined)
    if(!groups.has(key)) groups.set(key,{fingerprint:key,driver:c.driver,plan:subscription(c.auth.label),ids:[]})
    const group=groups.get(key)
    group.ids.push(id)
    // T3 can successfully refresh other providers while leaving this one's old limits in place.
    const fresh=!refreshStartedAt||Date.parse(c.usageLimits?.checkedAt)>=refreshStartedAt
    if(fresh||snapshot?.source==='magpie'||c.zeroSpendCap)
      group.sample=latest(group.sample,snapshot)
    group.plan=group.sample?.plan??group.plan
    if(!fresh) continue
    // Keep T3 spend limits even if another alias or a Magpie reading supplies the quota.
    for(const w of c.usageLimits?.windows??[]) {
      if(!(w?.usedPercent===100||w?.zeroSpendCap)||!(Date.parse(w.resetsAt)>now)) continue
      const {id,modelIds,resetsAt}=w
      if(!modelIds?.length&&!(c.driver==='antigravity'&&/^(gemini|3p)-/.test(id))) group.full=true
      else (group.blockedWindows??=[]).push({id,modelIds,resetsAt})
    }
  }
  for(const group of groups.values()) {
    if(group.full) group.sample={...group.sample,full:true}
    else if(group.blockedWindows) group.sample={...group.sample,blockedWindows:group.blockedWindows}
  }
  return groups
}

export async function localAccountSnapshot(policy={},environmentId,driverKind,refreshStartedAt) {
  const {records,workspaces}=instances()
  if(driverKind) for(const [id,c] of records) if(c.driver!==driverKind) records.delete(id)
  const quotas=[...records.values()].some(c=>c.driver==='codex'&&ready(c))?await readQuotas(policy):undefined
  return snapshot(records,workspaces,quotas,environmentId,refreshStartedAt,'local_t3_cache')
}

export function remoteAccountSnapshot({providers,environmentId,startedAt,clockOffset=0,warning},driverKind) {
  const records=new Map()
  for(const c of providers) {
    const id=c?.instanceId
    if(typeof c?.driver!=='string'||!safeProviderId(id)||id===c.auth?.workspaceId) continue
    if(driverKind&&c.driver!==driverKind) continue
    if(records.has(id)) throw Error('peer_unverified')
    records.set(id,c)
  }
  const result=snapshot(records,new Map(),undefined,environmentId,startedAt,'linked_t3')
  // T3 stamps checks on the peer. Use that clock for freshness, then express
  // checkedAt on the caller's clock. Provider reset times are absolute.
  const now=Date.parse(result.checkedAt)
  for(const a of result.accounts) {
    if(a.checkedAt) a.checkedAt=new Date(Math.min(now,Date.parse(a.checkedAt)+clockOffset)).toISOString()
  }
  if(warning) {
    if(!result.accounts.some(a=>a.checkedAt&&a.windows.length)) throw Error('quota_refresh_failed')
    result.warning=warning
  }
  return result
}

function snapshot(records,workspaces,quotas,environmentId,refreshStartedAt,source) {
  const loginIssues=loginRequired(records)
  const now=Date.now()
  const groups=groupedRecords(records,workspaces,quotas,now,refreshStartedAt)
  const accounts=[]
  const unidentifiedCount=[...records.values()].filter(c=>ready(c)&&!fingerprint(c)).length
  for(const {fingerprint,driver,plan,ids,sample} of groups.values()) {
    const {checkedAt,windows,source,credits,full,blockedWindows}=sample??{}
    const aliases=ids.filter(id=>safeProviderId(id)&&id!==records.get(id).auth.workspaceId)
    if(!aliases.length) continue
    accounts.push({fingerprint,driver,providerInstanceId:aliases[0],providerInstanceIds:aliases,plan,
      source,checkedAt:checkedAt??null,full:!!full,blockedWindows,
      windows:(windows??[]).map(({id,kind,windowDurationMins,usedPercent,resetsAt,zeroSpendCap,modelIds})=>({
        id,kind,windowDurationMins,usedPercent,resetsAt,zeroSpendCap,modelIds})),
      ...(credits?.availableCount>0?{credits:{availableCount:credits.availableCount,nextExpiresAt:credits.nextExpiresAt}}:{})})
  }
  return {environmentId,source,checkedAt:new Date(now).toISOString(),unidentifiedCount,accounts,
    ...(loginIssues.length?{loginRequired:loginIssues}: {})}
}

export function accountCandidates(rows,config,localId,context,used,now,accounts) {
  const request=context.account
  const {model,options,driverKind}=context.overrides??{}
  const driver=request?.driverKind??'codex'
  if(!request||model!==undefined&&request.model!==model||driverKind&&driverKind!==driver||
     options!==undefined&&!isDeepStrictEqual(options,request.options)) throw Error('account_context_mismatch')
  const policy=config[localId]?.accounts??{}
  const remoteOnly=rows.every(row=>row.environmentId!==localId&&
    context.accountSnapshots?.some(s=>s.environmentId===row.environmentId))
  if(!remoteOnly&&driver==='codex'&&policy.magpiePath&&!accounts) throw Error(unavailable)
  const {records,workspaces}=instances(remoteOnly)
  const local=groupedRecords(records,workspaces,accounts,now,context.refreshStartedAt)
  const taken=new Set()
  for(const id of used) {
    const key=/^fp:[0-9a-f]{24}$/.test(id)?id.slice(3):fingerprint(records.get(id))
    if(!key) throw Error('unknown_used_instance')
    taken.add(key)
  }
  // Subscription limits apply to all machines, even when a machine is too busy to run work.
  const groups=new Map(),peers=new Map()
  function observe(key,snapshot) {
    if(!groups.has(key)) groups.set(key,{routes:[]})
    const group=groups.get(key)
    const quota=rank(snapshot,policy,now,driver,request.model)
    if(quota?.full||quota&&!group.quota?.full&&(!group.quota||
      Date.parse(quota.details.checkedAt)>Date.parse(group.quota.details.checkedAt))) group.quota=quota
    return {group,verified:!!quota&&!quota.full}
  }
  const byKey=new Map()
  for(const [key,account] of local) {
    if(account.driver===driver) byKey.set(key,observe(key,account.sample))
  }
  for(const snapshot of context.accountSnapshots??[]) {
    const id=snapshot.environmentId,age=now-Date.parse(snapshot.checkedAt)
    if(peers.has(id)||!(age>=-5000&&age<=120000)) throw Error('account_snapshot_invalid')
    const aliases=new Map()
    peers.set(id,aliases)
    for(const a of snapshot.accounts) {
      if(a.driver!==driver) continue
      const entry=observe(a.fingerprint,a)
      for(const target of a.providerInstanceIds) {
        if(aliases.has(target)) throw Error('account_snapshot_invalid')
        aliases.set(target,entry)
      }
    }
  }
  for(const row of rows) {
    const providers=new Set(row.providerInstanceIds)
    const peer=peers.get(row.environmentId)
    const routes=peer||row.environmentId===localId?[...providers].map(id=>[id,id]):
      Object.entries(config[row.environmentId]?.instanceMap??{})
    for(const [id,target] of routes) {
      if(!providers.has(target)) continue
      let entry=peer?.get(target)
      if(!peer) {
        const c=records.get(id)
        if(!ready(c)||c.driver!==driver||
           !Array.isArray(c.models)||!c.models.some(m=>m?.slug===request.model)) continue
        entry=byKey.get(fingerprint(c))
      }
      if(!entry) continue
      entry.group.matched=true
      if(entry.verified) entry.group.routes.push({row,target})
    }
  }
  const pool=[]
  let unknown=false,full=false
  for(const [key,{routes,quota,matched}] of groups) {
    if(!matched) continue
    if(quota?.full) {full=true;continue}
    if(!routes.length) {unknown=true;continue}
    pool.push({...quota,key,routes,reused:taken.has(key)})
  }
  if(!pool.length) throw Error(unknown?unavailable:full?'quota_exhausted':'account_unavailable')
  const compare=(a,b)=>Number(a.reused)-Number(b.reused)||a.tier-b.tier||(a.at===b.at?0:a.at-b.at)
  pool.sort(compare)
  const eligible=new Map()
  for(const account of pool) {
    if(compare(account,pool[0])) break
    for(const route of account.routes) {
      const previous=eligible.get(route.row)
      if(previous&&previous.route.target.localeCompare(route.target)<=0) continue
      eligible.set(route.row,{route,account})
    }
  }
  return [...eligible.values()].map(({route,account})=>{
    const usedProviderInstanceIds=[...new Set([...taken,account.key])].map(key=>'fp:'+key)
    const choice={
      target:{driverKind:driver,providerInstanceId:route.target,model:request.model,options:request.options},
      account:{...account.details,fingerprint:account.key,reused:account.reused,eligibleCount:pool.length},
      usedProviderInstanceIds
    }
    return {...route.row,choice}
  })
}

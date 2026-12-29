import {execFile} from 'node:child_process'
import {readdirSync,readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,isAbsolute} from 'node:path'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual,promisify} from 'node:util'

const hour=3600000
const unavailable='quota_unavailable_refresh_and_recollect'

// Only the local, explicitly configured CLI can provide a live quota snapshot.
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

function instances(ids,withWorkspaces) {
  const dir=join(process.env.T3CODE_HOME||join(homedir(),'.t3'),'caches')
  const records=new Map(),workspaces=new Map()
  let files
  try {files=readdirSync(dir,{withFileTypes:true})} catch {throw Error('account_cache_unavailable_refresh_and_recollect')}
  for(const file of files) {
    const id=file.name.slice(0,-5)
    if(!file.isFile()||!file.name.endsWith('.json')||id.toLowerCase()==='auth'||!withWorkspaces&&!ids.has(id)) continue
    try {
      const c=JSON.parse(readFileSync(join(dir,file.name),'utf8'))
      if(c.driver!=='codex'||c.instanceId!==id) continue
      if(ids.has(id)) records.set(id,c)
      // Ineligible instances can still disambiguate a subscription. Keep only their workspace IDs.
      if(withWorkspaces&&identity(c)) {
        const key=subscriptionKey(c)
        if(!workspaces.has(key)) workspaces.set(key,new Set())
        workspaces.get(key).add(c.auth.workspaceId)
      }
    } catch {}
  }
  if(!records.size) throw Error('account_cache_unavailable_refresh_and_recollect')
  return {records,workspaces}
}

function identity(c) {
  const {email,workspaceId}=c?.auth??{}
  if(typeof email==='string'&&email.trim()&&typeof workspaceId==='string'&&workspaceId.trim())
    return JSON.stringify([email.trim().toLowerCase(),workspaceId.trim()])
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
  if(c.usageLimits?.windows?.some(w=>!windows.some(v=>v.windowDurationMins===w.windowDurationMins))) return
  return {checkedAt:a.readAt,source:'magpie',plan:a.plan,windows}
}

function rank(c,accounts,policy,now,workspaces) {
  const cache=c.usageLimits
  const credits=cache?.resetCredits
  if(c.zeroSpendCap||cache?.zeroSpendCap||credits?.zeroSpendCap) return {full:true}
  if(cache?.unavailable) return
  if(accounts&&cache?.windows?.some(w=>(w.usedPercent===100||w.zeroSpendCap)&&Date.parse(w.resetsAt)>now))
    return {full:true}
  const snapshot=limits(c,accounts,workspaces)
  const {checkedAt,windows,source,plan}=snapshot??{}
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

export function accountCandidates(rows,config,localId,context,used,now,accounts) {
  const request=context.account
  const {model,options,driverKind}=context.overrides??{}
  if(!request||model!==undefined&&request.model!==model||driverKind&&driverKind!=='codex'||
     options!==undefined&&!isDeepStrictEqual(options,request.options)) throw Error('account_context_mismatch')
  const pairs=[]
  for(const row of rows) {
    const providers=new Set(row.providerInstanceIds)
    if(row.environmentId===localId) {
      for(const id of providers) pairs.push({row,id,target:id})
    } else {
      const mapping=config[row.environmentId]?.instanceMap??{}
      for(const [id,target] of Object.entries(mapping)) if(providers.has(target)) pairs.push({row,id,target})
    }
  }
  if(!pairs.length) throw Error('account_mapping_or_capability_missing')
  const policy=config[localId]?.accounts??{}
  if(policy.magpiePath&&!accounts) throw Error(unavailable)
  const ids=new Set([...used,...pairs.map(p=>p.id)])
  const {records,workspaces}=instances(ids,!!accounts)
  const taken=new Map()
  for(const id of used) {
    const key=identity(records.get(id))
    if(!key) throw Error('unknown_used_instance')
    if(!taken.has(key)) taken.set(key,id)
  }
  // Each subscription has one quota, even when several machines or aliases expose it.
  const groups=new Map()
  for(const pair of pairs) {
    const c=records.get(pair.id),key=identity(c)
    if(!key||c.enabled!==true||c.installed!==true||c.status!=='ready'||c.auth.status!=='authenticated'||
      !Array.isArray(c.models)||!c.models.some(m=>m?.slug===request.model)) continue
    if(!groups.has(key)) groups.set(key,{routes:[],ids:new Set()})
    const group=groups.get(key)
    group.routes.push(pair)
    group.ids.add(pair.id)
  }
  const pool=[]
  let unknown=false,full=false
  for(const [key,group] of groups) {
    let quota
    for(const id of group.ids) {
      const c=records.get(id)
      const sample=rank(c,accounts,policy,now,workspaces.get(subscriptionKey(c)))
      if(!sample) continue
      if(sample.full) {quota=sample;break}
      if(!quota||Date.parse(sample.details.checkedAt)>Date.parse(quota.details.checkedAt)) quota=sample
    }
    if(!quota) {unknown=true;continue}
    if(quota.full) {full=true;continue}
    pool.push({...quota,routes:group.routes,reused:taken.has(key)})
  }
  if(!pool.length) throw Error(unknown?unavailable:full?'quota_exhausted':'account_unavailable')
  const compare=(a,b)=>Number(a.reused)-Number(b.reused)||a.tier-b.tier||(a.at===b.at?0:a.at-b.at)
  pool.sort(compare)
  const eligible=new Map()
  for(const account of pool) {
    if(compare(account,pool[0])) break
    for(const route of account.routes) {
      const previous=eligible.get(route.row)
      if(previous&&previous.route.id.localeCompare(route.id)<=0) continue
      eligible.set(route.row,{route,account})
    }
  }
  return [...eligible.values()].map(({route,account})=>{
    const usedProviderInstanceIds=[...taken.values()]
    if(!account.reused) usedProviderInstanceIds.push(route.id)
    const choice={
      target:{driverKind:'codex',providerInstanceId:route.target,...request},
      account:{...account.details,reused:account.reused,eligibleCount:pool.length},
      usedProviderInstanceIds
    }
    return {...route.row,choice}
  })
}

function fingerprint(c) {
  const email=c.auth?.email?.trim().toLowerCase()
  const workspace=(c.auth?.workspaceId??c.auth?.profileId)?.trim()
  const driver=c.driver?.trim().toLowerCase()
  const plan=subscription(c.auth?.label)??c.auth?.label?.trim().toLowerCase()
  if(!email||!workspace||!driver||!plan) return
  return createHash('sha256').update(JSON.stringify([driver,email,workspace,plan])).digest('hex').slice(0,24)
}

export async function localAccountSnapshot(policy={}) {
  const dir=join(process.env.T3CODE_HOME||join(homedir(),'.t3'),'caches')
  let files
  try { files=readdirSync(dir,{withFileTypes:true}) } catch { throw Error('account_cache_unavailable') }
  const accounts=[]
  for(const file of files) {
    if(!file.isFile()||!file.name.endsWith('.json')) continue
    try {
      const c=JSON.parse(readFileSync(join(dir,file.name),'utf8'))
      if(!c.driver||c.status!=='ready'||c.auth?.status!=='authenticated') continue
      const id=fingerprint(c)
      if(!id) continue
      const windows=(c.usageLimits?.windows||[]).map(w=>({
        id:w.id,kind:w.kind,windowDurationMins:w.windowDurationMins,
        usedPercent:w.usedPercent,resetsAt:w.resetsAt
      }))
      accounts.push({fingerprint:id,driver:c.driver,providerInstanceId:c.instanceId,
        plan:subscription(c.auth.label),windows,checkedAt:c.usageLimits?.checkedAt??null})
    } catch {}
  }
  const unique=new Map()
  for(const a of accounts) {
    const prior=unique.get(a.fingerprint)
    if(!prior||String(a.checkedAt)>String(prior.checkedAt)) unique.set(a.fingerprint,a)
  }
  return {source:'local_t3_cache',checkedAt:new Date().toISOString(),
    accounts:[...unique.values()].map(({fingerprint,driver,providerInstanceId,plan,windows,checkedAt})=>
      ({fingerprint,driver,providerInstanceId,plan,windows,checkedAt}))}
}

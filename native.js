import {homedir} from 'node:os'
import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {isDeepStrictEqual} from 'node:util'
import {accountCandidates} from './accounts.js'
import {makeTarget,select} from './route.js'
import {linkedStatus,writable} from './skills/more-t3code-dashboard/context.js'

function listLinks() {
  const options={timeout:12000,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}
  const args=['environment','list','--json']
  if(process.platform==='win32') {
    // Keep the CLI path out of command text. PowerShell can invoke .cmd shims as well as .exe files.
    // Some stdio clients omit PATHEXT. PowerShell reads it before executing the script.
    if(!process.env.PATHEXT) options.env={...process.env,PATHEXT:'.COM;.EXE;.BAT;.CMD'}
    const command="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "+
      "$cli=if($env:T3CODE_CLI_PATH){$env:T3CODE_CLI_PATH}elseif(Get-Command t3.cmd -ErrorAction SilentlyContinue){'t3.cmd'}else{'t3'}; "+
      "& $cli environment list --json; exit $LASTEXITCODE"
    return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],options))
  }
  const cli=process.env.T3CODE_CLI_PATH||'t3'
  try {return JSON.parse(execFileSync(cli,args,options))}
  catch(e) {
    if(e.code!=='ENOENT'||process.env.T3CODE_CLI_PATH) throw e
    const fallback=[join(homedir(),'.local/bin/t3'),'/opt/homebrew/bin/t3','/usr/local/bin/t3'].find(existsSync)
    if(!fallback) throw e
    return JSON.parse(execFileSync(fallback,args,options))
  }
}

export function linkedEnvironments(id,list=listLinks) {
  let links
  try {
    links=id?list():null
    if(!Array.isArray(links)||links.some(x=>!x?.environmentId||x.environmentId===id)||
      new Set(links.map(x=>x.environmentId)).size!==links.length) throw Error()
  }
  catch {links=null}
  return links
}

export function discoverDevices(id,config,list=listLinks) {
  const links=linkedEnvironments(id,list)
  const map=new Map(links?.map(x=>[x.environmentId,x]))
  const ids=new Set([...(id?[id]:[]),...map.keys(),...Object.keys(config)])
  return {...config[id]?.accounts?{accountMode:config[id].accounts.mode}:{},
    source:links?'t3_cli':'configuration',...id?{}:{error:'environment_unbound'},devices:[...ids].map(environmentId=>{
    const x=map.get(environmentId),local=environmentId===id
    const transport=config[environmentId]?.ssh?.length?'ssh':x?.access==='full-access'?'t3':undefined
    return {environmentId,local,label:config[environmentId]?.label??x?.label,
      ...transport&&!local&&linkedStatus(x)==='reachable'?{accountPeer:true,accountTransport:transport}:{},
      projectId:config[environmentId]?.projectId,
      status:local?'reachable':links?linkedStatus(x):'unknown',access:x?.access}
  })}
}

function requested(context,environmentId) {
  const pinned=context?.requestedEnvironmentId
  if(pinned!==undefined&&environmentId!==undefined&&pinned!==environmentId)
    throw Error('target_mismatch')
  const id=environmentId??pinned
  if(id!==undefined&&!id.trim()) throw Error('invalid_environment')
  return id
}

export function prepare(config,localId,inventory,{context,task,title,environmentId,clientRequestId,dryRun=true,
  accountMode,expectedTarget,expectedAccountFingerprint,usedProviderInstanceIds=[]},now=Date.now(),accounts) {
  const source=config[localId]?.projectId
  if(!localId||!context?.projectId||context.environmentId!==localId||context.sourceBound===false||
    (source?context.projectId!==source:context.sourceBound!==true)) throw Error('source_project_mismatch')
  const only=requested(context,environmentId)
  const seen=new Set(),sources=new Set(),candidates=[]
  for(const row of context.rows) {
    const id=row.environmentId
    if(seen.has(id)) throw Error('duplicate_environment')
    seen.add(id)
    const option=config[id]??{},link=inventory.devices.find(x=>x.environmentId===id)
    if(!row.projectId||link?.status!=='reachable'||
      row.status!=null&&row.status!=='reachable'||option.projectId&&row.projectId!==option.projectId) continue
    if(id===localId) {
      if(row.projectId!==context.projectId) continue
    } else {
      if(inventory.source!=='t3_cli'||!writable(link.access)) continue
      if(context.accountSnapshots?.some(s=>s.environmentId===id&&s.source==='linked_t3')&&
         (link.access!=='full-access'||row.access&&row.access!=='full-access')) continue
      if(!(source&&option.projectId)&&!(context.sourceBound&&row.projectMatch==='repository')) continue
    }
    // Verified quota evidence survives a later failure to sample CPU or memory.
    if(id!==localId) sources.add(id)
    if(!row.compatible||only!==undefined&&only!==id) continue
    candidates.push({...row,status:link.status,weight:option.weight,alwaysOn:option.alwaysOn})
  }
  const mode=accountMode??context.accountMode??config[localId]?.accounts?.mode??'inherit'
  const auto=mode==='auto'&&!context.overrides?.providerInstanceId
  if(auto!==!!context.account||context.accountMode&&context.accountMode!==mode) throw Error('account_context_mismatch')
  const loginRequired=[...(context.loginRequired??[]),...context.rows.flatMap(row=>
    (row.loginRequired??[]).map(issue=>({...issue,environmentId:row.environmentId})))]
    .filter((issue,index,list)=>
    list.findIndex(x=>x.environmentId===issue.environmentId&&
      x.providerInstanceId===issue.providerInstanceId&&x.reason===issue.reason)===index)
  const loginResult=loginRequired.length?{loginRequired}:{}
  if(context.overrides?.providerInstanceId&&loginRequired.some(issue=>
    issue.providerInstanceId===context.overrides.providerInstanceId&&
    (!issue.environmentId||only===undefined||issue.environmentId===only)))
    return {status:'login_required',submitted:false,...loginResult}
  let eligible=candidates
  if(auto) {
    const viable=candidates.filter(r=>select([r],now))
    if(!viable.length) {
      if(loginRequired.length) return {status:'login_required',submitted:false,...loginResult}
      throw Error('no_compatible_target')
    }
    const missing=viable.filter(r=>r.environmentId!==localId&&
      !context.accountSnapshots?.some(s=>s.environmentId===r.environmentId)&&
      (context.accountSnapshots||context.account.driverKind||config[r.environmentId]?.ssh?.length||!Object.keys(config[r.environmentId]?.instanceMap??{}).length))
    const missingAccountSnapshots=missing.map(r=>r.environmentId)
    const pending={...loginResult,status:'account_probe_required',submitted:false,missingAccountSnapshots}
    if(missing.length&&(!dryRun||missing.length===viable.length)) return pending
    try {
      const accountSnapshots=context.accountSnapshots?.filter(s=>sources.has(s.environmentId))
      eligible=accountCandidates(viable.filter(r=>!missing.includes(r)),config,localId,
        {...context,accountSnapshots},usedProviderInstanceIds,now,accounts)
    } catch(e) {
      if(missing.length&&['quota_exhausted','account_unavailable','quota_unavailable_refresh_and_recollect'].includes(e.message))
        return {...pending,reason:e.message}
      if(loginRequired.length&&e.message==='account_unavailable')
        return {status:'login_required',submitted:false,...loginResult}
      throw e
    }
    if(missing.length) for(const r of eligible) r.choice.missingAccountSnapshots=missingAccountSnapshots
  }
  if(!candidates.length&&loginRequired.length)
    return {status:'login_required',submitted:false,...loginResult}
  const selected=select(eligible,now)
  if(!selected) throw Error('no_compatible_target')
  const {environmentId:id,projectId,score,sampledAt}=selected
  const target=makeTarget(id===localId,id,projectId,selected.choice?.target??context.overrides)
  const preview={...selected.choice,environmentId:id,projectId,score,target,expiresAt:sampledAt+15000}
  if(dryRun) return {status:'preview',...loginResult,...preview}
  if(expectedTarget&&!isDeepStrictEqual(target,expectedTarget)||
     expectedAccountFingerprint&&preview.account?.fingerprint!==expectedAccountFingerprint)
    return {...loginResult,...preview,status:'selection_changed',submitted:false}
  if(!clientRequestId?.trim()) throw Error('request_id_required')
  return {...loginResult,...preview,status:'native_dispatch_required',submitted:false,
    next:{tool:'delegate_task',arguments:{task,title,clientRequestId,target,mode:'async',isolation:'shared'}}}
}

export function loadIds(id,inventory,{environmentId,all,context}) {
  if(context&&context.environmentId!==id) throw Error('source_project_mismatch')
  const only=requested(context,environmentId)
  if(only!==undefined) return [only]
  if(!all) return [id]
  return [...new Set([id,...inventory.devices.map(d=>d.environmentId),
    ...(context?.rows??[]).map(r=>r.environmentId)])]
}

export function mergeLoad(id,measurements,context,config,now=Date.now()) {
  if(context&&context.environmentId!==id) throw Error('source_project_mismatch')
  const devices=measurements.map(x=>{
    const r=context?.rows.find(r=>r.environmentId===x.environmentId)
    if(!r||!r.machine||!Number.isFinite(r.sampledAt)||r.sampledAt<now-15000||r.sampledAt>now+5000)
      return r?.status?{...x,status:r.status}:x
    const {error,...local}=x
    return {...local,...r.machine,status:r.status,sampledAt:r.sampledAt,source:'t3_environment_read',
      processSampledAt:local.sampledAt,...error?{processError:'processes_unavailable'}:{}}
  })
  if(devices.every(r=>r.error)) throw Error('snapshot_unavailable')
  return {devices,partial:devices.some(r=>r.error||r.processError)}
}
export function prepareProcessProbe(config,id,inventory,context,peerId,limit,now=Date.now()) {
  if(!Number.isInteger(limit)||limit<1||limit>30||peerId===id) throw Error('invalid_probe')
  const row=context?.rows.find(x=>x.environmentId===peerId)
  if(!row) throw Error('no_compatible_target')
  const task='仅做一次本机只读进程采样，禁止写文件、修改服务、终止进程、联网、再委派或读取密钥。用 ps -axo pid=,rss=,comm=（Windows 用 Get-Process 的 Id、WorkingSet64、ProcessName）按常驻内存从大到小排序，仅保留前 '+limit+' 项。只返回 JSON 对象，字段为 sampledAt（Unix 毫秒）和 processes 数组，每项仅 pid、name（文件名，去掉路径）、rss（字节，ps 输出乘 1024）。不返回命令行、路径或环境变量。'
  return prepare(config,id,inventory,{accountMode:'inherit',context,task,title:'只读进程采样',environmentId:peerId,
    clientRequestId:'rss-'+peerId+'-'+row.sampledAt,dryRun:false},now)
}

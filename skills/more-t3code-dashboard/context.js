// Self-contained for the T3 tools sandbox. The local bridge uses this same collector.
async function collectContext(tools,overrides={},filter={}) {
  const moreTools=['devices','account_snapshot','auto_delegate','device_load']
  const complete=p=>moreTools.every(k=>typeof tools[p+k]==='function')
  let owner=tools
  let prefix=['mcp__more_t3_code__','mcp__more-t3-code__'].find(p=>typeof tools[p+'devices']==='function')
  if(!prefix) {
    const scoped=tools['more-t3-code']??tools.more_t3_code
    const matches=Object.keys(tools).filter(k=>k.startsWith('mcp__')&&k.endsWith('__devices'))
      .map(k=>k.slice(0,-'devices'.length))
      .filter(complete)
    if(typeof scoped?.devices==='function') {owner=scoped;prefix=''}
    else {
      if(complete('')) matches.push('')
      if(matches.length>1) throw Error('ambiguous_more_t3_server')
      prefix=matches[0]
    }
  }
  async function get(name,params={}) {
    const local=name==='devices'||name==='account_snapshot'
    const service=local?owner:tools
    const p=local?prefix:['mcp__t3_code__','mcp__t3-code__','t3_code_','t3-code_','']
      .find(p=>typeof tools[p+name]==='function')
    if(p===undefined||typeof service[p+name]!=='function') throw Error(name+'_unavailable')
    const r=await service[p+name](params)
    if(r.isError) throw Error(name+'_failed')
    return r.structuredContent??(r.content?.[0]?.text?JSON.parse(r.content[0].text):r)
  }
  const inventory=await get('devices').catch(()=>({source:'unavailable',devices:[]}))
  return collectFromHost(get,inventory,overrides,filter)
}

function writable(access) {
  return ['approval-required','auto-accept-edits','auto','full-access'].includes(access)
}
function linkedStatus(link,now=Date.now()) {
  if(link?.expiresAt!=null&&!(Date.parse(link.expiresAt)>now)) return 'expired'
  return link?.status??'unlinked'
}

function providerLoginReason(provider) {
  const auth=provider?.auth??provider?.authentication??{}
  const text=[provider?.message,provider?.error,provider?.status,provider?.constraints,
    auth.message,auth.error,auth.status].flat().filter(v=>typeof v==='string').join(' ').toLowerCase()
  if(/refresh[_ ]token[^\n]*(revok|invalid)|token[^\n]*(revok|invalid)[^\n]*refresh/.test(text))
    return 'authorization_revoked'
  if(/required[ _-]*login|login[ _-]*(required|expired)|sign[ _-]*in[^\n]*(again|required)|authorization[^\n]*(expired|revok)|access[ _-]*token[^\n]*(expired|revok)/.test(text))
    return /expired/.test(text)?'login_expired':'login_required'
}

function providerLoginIssues(cap,driver) {
  return cap.providers.filter(p=>p.driverKind===driver)
    .filter(p=>safeProviderId(p.providerInstanceId))
    .map(p=>({providerInstanceId:p.providerInstanceId,reason:providerLoginReason(p)}))
    .filter(p=>p.reason)
}

function safeProviderId(id) {
  return typeof id==='string'&&id.length<=160&&!/[\x00-\x1f@/\\]/.test(id)
}

function supports(cap,source,overrides,providerId,modelId) {
  const providers=cap.providers.filter(p=>p.providerInstanceId===providerId)
  if(providers.length!==1) return false
  const [p]=providers
  const driver=overrides.driverKind??source.providers?.find(x=>x.providerInstanceId===providerId)?.driverKind
  if(p.canRunChildTask!==true||driver&&driver!==p.driverKind||cap.features?.appOwnedSubagents===false) return false
  if(source.inheritedProviderInstanceId&&source.inheritedProviderInstanceId!==providerId&&
    p.canRunCrossProviderChildTask===false) return false
  const models=p.models.filter(m=>m.id===modelId)
  if(models.length!==1) return false
  const options=overrides.options===undefined?source.inheritedOptions??[]:
    Object.entries(overrides.options).map(([id,value])=>({id,value}))
  return options.every(({id,value})=>models[0].options?.some(o=>
    o.id===id&&Array.isArray(o.values)&&o.values.includes(value)))
}

function repositoryIdentity(project) {
  const repo=project?.repositoryIdentity
  if(!repo) return null
  const key=repo.canonicalKey,origin=repo.origin==null?key:repo.origin.canonicalKey
  if(![key,origin].every(k=>typeof k==='string'&&k.trim()===k&&k.length)) return null
  // Two forks can share an upstream but have different origins.
  return JSON.stringify([key,origin])
}

async function activeProjects(call,target) {
  const projects=[],seen=new Set()
  let cursor
  do {
    if(seen.has(cursor)) throw Error('invalid_cursor')
    seen.add(cursor)
    const page=await call('t3_project_list',{...target,limit:100,...cursor==null?{}:{cursor}})
    for(const p of page.projects) {
      if(typeof p.id==='string'&&p.id.trim()&&!p.deletedAt&&!p.archivedAt) projects.push(p)
    }
    cursor=page.nextCursor
  } while(cursor!=null)
  return projects
}

function metrics(machine) {
  if(!machine) return
  const {cpuCount,cpuUsedPercent,memoryAvailableGb,memoryTotalGb,diskFreeGb,pressure}=machine
  if(![cpuCount,memoryAvailableGb,memoryTotalGb].every(Number.isFinite)) return
  const out={cpuCount,cpuUsedPercent:Number.isFinite(cpuUsedPercent)?cpuUsedPercent:null,
    memoryAvailableGb,memoryTotalGb,diskFreeGb:Number.isFinite(diskFreeGb)?diskFreeGb:null}
  if(pressure) {
    const {cpu,memory,disk,io}=pressure
    if([cpu,memory,disk,io].every(v=>['none','elevated','severe'].includes(v)))
      out.pressure={cpu,memory,disk,io}
  }
  return out
}

async function collectFromHost(call,inventory,overrides={},filter={}) {
  const only=filter.environmentId
  if(only!==undefined&&(typeof only!=='string'||!only.trim())) throw Error('invalid_environment')
  const [{environmentId,links},thread,source]=await Promise.all([
    call('t3_environment_links',{}),
    call('t3_thread_list',{limit:1}).catch(()=>({})),
    call('orchestrator_capabilities',{}).catch(()=>({}))
  ])
  if(!environmentId||!Array.isArray(links)) throw Error('environment_unbound')
  const devices=new Map(inventory.devices.map(d=>[d.environmentId,d]))
  const linked=new Map(links.map(l=>[l.environmentId,l]))
  if(linked.size!==links.length||linked.has(environmentId)||devices.size!==inventory.devices.length)
    throw Error('duplicate_environment')
  const current=devices.get(environmentId)
  const bound=!!(thread.currentThreadId&&thread.projectId&&
    (inventory.source==='bridge'||current?.local)&&
    (!current?.projectId||current.projectId===thread.projectId))
  const providerId=overrides.providerInstanceId??source.inheritedProviderInstanceId
  const modelId=overrides.model??source.inheritedModel
  const driver=overrides.driverKind??source.providers?.find(p=>p.providerInstanceId===providerId)?.driverKind
  const configured=inventory.accountMode??current?.accountMode
  const mode=filter.accountMode??(filter.delegate&&!overrides.providerInstanceId?
    configured??(inventory.source==='bridge'?'inherit':'auto'):'inherit')
  if(!['auto','inherit'].includes(mode)) throw Error('invalid_account_mode')
  const auto=mode==='auto'&&!overrides.providerInstanceId
  const switching=overrides.providerInstanceId&&providerId!==source.inheritedProviderInstanceId
  if(auto) {
    if(inventory.source==='bridge') throw Error('bridge_auto_account_unsupported')
    if(!driver||!modelId||!providerId) throw Error('session_unavailable')
  }
  let account
  if(auto||switching) {
    if(overrides.options===undefined&&!Array.isArray(source.inheritedOptions)) throw Error('session_options_unavailable')
    const options=overrides.options??Object.fromEntries(source.inheritedOptions.map(o=>[o.id,o.value]))
    // T3 drops inherited model and options when changing provider instances.
    if(switching) overrides={...overrides,model:modelId,options}
    else account={driverKind:driver,model:modelId,options}
  }
  // A project id is scoped to one environment. Never infer a remote mapping from
  // a title, path, ordinal, or a coincidentally identical id.
  let sourceKey
  async function repositoryKey() {
    sourceKey??=activeProjects(call,{}).then(projects=>{
      const matches=projects.filter(p=>p.id===thread.projectId)
      return matches.length===1?repositoryIdentity(matches[0]):null
    })
    return sourceKey
  }
  async function matchProject(id,d) {
    if(id===environmentId) return {projectId:thread.projectId,projectMatch:'current'}
    const pinned=!!(current?.projectId&&d?.projectId)
    const key=pinned?null:await repositoryKey()
    if(!pinned&&!key) return {reason:'project_unmapped'}
    const projects=await activeProjects(call,{environmentId:id})
    const matches=projects.filter(p=>pinned?p.id===d.projectId:repositoryIdentity(p)===key)
    if(matches.length>1) return {reason:'project_ambiguous'}
    if(!matches.length||d?.projectId&&matches[0].id!==d.projectId) return {reason:'project_mismatch'}
    return {projectId:matches[0].id,projectMatch:pinned?'configured':'repository'}
  }
  const ids=only?[only]:[...new Set([environmentId,...linked.keys(),...devices.keys()])]
  const candidates=await Promise.all(ids.map(async id=>{
    const local=id===environmentId,d=devices.get(id),link=linked.get(id)
    const status=local?'reachable':linkedStatus(link)
    const row={environmentId:id,status,compatible:false,...link?.access?{access:link.access}:{}}
    if(status!=='reachable') return {...row,reason:'link_unavailable'}
    if(!bound) return {...row,reason:'source_project_mismatch'}
    if(!local) {
      if(!writable(link.access)) return {...row,reason:'access_denied'}
      if(inventory.source!=='bridge'&&(inventory.source!=='t3_cli'||
        d?.status!=='reachable'||!writable(d.access))) return {...row,reason:'link_unverified'}
    }
    if(!providerId||!modelId) return {...row,reason:'session_unavailable'}
    try {
      const cap=await call('orchestrator_capabilities',{...local?{}:{environmentId:id},search:modelId})
      if(cap.environmentId&&cap.environmentId!==id) return {...row,reason:'environment_mismatch'}
      const targetDriver=driver??cap.providers.find(p=>p.providerInstanceId===providerId)?.driverKind
      const loginIssues=providerLoginIssues(cap,targetDriver)
      if(loginIssues.length) row.loginRequired=loginIssues
      if(auto) {
        const verified={driverKind:driver,options:account.options}
        const blocked=new Set(loginIssues.map(issue=>issue.providerInstanceId))
        row.providerInstanceIds=cap.providers.filter(p=>p.driverKind===driver&&
          (local&&p.providerInstanceId===providerId||p.canRunCrossProviderChildTask===true)&&
          supports(cap,source,verified,p.providerInstanceId,modelId)&&
          !blocked.has(p.providerInstanceId)).map(p=>p.providerInstanceId)
        if(!row.providerInstanceIds.length)
          return {...row,reason:loginIssues.length?'login_required':'incompatible_provider'}
      } else if(loginIssues.some(issue=>issue.providerInstanceId===providerId)) {
        return {...row,reason:'login_required'}
      } else if(!supports(cap,source,overrides,providerId,modelId)) return {...row,reason:'incompatible_provider'}
    } catch {return {...row,reason:'capability_unavailable'}}
    try {
      const match=await matchProject(id,d)
      return {...row,...match,compatible:!!match.projectId}
    } catch {return {...row,reason:'project_unavailable'}}
  }))
  // Quota reads may take seconds. Keep them outside the machine freshness window.
  const accountSnapshots=[]
  let localQuotaAt
  let localLoginRequired=[]
  function canRead(row) {
    const device=devices.get(row.environmentId)
    return device?.accountPeer&&(device.accountTransport!=='t3'||row.access==='full-access')
  }
  // Discover links once for the selected devices. Do not refresh unrelated
  // machines when a project, permission or model filter excluded them.
  const targets=auto?candidates.filter(r=>r.compatible&&(r.environmentId===environmentId||canRead(r)))
    .map(r=>r.environmentId):[]
  let batch
  if(targets.length>1&&targets.some(id=>devices.get(id)?.accountTransport==='t3')) {
    const result=await call('account_snapshot',{environmentIds:targets,driverKind:driver}).catch(()=>null)
    batch=new Map(result?.devices?.map(d=>[d.environmentId,d]))
  }
  async function readSnapshot(id) {
    if(!batch) return call('account_snapshot',{...id===environmentId?{}:{environmentId:id},driverKind:driver})
    const data=batch.get(id)
    if(!data||data.error) throw Error(data?.error??'account_snapshot_unavailable')
    return data
  }
  if(auto) await Promise.all(candidates.map(async row=>{
    const id=row.environmentId
    if(!row.compatible) return
    if(id===environmentId) {
      try {
        const local=await readSnapshot(id)
        if(local.environmentId!==id||!Number.isFinite(Date.parse(local.checkedAt))) throw Error()
        localQuotaAt=local.checkedAt
        localLoginRequired=local.loginRequired??[]
      } catch {
        row.compatible=false
        row.reason='quota_refresh_failed'
      }
      return
    }
    const saved=filter.accountSnapshots?.filter(s=>s.environmentId===id)??[]
    if(saved.length>1) throw Error('account_snapshot_invalid')
    if(canRead(row)) {
      try {
        const snapshot=await readSnapshot(id)
        if(snapshot.environmentId!==id) throw Error()
        accountSnapshots.push(snapshot)
        return
      } catch(error) {
        row.reason=/^(peer_[a-z_]+|link_discovery_failed|quota_refresh_failed|target_mismatch)$/.test(error.message)
          ?error.message:'account_snapshot_unavailable'
        return
      }
    }
    if(saved.length&&saved[0].source==='local_t3_cache'&&devices.get(id)?.accountTransport!=='t3')
      accountSnapshots.push(saved[0])
  }))
  if(candidates.some(r=>r.reason==='quota_refresh_failed')&&!candidates.some(r=>r.compatible))
    throw Error('quota_refresh_failed')
  const loginRequired=[]
  const addLogin=(environmentId,issues)=>{for(const issue of issues??[]) {
    const key=JSON.stringify([environmentId,issue.providerInstanceId,issue.reason])
    if(!loginRequired.some(v=>v.key===key)) loginRequired.push({key,environmentId,
      providerInstanceId:issue.providerInstanceId,reason:issue.reason})
  }}
  for(const row of candidates) addLogin(row.environmentId,row.loginRequired)
  addLogin(environmentId,localLoginRequired)
  for(const snapshot of accountSnapshots) addLogin(snapshot.environmentId,snapshot.loginRequired)
  const loginAlert=loginRequired.map(({key,...issue})=>issue)
  // Read metrics last. Ineligible devices may still have useful read-only data.
  const rows=await Promise.all(candidates.map(async row=>{
    if(row.status!=='reachable') return row
    const sampledAt=Date.now()
    try {
      const d=await call('t3_environment_read',{environmentId:row.environmentId})
      const machine=metrics(d.machine)
      if(machine&&(!d.environmentId||d.environmentId===row.environmentId))
        return {...row,sampledAt,machine}
    } catch {}
    return {...row,compatible:false,reason:'snapshot_unavailable'}
  }))
  return {environmentId,projectId:thread.projectId??undefined,sourceBound:bound,
    ...localQuotaAt?{localQuotaAt}:{},
    ...auto?{accountSnapshots}:{},
    ...loginAlert.length?{loginRequired:loginAlert}:{},
    ...filter.accountMode||configured==='auto'||auto?{accountMode:mode}:{},...account?{account}:{},
    ...only?{requestedEnvironmentId:only}:{},...Object.keys(overrides).length?{overrides}:{},rows}
}

if(typeof module!=='undefined') module.exports={collectContext,collectFromHost,writable,linkedStatus}

import {execT3Cli} from 't3-delete-sessions/bin/platform.js'
import {parseCliArgs} from 't3-delete-sessions/src/server.js'
import {makeTarget,select} from './route.js'

export function discoverDevices(id,config,list=()=>{
  const cli=parseCliArgs(['--auto-local']).t3Cli
  return JSON.parse(execT3Cli(cli,['environment','list','--json']))
}) {
  if(!id) throw Error('environment_unbound')
  let links
  try {links=list(); if(!Array.isArray(links)) throw Error()}
  catch {links=null}
  const map=new Map(links?.map(x=>[x.environmentId,x]))
  return {source:links?'t3_cli':'configuration',devices:[...new Set([id,...map.keys(),...Object.keys(config)])].map(environmentId=>{
    const x=map.get(environmentId),local=environmentId===id
    return {environmentId,local,label:config[environmentId]?.label??x?.label,
      projectId:config[environmentId]?.projectId,
      status:local?'reachable':x?.status??(links?'unlinked':'unknown'),access:x?.access}
  })}
}

export function prepare(config,localId,inventory,{context,task,title,environmentId,clientRequestId,dryRun=true},now=Date.now()) {
  if(!context?.projectId||context.projectId!==config[localId]?.projectId||
    context.environmentId!==localId) throw Error('source_project_mismatch')
  const seen=new Set(),candidates=[]
  for(const row of context.rows) {
    const id=row.environmentId
    if(seen.has(id)) throw Error('duplicate_environment')
    seen.add(id)
    if(environmentId&&environmentId!==id) continue
    const option=config[id],link=inventory.devices.find(x=>x.environmentId===id)
    if(!option?.projectId||row.projectId!==option.projectId||!link||
      link.status!=='reachable'||link.access==='read-only'||!row.compatible) continue
    candidates.push({...row,status:link.status,weight:option.weight,alwaysOn:option.alwaysOn})
  }
  const selected=select(candidates,now)
  if(!selected) throw Error('no_compatible_target')
  const {environmentId:id,projectId,score,sampledAt}=selected
  const target=makeTarget(id===localId,id,projectId,context.overrides)
  const preview={environmentId:id,projectId,score,target,expiresAt:sampledAt+15000}
  if(dryRun) return {status:'preview',...preview}
  if(!clientRequestId?.trim()) throw Error('request_id_required')
  return {...preview,status:'native_dispatch_required',submitted:false,
    next:{tool:'delegate_task',arguments:{task,title,clientRequestId,target,mode:'async',isolation:'shared'}}}
}

export function mergeLoad(id,measurements,context,config,now=Date.now()) {
  if(context&&(context.environmentId!==id||!context.projectId||context.projectId!==config[id]?.projectId))
    throw Error('source_project_mismatch')
  const devices=measurements.map(x=>{
    const r=context?.rows.find(r=>r.environmentId===x.environmentId)
    if(!r||!r.machine||r.sampledAt<now-15000||r.sampledAt>now+5000) return x
    const {error,...local}=x
    return {...local,...r.machine,sampledAt:r.sampledAt,source:'t3_environment_read',
      processSampledAt:local.sampledAt,...error?{processError:'processes_unavailable'}:{}}
  })
  if(devices.every(r=>r.error)) throw Error('snapshot_unavailable')
  return {devices,partial:devices.some(r=>r.error||r.processError)}
}
export function prepareProcessProbe(config,id,inventory,context,peerId,limit,now=Date.now()) {
  if(!Number.isInteger(limit)||limit<1||limit>30||peerId===id) throw Error('invalid_probe')
  const row=context?.rows.find(x=>x.environmentId===peerId)
  if(!row) throw Error('no_compatible_target')
  const task='仅做一次本机只读进程采样，禁止写文件、修改服务、终止进程、联网、再委派或读取密钥。用 ps -axo pid=,rss=,comm=（Windows 用 Get-Process 的 Id、WorkingSet64、ProcessName）按常驻内存从大到小排序，仅保留前 '+limit+' 项。只返回 JSON 对象，字段为 sampledAt（Unix 毫秒）和 processes 数组，每项仅 pid、name（文件名，去掉路径）、rss（字节，ps 输出乘 1024）。不返回命令行、路径或环境变量。管家业务仅用 butler 命令，不导入或调整 butler_engine。'
  return prepare(config,id,inventory,{context,task,title:'只读进程采样',environmentId:peerId,
    clientRequestId:'rss-'+peerId+'-'+row.sampledAt,dryRun:false},now)
}

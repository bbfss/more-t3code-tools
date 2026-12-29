import {cached} from './oauth.js'
import pkg from './package.json' with {type:'json'}
import {collectFromHost,writable} from './skills/more-t3code-dashboard/context.js'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export function makeTarget(local,environmentId,projectId,overrides={}) {
  const target=local?{}:{environmentId,projectId}
  for(const key of ['driverKind','providerInstanceId','model','options'])
    if(overrides[key]!==undefined) target[key]=overrides[key]
  return target
}
export async function withHost(fn,authorized) {
  const auth=process.env.T3_MCP_URL ? null : (authorized??await cached())
  if(!auth&&!process.env.T3_MCP_URL) throw Error('host_mcp_not_configured')
  const url=auth?.url??new URL(process.env.T3_MCP_URL)
  if(!auth&&(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password))
    throw Error('loopback_required')
  const token=auth?.token??process.env.T3_MCP_TOKEN
  const client=new Client({name:'more-t3-code',version:pkg.version})
  try {
    await client.connect(new StreamableHTTPClientTransport(url,{
      fetch:async(input,init)=>{
        const dest=new URL(input instanceof Request?input.url:input)
        if(dest.origin!==url.origin) throw Error('unexpected_origin')
        return fetch(input,{...init,redirect:'error'})
      },
      requestInit:{redirect:'error',headers:token?{Authorization:'Bearer '+token}:{}}
    })).catch(e=>{throw Error(auth&&e.code===401?'oauth_login_required':'host_auth_or_connection_failed')})
    return await fn(async(name,args={})=>{
      if(name==='__tools') {
        const names=new Set()
        let cursor
        do {
          const page=await client.listTools({cursor})
          for(const tool of page.tools) names.add(tool.name)
          cursor=page.nextCursor
        } while(cursor)
        return names
      }
      const r=await client.callTool({name,arguments:args}).catch(()=>{throw Error('host_call_failed_'+name)})
      if(r.isError) throw Error('host_rejected_'+name)
      return r.structuredContent??JSON.parse(r.content[0].text)
    })
  } finally {await client.close().catch(()=>{})}
}

export async function devices(call) {
  const {environmentId,links}=await call('t3_environment_links')
  return Promise.all([{environmentId,status:'reachable',local:true},...links].map(async x=>{
    const base={environmentId:x.environmentId,label:x.label,status:x.status,local:x.environmentId===environmentId,access:x.access}
    if(x.status!=='reachable') return base
    try {
      const sampledAt=Date.now()
      const d=await call('t3_environment_read',{environmentId:x.environmentId})
      return {...base,label:d.label,machine:d.machine,sampledAt}
    } catch {return {...base,status:'unavailable'}}
  }))
}

export function select(rows,now=Date.now(),environmentId) {
  const ranked=[]
  for(const r of rows) {
    if(!r.environmentId||environmentId!==undefined&&r.environmentId!==environmentId||
      r.access!=null&&!writable(r.access)) continue
    const {cpuCount:n,cpuUsedPercent:c,memoryAvailableGb:a,memoryTotalGb:t}=r.machine||{}
    const w=r.weight??50
    if(!r.projectId||r.compatible!==true||r.status!=='reachable'||
      ![n,c,a,t,w,r.sampledAt].every(Number.isFinite)||now-r.sampledAt>15000||
      r.sampledAt-now>5000||n<=0||c<0||c>=95||t<=0||a/t<=.05||a>t||w<=0) continue
    ranked.push({...r,score:w*n*(1-c/100)*a/t})
  }
  return ranked.sort((a,b)=>Number(b.alwaysOn!==false)-Number(a.alwaysOn!==false)||b.score-a.score)[0]
}

export async function route(call,config,{task,title,environmentId,dryRun=true,clientRequestId,overrides={},accountMode}) {
  if(accountMode==='auto') throw Error('bridge_auto_account_unsupported')
  const inventory={source:'bridge',devices:Object.entries(config).map(([id,d])=>
    ({environmentId:id,projectId:d.projectId,accountMode:d.accounts?.mode}))}
  const ctx=await collectFromHost(call,inventory,overrides,{environmentId,delegate:true,accountMode})
  if(!ctx.sourceBound) throw Error('source_project_mismatch')
  const candidates=ctx.rows.map(r=>{
    const {weight,alwaysOn}=config[r.environmentId]??{}
    return {...r,weight,alwaysOn}
  })
  const best=select(candidates,Date.now(),environmentId)
  if(!best) throw Error('no_compatible_target')
  const {environmentId:id,projectId,score}=best
  const target=makeTarget(id===ctx.environmentId,id,projectId,ctx.overrides)
  const decision={environmentId:id,projectId,score,target,expiresAt:best.sampledAt+15000}
  if(dryRun) return {status:'preview',...decision}
  if(!clientRequestId?.trim()) throw Error('request_id_required')
  const result=await call('delegate_task',{title,task,mode:'async',isolation:'shared',clientRequestId,target})
  if(!result?.taskId||['failed','cancelled','canceled','rejected'].includes(result.status)) throw Error('dispatch_unconfirmed')
  return {...decision,taskId:result.taskId,link:result.link,status:result.status}
}

export async function hostStatus() {
  const auth=process.env.T3_MCP_URL?null:await cached()
  if(!auth&&!process.env.T3_MCP_URL) return {status:'login_required'}
  return withHost(async call=>{
    const names=await call('__tools')
    const required=['t3_environment_links','t3_environment_read','orchestrator_capabilities',
      't3_thread_list','t3_project_list','delegate_task']
    return {status:'connected',source:auth?'oauth':'configured',threadBound:!!(!auth&&names.has('delegate_task')&&(await call('t3_thread_list',{limit:1})).currentThreadId),
      missingTools:required.filter(n=>!names.has(n))}
  },auth)
}

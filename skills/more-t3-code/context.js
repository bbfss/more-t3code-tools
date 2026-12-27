async function collectContext(tools,overrides={}) {
  async function get(name,params={}) {
    const r=await tools[name](params)
    if(r.isError) throw Error(name+' failed')
    return r.structuredContent??JSON.parse(r.content[0].text)
  }
  const [{environmentId,links},{projectId},inventory,source]=await Promise.all([
    get('mcp__t3_code__t3_environment_links'),
    get('mcp__t3_code__t3_thread_list',{limit:1}),
    get('mcp__more_t3_code__devices'),
    get('mcp__t3_code__orchestrator_capabilities').catch(()=>({}))
  ])
  const providerInstanceId=overrides.providerInstanceId??source.inheritedProviderInstanceId
  const model=overrides.model??source.inheritedModel
  const candidates=await Promise.all(inventory.devices.map(async d=>{
    const id=d.environmentId,local=id===environmentId
    const link=links.find(l=>l.environmentId===id)
    if(!d.projectId||(!local&&link?.status!=='reachable')) return null
    const target=local?{}:{environmentId:id}
    let compatible=false
    try {
      const cap=await get('mcp__t3_code__orchestrator_capabilities',{...target,search:model})
      compatible=!!providerInstanceId&&!!model&&cap.providers.some(p=>p.providerInstanceId===providerInstanceId&&p.canRunChildTask&&
        (!overrides.driverKind||p.driverKind===overrides.driverKind)&&p.models.some(m=>m.id===model))
      if(local) compatible=compatible&&projectId===d.projectId
      else {
        let cursor,found=false
        do {
          const page=await get('mcp__t3_code__t3_project_list',{environmentId:id,limit:100,...cursor==null?{}:{cursor}})
          found=page.projects.some(p=>p.id===d.projectId&&!p.deletedAt&&!p.archivedAt)
          cursor=page.nextCursor
        } while(!found&&cursor!=null)
        compatible=compatible&&found&&link.access!=='read-only'
      }
    } catch {compatible=false}
    return {environmentId:id,projectId:d.projectId,compatible}
  }))
  const rows=await Promise.all(candidates.filter(Boolean).map(async item=>{
    const sampledAt=Date.now()
    try {
      const {machine}=await get('mcp__t3_code__t3_environment_read',{environmentId:item.environmentId})
      return machine?{...item,sampledAt,machine}:null
    } catch {return null}
  }))
  return {environmentId,projectId,...Object.keys(overrides).length?{overrides}:{},rows:rows.filter(Boolean)}
}

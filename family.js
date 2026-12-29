import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {createHash,randomUUID} from 'node:crypto'

export async function localCleaner({environmentId,threadId,action,remote,receipts=[],confirm=false,approvedScope}) {
  const {callTool,localConfig}=await import('./cleanup/operations.js')
  const config={...localConfig(),approvedScope}
  const call=(name,args)=>callTool(name,args,config)
  const t=await call('inspect_target')
  if(!environmentId || t.environment_id!==environmentId || !threadId) throw Error('target_mismatch')
  if(action==='plan') return call('plan_cross_device_cleanup',{
    current_environment_id:environmentId,current_thread_id:threadId,remote_targets:remote
  })
  const args={thread_id:threadId,target_host:t.hostname,db_path:t.db_path,
    remote_receipts:receipts,confirm_remove_git_worktrees:confirm,dry_run:action==='preview'}
  if(action==='preview') {
    const p=await call('schedule_delete_family',args)
    return {environmentId,threadId,children:p.children.map(x=>x.threadId),
      remote:(p.remoteChildren||[]).map(({threadId,environmentId,title})=>({threadId,environmentId,
        ...(title==='More T3 cleanup worker'?{worker:true}:{})})),
      required:p.worktreeConfirmationsRequired||[],approvalScope:p.approvalScope}
  }
  if(action==='schedule') {
    if(threadId!==process.env.T3CODE_THREAD_ID) throw Error('current_thread_unbound')
    const r=await call('schedule_delete_family',args)
    if(r.status!=='scheduled_detached_delete'||!r.receipt_path) throw Error('schedule_failed')
    return {status:r.status,receipt_path:r.receipt_path}
  }
  if(!['children','remote'].includes(action)) throw Error('invalid_action')
  const r=await call(action==='children'?'delete_subsessions':'delete_family',args)
  if(r.status!=='completed'||r.native?.complete!==true||
    (action==='remote'&&!r.parentDeleted)) throw Error('cleanup_unverified')
  return {environmentId,threadId,status:'completed',nativeVerified:true}
}

export function journal(root,folder='receipts') {
  const dir=join(homedir(),'.more-t3-code',folder)
  const file=ref=>join(dir,createHash('sha256').update(JSON.stringify(
    [root.environmentId,root.threadId,ref.environmentId,ref.threadId])).digest('hex')+'.json')
  return {
    read:ref=>existsSync(file(ref))?JSON.parse(readFileSync(file(ref),'utf8')):null,
    save(ref,r) {
      mkdirSync(dir,{recursive:true,mode:0o700})
      writeFileSync(file(ref),JSON.stringify(r),{mode:0o600,flag:'wx'})
    }
  }
}

export async function family(root,send,{dryRun=true,confirmGit=false,approvedPlans}={},log=journal(root)) {
  const seen=new Set(),plans=[],receipts=[]
  const valid=(r,x)=>r?.environmentId===x.environmentId&&r.threadId===x.threadId&&
    r.status==='completed'&&r.nativeVerified===true
  async function visit(x) {
    const key=JSON.stringify([x.environmentId,x.threadId])
    if(seen.has(key)||seen.size>=512) throw Error('ambiguous_family')
    seen.add(key)
    const saved=x!==root&&log.read(x)
    if(saved) {
      if(!valid(saved,x)) throw Error('receipt_mismatch')
      receipts.push(saved)
      return
    }
    const p=await send({...x,action:'preview'})
    if(p.environmentId!==x.environmentId||p.threadId!==x.threadId) throw Error('target_mismatch')
    for(const child of p.remote) {
      if(child.environmentId===root.environmentId) throw Error('remote_returns_to_coordinator')
      await visit(child)
    }
    plans.push(p)
  }
  await visit(root)
  if(dryRun) return {status:'preview',plans,receipts}
  if(!equal(approvedPlans,plans)) throw Error('family_changed')
  if(!confirmGit&&plans.some(p=>p.required.length)) throw Error('git_confirmation_required')
  for(const p of plans) {
    const x={environmentId:p.environmentId,threadId:p.threadId}
    const local=x.environmentId===root.environmentId
    if(JSON.stringify(await send({...x,action:'preview'}))!==JSON.stringify(p)) throw Error('family_changed')
    const done=await send({...x,action:'children',receipts,confirm:confirmGit,approvedScope:p.approvalScope})
    if(!valid(done,x)) throw Error('receipt_mismatch')
    if(local) continue
    const check=await send({...x,action:'preview'})
    if(check.children.length||check.remote.some(q=>!receipts.some(r=>valid(r,q)))||
      (check.required.length&&!confirmGit)) throw Error('descendants_pending')
    const r=await send({...x,action:'remote',receipts,confirm:confirmGit,approvedScope:p.approvalScope})
    if(!valid(r,x)) throw Error('receipt_mismatch')
    log.save(x,r); receipts.push(r)
  }
  const last=await send({...root,action:'preview'})
  if(last.children.length||last.remote.some(x=>!receipts.some(r=>valid(r,x)))||
    (last.required.length&&!confirmGit)) throw Error('descendants_pending')
  const final=await send({...root,action:'schedule',receipts,confirm:confirmGit,approvedScope:plans.at(-1).approvalScope})
  return {...final,receipts}
}

// Native delegation runs in the T3 host. Only the coordinator touches its own DB.
export function cleanupDispatch(environmentId,plan,candidates,attempts,now=Date.now()) {
  const previous=attempts.filter(a=>a.environmentId===environmentId)
  if(previous.some(a=>!['failed','interrupted','cancelled'].includes(a.status)))
    return {status:'reconcile_worker',environmentId}
  const available=candidates.find(c=>c.environmentId===environmentId &&
    c.reachable && c.writable && c.canRunChildTask && c.modelSupported &&
    c.signedIn && c.quotaAvailable && c.cleanupAvailable &&
    c.sampledAt<=now && now-c.sampledAt<=120000 &&
    !previous.some(a=>a.providerInstanceId===c.providerInstanceId))
  if(!available) return {status:'worker_required',environmentId}
  const {providerInstanceId,model,options}=available
  const task=[
    'More T3 deletefamily. Preview only. Do not delegate or delete.',
    'Locate the More T3 installation from its MCP registration. From the directory of server.js run silently:',
    'node cleanup/worker.js <operation> with JSON on stdin. Keep stdout for the receipt. Never open a terminal window.',
    'Use inspect_target and t3_thread_list to verify this machine and your worker thread.',
    'For each target preview schedule_delete_family(dry_run=true). Stop on foreign remote children.',
    'Preview execute_cleanup_step(dry_run=true, receipts=[], worker_thread_id=your ID) for each remote node.',
    'If a target was already deleted, continue only when this step confirms already_deleted.',
    'Return exact target IDs, children, required Git directories, each step approvalScope and your worker ID.',
    'Wait for a separate execution message. Plan:',JSON.stringify(plan)
  ].join('\n')
  return {status:'native_dispatch_required',submitted:false,environmentId,
    expiresAt:available.sampledAt+120000,next:{tool:'delegate_task',arguments:{
      clientRequestId:randomUUID(),mode:'async',isolation:'shared',title:'More T3 cleanup worker',task,
      target:{environmentId,providerInstanceId,model,options}
    }}}
}

const keyOf=({environmentId,threadId})=>JSON.stringify([environmentId,threadId])
const remoteNode=ref=>'remote:'+ref.environmentId+':'+ref.threadId

export async function nativeFamily(root,args,send=localCleaner,log=journal(root,'native-receipts')) {
  const {dryRun=true,confirmGit=false,candidates=[],attempts=[],remoteReceipts=[]}=args
  const preview=()=>send({...root,action:'preview'})
  const local=await preview()
  const targets=new Map(local.remote.map(ref=>[keyOf(ref),ref]))
  for(const worker of [...(args.workers||[]),...attempts]) {
    if(worker.threadId&&!targets.has(keyOf(worker))) throw Error('worker_lineage_missing')
    if(attempts.includes(worker)&&!['failed','cancelled','interrupted'].includes(worker.status))
      return {status:'reconcile_worker',environmentId:worker.environmentId,plans:[local]}
  }
  if(!dryRun&&!equal(args.approvedLocal,local)) throw Error('family_changed')
  const receipts=[],covered=new Set()
  function accept(r) {
    const ref={environmentId:r.environment_id,threadId:r.thread_id}
    const key=keyOf(ref)
    if(!targets.has(key)||r.node_id!==remoteNode(ref)||r.action!=='delete'||
      !['deleted','already_deleted'].includes(r.status)||r.native?.complete!==true)
      throw Error('receipt_mismatch')
    const worker=r.workerSelfCleanup
    if(worker) {
      const workerKey=keyOf({...ref,threadId:worker.thread_id})
      if(worker.status!=='scheduled'||!worker.receipt_path||workerKey===key||
        !targets.get(workerKey)?.worker)
        throw Error('worker_receipt_mismatch')
      covered.add(workerKey)
    }
    covered.add(key)
    receipts.push(r)
  }
  for(const ref of targets.values()) {
    const saved=log.read(ref)
    if(saved?.node_id) accept(saved)
  }
  for(const r of remoteReceipts) {
    const ref={environmentId:r.environment_id,threadId:r.thread_id}
    if(receipts.some(s=>s.node_id===r.node_id)) continue
    accept(r)
    if(!dryRun) log.save(ref,r)
  }
  const pending=local.remote.filter(ref=>!covered.has(keyOf(ref)))
  if(pending.length) {
    const groups=[]
    for(const environmentId of new Set(pending.map(ref=>ref.environmentId))) {
      const refs=pending.filter(ref=>ref.environmentId===environmentId)
      const active=args.workers?.find(w=>w.environmentId===environmentId &&
        refs.some(ref=>ref.worker && keyOf(w)===keyOf(ref)) && !attempts.some(a=>
          a.environmentId===environmentId && a.threadId===w.threadId &&
          ['failed','cancelled','interrupted'].includes(a.status)))
      const remote=refs.filter(ref=>!active||keyOf(ref)!==keyOf(active))
      if(!remote.length) {
        groups.push({status:'worker_cleanup_pending',environmentId,worker:active})
        continue
      }
      const plan=await send({...root,action:'plan',remote})
      groups.push({plan,...(active?{status:'reuse_worker',environmentId,worker:active}:
        cleanupDispatch(environmentId,plan,candidates,attempts))})
    }
    return {status:'remote_pending',plans:[local],groups,receipts}
  }
  if(dryRun) return {status:'preview',plans:[local],receipts}
  if(local.required.length&&!confirmGit) throw Error('git_confirmation_required')
  if(!equal(await preview(),local)) throw Error('family_changed')
  const done=await send({...root,action:'children',receipts,confirm:confirmGit,approvedScope:local.approvalScope})
  if(done.status!=='completed'||!done.nativeVerified) throw Error('cleanup_unverified')
  const last=await preview()
  if(last.children.length||last.remote.some(ref=>!covered.has(keyOf(ref)))||
    last.required.some(item=>!local.required.some(x=>JSON.stringify(item)===JSON.stringify(x))))
    throw Error('descendants_pending')
  const final=await send({...root,action:'schedule',receipts,confirm:confirmGit,approvedScope:local.approvalScope})
  return {...final,receipts}
}

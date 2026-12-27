import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

export async function localCleaner({environmentId,threadId,action,receipts=[],confirm=false}) {
  const {callTool,parseCliArgs}=await import('t3-delete-sessions/src/server.js')
    .catch(()=>{throw Error('cleanup_dependency_unavailable')})
  const config=parseCliArgs(['--auto-local'])
  const call=(name,args)=>callTool(name,args,config)
  const t=await call('inspect_target')
  if(!environmentId || t.environment_id!==environmentId || !threadId) throw Error('target_mismatch')
  const args={thread_id:threadId,target_host:t.hostname,db_path:t.db_path,
    remote_receipts:receipts,confirm_remove_git_worktrees:confirm,dry_run:action==='preview'}
  if(action==='preview') {
    const p=await call('schedule_delete_family',args)
    return {environmentId,threadId,children:p.children.map(x=>x.threadId),
      remote:(p.remoteChildren||[]).map(({threadId,environmentId})=>({threadId,environmentId})),
      required:p.worktreeConfirmationsRequired||[]}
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

export function journal(root) {
  const dir=join(homedir(),'.more-t3-code','receipts')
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

export async function family(root,send,{dryRun=true,confirmGit=false}={},log=journal(root)) {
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
  if(!confirmGit&&plans.some(p=>p.required.length)) throw Error('git_confirmation_required')
  for(const p of plans) {
    const x={environmentId:p.environmentId,threadId:p.threadId}
    const local=x.environmentId===root.environmentId
    if(JSON.stringify(await send({...x,action:'preview'}))!==JSON.stringify(p)) throw Error('family_changed')
    const done=await send({...x,action:'children',receipts,confirm:confirmGit})
    if(!valid(done,x)) throw Error('receipt_mismatch')
    if(local) continue
    const check=await send({...x,action:'preview'})
    if(check.children.length||check.remote.some(q=>!receipts.some(r=>valid(r,q)))||
      (check.required.length&&!confirmGit)) throw Error('descendants_pending')
    const r=await send({...x,action:'remote',receipts,confirm:confirmGit})
    if(!valid(r,x)) throw Error('receipt_mismatch')
    log.save(x,r); receipts.push(r)
  }
  const last=await send({...root,action:'preview'})
  if(last.children.length||last.remote.some(x=>!receipts.some(r=>valid(r,x)))||
    (last.required.length&&!confirmGit)) throw Error('descendants_pending')
  const final=await send({...root,action:'schedule',receipts,confirm:confirmGit})
  return {...final,receipts}
}

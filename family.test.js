import test from 'node:test'
import assert from 'node:assert/strict'
import {nativeFamily,cleanupDispatch} from './family.js'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const root={environmentId:'home',threadId:'root'}
const ref=threadId=>({environmentId:'away',threadId})
const candidate={environmentId:'away',providerInstanceId:'one',model:'test',sampledAt:Date.now(),
  reachable:true,writable:true,canRunChildTask:true,modelSupported:true,signedIn:true,
  quotaAvailable:true,cleanupAvailable:true}
const failed={...ref('failed'),providerInstanceId:'one',status:'failed'}
test('dispatch rejects stale, unhealthy and uncertain providers',()=>{
  const dispatch=(c,a=[])=>cleanupDispatch('away',{},[c],a)
  for(const field of Object.keys(candidate).filter(k=>candidate[k]===true))
    assert.equal(dispatch({...candidate,[field]:false}).status,'worker_required')
  assert.equal(dispatch({...candidate,sampledAt:0}).status,'worker_required')
  assert.equal(dispatch(candidate,[{...failed,status:'unknown'}]).status,'reconcile_worker')
})
test('alternate worker cleans failed worker and original targets before coordinator',async()=>{
  const remote=[ref('target'),{...ref('failed'),worker:true}]
  const local={...root,children:[],required:[],remote}
  const calls=[],saved=new Map()
  const send=async q=>{
    calls.push(q.action)
    return q.action==='preview'?local:q.action==='plan'?q.remote:q.action==='children'?
      {status:'completed',nativeVerified:true}:{status:'scheduled_detached_delete'}
  }
  const run=args=>nativeFamily(root,{attempts:[failed],candidates:[candidate,
    {...candidate,providerInstanceId:'two'}],...args},send,
    {read:x=>saved.get(x.threadId),save:(x,r)=>saved.set(x.threadId,r)})
  await assert.rejects(run({dryRun:false,approvedLocal:local,
    attempts:[{...failed,threadId:'missing'}]}),/worker_lineage_missing/)
  assert.equal((await run({attempts:[{...failed,status:'unknown'}]})).status,'reconcile_worker')
  const [group]=(await run()).groups
  assert.equal(group.next.arguments.target.providerInstanceId,'two')
  remote.push({...ref('active'),worker:true})
  const workers=[ref('active'),ref('failed')]
  assert.deepEqual((await run({workers})).groups[0].plan,remote.slice(0,2))
  const receipt=id=>({action:'delete',node_id:'remote:away:'+id,environment_id:'away',
    thread_id:id,status:'deleted',native:{complete:true}})
  const finish=id=>({...receipt('failed'),workerSelfCleanup:{thread_id:id,status:'scheduled',receipt_path:'path'}})
  await assert.rejects(run({remoteReceipts:[finish('target')]}),/worker_receipt_mismatch/)
  await assert.rejects(run({remoteReceipts:[{...receipt('target'),native:{complete:false}}]}),/receipt_mismatch/)
  await assert.rejects(run({dryRun:false,approvedLocal:{}}),/family_changed/)
  const exec={workers,dryRun:false,approvedLocal:local}
  assert.equal((await run({...exec,remoteReceipts:[receipt('target')]})).status,'remote_pending')
  assert(!calls.includes('children'))
  assert.equal((await run({...exec,remoteReceipts:[finish('active')]})).status,'scheduled_detached_delete')
  assert.deepEqual(calls.slice(-3),['children','preview','schedule'])
})
test('stdio lists native deletefamily and previews isolated T3 data',async t=>{
  try {import.meta.resolve('t3-delete-sessions/src/server.js')} catch {return t.skip('optional dependency')}
  const home=mkdtempSync(join(tmpdir(),'family-')),dir=join(home,'userdata')
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(dir)
  writeFileSync(join(dir,'environment-id'),'home')
  writeFileSync(join(dir,'server-runtime.json'),'{"origin":"http://127.0.0.1:1"}')
  const db=new DatabaseSync(join(dir,'statev2.sqlite'))
  db.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,title TEXT,
    default_provider TEXT,created_at TEXT,updated_at TEXT,archived_at TEXT,deleted_at TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents(thread_id TEXT,child_thread_id TEXT,payload_json TEXT);
    INSERT INTO orchestration_v2_projection_threads(thread_id,title,payload_json) VALUES('root','root','{}');
    INSERT INTO orchestration_v2_projection_subagents VALUES('root',NULL,'{"remoteChild":{"environmentId":"away","threadId":"child"}}');`)
  db.close()
  const client=new Client({name:'test',version:'1'})
  t.after(()=>client.close())
  await client.connect(new StdioClientTransport({command:process.execPath,args:['server.js'],
    env:{...process.env,T3CODE_HOME:home,T3CODE_THREAD_ID:'root'}}))
  const tool=(await client.listTools()).tools.find(x=>x.name==='deletefamily')
  assert.equal(tool.inputSchema.properties.transport.default,'native')
  const result=await client.callTool({name:'deletefamily',arguments:{threadId:'root'}})
  assert.equal(result.structuredContent?.groups?.[0]?.status,'worker_required',result.content[0].text)
})

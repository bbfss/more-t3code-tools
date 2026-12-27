import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {readFileSync} from 'node:fs'
const c=new Client({name:'read-only-smoke',version:'1'})
await c.connect(new StdioClientTransport({command:process.execPath,args:['server.js'],env:process.env}))
async function read(name,args={}) {
  const r=await c.callTool({name,arguments:args})
  if(r.isError) throw Error(name+' failed')
  return r.structuredContent
}
try {
  if(process.env.T3_SAMPLE_CONTEXT) {
    const context=JSON.parse(process.env.T3_SAMPLE_CONTEXT)
    const [request,load]=await Promise.all([
      read('auto_delegate',{task:'read-only probe',clientRequestId:'integration-check',dryRun:false,context}),
      read('device_load',{context,all:true})
    ])
    if(request.submitted!==false||request.next.tool!=='delegate_task') throw Error('bad dispatch state')
    console.log(JSON.stringify({status:request.status,target:request.target,expires:request.expiresAt}))

    console.log(load.devices.map(d=>[d.environmentId,!!d.cpuCount,d.processes?.length??null,d.processError]))
  }
  if(process.env.SAMPLE_ROWS) {
    const rows=JSON.parse(process.env.SAMPLE_ROWS)
    const config=JSON.parse(readFileSync('devices.json','utf8').replace(/^\uFEFF/,''))
    for(const r of rows) r.projectId=config[r.environmentId].projectId
    const {selected}=await read('select_device',{rows})
    console.log('Selected',config[selected.environmentId].label)
  }
  console.log('Devices',(await read('devices')).devices.length)
  console.log('RSS entries',(await read('device_load')).devices[0].processes.length)
  const t=await read('token_usage')
  console.log('Archive sessions',t.archive?.sessions,'limits',t.limits?.length)
  if(process.env.T3CODE_THREAD_ID)
    console.log('Cleanup dry run',(await read('deletefamily',{threadId:process.env.T3CODE_THREAD_ID,dryRun:true})).status)
} finally {await c.close()}

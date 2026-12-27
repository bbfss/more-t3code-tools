import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {readFileSync,existsSync} from 'node:fs'
import {registration} from './install.js'

const c=new Client({name:'read-only-smoke',version:'1'})
async function read(name,args={}) {
  const r=await c.callTool({name,arguments:args})
  if(r.isError) throw Error(name+'_unavailable')
  return r.structuredContent
}
try {
  const {command,args}=registration.server
  await c.connect(new StdioClientTransport({command,args,env:process.env}))
  const {devices,source,error}=await read('devices')
  const [local]=(await read('device_load',{limit:3})).devices
  const report={devices:devices.length,source,warning:error,processes:local.processes?.length??null}
  try {
    const usage=await read('token_usage')
    report.monitor={archive:!!usage.archive,limits:!!usage.limits}
  } catch {report.monitor='unavailable'}
  if(process.env.T3_SAMPLE_CONTEXT) {
    const context=JSON.parse(process.env.T3_SAMPLE_CONTEXT)
    report.selection=(await read('auto_delegate',{task:'read-only probe',context,dryRun:true})).status
  }
  if(process.env.SAMPLE_ROWS) {
    const rows=JSON.parse(process.env.SAMPLE_ROWS)
    const path=process.env.MORE_T3_CONFIG||new URL('./devices.json',import.meta.url)
    const config=existsSync(path)?JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')):{}
    for(const r of rows) r.projectId??=config[r.environmentId]?.projectId
    report.ranked=!!(await read('select_device',{rows})).selected
  }
  console.log(JSON.stringify(report))
} catch {
  console.error('smoke_check_failed')
  process.exitCode=1
} finally {await c.close()}

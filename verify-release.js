import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {checkBundle,registration,skills} from './install.js'
import helper from './skills/more-t3code-dashboard/context.js'
import pkg from './package.json' with {type:'json'}

const expected=['account_snapshot','auto_delegate','deletefamily','device_load','devices','oauth_login','oauth_status',
  'prepare_process_probe','select_device','token_usage']
const c=new Client({name:'release-check',version:'1'})
try {
  checkBundle()
  assert.equal(typeof helper.collectContext,'function')
  const {command,args}=registration.server
  await c.connect(new StdioClientTransport({command,args,env:process.env}))
  const {version,name}=c.getServerVersion()
  assert.equal(version,pkg.version)
  assert.equal(name,registration.name)
  const names=(await c.listTools()).tools.map(x=>x.name).sort()
  assert.deepEqual(names,expected)
  async function call(name,args={}) {
    const r=await c.callTool({name,arguments:args})
    assert(!r.isError,name+' failed')
    return r.structuredContent
  }
  const {source,devices,error}=await call('devices')
  const local=devices.find(x=>x.local)
  if(process.argv[2]) {
    assert(source==='t3_cli'&&local?.environmentId===process.argv[2],'expected_environment_unavailable')
  }
  const load=await call('device_load',{limit:3})
  const sample=load.devices[0]
  assert(Number.isFinite(sample.cpuCount)&&Number.isFinite(sample.memoryTotalGb))
  const {callTool}=await import('./cleanup/operations.js')
  assert.equal(typeof callTool,'function')
  assert(existsSync(new URL('./cleanup/worker.js',import.meta.url)))
  console.log(JSON.stringify({version,tools:names.length,skills:skills.length,source,
    bound:!!local,warning:error,live:devices.filter(x=>x.status==='reachable').length,
    processes:sample.processes?.length??null,cleanup:'built-in'}))
} catch {
  console.error('release_check_failed')
  process.exitCode=1
} finally {await c.close()}

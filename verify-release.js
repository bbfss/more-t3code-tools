import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const expected=['auto_delegate','deletefamily','device_load','devices','oauth_login','oauth_status','prepare_process_probe','select_device','token_usage']
const c=new Client({name:'release-check',version:'1'})
try {
  await c.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.js',import.meta.url))],env:process.env}))
  const version=c.getServerVersion().version
  assert.equal(version,'0.2.1')
  const names=(await c.listTools()).tools.map(x=>x.name).sort()
  assert.deepEqual(names,expected)
  async function call(name,args={}) {
    const r=await c.callTool({name,arguments:args})
    assert(!r.isError,name+' failed')
    return r.structuredContent
  }
  const {source,devices}=await call('devices')
  const local=devices.find(x=>x.local)
  assert(local?.projectId)
  assert.equal(source,'t3_cli')
  assert.equal(local.environmentId,process.argv[2])
  const load=await call('device_load',{limit:3})
  assert(load.devices[0].processes.length>0)
  console.log(JSON.stringify({version,tools:names.length,source,local:local.label,live:devices.filter(x=>x.status==='reachable').length,processes:load.devices[0].processes.length}))
} finally {await c.close()}

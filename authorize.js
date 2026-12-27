import {login} from './oauth.js'
import {withHost,devices,hostStatus} from './route.js'
try {
  await login()
  const state=await hostStatus()
  console.log(state.status,state.missingTools)
  if(state.missingTools?.includes('t3_environment_links')) process.exit(0)
  await withHost(async call=>{
    const list=await devices(call)
    console.log('devices_read',list.filter(x=>x.machine).length)
  })
} catch(e) {
  console.log('login_or_check_failed',e.constructor.name,Number(e.code)||0,
    /^[a-z_]{3,60}$/.test(e.message)?e.message:'protocol_error')
  process.exitCode=1
}

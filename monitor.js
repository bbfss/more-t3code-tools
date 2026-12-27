import os from 'node:os'
import {join} from 'node:path'
import {statfsSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const run=promisify(execFile)

export function monitorDir(env=process.env,platform=process.platform,home=os.homedir()) {
  const parent=platform==='win32'?env.APPDATA||join(home,'AppData','Roaming'):
    platform==='darwin'?join(home,'Library','Application Support'):env.XDG_CONFIG_HOME||join(home,'.config')
  return env.TOKEN_MONITOR_DIR||join(parent,'Token Monitor')
}
export function tokens(dir=monitorDir()) {
  const result={}
  function read(file,query) {
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(join(dir,file+'.sqlite'),{readOnly:true})
    try {return db.prepare(query).all()} finally {db.close()}
  }
  try {
    result.archive=read('session-usage-archive',`SELECT count(*) sessions,
      max(json_extract(entry_json,'$.capturedAt')) lastCapture,
      sum(json_extract(entry_json,'$.periods.allTime.totalTokens')) tokens,
      sum(json_extract(entry_json,'$.periods.allTime.inputTokens')) input,
      sum(json_extract(entry_json,'$.periods.allTime.outputTokens')) output,
      sum(json_extract(entry_json,'$.periods.allTime.costUsd')) costUsd
      FROM sessions WHERE json_type(entry_json,'$.periods.allTime')='object'`)[0]
  } catch {result.archiveError='archive_unavailable'}
  try {
    result.limits=read('limits-history',`WITH latest AS (
      SELECT stream, value,unit,balance,reset,until, row_number() OVER
      (PARTITION BY stream ORDER BY until DESC,id DESC) AS n FROM runs)
      SELECT dense_rank() OVER (ORDER BY l.stream) AS streamAlias, dense_rank() OVER (ORDER BY s.account) AS accountAlias,
      value,unit,balance,reset AS resetMs,until AS observedMs, s.failed
      FROM latest l JOIN streams s ON s.id=l.stream WHERE n=1 ORDER BY until DESC`)
  } catch {result.limitsError='history_unavailable'}
  if(!result.archive&&!result.limits) throw Error('token_monitor_unavailable')
  return result
}

export async function snapshot(limit=5,runCommand=run) {
  if(!Number.isInteger(limit)||limit<1||limit>30) throw Error('invalid_limit')
  const cpu=()=>os.cpus().map(x=>x.times).reduce(([idle,total],x)=>
    [idle+x.idle,total+Object.values(x).reduce((a,b)=>a+b,0)],[0,0])
  const [i,t]=cpu()
  const windows=process.platform==='win32'
  const cmd=windows?['powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '$p=Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First '+limit+
    ' -Property Id,ProcessName,WorkingSet64; $o=Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue; [pscustomobject]@{p=$p;free=if($o){$o.FreePhysicalMemory*1024}} | ConvertTo-Json -Compress']]:
    ['ps',['-axo','pid=,rss=,comm=']]
  const [output]=await Promise.all([runCommand(...cmd,{windowsHide:true,timeout:10000,maxBuffer:4194304}).catch(()=>null),
    new Promise(r=>setTimeout(r,300))])
  const [j,u]=cpu()
  let processes,info,diskFreeGb=null
  try {
    const {stdout}=output
    info=windows?JSON.parse(stdout):null
    const rows=windows?[info.p].flat().map(p=>({pid:p.Id,name:p.ProcessName,rss:p.WorkingSet64})):
      stdout.trim().split('\n').map(line=>{
        const [,pid,rss,path]=line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)||[]
        return {pid:+pid,rss:rss*1024,name:path?.split('/').pop()}
      })
    processes=rows.filter(p=>p.pid&&p.name&&Number.isFinite(p.rss)).sort((a,b)=>b.rss-a.rss).slice(0,limit)
  } catch {}
  try {
    const disk=statfsSync(os.homedir())
    diskFreeGb=disk.bavail*disk.bsize/1e9
  } catch {}
  return {sampledAt:Date.now(),platform:process.platform,cpuCount:os.cpus().length,
    cpuUsedPercent:u>t?Math.round(100*(1-(j-i)/(u-t))):null,
    memoryAvailableGb:(info?.free??os.freemem())/1e9,memoryTotalGb:os.totalmem()/1e9,
    diskFreeGb,...processes?.length?{processes}:{processError:'processes_unavailable'}}
}


import os from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const run=promisify(execFile)

export function tokens(dir=process.env.TOKEN_MONITOR_DIR || join(
  process.env.APPDATA || join(os.homedir(),process.platform==='darwin'?'Library/Application Support':'.config'),'Token Monitor')) {
  const result={}
  function read(file,query) {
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

export async function snapshot(limit=5) {
  const cpu=()=>os.cpus().map(x=>x.times).reduce(([idle,total],x)=>
    [idle+x.idle,total+Object.values(x).reduce((a,b)=>a+b,0)],[0,0])
  const [i,t]=cpu()
  const windows=process.platform==='win32'
  const cmd=windows?['powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '$p=Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First '+limit+
    ' -Property Id,ProcessName,WorkingSet64; $o=Get-CimInstance Win32_OperatingSystem; [pscustomobject]@{p=$p;free=$o.FreePhysicalMemory*1024} | ConvertTo-Json -Compress']]:
    ['ps',['-axo','pid=,rss=,comm=']]
  const [{stdout}]=await Promise.all([run(...cmd,{windowsHide:true,timeout:10000,maxBuffer:4194304}),
    new Promise(r=>setTimeout(r,300))])
  const [j,u]=cpu()
  const info=windows?JSON.parse(stdout):null
  const processes=windows?[info.p].flat().map(p=>({pid:p.Id,name:p.ProcessName,rss:p.WorkingSet64})):
    stdout.trim().split('\n').map(line=>{
      const [,pid,rss,path]=line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)||[]
      return {pid:+pid,rss:rss*1024,name:path?.split('/').pop()}
    }).filter(p=>p.pid).sort((a,b)=>b.rss-a.rss).slice(0,limit)
  const disk=process.getBuiltinModule('fs').statfsSync(os.homedir())
  return {sampledAt:Date.now(),platform:process.platform,cpuCount:os.cpus().length,
    cpuUsedPercent:u>t?Math.round(100*(1-(j-i)/(u-t))):null,
    memoryAvailableGb:(info?.free??os.freemem())/1e9,memoryTotalGb:os.totalmem()/1e9,
    diskFreeGb:disk.bavail*disk.bsize/1e9,processes}
}


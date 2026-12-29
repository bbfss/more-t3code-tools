import {constants,copyFileSync,lstatSync,mkdirSync,readFileSync,readdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

export const root=fileURLToPath(new URL('./',import.meta.url))
export const skills=['more-t3code-dashboard','more-t3code-devices','more-t3code-device-load',
  'more-t3code-list-processes','more-t3code-token','more-t3code-select-device','more-t3code-delegate-task',
  'more-t3code-auto-delegate-task','more-t3code-delete-session-family']
const env={}
for(const key of ['T3CODE_HOME','T3CODE_CLI_PATH']) {
  if(process.env[key]&&isAbsolute(process.env[key])) env[key]=process.env[key]
}
export const registration={name:'more-t3-code',server:{
  command:process.execPath,args:[join(root,'server.js')],enabled:true,...Object.keys(env).length?{env}:{}
}}
const bundled=join(root,'skills')
const files=name=>name==='more-t3code-dashboard'?['SKILL.md','context.js','package.json']:['SKILL.md']
const stat=path=>lstatSync(path,{throwIfNoEntry:false})

function skillDirectory(client) {
  const home=homedir()
  if(client==='claude') return join(process.env.CLAUDE_CONFIG_DIR||join(home,'.claude'),'skills')
  if(client==='antigravity') return join(process.env.GEMINI_HOME||join(home,'.gemini'),'config','skills')
  if(client==='codex'&&process.env.CODEX_HOME) return join(process.env.CODEX_HOME,'skills')
  return join(home,'.agents','skills')
}

export function checkBundle() {
  for(const name of skills) {
    const dir=join(bundled,name)
    const body=readFileSync(join(dir,'SKILL.md'),'utf8').replace(/^\uFEFF/,'')
    if(!body.startsWith('---')||!body.split(/\r?\n/).includes('name: '+name)||
      !files(name).every(f=>stat(join(dir,f))?.isFile())) throw Error('invalid_skill_bundle')
  }
  if(!stat(registration.server.args[0])?.isFile()) throw Error('missing_server')
  try {
    import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js')
    import.meta.resolve('zod')
  } catch {throw Error('install_dependencies_first')}
}

export function installSkills(destination,{apply=false}={}) {
  checkBundle()
  const base=resolve(destination)
  const existing=stat(base)
  if(existing&&!existing.isDirectory()) throw Error('invalid_skills_directory')
  const plan={add:[],unchanged:[],conflicts:[]}
  for(const name of skills) {
    const dir=join(base,name),entry=stat(dir)
    if(!entry) {plan.add.push(name);continue}
    const same=entry.isDirectory()&&readdirSync(dir).length===files(name).length&&files(name).every(f=>{
      const target=join(dir,f)
      return stat(target)?.isFile()&&readFileSync(target).equals(readFileSync(join(bundled,name,f)))
    })
    plan[same?'unchanged':'conflicts'].push(name)
  }
  // Check the entire set before writing. Never merge or overwrite another skill.
  if(apply&&!plan.conflicts.length&&plan.add.length) {
    mkdirSync(base,{recursive:true})
    for(const name of plan.add) {
      const dir=join(base,name)
      mkdirSync(dir)
      for(const f of files(name)) copyFileSync(join(bundled,name,f),join(dir,f),constants.COPYFILE_EXCL)
    }
  }
  return plan
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const args=process.argv.slice(2)
    let apply=false,check=false,dir,client,json=false
    while(args.length) {
      const flag=args.shift()
      if(flag==='--apply') apply=true
      else if(flag==='--check') check=true
      else if(flag==='--json') json=true
      else if(flag==='--client'&&args[0]&&!args[0].startsWith('--')) client=args.shift()
      else if(flag==='--skills-dir'&&args[0]&&!args[0].startsWith('--')) dir=args.shift()
      else throw Error('usage')
    }
    if(apply&&check) throw Error('usage')
    dir=resolve(dir??skillDirectory(client))
    const plan=installSkills(dir,{apply})
    if(json) {
      const blocked=plan.conflicts.length>0
      console.log(JSON.stringify({skillsDir:dir,applied:apply&&!blocked,...plan,...blocked?{}:{registration}}))
      if(blocked) process.exitCode=1
    } else if(plan.conflicts.length) {
      console.error('skill_conflict',plan.conflicts.join(', '),'- no skills changed')
      process.exitCode=1
    } else {
      console.log(apply?'Skills installed':'Preview only',JSON.stringify(plan))
      console.log('T3 tool t3_mcp_server_update (review first, not applied)')
      console.log(JSON.stringify(registration,null,2))
    }
  } catch(e) {
    const safe=['usage','install_dependencies_first','invalid_skill_bundle','missing_server','invalid_skills_directory']
    console.error(safe.includes(e.message)?e.message:'setup_failed_check_paths_and_permissions')
    process.exitCode=1
  }
}

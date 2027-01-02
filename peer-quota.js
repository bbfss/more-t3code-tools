import {isIPv4} from 'node:net'
import {localT3} from './accounts.js'
import {pairQuotaClient,readPeerLimits} from './cleanup/ws-rpc.js'
import {linkedStatus} from './skills/more-t3code-dashboard/context.js'

// T3 admits HTTPS, loopback and encrypted tailnet origins. Only the local T3
// link supplies addresses. Never send a pairing grant to a redirect or an MCP argument.
function originOf(value) {
  const url=URL.parse(value)
  if(!url||url.username||url.password) return
  const host=url.hostname
  if(url.protocol==='https:'||url.protocol==='http:'&&(
    host==='localhost'||host==='[::1]'||isIPv4(host)&&host.startsWith('127.')||
    host.endsWith('.ts.net')||host.startsWith('[fd7a:115c:a1e0:'))) return url.origin
}

async function verifiedOrigin(link,urls) {
  const allowed=new Set(link.urls?.map(originOf).filter(Boolean))
  const candidates=[...new Set(urls?.map(originOf).filter(url=>allowed.has(url)))]
  if(!candidates.length) throw Error('peer_origin_unavailable')
  let mismatch=false
  for(const url of candidates) {
    try {
      const response=await fetch(url+'/.well-known/t3/environment',
        {redirect:'error',signal:AbortSignal.timeout(5000)})
      if(!response.ok) continue
      const descriptor=await response.json()
      if(descriptor.environmentId===link.environmentId) return url
      mismatch=true
    } catch {}
  }
  throw Error(mismatch?'target_mismatch':'peer_unreachable')
}

const scope='orchestration:read'
async function authorize(link) {
  const {environmentId}=link
  // Reachability only probes a public descriptor. Check the original link at
  // the issuer on every read, including when a read-only client already exists.
  let grant
  try {grant=await pairQuotaClient({...localT3(),environmentId})}
  catch {throw Error('peer_pairing_failed')}
  if(grant?.environmentId!==environmentId) throw Error('target_mismatch')
  if(grant.type==='unsupported') {
    if(grant.reason==='version') throw Error('peer_version_unsupported')
    if(grant.reason==='unreachable') throw Error('peer_unreachable')
    throw Error('peer_access_denied')
  }
  if(grant.type!=='credential'||!grant.credential||!(Date.parse(grant.expiresAt)>Date.now()))
    throw Error('peer_pairing_failed')
  const url=await verifiedOrigin(link,grant.urls)
  const existing=clients.get(environmentId)
  if(existing?.linkedAt===link.linkedAt&&existing?.url===url&&existing.expires>Date.now()) return existing
  const body=new URLSearchParams({
    grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token_type:'urn:t3:params:oauth:token-type:environment-bootstrap',
    subject_token:grant.credential,requested_token_type:'urn:ietf:params:oauth:token-type:access_token',
    scope,client_label:'More T3 quota',client_device_type:'bot'
  })
  try {
    const response=await fetch(url+'/oauth/token',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(10000)})
    if(!response.ok) throw Error()
    const session=await response.json()
    if(session.scope!==scope||session.token_type!=='Bearer'||!session.access_token||
       !(session.expires_in>0)) throw Error()
    return {url,token:session.access_token,linkedAt:link.linkedAt,expires:Date.now()+session.expires_in*1000}
  } catch {throw Error('peer_authorization_failed')}
}

// Reuse only the read client, in this MCP process, for the same live pairing.
// A completed quota read is never cached.
const clients=new Map()
export function forgetUnlinkedPeers(links) {
  for(const [id,client] of clients) {
    const link=links.find(l=>l.environmentId===id)
    if(link?.access!=='full-access'||link.linkedAt!==client.linkedAt||
       linkedStatus(link)==='expired'||!link.urls?.some(u=>originOf(u)===client.url)) clients.delete(id)
  }
}

const pending=new Map()
export async function peerProviders(link) {
  if(link.access!=='full-access') throw Error('peer_access_denied')
  if(linkedStatus(link)!=='reachable') throw Error('peer_unreachable')
  const key=JSON.stringify([link.environmentId,link.linkedAt,link.urls])
  if(pending.has(key)) return pending.get(key)
  const read=readProviders(link).finally(()=>pending.delete(key))
  pending.set(key,read)
  return read
}

async function readProviders(link) {
  const {environmentId}=link
  const client=await authorize(link)
  clients.set(environmentId,client)
  const result=await readPeerLimits(client)
  if(result.environmentId!==environmentId) throw Error('target_mismatch')
  if(!Array.isArray(result.providers)) throw Error('peer_unverified')
  return result
}

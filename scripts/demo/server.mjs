import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { evaluate, parsePolicy } from '../../packages/core/dist/index.js';
import { createSepoliaPolicyReader } from '../../packages/adapters-ens/dist/index.js';

const records = Object.fromEntries(Object.entries({killSwitch:'false',maxTradeMicroUsd:'5000000',approvalCeilingMicroUsd:'25000000',dailyBudgetMicroUsd:'50000000',maxX402FeeMicroUsd:'100000',maxSlippageBps:'100',priceMaxAgeSec:'60',allowedProtocols:'uniswap-trading-api,bonzo-testnet,hedera-x402-feed',policyVersion:'demo-v1',allowedNetworks:'hedera:testnet,eip155:11155111',maxIntentTtlSec:'300',approvalMaxAgeSec:'900'}).map(([k,v]) => [`aegis.policy.${k}`,v]));
const fixture = parsePolicy(records);
const page = await readFile(new URL('./index.html', import.meta.url));
const toJson = (x) => JSON.stringify(x, (_,v) => typeof v === 'bigint' ? v.toString() : v);
function respond(res, status, body) { res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); res.end(toJson(body)); }
export async function getPolicy(source, rpc = process.env.SEPOLIA_RPC_URL) {
  if (source === 'fixture') return {ok:true, source:'fixture', policy:fixture};
  if (source !== 'ens' || !rpc) return {ok:false, reason:'ENS_UNAVAILABLE_OR_INVALID'};
  try { const result = await createSepoliaPolicyReader(rpc)('aegisdesk.eth'); return result.ok ? {...result, source:'ens'} : result; } catch { return {ok:false, reason:'ENS_UNAVAILABLE_OR_INVALID'}; }
}
export function simulate(policy, amount) {
  if (typeof amount !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  const micro = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(2,'0')) * 10000n;
  return evaluate(policy, {id:'demo', protocol:'uniswap-trading-api', notionalMicroUsd:micro, slippageBps:50, isDataPurchase:false}, 0n, 0, false);
}
export function createServer() {
  return http.createServer(async (req,res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return respond(res,400,{error:'Invalid URL'}); }
    if (req.method !== 'GET') return respond(res,405,{error:'Method not allowed'});
    if (url.pathname === '/') {res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"}); return res.end(page);}
    if (url.pathname !== '/api/simulate') return respond(res,404,{error:'Not found'});
    const amount = url.searchParams.get('amount');
    const source = url.searchParams.get('source');
    const snapshot = await getPolicy(source);
    if (!snapshot.ok) return respond(res,503,{error:'Policy unavailable; simulation refused.'});
    const verdict = simulate(snapshot.policy, amount);
    if (!verdict) return respond(res,400,{error:'Enter an amount with up to two decimal places.'});
    return respond(res,200,{snapshot,verdict});
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) createServer().listen(4173,'127.0.0.1',()=>console.log('AegisDesk demo: http://127.0.0.1:4173'));

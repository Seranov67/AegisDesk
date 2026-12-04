import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from './server.mjs';
test('demo evaluates real guard and refuses missing live ENS', async () => {
  const server = createServer(); await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}`;
  try {
    for (const [amount,decision] of [['3','AUTONOMOUS_EXECUTE'],['10','ESCALATE_HUMAN_APPROVAL'],['26','FAIL_CLOSED_REJECT']]) {
      const res=await fetch(`${base}/api/simulate?source=fixture&amount=${amount}`); assert.equal(res.status,200); assert.equal((await res.json()).verdict.decision,decision);
    }
    assert.equal((await fetch(`${base}/api/simulate?source=fixture&amount=1.001`)).status,400);
    const old=process.env.SEPOLIA_RPC_URL; delete process.env.SEPOLIA_RPC_URL;
    try { assert.equal((await fetch(`${base}/api/simulate?source=ens&amount=3`)).status,503); } finally { if(old!==undefined) process.env.SEPOLIA_RPC_URL=old; }
  } finally { await new Promise(r=>server.close(r)); }
});

test('malformed request URL gets 400 without stopping the server', async () => {
  const { default: http } = await import('node:http');
  const server=createServer(); await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const status=await new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path:'http://[',method:'GET'},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});req.on('error',reject);req.end()});
    assert.equal(status,400);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/`)).status,200);
  } finally {await new Promise(r=>server.close(r))}
});

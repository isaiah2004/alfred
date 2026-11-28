import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Db } from '../src/core/db.ts';
import { Bus } from '../src/core/bus.ts';
import { startDashboard } from '../src/server/http.ts';

test('dashboard serves routes and streams events', async (t) => {
 const db=new Db(':memory:'),bus=new Bus(db),server=await startDashboard({db,bus,port:0,publicDir:resolve('public')});
 t.after(async()=>{await server.close();db.close()});
 const base=`http://127.0.0.1:${server.port}`;
 const status=await(await fetch(`${base}/api/status`)).json() as {runs: unknown[];killAll:boolean};assert.deepEqual(status.runs,[]);assert.equal(status.killAll,false);
 assert.equal((await fetch(base)).status,200);assert.equal((await fetch(`${base}/../package.json`)).status,404);assert.equal((await fetch(`${base}/bad`)).status,404);
 const response=await fetch(`${base}/api/kill`,{method:'POST'});assert.equal(response.status,202);assert.equal(db.getControl('kill_all'),'on');assert.equal(bus.recent().at(-1)?.type,'kill_requested');
 const abort=new AbortController();t.after(()=>abort.abort());
 const reader=(await fetch(`${base}/api/stream`,{signal:abort.signal})).body!.getReader();
 bus.publish('example',{message:'live'});
 let text='';while(!/example/.test(text)){const {value,done}=await reader.read();if(done)break;text+=new TextDecoder().decode(value);}
 assert.match(text,/example/);
 assert.equal((await fetch(`${base}/api/kill`,{method:'POST',body:'x'.repeat(65537)})).status,413);
});

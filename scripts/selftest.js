process.env.DATA_DIR=require('os').tmpdir()+'/tempo-test-'+Date.now();process.env.PORT=3111;
const {server}=require('../server.js');const WebSocket=require('ws');
// Multiplayer smoke test: guests, register, matchmaking, fool's mate, rating change, PGN, explorer.
server.listen(3111,async()=>{
 const post=(p,b,t)=>fetch('http://localhost:3111'+p,{method:'POST',headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:JSON.stringify(b||{})}).then(r=>r.json());
 const A=await post('/api/guest'),B=await post('/api/guest');
 const R=await post('/api/register',{username:'alice_x',password:'password123'},A.token);console.log('register',R.user.name,R.user.guest);
 const mk=(tok)=>new Promise(r=>{const ws=new WebSocket('ws://localhost:3111/ws');ws.msgs=[];ws.on('message',d=>{const m=JSON.parse(d);ws.msgs.push(m);ws.emit('m',m)});ws.on('open',()=>{ws.send(JSON.stringify({t:'hello',token:tok}));r(ws)})});
 const a=await mk(A.token),b=await mk(B.token);await new Promise(r=>setTimeout(r,200));
 a.send(JSON.stringify({t:'seek',base:180,inc:0,rated:true}));b.send(JSON.stringify({t:'seek',base:180,inc:0,rated:true}));
 const gid=await new Promise(r=>a.on('m',m=>m.t==='matched'&&r(m.id)));console.log('matched',gid);
 a.send(JSON.stringify({t:'join',id:gid}));b.send(JSON.stringify({t:'join',id:gid}));await new Promise(r=>setTimeout(r,200));
 const sn=a.msgs.find(m=>m.t==='game');const white=sn.color==='w'?a:b,black=white===a?b:a;
 const seq=['f2f3','e7e5','g2g4','d8h4'];for(let i=0;i<4;i++){(i%2?black:white).send(JSON.stringify({t:'move',id:gid,uci:seq[i]}));await new Promise(r=>setTimeout(r,80))}
 white.send(JSON.stringify({t:'move',id:gid,uci:'a2a3'}));await new Promise(r=>setTimeout(r,150));
 const endm=a.msgs.find(m=>m.t==='end');console.log('end',JSON.stringify(endm));
 console.log('rejected after end?',white.msgs.some(m=>m.t==='rejected'));
 console.log(JSON.stringify(await (await fetch('http://localhost:3111/api/explorer')).json()));
 console.log((await (await fetch('http://localhost:3111/api/game/'+gid)).json()).pgn);
 console.log(await (await fetch('http://localhost:3111/')).status,(await fetch('http://localhost:3111/g/abc')).status);
 process.exit(0)});

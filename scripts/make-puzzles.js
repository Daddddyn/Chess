#!/usr/bin/env node
/* Generates tactics puzzles with Stockfish: node scripts/make-puzzles.js   (env: PUZZLE_SECONDS=240 PUZZLE_TARGET=200)
   Positions come from engine-vs-engine games with deliberate inaccuracies. A position becomes a puzzle only if the best move
   is a forced mate (<=3) or wins >=2.5 pawns while the second-best move does not. Difficulty = the search depth at which the
   solution first becomes (and stays) the engine's top choice. Nothing here is copied from any external puzzle database. */
const {spawn}=require('child_process'),fs=require('fs'),path=require('path');
const C=require('../shared/chess.js');
const ENGINE=require('stockfish').findEngine('lite-single');
const BUDGET=(+process.env.PUZZLE_SECONDS||240)*1000,TARGET=+process.env.PUZZLE_TARGET||200,T0=Date.now();
class SF{constructor(){this.p=spawn(process.execPath,[ENGINE],{stdio:'pipe'});this.buf='';this.cb=null;this.p.stdout.on('data',d=>{this.buf+=d;let i;while((i=this.buf.indexOf('\n'))>=0){const l=this.buf.slice(0,i).trim();this.buf=this.buf.slice(i+1);this.cb&&this.cb(l)}});this.send('uci');this.send('setoption name Hash value 64')}
 send(s){this.p.stdin.write(s+'\n')}
 go(fen,depth,mp=1){return new Promise(res=>{const L=[];this.cb=l=>{if(l.startsWith('info')&&l.includes(' pv ')){const g=k=>{const m=l.match(new RegExp(' '+k+' (-?\\d+)'));return m?+m[1]:null},i=(g('multipv')||1)-1,cp=l.match(/score cp (-?\d+)/),mt=l.match(/score mate (-?\d+)/);L[i]={depth:g('depth'),cp:cp?+cp[1]:null,mate:mt?+mt[1]:null,pv:l.split(' pv ')[1].trim().split(' ')}}else if(l.startsWith('bestmove')){this.cb=null;res({best:l.split(' ')[1],lines:L.filter(Boolean)})}};this.send('setoption name MultiPV value '+mp);this.send('position fen '+fen);this.send('go depth '+depth)})}}
const out=[],seen=new Set(),rnd=n=>Math.floor(Math.random()*n);
const val=l=>l.mate!=null?(l.mate>0?10000-l.mate:-10000-l.mate):l.cp;
async function difficulty(sf,fen,best){let first=null;for(let d=1;d<=12;d++){const r=await sf.go(fen,d,1);if(r.best===best){if(first==null)first=d}else first=null}return first==null?12:first}
async function game(sf){let st=C.fromFen(C.START);const keys=[];
 for(let ply=0;ply<90&&Date.now()-T0<BUDGET&&out.length<TARGET;ply++){const lg=C.legal(st);if(!lg.length||C.status(st).over)break;const fen=C.toFen(st);
  const r=await sf.go(fen,ply<12?5:7,5);const L=r.lines;if(!L.length)break;
  if(ply>=14&&ply%2===0||ply>=14&&Math.random()<.3){const a=await sf.go(fen,12,2),b=a.lines[0],c2=a.lines[1];
   if(b&&!seen.has(C.key(st))&&C.legal(st).length>1){const bv=val(b),cv=c2?val(c2):-99999;
    const mate=b.mate!=null&&b.mate>0&&b.mate<=3&&(!c2||c2.mate==null||c2.mate<=0),mat=b.mate==null&&bv>=250&&cv<=40&&bv<900;
    const pieces=st.b.filter(Boolean).length;
    if((mate||mat)&&pieces>=7){const deep=await sf.go(fen,16,1);const pv=deep.lines[0].pv;let sol=mate?pv.slice(0,Math.min(pv.length,b.mate*2-1)):pv.slice(0,pv.length>=3?3:1);if(sol.length%2===0)sol.pop();
     const diff=await difficulty(sf,fen,b.pv[0]);seen.add(C.key(st));const d=diff<=2?1:diff<=4?2:diff<=6?3:diff<=8?4:5;
     out.push({id:'p'+out.length,fen,sol,theme:mate?'mate':'material',mate:mate?b.mate:null,diff:d,eval:mate?null:bv});process.stdout.write(`\rpuzzles ${out.length}  (${mate?'mate in '+b.mate:'wins material'}, difficulty ${d})   `)}}}
  // choose a move: mostly near-best, sometimes a real inaccuracy so tactics arise
  const pool=Math.random()<.35?L:L.filter(l=>Math.abs(val(l)-val(L[0]))<=60);const pick=(pool.length?pool:L)[rnd((pool.length?pool:L).length)];const m=C.fromUci(st,pick.pv[0]);if(!m)break;st=C.apply(st,m)}}
const N=Math.max(1,Math.min(require('os').cpus().length,6)),SFS=[];
(async()=>{await Promise.all(Array.from({length:N},async()=>{const sf=new SF();SFS.push(sf);await sf.go(C.START,1,1);while(Date.now()-T0<BUDGET&&out.length<TARGET)await game(sf)}));
 out.sort((a,b)=>a.diff-b.diff);out.forEach((p,i)=>p.id='p'+(i+1));
 fs.writeFileSync(path.join(__dirname,'../public/data/puzzles.json'),JSON.stringify({generated:new Date().toISOString(),engine:'Stockfish 19 lite',puzzles:out}));
 console.log(`\nwrote ${out.length} puzzles using ${N} engine processes`);SFS.forEach(x=>x.p.kill());process.exit(0)})();

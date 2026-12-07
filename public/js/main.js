import {h,icon,logoSvg,toast,modal} from './ui.js';
import {apply,store} from './store.js';
import {net} from './net.js';
import {route,go,onResolve,resolve} from './router.js';
import lobby from './views/lobby.js';import game from './views/game.js';import computer from './views/computer.js';import analysis from './views/analysis.js';
import puzzles from './views/puzzles.js';import openings from './views/openings.js';import {watch,leaders,profile,settings} from './views/misc.js';
apply();
const NAV=[['/','play','Play'],['/computer','cpu','Computer'],['/puzzles','puzzle','Puzzles'],['/analysis','analysis','Analyse'],['/openings','book','Openings'],['/watch','eye','Watch'],['/players','trophy','Players']];
const app=document.getElementById('app'),main=h('main',{class:'main'}),rail=h('nav',{class:'rail'});
app.append(h('div',{class:'shell'},rail,main));
function drawRail(path){rail.innerHTML='';rail.append(h('a',{href:'/','data-l':1,class:'logo',title:'Tempo'},logoSvg()));
 for(const[href,ic,label]of NAV)rail.append(h('a',{href,'data-l':1,class:(href==='/'?path==='/'||path.startsWith('/g/'):path.startsWith(href))?'on':''},icon(ic),label));
 rail.append(h('div',{class:'sp',style:{flex:1}}));
 const u=net.user;rail.append(h('a',{href:'/settings','data-l':1,class:path.startsWith('/settings')?'on':''},icon('gear'),'Settings'));
 rail.append(h('a',{href:'#',class:'',onclick:e=>{e.preventDefault();accountModal()}},icon('user'),u?u.name.slice(0,9):'Account'))}
let cleanup=null,seq=0;
onResolve(async(fn,params,path)=>{const my=++seq;if(cleanup){try{cleanup()}catch(e){console.error(e)}cleanup=null}main.innerHTML='';drawRail(path);window.scrollTo(0,0);
 try{const c=await fn(main,params,{});if(my===seq)cleanup=c;else if(c)c()}catch(e){console.error(e);main.append(h('div',{class:'card empty'},'Something broke: '+e.message))}});
route('/',lobby);route('/g/:id',game);route('/computer',computer);route('/analysis',analysis);route('/analysis/:gid',analysis);route('/puzzles',puzzles);route('/openings',openings);route('/watch',watch);route('/players',leaders);route('/u/:name',profile);route('/settings',settings);
net.on('matched',m=>go('/g/'+m.id));net.on('challenge',m=>go('/g/'+m.id));
net.on('resume',m=>{if(!location.pathname.startsWith('/g/'))go('/g/'+m.id)});
net.on('error',m=>{if(!m.fatal)toast(m.msg)});
net.on('user',()=>drawRail(location.pathname));
export function accountModal(){const u=net.user;let mode=u&&!u.guest?'out':'up';
 const body=h('div'),m=modal(body);
 const draw=()=>{body.innerHTML='';
  if(u&&!u.guest){body.append(h('h2',null,u.name),h('p',{class:'mu'},'Signed in. Your ratings and games follow this account.'),h('div',{class:'row'},h('a',{class:'btn','data-l':1,href:'/u/'+u.name,onclick:()=>m.close()},'My profile'),h('button',{onclick:async()=>{m.close();await net.logout();go('/');toast('Signed out')}},'Sign out')));return}
  const name=h('input',{placeholder:'Username',autocomplete:'username',maxlength:20}),pw=h('input',{type:'password',placeholder:'Password (8+ characters)',autocomplete:mode==='up'?'new-password':'current-password'}),err=h('div',{class:'sm',style:{color:'var(--coral)',minHeight:'18px'}});
  const submit=async()=>{try{const j=await net.api(mode==='up'?'/api/register':'/api/login',{username:name.value,password:pw.value});net.setAuth(j.token,j.user);m.close();net.ws&&net.ws.close();toast(mode==='up'?'Account created — your guest games and rating were kept.':'Welcome back, '+j.user.name)}catch(e){err.textContent=e.message}};
  pw.onkeydown=e=>{if(e.key==='Enter')submit()};
  body.append(h('div',{class:'seg',style:{marginBottom:'14px'}},h('button',{class:mode==='up'?'on':'',onclick:()=>{mode='up';draw()}},'Create account'),h('button',{class:mode==='in'?'on':'',onclick:()=>{mode='in';draw()}},'Sign in')),
   mode==='up'&&u?h('p',{class:'mu sm'},`You’re playing as ${u.name}. Creating an account keeps your rating and games.`):null,
   h('div',{class:'field'},h('label',null,'Username'),name),h('div',{class:'field'},h('label',null,'Password'),pw),err,h('button',{class:'pri',style:{width:'100%'},onclick:submit},mode==='up'?'Create account':'Sign in'),
   h('p',{class:'mu sm',style:{marginBottom:0}},'No email needed. Passwords are stored as salted scrypt hashes — but there is no password reset, so keep it somewhere safe.'))};draw()}
net.init().then(()=>resolve()).catch(e=>{main.append(h('div',{class:'card empty'},h('h2',null,'Can’t reach the server'),h('p',null,e.message)))});

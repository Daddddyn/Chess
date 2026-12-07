const KEY='tempo.token';
const hs=new Map();
export const net={user:null,token:localStorage.getItem(KEY),ws:null,open:false,online:0,
 on(t,f){if(!hs.has(t))hs.set(t,new Set());hs.get(t).add(f);return()=>hs.get(t).delete(f)},
 emit(t,d){hs.get(t)&&hs.get(t).forEach(f=>{try{f(d)}catch(e){console.error(e)}})},
 send(o){if(this.ws&&this.ws.readyState===1)this.ws.send(JSON.stringify(o));else return false;return true},
 async api(path,body){const r=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(this.token?{authorization:'Bearer '+this.token}:{})},body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(j.error||'Request failed'),{status:r.status});return j},
 setAuth(token,user){this.token=token;this.user=user;localStorage.setItem(KEY,token);this.emit('user',user)},
 logout(){localStorage.removeItem(KEY);this.token=null;this.user=null;try{this.ws&&this.ws.close()}catch{}return this.init()},
 async init(){
  if(this.token){try{this.user=(await this.api('/api/me')).user}catch(e){if(e.status===401)this.token=null}}
  if(!this.token){const j=await this.api('/api/guest',{});this.setAuth(j.token,j.user)}
  this.connect();return this.user},
 connect(){let tries=0;const go=()=>{const ws=this.ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
  ws.onopen=()=>{tries=0;this.open=true;ws.send(JSON.stringify({t:'hello',token:this.token}));this.emit('open')};
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.t==='welcome'){this.user=m.user;this.online=m.online;this.emit('user',m.user)}if(m.t==='online'){this.online=m.n}this.emit(m.t,m)};
  ws.onclose=()=>{this.open=false;this.emit('close');if(this.ws===ws)setTimeout(go,Math.min(8000,500*2**Math.min(tries++,4)))};ws.onerror=()=>{}};go()}};
setInterval(()=>net.send({t:'ping',ts:Date.now()}),25000);

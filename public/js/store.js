const D={theme:'jade',pieces:'cburnett',sound:true,volume:.7,coords:true,highlights:true,anim:true,premove:true,autoq:true,legal:true,confirmResign:true,cpuHist:{}};
let S={...D};try{Object.assign(S,JSON.parse(localStorage.getItem('tempo.s')||'{}'))}catch{}
const subs=new Set();
export const store=S;export const sub=f=>(subs.add(f),()=>subs.delete(f));
export function set(k,v){S[k]=v;try{localStorage.setItem('tempo.s',JSON.stringify(S))}catch{}apply();subs.forEach(f=>f(k,v))}
export function apply(){document.documentElement.dataset.theme=S.theme;document.body.classList.toggle('noanim',!S.anim)}
export const THEMES={jade:['#dfe5d2','#6f957c'],walnut:['#ecd5b0','#a4714a'],slate:['#cdd3dc','#5f6e86'],sand:['#f0e4c9','#c79b66'],ink:['#d8d8d0','#3c4a52'],rose:['#f2dedd','#b7777f']};
export const PIECESETS=['cburnett','merida','chessnut','spatial'];
export const pieceUrl=p=>`/pieces/${S.pieces}/${p<'a'?'w':'b'}${p.toUpperCase()}.svg`;

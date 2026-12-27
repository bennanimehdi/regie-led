/* eslint-disable */
// Banc simulé pour tests/simulation.test.js : horloge simulée, faux <video>, faux WebGL ; vrais engine.js, sources.js, ouvertures.js. Ne dit rien de la vitesse d'un vrai ordinateur.
export const T={t:1e6}; const q=[]; let n=0;
Date.now=()=>1.7e12+Math.round(T.t); Object.defineProperty(performance,'now',{value:()=>T.t,configurable:true});
export const at=(d,f)=>q.push({t:T.t+d,n:n++,f});
export function until(t){for(;;){q.sort((a,b)=>a.t-b.t||a.n-b.n);if(!q.length||q[0].t>t)break;const e=q.shift();T.t=Math.max(T.t,e.t);e.f();}T.t=t;}
export const run=d=>until(T.t+d);
export const C={meta:200,seek:200,dur:60};
class V{constructor(){this.L={};this._t=0;this._p=0;this.paused=true;this.readyState=0;this.duration=NaN;this.videoWidth=0;this.videoHeight=0;this.muted=true;this.volume=1;this._r=1;this.loop=false;this.seeking=false;this.ended=false;this.gen=0;this.log=[];}
 addEventListener(k,f){(this.L[k]||=[]).push(f)} fire(k){for(const f of this.L[k]||[])f()}
 get on(){return !this.paused&&!this.seeking&&this.readyState>=3}
 sync(){if(this.on){this._t+=(T.t-this._p)/1000*this._r;if(this.duration&&this._t>=this.duration)this._t=this.loop?this._t%this.duration:this.duration;}this._p=T.t}
 get currentTime(){this.sync();return this._t}
 set currentTime(x){this.sync();this._t=x;this.log.push([T.t,'seek',+x.toFixed(2)]);if(this.readyState<1)return;this.seeking=true;this.readyState=1;const g=++this.gen;at(C.seek,()=>{if(g!==this.gen)return;this.sync();this.seeking=false;this.readyState=4;this._p=T.t})}
 get playbackRate(){return this._r} set playbackRate(r){this.sync();this._r=r}
 set src(s){this._s=s;this.sync();const g=++this.gen;at(C.meta,()=>{if(this._s!==s)return;this.duration=C.dur;this.videoWidth=1920;this.videoHeight=1080;this.readyState=1;this.fire('loadedmetadata');if(!this.seeking){const g2=this.gen;at(C.seek,()=>{if(g2!==this.gen)return;this.sync();this.readyState=4;this._p=T.t})}})}
 get src(){return this._s} play(){this.sync();if(this.paused)this.log.push([T.t,'play',+this._t.toFixed(2)]);this.paused=false;return Promise.resolve()} pause(){this.sync();if(!this.paused)this.log.push([T.t,'pause',+this._t.toFixed(2)]);this.paused=true}
 removeAttribute(){this._s=null} load(){this.readyState=0} get buffered(){return{length:1,start:()=>0,end:()=>this.duration||0}} getVideoPlaybackQuality(){return{totalVideoFrames:Math.round(this.currentTime*30),droppedVideoFrames:0}}}
const gl=new Proxy({},{get:(t,k)=>k==='canvas'?cv:/^[A-Z0-9_]+$/.test(k)?1:(k==='getParameter'?()=>16:()=>({}))});
const ctx=new Proxy({},{get:(t,k)=>k==='measureText'?()=>({width:10}):()=>({addColorStop(){}}),set:()=>true});
const cv={getContext:k=>k==='webgl2'?gl:ctx,addEventListener(){},width:1,height:1};
globalThis.document={createElement:k=>k==='video'?new V():{...cv},addEventListener(){}}; globalThis.Image=class{set src(s){at(5,()=>this.onload?.())}naturalWidth=100;naturalHeight=100};
globalThis.window=globalThis;
export const {Engine}=await import('../../js/engine.js'); export const M=await import('../../js/model.js');
export function show(cols,layers=['l1','l2','l3']){const s=M.normalizeShow?M.normalizeShow(null):{};s.clips={};s.slices=[];s.layers=layers.map(id=>({id,name:id,opacity:1,mute:false,blend:'normal',zone:'',fade:0.5}));s.scenes=[];s.comp={w:1920,h:1080};
 const add=(id,o)=>s.clips[id]={...M.newClip(o.type||'video',{src:'/media/'+id+(o.type==='image'?'.jpg':'.mp4'),name:id}),id,...o};return{s,add};}
export const clone=x=>structuredClone(x);

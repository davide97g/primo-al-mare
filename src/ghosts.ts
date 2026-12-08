import * as THREE from "three";
import type { Race, Stream } from "./race";
import { validWaterReplay, type WaterFrame, type WaterReplay } from "./ghost-format";

const PREFIX="pam-ghost-v1.";
const session=new Map<string,string>();
function read(key:string) {
  try {return localStorage.getItem(PREFIX+key) ?? session.get(key);}
  catch {return session.get(key);}
}
function write(key:string,value:string){
  session.set(key,value);
  try {localStorage.setItem(PREFIX+key,value);} catch { /* Record di sessione. */ }
}
function best(key:string){
  try {
    const data=JSON.parse(read(key)||"null");
    if(validWaterReplay(data) && key===trackKey(data))return data;
  }catch { /* Record di un'edizione precedente. */ }
}
function trackKey(r: Pick<WaterReplay,"map"|"seed"|"spot">) {return r.map+"."+r.seed+"."+r.spot;}
const duration=(r:WaterReplay)=>r.frames[r.frames.length-1][0];
const seconds=(ms:number)=>(ms/1000).toFixed(1)+" s";
function remember(r:WaterReplay){
  const key=trackKey(r);
  let history:string[]=[];
  try {
    const stored=JSON.parse(read("history")||"[]");
    if(Array.isArray(stored))history=stored.filter(s=>typeof s==="string" && s!==key);
  }catch { /* Archivio vuoto. */ }
  history.unshift(key);
  for(const old of history.splice(24)){
    session.delete(old);
    try {localStorage.removeItem(PREFIX+old);}catch { /* Storage bloccato. */ }
  }
  write("history",JSON.stringify(history));
  write(key,JSON.stringify(r));
}

function sample(frames:WaterFrame[],time:number){
  let low=0, high=frames.length-1;
  while(low<high){
    const mid=(low+high)>>1;
    if(frames[mid][0]<time)low=mid+1; else high=mid;
  }
  const b=frames[low], a=frames[Math.max(0,low-1)];
  const k=Math.max(0,Math.min(1,(time-a[0])/(b[0]-a[0]||1)));
  return {x:(a[1]+(b[1]-a[1])*k)/10,z:(a[2]+(b[2]-a[2])*k)/10,width:(a[3]+(b[3]-a[3])*k)/100};
}

type Opponent={replay:WaterReplay; title:string; color:number; mesh:THREE.Mesh; trail:THREE.Line; coords:Float32Array};
export class RiverGhosts {
  readonly group=new THREE.Group();
  readonly track: Pick<WaterReplay,"map"|"seed"|"spot">;
  private endpoint:string;
  private frames:WaterFrame[]=[];
  private opponents:Opponent[]=[];
  private finished:WaterReplay|null=null;
  private localRecord=false;
  private closed=false;
  private drawTime=-1;
  constructor(private race:Race,private enabled:boolean) {
    const w=race.world;
    const player=race.player;
    let spot=0, distance=Infinity;
    w.spawns.forEach((s,i)=>{
      const d=Math.hypot(s.x-player.x,s.z-player.z);
      if(d<distance){distance=d;spot=i;}
    });
    this.track={map:w.map,seed:w.seed,spot};
    this.endpoint="/valanga/api/ghosts?"+new URLSearchParams({game:"mare",map:w.map,seed:String(w.seed),spot:String(spot)});
    const local=best(trackKey(this.track));
    if(enabled && local)this.add(local,"Il tuo record",0xaaffe1);
    // Fissa la vera sorgente al tempo zero anche se la prima istantanea online arriva poco dopo il via.
    this.frames.push([0,Math.round(w.spawns[spot].x*10),Math.round(w.spawns[spot].z*10),Math.round(player.w*100)]);
    if(enabled)void this.load();
  }

  private async load(){
    try{
      const response=await fetch(this.endpoint,{signal:AbortSignal.timeout(6000)});
      if(!response.ok)return;
      const rows=await response.json();
      if(this.closed || !Array.isArray(rows))return;
      let count=0;
      for(const row of rows){
        if(!row || !/^[0-9a-f]{16}$/.test(row.id) || row.id===read("public") || !validWaterReplay(row.replay) || trackKey(row.replay)!==trackKey(this.track))continue;
        this.add(row.replay,"Rivale "+row.id.slice(0,5).toUpperCase(),[0xffb5fb,0xffcb78,0xb7bdff][count]);
        if(++count===3)break;
      }
    }catch{ /* Senza rete corre il fantasma personale. */ }
  }

  private add(replay:WaterReplay,title:string,color:number){
    const mesh=new THREE.Mesh(new THREE.IcosahedronGeometry(1,1),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.65,wireframe:true,depthWrite:false}));
    const coords=new Float32Array(16*3);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute("position",new THREE.BufferAttribute(coords,3).setUsage(THREE.DynamicDrawUsage));
    const trail=new THREE.Line(geometry,new THREE.LineBasicMaterial({color,transparent:true,opacity:.7,depthWrite:false}));
    trail.frustumCulled=false;
    this.group.add(mesh,trail);
    this.opponents.push({replay,title,color,mesh,trail,coords});
  }

  update(time:number,show:boolean){
    this.group.visible=this.enabled && show;
    if(!this.group.visible || Math.abs(time-this.drawTime)<.025)return;
    this.drawTime=time;
    const ms=time*1000;
    const world=this.race.world;
    for(const o of this.opponents){
      o.mesh.visible=o.trail.visible=ms<=duration(o.replay)+400;
      if(!o.mesh.visible)continue;
      const p=sample(o.replay.frames,ms);
      o.mesh.position.set(p.x,world.surface(p.x,p.z)+1.2,p.z);
      o.mesh.scale.set(p.width*.6,.9,p.width*.6);
      for(let i=0;i<16;i++){
        const point=sample(o.replay.frames,Math.max(0,ms-(15-i)*110));
        o.coords.set([point.x,world.surface(point.x,point.z)+1,point.z],i*3);
      }
      o.trail.geometry.attributes.position.needsUpdate=true;
    }
  }

  drawMini(canvas:HTMLCanvasElement,x:number,z:number,yaw:number,range:number){
    if(!this.group.visible)return;
    const ctx=canvas.getContext("2d")!, size=canvas.width, scale=size/(2*range);
    ctx.save();
    ctx.translate(size/2,size/2);
    ctx.rotate(-yaw-Math.PI/2);
    for(const o of this.opponents){
      if(!o.mesh.visible)continue;
      ctx.beginPath();
      ctx.arc((o.mesh.position.x-x)*scale,(o.mesh.position.z-z)*scale,5,0,Math.PI*2);
      ctx.strokeStyle="#152d3a";ctx.lineWidth=4;ctx.stroke();
      ctx.strokeStyle="#"+o.color.toString(16).padStart(6,"0");ctx.lineWidth=2;ctx.stroke();
    }
    ctx.restore();
  }

  get target(){
    return this.opponents.length ? this.opponents.map(o=>o.title+" "+seconds(duration(o.replay))).join(" · ") : "";
  }
  record(time:number,s:Stream){
    if(this.finished || s.state==="dead" || time<0)return;
    const t=Math.round((s.state==="sea" ? s.endT : time)*1000);
    const last=this.frames[this.frames.length-1];
    if(t<=last[0] || (s.state!=="sea" && t-last[0]<125) || t>340000)return;
    this.frames.push([t,Math.round(s.x*10),Math.round(s.z*10),Math.round(s.w*100)]);
  }
  finish(s:Stream){
    if(this.finished || s.state!=="sea" || s.endT<=0)return;
    // L'evento online reca il tempo ufficiale che può precedere l'ultima previsione locale.
    const ms=Math.round(s.endT*1000);
    while(this.frames.length>1 && this.frames[this.frames.length-1][0]>=ms)this.frames.pop();
    this.record(s.endT,s);
    const replay:WaterReplay={version:1,...this.track,frames:this.frames};
    if(!validWaterReplay(replay))return;
    this.finished=replay;
    const old=best(trackKey(this.track));
    this.localRecord=!old || ms<duration(old);
    if(this.localRecord)remember(replay);
  }
  get result(){
    if(!this.finished)return "";
    const ms=duration(this.finished);
    const fastest=this.opponents.reduce((a,o)=>Math.min(a,duration(o.replay)),Infinity);
    const gap=ms-fastest;
    return (this.localRecord?"Record personale":"Tempo")+" · "+seconds(ms)+(Number.isFinite(gap)?" · "+(gap<0?"−":"+")+seconds(Math.abs(gap))+" sul fantasma più veloce":"");
  }
  get canPublish(){return !!this.finished;}
  async publish(){
    if(!this.finished)throw new Error("Arriva al mare per pubblicare la corsa.");
    const key=read("key")||crypto.randomUUID();
    write("key",key);
    const response=await fetch(this.endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key,replay:this.finished}),signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error("Pubblicazione non riuscita. Riprova.");
    const {id}=await response.json();
    if(typeof id!=="string"||!/^[a-f0-9]{16}$/.test(id))throw new Error("Risposta del server inattesa.");
    write("public",id);
  }
  dispose(){
    this.closed=true;
    this.group.removeFromParent();
    for(const o of this.opponents)for(const m of [o.mesh,o.trail]){
      m.geometry.dispose();
      const material=m.material;
      if(Array.isArray(material))material.forEach(mat=>mat.dispose());else material.dispose();
    }
    this.group.clear();
  }
}

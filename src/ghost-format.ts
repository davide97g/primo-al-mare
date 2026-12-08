// Posizioni in decimetri, larghezza in centimetri, tempo della simulazione in ms.
export type WaterFrame = [number, number, number, number];
export type WaterReplay = {version:1; map:string; seed:number; spot:number; frames:WaterFrame[]};
export const waterMaps = ["isola","catena","laghi","vulcano","anello","canyon","terrazze","fiordi","gemelle","arcipelago"];
export function validTrack(map: unknown, seed: unknown, spot: unknown) {
  return typeof map==="string" && waterMaps.includes(map) && typeof seed==="number" && Number.isSafeInteger(seed) && seed>=0 && seed<=0xffffffff
    && typeof spot==="number" && Number.isInteger(spot) && spot>=0 && spot<10;
}
export function validWaterReplay(input: unknown): input is WaterReplay {
  if(!input || typeof input!=="object")return false;
  const r=input as WaterReplay;
  if(r.version!==1 || !validTrack(r.map,r.seed,r.spot) || !Array.isArray(r.frames) || r.frames.length<3 || r.frames.length>2730)return false;
  let previous:WaterFrame|undefined;
  for(const f of r.frames){
    if(!Array.isArray(f) || f.length!==4 || !f.every(Number.isSafeInteger))return false;
    const [t,x,z,w]=f;
    if(t<0 || t>340000 || Math.abs(x)>12000 || Math.abs(z)>12000 || w<60 || w>9000)return false;
    if(previous){
      const dt=(t-previous[0])/1000;
      if(dt<=0 || Math.hypot(x-previous[1],z-previous[2])>300*dt+110)return false;
    }else if(t!==0)return false;
    previous=f;
  }
  return previous![0]>6000 && Math.hypot(previous![1]-r.frames[0][1],previous![2]-r.frames[0][2])>350;
}

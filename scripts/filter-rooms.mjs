// Run the wall-detector on every candidate in rooms/, keep the strongest
// blank-wall rooms, write rooms/manifest.json, delete the rejects, and save a
// contact sheet for a final human glance.
//   (dev server must be running on :8788, and `node scripts/stage.mjs` run so
//    rooms/ is served) then: LD_LIBRARY_PATH=... node scripts/filter-rooms.mjs
import { readdirSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(root, 'rooms');
const pwPath = path.join(root, 'node_modules/playwright/index.js');
const pw = await import(pwPath);
const chromium = pw.chromium || pw.default?.chromium;

const cands = readdirSync(OUT).filter((f) => /^cand-\d+\.jpg$/.test(f)).sort();
if (!cands.length) { console.error('no candidates in rooms/ — run fetch-rooms.mjs first'); process.exit(1); }

const DETECTOR = `
function detectWall(img){const CW=128;if(!img.naturalWidth)return null;const CH=Math.max(1,Math.round(img.naturalHeight*(CW/img.naturalWidth)));const cv=document.createElement('canvas');cv.width=CW;cv.height=CH;const ctx=cv.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,CW,CH);let data;try{data=ctx.getImageData(0,0,CW,CH).data;}catch(e){return null;}const at=(x,y)=>(y*CW+x)*4;const limitY=Math.max(1,Math.floor(CH*0.6));const TH=16;const mask=new Uint8Array(CW*limitY);for(let y=0;y<limitY;y++){for(let x=0;x<CW;x++){const i=at(x,y),r=data[i],g=data[i+1],b=data[i+2];let sm=1;if(x+1<CW){const j=at(x+1,y);if(Math.abs(data[j]-r)+Math.abs(data[j+1]-g)+Math.abs(data[j+2]-b)>TH)sm=0;}if(sm&&y+1<CH){const j=at(x,y+1);if(Math.abs(data[j]-r)+Math.abs(data[j+1]-g)+Math.abs(data[j+2]-b)>TH)sm=0;}if(sm&&r+g+b<150)sm=0;mask[y*CW+x]=sm;}}const best=largestRectangle(mask,CW,limitY);if(!best)return null;return{l:best.x/CW,t:best.y/CH,w:best.w/CW,h:best.h/CH};}
function largestRectangle(mask,W,H){const heights=new Int16Array(W);let best=null;for(let y=0;y<H;y++){for(let x=0;x<W;x++)heights[x]=mask[y*W+x]?heights[x]+1:0;const stack=[];for(let x=0;x<=W;x++){const h=x<W?heights[x]:0;let start=x;while(stack.length&&stack[stack.length-1].h>=h){const t=stack.pop();const area=t.h*(x-t.x);if(!best||area>best.area)best={area,x:t.x,y:y-t.h+1,w:x-t.x,h:t.h};start=t.x;}stack.push({x:start,h});}}return best;}
`;

function score(w) {
  if (!w) return 0;
  const cx = w.l + w.w / 2;
  const area = w.w * w.h;
  let s = area;
  if (w.w < 0.18 || w.w > 0.8) s *= 0.3;        // too small / basically the whole frame
  if (w.h < 0.14 || w.h > 0.62) s *= 0.4;
  if (cx < 0.15 || cx > 0.85) s *= 0.5;          // wall pushed to an edge
  if (w.w > 0.85 && w.h > 0.7) s *= 0.2;         // whole image is a plain wall (no room)
  return s;
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:8788/', { waitUntil: 'domcontentloaded' });
await page.addScriptTag({ content: DETECTOR });

const results = [];
for (const name of cands) {
  const w = await page.evaluate((src) => new Promise((res) => {
    const img = new Image();
    img.onload = () => res(detectWall(img)); // eslint-disable-line no-undef
    img.onerror = () => res(null);
    img.src = src;
  }), `/rooms/${name}`);
  results.push({ name, wall: w, score: score(w) });
}
await browser.close();

results.sort((a, b) => b.score - a.score);
const KEEP = 14, MIN = 0.045;
const kept = results.filter((r) => r.score >= MIN).slice(0, KEEP);
console.log('ranked candidates:');
for (const r of results) console.log(`  ${r.name}  score ${r.score.toFixed(3)}  ${kept.includes(r) ? 'KEEP' : 'drop'}`);

// rename kept → room-NN.jpg, delete the rest, write manifest
const manifest = [];
let i = 0;
const keepSet = new Set(kept.map((r) => r.name));
for (const r of results) {
  const src = path.join(OUT, r.name);
  if (keepSet.has(r.name)) {
    i += 1;
    const fin = `room-${String(i).padStart(2, '0')}.jpg`;
    renameSync(src, path.join(OUT, fin));
    manifest.push(fin);
  } else if (existsSync(src)) {
    rmSync(src);
  }
}
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`kept ${manifest.length} rooms → rooms/manifest.json`);

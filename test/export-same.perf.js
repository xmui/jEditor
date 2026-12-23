// Exports the same photos twelve ways and prints each file's hash and how
// long it took: run it on two checkouts and compare. A working script, not
// part of npm test. Its photos are the ones test/feel.perf.js makes.
//
//   node test/export-same.perf.js <checkout> <port> > out.json
//
const path=require('path'),fs=require('fs');const R=process.argv[2],PORT=+process.argv[3];
const { chromium } = require('playwright-core');const { createServer } = require(R+'/scripts/serve.js');const { launchOptions, newPage } = require(R+'/test/page-helpers.js');
(async()=>{const srv=createServer();await new Promise(r=>srv.listen(PORT,r));const b=await chromium.launch(launchOptions());const {page,issues}=await newPage(b,`http://localhost:${PORT}/index.html`);
const d='/tmp/jeditor-feel/';const dir=fs.readdirSync(d).find(x=>/^small-.*\d$/.test(x));
const names=fs.readdirSync(d+dir).filter(x=>/jpe?g$/i.test(x)).slice(0,10);
await page.exposeFunction('rd',(n)=>fs.readFileSync(d+dir+'/'+n).toString('base64'));
const out=await page.evaluate(async(names)=>{const opfs=await navigator.storage.getDirectory();const root=await opfs.getDirectoryHandle('Src',{create:true});
const put=async(n,bl)=>{const w=await(await root.getFileHandle(n,{create:true})).createWritable();await w.write(bl);await w.close()};
for(const n of names)await put(n,await(await fetch('data:image/jpeg;base64,'+await rd(n))).blob());
const c=document.createElement('canvas');c.width=900;c.height=600;const g=c.getContext('2d');for(let i=0;i<60;i++){g.fillStyle=`hsla(${i*37},80%,50%,${(i%7)/7})`;g.beginPath();g.arc(i*15,i*10%600,90,0,7);g.fill()}
await put('see-through.png',await new Promise(r=>c.toBlob(r,'image/png')));await put('see-through.webp',await new Promise(r=>c.toBlob(r,'image/webp',.9)));
window.showDirectoryPicker=async()=>root;await app.browseFolder();for(let i=0;i<200&&app.files.length<names.length+2;i++)await new Promise(r=>setTimeout(r,30));
await new Promise(r=>setTimeout(r,4000));
const files=[...app.files].sort((a,b)=>a.name<b.name?-1:1);
const n0={x0:-.5,y0:-.5,x1:.5,y1:.5};const ED=[null,{q:1,angle:0,n:n0},{q:0,angle:3.2,n:{x0:-.3,y0:-.3,x1:.35,y1:.3}},{q:2,angle:0,n:n0,adj:{exposure:.4,saturation:25,contrast:10}},{q:0,angle:0,n:n0,adj:{sharpen:40,temp:12,spots:[{x:.3,y:.3,r:.03,sx:.5,sy:.5}]}}];
const res={};let k=0;
const run=async(label,fs,o)=>{const dest=await opfs.getDirectoryHandle('out'+(k++),{create:true});let worst=0,last=performance.now(),on=true;const tick=()=>{const n=performance.now();worst=Math.max(worst,n-last);last=n;if(on)requestAnimationFrame(tick)};requestAnimationFrame(tick);const t=performance.now();const r=await app.exportCopies(fs,{dir:dest,where:'x',maxEdge:0,...o});const ms=performance.now()-t;on=false;const h=[];for await(const[n,e]of dest.entries()){const by=await(await e.getFile()).arrayBuffer();const s=new Uint8Array(await crypto.subtle.digest('SHA-256',by));h.push(n+':'+by.byteLength+':'+[...s.slice(0,8)].map(x=>x.toString(16)).join(''))}
res[label]={ms:Math.round(ms),stuck:Math.round(worst),r:JSON.stringify(r),h:h.sort()}};
for(const f of files)f._edit=null;
await run('warm up',files.slice(0,2),{maxEdge:500});
await run('resized 2000',files,{maxEdge:2000});await run('as webp',files,{format:'webp',quality:80});await run('as png 800',files,{format:'png',maxEdge:800});
await run('no metadata',files,{meta:'none'});await run('srgb, numbered',files,{colour:'srgb',meta:'nogps',pattern:'{project} {n}',project:'P'});await run('avif 400',files.slice(0,3),{format:'avif',maxEdge:400});
files.forEach((f,i)=>f._edit=ED[i%ED.length]);
await run('edited',files,{});await run('edited, 1500',files,{maxEdge:1500,quality:88});await run('same names',files,{pattern:'same'});
const J=files.filter(f=>/jpe?g$/i.test(f.name));J.forEach(f=>f._edit=ED[1]);await run('turned jpegs',J,{});await run('turned jpegs again',J,{});
return res},names);
console.log(JSON.stringify({out,errors:issues.errors}));await b.close();srv.close()})().catch(e=>{console.error(e);process.exit(1)});

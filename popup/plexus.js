// Plexus art: one central 3D cluster, slowly rotating. Pulses start at a node and propagate hop by hop through the links;
// nodes brighten and swell as the wave passes, then fade back. The whole cluster breathes and ripples (distortion). No hard switching.
function makePlexus(W,H,seed){let x=seed||7;const R=()=>(x=(x*16807)%2147483647)/2147483647;const N=56,nodes=[];
 for(let i=0;i<N;i++){const u=R()*2-1,a=R()*Math.PI*2,rr=Math.cbrt(.2+.8*R()),s=Math.sqrt(1-u*u);
  nodes.push({x:s*Math.cos(a)*rr,y:u*rr,z:s*Math.sin(a)*rr,r:1.3+R()*1.5,ph:R()*6.28,v:0})}
 const E=[],adj=nodes.map(()=>[]);for(let i=0;i<N;i++)for(let j=i+1;j<N;j++){const d=Math.hypot(nodes[i].x-nodes[j].x,nodes[i].y-nodes[j].y,nodes[i].z-nodes[j].z);if(d<.6){E.push([i,j,d]);adj[i].push(j);adj[j].push(i)}}
 const hops=src=>{const h=new Array(N).fill(99);h[src]=0;const q=[src];while(q.length){const a=q.shift();for(const b of adj[a])if(h[b]>h[a]+1){h[b]=h[a]+1;q.push(b)}}return h};
 const order=[];for(let k=0;k<12;k++)order.push(Math.floor(R()*N));
 return{nodes,E,hops,order,cache:{},period:2.4,speed:3.2,life:4.2}}
function drawPlexus(ctx,P,W,H,t,grow){
 t*=0.65; // overall tempo: 0.5 then +30%
 const ns=P.nodes,cx=W/2,cy=(40+H-44)/2,S=Math.min(W,H-84)*.4*(1-.96*Math.pow(grow,1.4));
 // active pulses (deterministic sequence, overlapping)
 const pulses=[];const k0=Math.floor(t/P.period);for(let k=k0-2;k<=k0;k++){if(k<0)continue;const src=P.order[k%P.order.length];
  const h=P.cache[src]||(P.cache[src]=P.hops(src));pulses.push({h,age:t-k*P.period})}
 ns.forEach((n,i)=>{let v=0;for(const p of pulses){const w=p.age*P.speed,dh=p.h[i]-w,fade=Math.max(0,1-p.age/P.life);v+=Math.exp(-dh*dh*1.4)*fade*fade}n.v=Math.min(1,v)});
 // rotation + distortion
 const ay=t*.2,ax=.35+.12*Math.sin(t*.17),cY=Math.cos(ay),sY=Math.sin(ay),cX=Math.cos(ax),sX=Math.sin(ax),br=1+.035*Math.sin(t*1.1);
 for(const n of ns){const wob=1+(.06+.4*grow)*Math.sin(t*1.7+n.y*4+n.ph+grow*7)+.14*n.v,tw=grow*3.4*(1.3-Math.hypot(n.x,n.y,n.z)),ct=Math.cos(tw),st=Math.sin(tw);
  const X0=n.x*br*wob,Y=n.y*br*wob*(1-.3*grow*Math.sin(n.ph+t)),Z0=n.z*br*wob,X=X0*ct-Z0*st,Z=X0*st+Z0*ct;
  const x1=X*cY+Z*sY,z1=-X*sY+Z*cY,y1=Y*cX-z1*sX,z2=Y*sX+z1*cX,pz=1/(1+z2*.35);n.sx=cx+x1*S*pz;n.sy=cy+y1*S*pz;n.sz=z2;n.pz=pz}
 // layers: far (depth-blurred), near (sharp), then bloom
 const d=P.dpr||2,mk=k=>{let c=P[k];if(!c){c=P[k]=document.createElement('canvas')}if(c.width!==W*d){c.width=W*d;c.height=H*d}const x=c.getContext('2d');x.setTransform(d,0,0,d,0,0);x.clearRect(0,0,W,H);return x};
 const far=mk('cf'),near=mk('cn'),dep=n=>.4+.6*(1-(n.sz+1)/2),dim=Math.pow(1-grow,1.3),pick=(a,b)=>((a.sz+b.sz)/2>.05?far:near);
 for(const[i,j,dd]of P.E){const a=ns[i],b=ns[j],e=(a.v+b.v)/2,dp=(dep(a)+dep(b))/2,g=Math.round(90+165*e),c=pick(a,b);
  c.strokeStyle=`rgba(${g},${g},${g+2},${(.16+.6*e)*dp*(1-dd/.6*.5)*dim})`;c.lineWidth=.6+.7*e;c.beginPath();c.moveTo(a.sx,a.sy);c.lineTo(b.sx,b.sy);c.stroke();
  for(const p of pulses){const w=p.age*P.speed,hi=p.h[i],hj=p.h[j];if(Math.abs(hi-hj)!==1)continue;const lo=hi<hj?a:b,h2=hi<hj?b:a,f=w-Math.min(hi,hj);
   if(f>0&&f<1){const fade=Math.max(0,1-p.age/P.life);c.fillStyle=`rgba(255,255,255,${.95*fade*dp*dim})`;c.beginPath();c.arc(lo.sx+(h2.sx-lo.sx)*f,lo.sy+(h2.sy-lo.sy)*f,1.3,0,7);c.fill()}}}
 [...ns.keys()].sort((a,b)=>ns[b].sz-ns[a].sz).forEach(i=>{const n=ns[i],g=Math.round(95+160*n.v),dp=dep(n),c=n.sz>.05?far:near;
  c.fillStyle=`rgba(${g},${g},${g+2},${(.45+.55*dp)*dim})`;c.beginPath();c.arc(n.sx,n.sy,n.r*n.pz*(1+.7*n.v),0,7);c.fill()});
 ctx.clearRect(0,0,W,H);ctx.save();ctx.setTransform(1,0,0,1,0,0);
 // depth of field: far layer soft, near layer sharp
 ctx.filter=`blur(${(2.4+1.2*Math.sin(t*.6)+5*grow)*d}px)`;ctx.globalAlpha=.85;ctx.drawImage(P.cf,0,0);
 ctx.filter=grow>.01?`blur(${3*grow*d}px)`:'none';ctx.globalAlpha=1;ctx.drawImage(P.cn,0,0);
 // bloom: additive wide + tight glow
 ctx.globalCompositeOperation='lighter';
 ctx.filter=`blur(${10*d}px)`;ctx.globalAlpha=.55*dim;ctx.drawImage(P.cn,0,0);ctx.drawImage(P.cf,0,0);
 ctx.filter=`blur(${3*d}px)`;ctx.globalAlpha=.5*dim;ctx.drawImage(P.cn,0,0);
 ctx.restore();
}

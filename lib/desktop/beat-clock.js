// Beat tracking adapted from SKYLORD, Wallpaper Engine workshop item 3855712186.
// Meter and Tempo are kept intact. Only the shared count from score.js is needed.
// Each desktop audio session owns its history and its own first-beat latch.
window.createWhaleTempo = function () {
const Score=(()=>{
 function pace(period){return period>60000/86?.5:period<=60000/172?2:1}
 // The counter never wraps at a single beat. An origin is chosen once
 // per lock, in normalized beats, also when the input is half-time.
 function grid(b){
  const multiple=pace(b.firstPeriod??b.period);
  const position=(b.position??b.phase??0)/multiple-(b.barOrigin??0),period=b.period*multiple;
  const strength=b.age===undefined?(b.strength??1):Math.min(1,b.age/period);
  return {period,bpm:60000/period,position,phase:position-Math.floor(position),strength,quality:b.quality};
 }
 return {pace,grid};
})();
// SKYLORD · secondary clock for busy arrangements. Measure recurrence of
// attacks in separate frequency bands, including attacks below the peak gate.
// Keep only a short window of five normalized envelopes, never sound samples.
const Meter=(()=>{
 const N=600,hop=1000/30,channels=5,weight=[1.38,1.18,1,.88,.85];
 const seq=Array.from({length:channels},()=>new Float32Array(N));
 const attacks=Array.from({length:channels},()=>new Float32Array(N));
 const prevAttack=new Float32Array(channels),prevLevel=new Float32Array(channels);
 const dynamics=Array.from({length:channels},()=>new Float32Array(N));
 const prev=new Float32Array(channels),corr=new Float32Array(114);
 const buf=new Float32Array(N),accent=new Float32Array(N),fold=new Float32Array(24);
 let lastEvidence,witness;
 let n,at,next,lastCheck,current,checked,harmonicAt,harmonic;
 function reset(){
  witness=null;lastEvidence=-Infinity;
  n=0;at=next=lastCheck=checked=harmonicAt=-Infinity;current=harmonic=null;
 }
 reset();
 function push(values,now,rises=values,level=rises,resuming=false){
  // A bounded hold may leave a hole in this ring. Preserve the original
  // time axis and insert no attacks there, even when the renderer hung.
  if(!Number.isFinite(at)||now-at>(resuming?5400:780)||now<at){
   reset();prev.set(values);prevAttack.set(rises);prevLevel.set(level);next=now;
  }
  // Run on a regular time grid even when two callbacks arrive in one frame.
  while(next<=now+.02){
   const w=now>at&&Number.isFinite(at)?Math.max(0,Math.min(1,(next-at)/(now-at))):1;
   for(let j=0;j<channels;j++){
    const hole=now-at>110&&now-next>hop&&Number.isFinite(at);
    seq[j][n%N]=hole?0:prev[j]+w*(values[j]-prev[j]);
    dynamics[j][n%N]=hole?prevLevel[j]:prevLevel[j]+w*(level[j]-prevLevel[j]);
    attacks[j][n%N]=hole?0:prevAttack[j]+w*(rises[j]-prevAttack[j]);
   }
   n++;next+=hop;
  }
  prev.set(values);prevAttack.set(rises);prevLevel.set(level);at=now;
 }
 // Spectrum interpolation itself is periodic. A flat wall of hiss or
 // a sweeping tone can therefore have a very clear *callback* frequency.
 // Check raw band levels separately before accepting a tempo.
 function articulated(){
  const len=Math.min(112,n);
  if(len<48)return true;
  let a=0,b=0,low=0,mid=0,high=0;
  for(let i=n-len;i<n;i++){
   const j=i%N;
   const x=2*dynamics[0][j]+4*dynamics[1][j],y=8*dynamics[2][j]+16*dynamics[3][j],z=34*dynamics[4][j];
   low+=x;mid+=y;high+=z;
   const v=x+y+z;
   a+=v;b+=v*v;
  }
  const min=Math.min(low/6,mid/24,high/34),max=Math.max(low/6,mid/24,high/34);
  return b*len>a*a*(max>min*1.45?1.0002:1.0056);
 }
 function sample(lag){
  const i=Math.floor(lag),w=lag-i;
  return (1-w)*corr[i]+w*corr[i+1];
 }
 // Reject stale correlations in the long buffer after a change to noise,
 // but tolerate a busy mix that still repeats on the current grid.
 function matches(p,seconds=1.15){
  const step=p/hop,len=Math.max(24,Math.round(seconds*30));
  if(n<len+Math.ceil(4*step))return null;
  let fit=0,sum=0;
  for(let j=0;j<channels;j++){
   let ab=0,a=0,b=0,aa=0,bb=0;
   const s=seq[j];
   for(let i=n-len;i<n;i++){
    const x=s[i%N];
    let y=0;
    for(let k=1;k<=4;k++){
     const t=i-k*step,l=Math.floor(t);
     y+=(s[l%N]*(1-(t-l))+s[(l+1)%N]*(t-l))*(k===3?.67:1);
    }
    a+=x;b+=y;aa+=x*x;bb+=y*y;ab+=x*y;
   }
   const power=Math.sqrt(Math.max(0,(aa-a*a/len)*(bb-b*b/len)));
   if(power<.012)continue;
   fit+=weight[j]*(ab-a*b/len)/power;sum+=weight[j];
  }
  return sum?fit/sum:0;
 }
 function trim(){
  // Retain only the attacks heard since the old pulse fell apart. Keeping this
  // short tail is faster than waiting for an entirely fresh history to fill.
  if(n>50){
   for(const s of [...seq,...attacks,...dynamics]){
    for(let i=0;i<50;i++)buf[i]=s[(n-50+i)%N];
    s.set(buf.subarray(0,50));
   }
   n=50;
  }
  current=harmonic=witness=null;lastCheck=harmonicAt=lastEvidence=-Infinity;
 }
 function estimate(period,zero){
  const size=Math.min(296,n),start=n-size,last=next-hop;
  if(size<112)return null;
  corr.fill(0);accent.fill(0);
  let weights=0;
  for(let j=0;j<channels;j++){
   const src=seq[j];
   let sum=0;
   for(let i=0;i<size;i++)sum+=buf[i]=src[(start+i)%N];
   const mean=sum/size;
   let sq=0;
   for(let i=0;i<size;i++){const x=buf[i]-mean;buf[i]=x;sq+=x*x}
   const dev=Math.sqrt(sq/size);
   if(dev<.018||dev<mean*.21)continue;
   const w=weight[j]*Math.min(1,dev/.15);
   let energy=0;
   for(let i=0;i<size;i++){
    const x=buf[i]=Math.max(-2.4,Math.min(3.5,buf[i]/dev));
    energy+=x*x;accent[i]+=w*Math.max(0,x);
   }
   weights+=w;
   for(let k=8;k<corr.length;k++){
    let r=0;
    for(let i=k;i<size;i++)r+=buf[i]*buf[i-k];
    corr[k]+=w*r/energy*size/(size-k);
   }
  }
  if(weights<.9)return null;
  for(let k=0;k<corr.length;k++)corr[k]/=weights;
  let best=0,p=0,confidence=0;
  // Only accept weaker periodicity when over six seconds of history and
  // a fourth recurrence are available. A weak grid needs extra confirmation.
  const mature=size>=200;
  for(let bpm=66;bpm<=186;bpm++){
   const lag=1800/bpm;
   if(size<lag*6.1)continue;
   const a=sample(lag),b=sample(2*lag),c=sample(3*lag),d=sample(4*lag);
   const recurrence=a*.31+b*.27+c*.17+d*.25;
   if(Math.min(a,b,c,d)<-.078)continue;
   if(mature){
    if(a<.035||Math.max(b,d)<.085||a+b+c<.13)continue;
   }else if(a<.07||Math.max(b,d)<.10||a+b+c<.19)continue;
   const close=period&&Math.abs(lag*hop/period-1)<.038;
   const score=recurrence*(1-.08*Math.abs(Math.log2(bpm/117)))*(close?1.28:1);
   if(score>best){best=score;p=lag;confidence=recurrence}
  }
  const follow=period&&Math.abs(p*hop/period-1)<.036;
  if(!p||confidence<(mature?(follow?.078:.104):(follow?.122:.20)))return null;
  // Find the most repeatable beat phase. A single loud attack has bounded
  // influence. If the previous grid is supported, prefer its beat to the snare.
  fold.fill(0);
  for(let i=1;i<size-1;i++){
   if(accent[i]<accent[i-1]||accent[i]<=accent[i+1])continue;
   const x=(size-1-i)/p;
   const f=(x-Math.floor(x))*fold.length,k=Math.floor(f);
   const w=Math.min(2.5,accent[i]/weights);
   fold[k]+=w*(1-(f-k));fold[(k+1)%fold.length]+=w*(f-k);
  }
  let pos=0,top=0;
  for(let i=0;i<24;i++){
   let value=0;
   for(let k=-3;k<=3;k++)value+=fold[(i+k+24)%24]*(1-k*k/12);
   if(follow){
    const off=(last-zero)/(p*hop)-i/24;
    if(Math.abs(off-Math.round(off))<.09)value*=1.37;
   }
   if(value>top){top=value;pos=i/24}
  }
  // Refine period and phase using the strongest local peak per beat.
  let count=0,span=0,sx=0,sy=0,sxx=0,sxy=0,ss=0,syy=0,recent=-1;
  for(let k=0;(k+pos)*p<size-.5;k++){
   const x=size-1-(k+pos)*p,r=p*.144;
   let i=-1,power=.40*weights;
   for(let h=Math.max(1,Math.ceil(x-r));h<=Math.min(size-2,x+r);h++){
    const v=accent[h]*(1-.36*((h-x)/r)**2);
    if(v>power&&accent[h]>=accent[h-1]&&accent[h]>accent[h+1]){i=h;power=v}
   }
   if(x<size-2)span++;
   if(i===-1)continue;
   if(recent===-1)recent=k;
   const y=size-1-i,w=Math.min(power/weights,2.15);
   count++;ss+=w;sx+=w*k;sy+=w*y;sxx+=w*k*k;sxy+=w*k*y;syy+=w*y*y;
  }
  if(count<5||count<span*(mature?(follow?.5:.58):(follow?.54:.68))||recent>1)return null;
  const pitch=(ss*sxy-sx*sy)/(ss*sxx-sx*sx),y0=(sy-pitch*sx)/ss;
  const rms=Math.sqrt(Math.max(0,(syy-y0*sy-pitch*sxy)/ss));
  if(Math.abs(pitch/p-1)>.028||rms>Math.min(1.21,p*.08))return null;
  return {p:pitch*hop,weak:confidence<.18,root:last-(recent*pitch+y0)*hop,q:Math.min(1,.3+confidence+count/span*.33)};
 }
 function read(now,period,zero){
  if(now-lastCheck>=230){
   lastCheck=now;current=estimate(period,zero);if(current)checked=now;
  }
  return current&&now-checked<330?current:null;
 }
 // Quiet arrangements can have a very clear repeating eighth / sixteenth
 // figure without much energy on the quarter itself. Fit both subdivisions
 // to one tempo over several seconds. No song labels or tempo lookup.
 const power=new Float64Array(188),coef=new Float64Array(375);
 for(let i=0;i<coef.length;i++)coef[i]=2*Math.cos(2*Math.PI*i/900);
 const accentWeight=[.8,.8,.8,1,1.15];
 function subdivisions(period,zero){
  const size=Math.min(240,n),first=n-size;
  if(size<165)return null;
  accent.fill(0);
  for(let j=0;j<channels;j++){
   const stream=attacks[j];
   let m=0,v=0;
   for(let k=0;k<size;k++){
    const x=stream[(first+k)%N];m+=x;v+=x*x;
   }
   m/=size;const sd=Math.sqrt(Math.max(0,v/size-m*m));
   if(sd<.00004)continue;
   for(let k=0;k<size;k++){
    const a=(stream[(first+k)%N]-m)/sd;
    accent[k]+=accentWeight[j]*Math.max(-2.2,Math.min(3.5,a));
   }
  }
  let energy=0;
  for(let k=0;k<size;k++)energy+=accent[k]*accent[k];
  if(energy<size*.8)return null;
  // Goertzel power at twice and four times the proposed pulse rate.
  function strength(index){
   const c=coef[index];let a=0,b=0;
   for(let k=0;k<size;k++){
    const x=accent[k]+c*a-b;b=a;a=x;
   }
   return Math.max(0,a*a+b*b-c*a*b)/energy;
  }
  let best=0,tempo=0;
  for(let i=65;i<=187;i++){
   const a=strength(i),b=strength(2*i);
   const value=power[i]=Math.sqrt(a*b);
   const same=period&&Math.abs(i*period/60000-1)<.026;
   if(i===65||i===187||Math.min(a,b)<(same?1.75:2.95))continue;
   const score=value*(same?1.45:1);
   if(score>best){best=score;tempo=i}
  }
  if(!tempo||best<Math.max(4.8,5.9*size/240))return null;
  const l=power[tempo-1],m=power[tempo],r=power[tempo+1];
  const bpm=tempo+fractionalPeak(l,m,r);
  const p=60000/bpm,omega=Math.PI*2*hop/p;
  let c=0,s=0,u=0,v=0,c4=0,s4=0,tailEnergy=0;
  let tc=0,ts=0,tc4=0,ts4=0;
  let rc=0,rs=0,rc4=0,rs4=0,barEnergy=0;
  let ac=0,as=0,ac4=0,as4=0,earlyEnergy=0;
  for(let k=0;k<size;k++){
   const t=(k-size+1)*omega,x=Math.cos(t),y=Math.sin(t),val=accent[k];
   const x2=x*x-y*y,y2=2*x*y,x4=x2*x2-y2*y2,y4=2*x2*y2;
   c+=val*x2;s+=val*y2;c4+=val*x4;s4+=val*y4;
   if(k>=size-46){
    tc+=val*x2;ts+=val*y2;tc4+=val*x4;ts4+=val*y4;tailEnergy+=val*val;
   }
   if(k>=size-72){
    rc+=val*x2;rs+=val*y2;rc4+=val*x4;rs4+=val*y4;barEnergy+=val*val;
   }
   if(2*k<size){
    ac+=val*x2;as+=val*y2;ac4+=val*x4;as4+=val*y4;earlyEnergy+=val*val;
   }
   u+=val*x;v+=val*y;
  }
  // Reject isolated bursts and don't let an old bar of good evidence
  // prolong a clock after the new song has started.
  const n2=Math.hypot(c,s),n4=Math.hypot(c4,s4);
  const early=((c*ac+s*as)/n2+(c4*ac4+s4*as4)/n4);
  const late=n2+n4-early;
  const recent=((c*tc+s*ts)/n2+(c4*tc4+s4*ts4)/n4)/Math.sqrt(tailEnergy+.01);
  const phrase=((c*rc+s*rs)/n2+(c4*rc4+s4*rs4)/n4)/Math.sqrt(barEnergy+.01);
  if(!period&&(early<2.4*Math.sqrt(earlyEnergy)||late<2.4*Math.sqrt(energy-earlyEnergy)||recent<1.35))return null;
  const last=next-hop,half=Math.atan2(s,c)/2;
  let root=last+half*p/(Math.PI*2);
  if(period&&Math.abs(p/period-1)<.03){
   const d=(root-zero)/period;
   if(Math.abs(d-Math.round(d))>.25)root-=p*.5;
  }else if(u*Math.cos(half)+v*Math.sin(half)<0)root-=p*.5;
  if(root>last)root-=p;
  return {p,root,recent,phrase,subdivision:true,weak:m<7.4,q:Math.min(.94,.56+.035*m)};
 }
 function pulse(now,period,zero){
  if(now-harmonicAt>310){
   harmonicAt=now;harmonic=subdivisions(period,zero);
  }
  return harmonic&&harmonic.recent>.72?harmonic:null;
 }
 function supports(now,period,zero){
  pulse(now,period,zero);
  const a=harmonic;
  if(!a||a.q<=.75||Math.abs(a.p/period-1)>=.024)return false;
  // Bridge a short fill only on an already confirmed grid. The longer
  // window can't start a lock, extend silence or move the beat.
  return a.recent>.82||(a.recent>-.15&&a.phrase>(a.recent>0?1.4:2.1)&&Math.abs(a.p/period-1)<.011);
 }
 // Check the proposed tempo against the modulation spectrum. Pitch here
 // is the rate at which attacks repeat, not the pitch of a musical note.
 // Use the existing attack envelopes, with a short zero-padded FFT.
 // Analyze the bands separately: a fill can be loud enough to hide a
 // quieter repeating pattern in the sum, or fall between the kick hits.
 const L=1024,re=new Float64Array(L),im=new Float64Array(L);
 const cos=new Float64Array(L/2),sin=new Float64Array(L/2),reverse=new Uint16Array(L);
 const peaks=new Float64Array(L/2),ranks=new Float64Array(175);
 for(let i=0;i<L/2;i++){
  cos[i]=Math.cos(2*Math.PI*i/L);sin[i]=Math.sin(2*Math.PI*i/L);
 }
 for(let i=1;i<L;i++)reverse[i]=(reverse[i>>1]>>1)|((i&1)*(L>>1));
 function accumulate(signal,size,w,energy){
  re.fill(0);im.fill(0);
  for(let j=0;j<size;j++)re[reverse[j]]=signal[j];
  for(let step=1;step<L;step*=2){
   const hopIndex=L/(2*step);
   for(let j=0;j<L;j+=step*2){
    for(let a=j,k=0;a<j+step;a++,k+=hopIndex){
     const b=a+step,x=cos[k]*re[b]+sin[k]*im[b],y=cos[k]*im[b]-sin[k]*re[b];
     re[b]=re[a]-x;im[b]=im[a]-y;re[a]+=x;im[a]+=y;
    }
   }
  }
  for(let k=1;k<L/2;k++)peaks[k]+=w*(re[k]*re[k]+im[k]*im[k])/energy;
 }
 function bin(rate){
  const x=rate*L/1800,j=Math.floor(x);
  return peaks[j]+(x-j)*(peaks[j+1]-peaks[j]);
 }
 function fractionalPeak(l,m,r){
  // At a search boundary the outside neighbour can be higher. Never
  // extrapolate beyond half a bin or divide by a nearly flat peak.
  const curvature=2*m-l-r;
  return curvature>1e-6?Math.max(-.5,Math.min(.5,.5*(r-l)/curvature)):0;
 }
 function rank(bpm){
  const a=bin(bpm),b=bin(2*bpm),c=bin(3*bpm),d=bin(4*bpm);
  return Math.sqrt(b*d)+.28*Math.sqrt(a*b)+.22*Math.sqrt(c*d)+.19*Math.sqrt(a*c)+.16*Math.max(a,b);
 }
 // In a soft intro the harmony can repeat for many bars before any
 // strong kick appears. Only use this costlier check for ambiguous spectra.
 // Combine 1, 2, 4, 8 and 16 beat lags after subtracting a local mean.
 const bars=new Float32Array(344),levels=new Float32Array(N),prefix=new Float64Array(N+1);
 const patternRanks=new Float32Array(176);
 function pattern(first,size){
  if(size<278)return null;
  bars.fill(0);
  let count=0;
  for(const s of dynamics){
   let mean=0;
   for(let i=0;i<size;i++)mean+=levels[i]=s[(first+i)%N];
   mean/=size;
   if(mean<.0001)continue;
   for(let i=0;i<size;i++){
    levels[i]=Math.log(levels[i]+.75*mean+.00001);
    prefix[i+1]=prefix[i]+levels[i];
   }
   let energy=0;
   for(let i=0;i<size;i++){
    const l=Math.max(0,i-9),r=Math.min(size,i+10);
    const v=levels[i]-(prefix[r]-prefix[l])/Math.max(1,r-l);
    levels[i]=v;energy+=v*v;
   }
   if(energy<.001*size)continue;
   count++;
   for(let lag=10;lag<Math.min(bars.length,size);lag++){
    let c=0;
    for(let i=lag;i<size;i++)c+=levels[i]*levels[i-lag];
    bars[lag]+=c/energy;
   }
  }
  if(count<3)return null;
  let top=0,index=0,runner=0;
  for(let i=84;i<=174;i++){
   let value=0;
   for(let lag=1800/i;lag<17*1800/i;lag*=2){
    const l=Math.floor(lag);
    value+=bars[l]+(lag-l)*(bars[l+1]-bars[l]);
   }
   patternRanks[i]=value/count;
   if(i>=85&&i<=173&&patternRanks[i]>top){top=patternRanks[i];index=i}
  }
  if(top<.38)return null;
  for(let i=85;i<=173;i++)if(Math.abs(index-i)>5)runner=Math.max(runner,patternRanks[i]);
  if(top-runner<.105)return null;
  const l=patternRanks[index-1],r=patternRanks[index+1];
  return {index,offset:fractionalPeak(l,top,r),top,gap:top-runner};
 }
 function evidence(now){
  if(now-lastEvidence<420)return witness;
  lastEvidence=now;witness=null;
  const size=Math.min(N,n),first=n-size;
  if(size<118)return null;
  peaks.fill(0);accent.fill(0);
  let used=0,totalEnergy=0;
  for(const s of attacks){
   let mean=0,sq=0;
   for(let k=0;k<size;k++){
    const x=buf[k]=s[(first+k)%N];mean+=x;sq+=x*x;
   }
   mean/=size;
   const dev=Math.sqrt(Math.max(0,sq/size-mean*mean));
   if(dev<.000045)continue;
   let energy=0;
   for(let k=0;k<size;k++){
    const x=buf[k]=Math.min(3.8,Math.max(-2.4,(buf[k]-mean)/dev));
    accent[k]+=x;energy+=x*x;
   }
   if(energy<1)continue;
   accumulate(buf,size,1,energy);used++;totalEnergy+=energy;
  }
  if(!used)return null;
  let energy=0;
  for(let k=0;k<size;k++)energy+=accent[k]*accent[k];
  if(energy<1)return null;
  accumulate(accent,size,used*.39,energy);
  for(let i=0;i<peaks.length;i++)peaks[i]/=used*1.39;
  let top=0,index=0,runner=0;
  for(let i=85;i<=173;i++){
   const s=ranks[i]=rank(i);
   if(s>top){top=s;index=i}
  }
  for(let i=85;i<=173;i++)if(Math.abs(i-index)>5)runner=Math.max(runner,ranks[i]);
  const l=rank(index-1),r=rank(index+1);
  let bpm=index+fractionalPeak(l,top,r);
  let repeat=null;
  if(top<10&&top<1.5*runner&&used>=3&&energy/(totalEnergy*used)<.77){
   const test=pattern(first,size);
   // Repetition alone is insufficient. Insist on a real modulation
   // peak in the attacks and agreement across several measures.
   if(test&&ranks[test.index]>=Math.max(2.3,.53*top)){
    repeat=test;bpm=test.index+test.offset;
   }
  }
  const p=60000/bpm;
  // Project the attacks onto the pulse and its subdivisions. Pick one
  // quarter-note phase and leave bar numbering to the main clock.
  let best=-Infinity,phase=0;
  fold.fill(0);
  for(let k=0;k<size;k++){
   const t=(size-k-1)*hop/p,u=(t-Math.floor(t))*24,h=Math.floor(u);
   const val=Math.max(0,accent[k]);
   fold[h]+=val*(1-u+h);fold[(h+1)%24]+=val*(u-h);
  }
  for(let k=0;k<24;k++){
   const value=fold[k]+.79*(fold[(k+23)%24]+fold[(k+1)%24])+.37*(fold[(k+22)%24]+fold[(k+2)%24])+.26*fold[(k+12)%24];
   if(value>best){phase=k/24;best=value}
  }
  // Compare the last 3 s against the preceding phase, independent of the
  // recent mix level. Don't prolong a clock on a stale modulation peak.
  let cross=0,tailEnergy=0;
  for(const mult of [1,2,4]){
   let ar=0,ai=0,br=0,bi=0;
   const w=2*Math.PI*hop*mult/p;
   for(let k=0;k<size;k++){
    const a=accent[k],r=a*Math.cos(k*w),v=a*Math.sin(k*w);
    if(k<size-88){ar+=r;ai+=v}
    else {br+=r;bi+=v;if(mult===1)tailEnergy+=a*a}
   }
   cross+=(ar*br+ai*bi)/Math.max(.001,Math.hypot(ar,ai));
  }
  const fresh=cross/Math.sqrt(tailEnergy+.0001);
  witness={repeat,fresh,p,root:next-hop-phase*p,coherence:energy/(totalEnergy*used),partials:[1,2,3,4].map(k=>bin(k*bpm)),score:top,ratio:top/Math.max(.01,runner),used,size,
   support:period=>rank(Math.max(85,Math.min(173,60000/period*(period>60000/86?2:period<60000/172?.5:1))))};
  return witness;
 }
 return {reset,push,read,matches,trim,pulse,supports,evidence,articulated};
})();

// SKYLORD · live beat clock. All times in ms. The input stays in this process.
// Keep transient times, not audio. Each candidate must explain enough distinct
// pulses in a row. A loud sound by itself can never start the dance.
const Tempo=(()=>{
 const last=new Float32Array(64),avg=new Float32Array(5),riseBands=new Float32Array(5);
 const ranges=[0,2,6,14,30,64],weight=[1.32,1.13,.89,.73,.58],events=[];
 const energyBands=new Float32Array(5),fast=new Float32Array(5),base=new Float32Array(5);
 const bandAttack=new Float32Array(5),bandLevel=new Float32Array(5);
 const capacity=512,mask=capacity-1;
 const stamp=new Float64Array(capacity),kick=new Float32Array(capacity);
 const front=new Float32Array(9),back=new Float32Array(9);
 let cursor,verified,opposed,strongFit,weakSince,parityAt;
 let colourAge,epoch=0,reason='',flatTime;
 let previous,previous2,mean,deviation,peak,lastSample,lastSound,lastFit;
 let locked,pending,zero,period,confirmed,start,quality,ordinal,firstPeriod,barOrigin;
 let batchAt,batchSize,stepMs,backlog,inputTime,approved,seedBeat,trialBeats;
 let freshAt,freshGap,mixedAt,sparse,sampleStep;
 let recoveryEnd,sparseUntil,gridId=0;
 let phaseLead,slide,slideAt;
 const priorBins=new Float64Array(64),priorDiff=new Float64Array(64);
 function reset(){
  Meter.reset();
  recoveryEnd=sparseUntil=-Infinity;
  phaseLead=slide=slideAt=0;
  last.fill(0);avg.fill(.001);events.length=0;
  fast.fill(0);base.fill(0);colourAge=flatTime=0;
  cursor=opposed=strongFit=0;weakSince=Infinity;verified=false;parityAt=-Infinity;
  previous=previous2=null;mean=.055;deviation=.05;peak=.16;
  lastSample=lastSound=lastFit=confirmed=-Infinity;
  locked=false;pending=null;zero=period=start=quality=ordinal=firstPeriod=0;barOrigin=null;
  batchAt=inputTime=freshAt=-Infinity;batchSize=0;stepMs=1000/30;backlog=freshGap=0;
  sampleStep=1000/30;approved=sparse=false;mixedAt=-Infinity;seedBeat=trialBeats=0;priorBins.fill(0);priorDiff.fill(0);
 }
 reset();
 function restart(why){
  reset();epoch++;reason=why;
 }
 // A steady hi-hat between kicks can give an excellent tempo with a phase
 // error of half a beat. Compare matched pairs, so one loud bass drop can't
 // outvote a whole run. Stop changing parity once a downbeat is supported.
 function kickSide(root,p,now){
  front.fill(0);back.fill(0);
  const end=root+Math.floor((now-root-p*.65)/p)*p;
  for(let i=cursor-1;i>=Math.max(0,cursor-capacity);i--){
   const j=i&mask,x=(end-stamp[j])/p;
   if(x>8.2)break;
   const slot=Math.ceil(x-.2);
   if(slot<0||slot>8)continue;
   const u=slot-x;
   if(u>=-.11&&u<=.16)front[slot]=Math.max(front[slot],kick[j]);
   if(u>=.39&&u<=.66)back[slot]=Math.max(back[slot],kick[j]);
  }
  let n=0,diff=0,vote=0;
  for(let i=0;i<9;i++){
   const a=front[i],b=back[i];
   if(Math.max(a,b)<.014)continue;
   const q=(a-b)/(a+b);
   diff+=q;vote+=q>.06?1:q<-.06?-1:0;n++;
  }
  return n>=4&&Math.abs(vote)>=n*.52&&Math.abs(diff)>n*.145?Math.sign(diff):0;
 }
 // Compare normalized band proportions, not volume. A hit, bass boost or
 // master-volume change must not reset the clock. Only a sustained, very
 // different sound field is treated as a hard acoustic cut.
 function changed(dt,now){
  let total=0;
  for(let j=0;j<5;j++)total+=energyBands[j];
  if(total<.0006){colourAge=0;return false}
  const a=1-Math.exp(-dt/220),b=1-Math.exp(-dt/3250);
  let distance=0,mass=0,power=0;
  for(let j=0;j<5;j++){
   const x=energyBands[j]/Math.sqrt(total);
   fast[j]+=a*(x-fast[j]);base[j]+=b*(x-base[j]);
   mass+=base[j];power+=fast[j];distance+=Math.sqrt(fast[j]*base[j]);
  }
  const likeness=distance/Math.sqrt(Math.max(.000001,mass*power));
  const focused=Math.max(fast[0],fast[1],fast[2],fast[3],fast[4])>.76*power;
  colourAge=likeness<(focused?.82:.71)?colourAge+dt:Math.max(0,colourAge-2*dt);
  return locked&&now-start>750&&colourAge>410;
 }
 // Four consecutive attacks on a new grid are much more useful after a
 // gapless tempo cut than the previous seven seconds of perfectly good hits.
 // Short transient comb + independent, slower envelope evidence. A
 // sustained subdivision may carry an existing tempo across a drum fill,
 // but a very old peak must never block a real song change.
 function equivalent(a,b){
  const r=a/b;
  return Math.min(Math.abs(r-1),Math.abs(r/2-1),Math.abs(r*2-1));
 }
 function strongBand(e){
  if(!e||e.used<2||e.coherence<.16||e.coherence>.82&&e.score<15)return false;
  const [a,b,c,d]=e.partials;
  if(d>10*(a+b+c))return false;
  return e.repeat&&e.fresh>-.18||e.score>6.8&&(e.ratio>1.4||e.score>10||e.size>380&&e.ratio>1.15&&e.fresh>.9);
 }
 function repeating(now){
  if(!locked||now-lastSound>=220)return false;
  const e=Meter.evidence(now);
  return e&&e.repeat&&equivalent(e.p,period)<.022&&e.fresh>-.25;
 }
 function held(now){
  if(!locked||!approved||now-lastSound>=220||now-start<1700)return false;
  const e=Meter.evidence(now);
  return e&&e.score>5.4&&equivalent(e.p,period)<.028&&now-confirmed<period*7&&e.fresh>-.12;
 }
 function steady(now){return locked&&approved&&now-start>12000&&now-lastSound<240}
 // Allow another pair of beats through a weak passage on a mature clock.
 // Only changing, audible input earns this hold, never a pause or dead stream.
 function patience(now){
  if(!steady(now))return 3.25;
  return now-start>24000&&now-freshAt<240?10:8;
 }
 function grace(now){
  if(!steady(now))return false;
  const hits=events.slice(-8);
  if(hits.length<6||now-hits.at(-1).t>period*1.6)return false;
  // A syncopated fill can repeat every three sixteenths.
  let aligned=0;
  for(const e of hits){
   const x=(e.t-zero)*4/period;
   if(Math.abs(x-Math.round(x))<.235)aligned++;
  }
  return aligned>=6;
 }
 function regrid(now){
  const n=events.length;
  if(!locked||now-start<900||n<5)return;
  const a=events[n-4],b=events[n-3],c=events[n-2],d=events[n-1];
  const p=(d.t-a.t)/3,ratio=p/period;
  if(p<317||p>920||Math.abs(ratio-1)<.068)return;
  if(Math.abs(b.t-a.t-p)>38||Math.abs(c.t-a.t-2*p)>38)return;
  if(Math.min(a.power,b.power,c.power,d.power)<.25*Math.max(a.power,b.power,c.power,d.power))return;
  const distance=t=>Math.abs((t-zero)/period-Math.round((t-zero)/period));
  if([a,b,c,d].filter(e=>distance(e.t)>.16).length<2)return;
  if(Math.abs(2*ratio-1)<.06||Math.abs(ratio-2)<.09)return;
  if(now-confirmed<period*1.15&&Math.abs(a.t-events[n-5].t-p)>44)return;
  // Three eighths can briefly sound like a new beat. Keep the existing
  // grid only while its subdivisions still line up in the current bar.
  if(approved&&Math.abs(ratio-.75)<.035&&Meter.matches(period)>.12&&
    Meter.supports(now,period,zero)&&Meter.pulse(now,period,zero)?.recent>2.4)return;
  if(held(now)||steady(now)||repeating(now)){
   // Require a longer run before mistaking dotted eighths for a new song.
   if(n<7||events.slice(-7,-4).some((e,i)=>Math.abs(a.t-e.t-(3-i)*p)>54))return;
  }
  const lead=events.slice(-4);
  Meter.reset();events.length=0;events.push(...lead);cursor=opposed=0;verified=false;
  locked=false;pending=null;quality=0;confirmed=lastFit=-Infinity;
  reason='rhythm';epoch++;
 }
 function release(now){
  recoveryEnd=-Infinity;
  locked=false;pending=null;quality=strongFit=0;weakSince=Infinity;
  while(events.length&&events[0].t<now-1650)events.shift();
  Meter.trim();cursor=opposed=0;verified=false;
 }
 function estimate(now){
  const a=events;
  while(a.length&&a[0].t<now-7200)a.shift();
  const n=a.length;
  if(n<4||deviation<mean*(locked ? .36 : .50))return null;
  let total=0;
  // A cold input starts at zero energy. Bound one unusually large first
  // event so it cannot outweigh a whole train of much quieter notes.
  const levels=a.map(e=>e.power).sort((x,y)=>x-y);
  const ceiling=levels[Math.floor((n-1)*.75)]*1.58;
  for(const e of a){e.w=Math.min(e.power,ceiling)*Math.exp((e.t-now)/5300);total+=e.w}
  // Anchor the comb at a few of the strongest recent transients. Short and
  // long periods compete on both coverage and precision, not on peak volume.
  const anchors=a.slice(-18).sort((a,b)=>b.w-a.w).slice(0,7);
  if(locked)anchors.push({t:zero});
  let best=0,root=0,p=0;
  const span=a[n-1].t-a[0].t;
  for(let bpm=66;bpm<=186;bpm++){
   const step=60000/bpm,slots=1+span/step;
   if(slots<3.7)continue;
   const prior=1-.075*Math.abs(Math.log2(bpm/118));
   const keep=locked&&now-confirmed<1280&&Math.abs(step/period-1)<.038?1.042:1;
   for(const anchor of anchors){
    let sum=0,side=0,odd=0,matched=0;
    for(let i=0;i<n;i++){
     const e=a[i],d=(e.t-anchor.t)/step;
     const dist=Math.abs(d-Math.round(d));
     if(dist<.145){sum+=e.w*(1-33*dist*dist);if(Math.round(d)%2)odd+=e.w;matched++}
     else if(dist>.395)side+=e.w*(1-(.5-dist)*8);
    }
    if(matched<4)continue;
    const delta=(anchor.t-zero)/step;
    const phaseFit=keep>1&&Math.abs(delta-Math.round(delta))>.20?.67:1;
    const pair=step<460&&Math.min(odd,sum-odd)<sum*.38?.62:1;
    const score=pair*(sum+side*.15)/Math.pow(slots,.61)*prior*keep*phaseFit;
    if(score>best){best=score;root=anchor.t;p=step}
   }
  }
  if(!p)return null;
  // Weighted least squares gives fractional BPM and a phase independent of
  // the 30 Hz host's sample quantization. Refine twice for swung off-beats.
  for(let pass=0;pass<2;pass++){
   let w=0,x=0,y=0,xx=0,xy=0;
   for(const e of a){
    const k=Math.round((e.t-root)/p),d=Math.abs(e.t-root-k*p)/p;
    const use=e.w*Math.max(0,1-(d/.158)**2);
    w+=use;x+=use*k;y+=use*e.t;xx+=use*k*k;xy+=use*k*e.t;
   }
   const den=w*xx-x*x;
   if(den<1e-6)return null;
   p=(w*xy-x*y)/den;root=(y-p*x)/w;
  }
  let count=0,coherent=0,hit=0,error=0,first=Infinity,latest=-Infinity,prev=-Infinity;
  for(const e of a){
   const k=Math.round((e.t-root)/p),d=Math.abs(e.t-root-k*p);
   if(d<=Math.min(60,p*.115)||Math.abs(d-p/2)<=Math.min(48,p*.102))coherent+=e.w;
   if(d>Math.min(65,p*.124)||prev===k)continue;
   first=Math.min(first,k);latest=k;prev=k;count++;
   hit+=e.w;error+=d*d*e.w;
  }
  const density=count/(latest-first+1),precision=hit/total,rms=Math.sqrt(error/Math.max(hit,.001));
  const strong=density>=.73&&precision>=.42||density>=.89&&precision>=.33&&count>=7;
  // A repeating offbeat can support the grid. Unrelated noise cannot.
  if(coherent/total<(locked ? .62 : .76)||!strong||count<4)return null;
  if(!locked&&p<455&&count<7)return null;
  if(rms>24&&precision<.56&&density<.88)return null;
  if(!locked&&rms>18&&density<.90)return null;
  if(p<315||p>925||now-root-latest*p>1.7*p||rms>Math.min(34,p*.072))return null;
  return {p,root:root+latest*p,q:Math.min(1,(density*.56+precision*.66)*(1-rms/p))};
 }
 function confirm(root,now){
  confirmed=Math.max(confirmed,root);
  if(!approved&&root-seedBeat>=period*trialBeats&&now-root<period*1.25){
   // Very early candidates can be a chance cluster. Before the longer
   // window is available, require the newest beat to repeat too.
   const evidence=Meter.evidence(now);
   if(!evidence||evidence.coherence>.76&&evidence.score<17){
    const fresh=Meter.matches(period,.9);
    if(fresh!==null&&fresh<.28)return;
   }
   approved=true;
  }
 }
 // Very short attacks can fall between bins in the 30 Hz correlation
 // window. Keep an already confirmed clock if four actual attacks are
 // still landing on it. Never use this test to start a new lock.
 function recentBar(now){
  const tolerance=Math.min(36,period*.084);
  let i=events.length-1;
  if(i<3||now-events[i].t>period)return false;
  const end=zero+Math.floor((events[i].t-zero+tolerance)/period)*period;
  if(now-end>period*1.12)return false;
  let min=Infinity,max=0;
  for(let k=0;k<4;k++){
   const target=end-k*period;
   while(i>=0&&events[i].t>target+tolerance)i--;
   if(i<0||events[i].t<target-tolerance)return false;
   min=Math.min(min,events[i].power);max=Math.max(max,events[i--].power);
  }
  return min>max*.18;
 }
 // A different four-on-the-floor kick should not have to wait for a
 // long window to turn over. Look for five real, similarly strong bass
 // attacks in a row. Never use this shortcut to start from silence.
 function kickTrain(now,windowMs,need=5){
  let max=0;
  const first=Math.max(0,cursor-capacity);
  for(let i=cursor-1;i>=first&&stamp[i&mask]>now-windowMs;i--)max=Math.max(max,kick[i&mask]);
  if(max<.012)return null;
  const times=[];
  for(let i=cursor-2;i>first&&times.length<need;i--){
   const t=stamp[i&mask],x=kick[i&mask];
   if(now-t>windowMs+300)break;
   if(x<max*.45||x<=kick[(i-1)&mask]||x<kick[(i+1)&mask])continue;
   if(times.length&&times.at(-1)-t<190)continue;
   times.push(t);
  }
  if(times.length<need)return null;
  const p=(times[0]-times[need-1])/(need-1);
  if(p<284||p>1040||now-times[0]>p*1.16)return null;
  const tolerance=need<5?34:Math.min(56,24+freshGap*.58);
  for(let i=1;i<need-1;i++)if(Math.abs(times[0]-i*p-times[i])>tolerance)return null;
  return {root:times[0],p,q:.88};
 }
 function newKick(now,fit){
  if(!approved||now-start<4000||fit===null||fit>.46||now-lastSound>170)return null;
  // A 4:3 tempo cut still matches every fourth old beat. In that case
  // require two extra kicks and much stronger recent support.
  const overlap=fit>.26;
  const hit=overlap?kickTrain(now,5200,7):kickTrain(now,3500);
  if(!hit||hit.p<320||hit.p>855||equivalent(hit.p,period)<.065||now-hit.root>hit.p*.87)return null;
  const support=Meter.matches(hit.p,1.25);
  if(support===null||support<.40||support-fit<.32)return null;
  if(overlap){
   if(support<.72||support-fit<.40)return null;
   const e=Meter.evidence(now);
   if(e&&e.fresh>1.3&&equivalent(e.p,period)<.02)return null;
  }
  return hit;
 }
 // Slow swung rhythms can score very highly at 3 halves of the bass
 // tempo. Prefer five physical kicks only when the shorter subdivision
 // actually fits the full input better than the apparent triplets.
 function swingBass(now,e){
  if(!e||e.score<7||e.size<133)return null;
  const k=kickTrain(now,4950);
  if(!k||k.p<690)return null;
  if(k.p>919&&equivalent(k.p,e.p)<.035&&Meter.matches(k.p)>.55)return k;
  if(Math.abs(k.p/e.p-1.5)>.05)return null;
  const fit=Meter.matches(k.p,1.1);
  if(fit===null||fit<.49||fit-Meter.matches(e.p,1.1)<.12)return null;
  return k;
 }
 // A second, short phase reference. Sample at most one local bass maximum
 // per beat. A fill, offbeat bass line or missing attacks cannot mint a
 // clock or count as new confirmation. Only consistent offsets steer it.
 const peakAt=new Float64Array(9),peakPower=new Float32Array(9);
 function localPhase(now){
  if(now-lastSound>170||now-parityAt<period*4.5)return 0;
  const end=zero+Math.floor((now-zero+period*.16)/period)*period;
  peakPower.fill(0);
  let top=0;
  for(let i=cursor-2;i>Math.max(0,cursor-capacity);i--){
   const j=i&mask,age=end-stamp[j],slot=Math.round(age/period);
   if(slot>8||age>4800)break;
   if(slot<0||kick[j]<=peakPower[slot]||kick[j]<=kick[(i-1)&mask]||kick[j]<kick[(i+1)&mask])continue;
   const offset=slot*period-age;
   if(Math.abs(offset)>period*.17)continue;
   peakPower[slot]=kick[j];peakAt[slot]=offset;
   top=Math.max(top,kick[j]);
  }
  if(top<.012||Math.max(peakPower[0],peakPower[1])<top*.24)return 0;
  let w=0,sum=0,sq=0,n=0;
  for(let k=0;k<9;k++){
   if(peakPower[k]<top*.24)continue;
   const a=Math.sqrt(peakPower[k]/top)/(1+k*.32),v=peakAt[k]/period;
   w+=a;sum+=a*v;sq+=a*v*v;n++;
  }
  const lag=sum/w;
  if(n<4||sq/w-lag*lag>.056**2)return 0;
  return Math.max(-.065,Math.min(.065,-lag*.76));
 }
 // Preserve continuity at every fit. Pay off the correction over the next
 // fraction of a beat, independent of the number of readers or render FPS.
 function positionAt(now){
  const u=Math.max(0,Math.min(1,(now-parityAt)/(period*4.5)));
  const t=(now+Math.min(26,sampleStep*.5)-zero)/period+.5*(1-u*u*(3-2*u));
  return ordinal+t+phaseLead+slide*Math.max(0,1-(now-slideAt)/(period*.65))**2;
 }
 function check(now){
  const tracking=locked&&approved,id=gridId,before=tracking?positionAt(now):0;
  fitClock(now);
  if(!tracking||!locked||gridId!==id){phaseLead=slide=0;return}
  phaseLead=localPhase(now);slide=0;slideAt=now;
  slide=Math.max(-.16,Math.min(.16,before-positionAt(now)));
 }
 function fitClock(now){
  if(locked){
   // Crossfades can preserve volume and timbre. Compare just the last second
   // against the old grid, not the fit of the entire history to itself.
   const fit=Meter.matches(period);
   const turn=newKick(now,fit);
   if(turn){
    release(now);reason='rhythm';epoch++;
    pending={...turn,n:1};
    period=0;lastFit=now;return;
   }
   if(fit!==null){
    strongFit=Math.max(fit,strongFit*Math.exp((lastFit-now)/5200));
    // A fill can move the loudest attack by a quarter beat even while the
    // recent bands repeat very clearly at the original tempo. Let that
    // evidence keep a confirmed clock alive without moving its phase.
    if(approved&&fit>(steady(now)?.28:.39)&&now-confirmed>period*1.3&&now-lastSound<210){
     confirmed=now-period*.65;
    }
    // With slow audio callbacks a pair of beats can be sampled consistently
    // even when individual strokes alternate between early and late bins.
    // Corroborate an established pulse using its pairs, never start one
    // this way. The new-kick and media-change checks still take priority.
    if(sampleStep>50&&steady(now)&&now-confirmed>period*2&&fit>.09&&
       Meter.matches(2*period,2.8)>.34&&Meter.matches(period,2.8)>.14){
     confirmed=now-period*1.5;
    }
    if(strongFit>.31&&fit<Math.min(.15,strongFit*.22)){
     weakSince=Math.min(weakSince,now);
     if(now-weakSince>(steady(now)?1850:550)){
      if(approved&&(held(now)||grace(now)||recentBar(now)||Meter.supports(now,period,zero)))weakSince=now;
      else if(now>=recoveryEnd){release(now);reason='drift';epoch++}
     }
    }else weakSince=Infinity;
   }
  }
  lastFit=now;
  const quiet=!locked&&(peak<.23||deviation<mean*.325);
  const primary=quiet?null:estimate(now);
  const stable=locked&&Math.abs((primary?.p||0)/period-1)<.052;
  const secondary=stable||quiet?null:Meter.read(now,locked?period:0,zero);
  let best=secondary&&(!primary||locked&&Math.abs(secondary.p/period-1)<.036)?secondary:primary;
  const competing=!locked&&pending?.subdivision&&best&&best.q<.74&&Math.abs(best.p/pending.p-.75)<.035;
  if(!best||competing||locked&&!stable&&now-confirmed>period*1.05){
   const pair=Meter.pulse(now,locked?period:0,zero);
   if(pair&&(!locked||Math.abs(pair.p/period-1)<.031)&&
      (!competing||pair.q>.78&&Math.abs(pair.p/pending.p-1)<.018))best=pair;
  }
  const e=Meter.evidence(now);
  // Sparse callbacks can merge the attacks of a fast groove into
  // dotted beats. Require strong independent modulation before
  // preferring the other pulse to that apparent three-against-two.
  const learning=(!locked||!approved)&&best&&best.p<690&&freshGap>43&&e&&e.used>=3&&e.coherence<.76;
  const conflict32=learning&&e.score>5.9&&
   e.fresh>1&&Math.abs(e.p/best.p*(e.p>best.p?.5:1)-2/3)<.025;
  // Near eight input samples per beat the fourth harmonic is at the
  // Nyquist limit. A strong third partial can masquerade as a slower
  // groove. Let more data separate that pulse from a 3:2 alternative.
  const nearLimit=learning&&sampleStep>48&&Math.abs(best.p/sampleStep-8)<.75;
  if(!locked&&nearLimit&&e.size<318&&equivalent(e.p,best.p)<.03&&e.partials[2]>1.25*e.partials[1]&&
     e.partials[2]>4*e.partials[0]&&e.support(2*best.p/3)>e.score*.62){
   pending=null;return;
  }
  const dotted=conflict32&&(!locked&&(e.repeat||e.support(best.p)<e.score*.84)||nearLimit&&e.score>9&&e.size>=200);
  const clear=strongBand(e);
  // When the individual onsets are undersampled, check for a recurring
  // two-beat and four-beat pattern too. Both must agree with the existing
  // grid and the modulation spectrum. This never starts or retimes a lock.
  if(sampleStep>50&&steady(now)&&now-confirmed>period*4&&e?.score>8&&e.fresh>0&&
     e.support(period)>Math.max(6,e.score*.62)&&Meter.matches(2*period,2.5)>.17&&
     Meter.matches(4*period,2.5)>.17)confirmed=now-period*3;
  // At low update rates several consecutive attacks can round to
  // identical frame counts. If the leading peaks are nearly tied,
  // wait for a longer window before committing to the apparent pulse.
  if(!locked&&best&&freshGap>43&&best.p>420&&best.p<690&&
     (!e||e.size<213&&(conflict32&&!dotted||!e.repeat&&e.ratio<1.27&&e.score<16))){
   pending=null;return;
  }
  if(!locked&&conflict32&&!clear&&e.size<168){pending=null;return}
  if((clear||dotted)&&now-lastSound<230){
   const conflict=dotted||best&&equivalent(best.p,e.p)>.05&&(e.repeat||e.support(best.p)<e.score*.72);
   const fallback=!locked&&(!best||conflict)&&(e.size>=168||e.score>=9&&e.ratio>=1.45);
   if(fallback||locked&&!approved&&equivalent(period,e.p)<.025&&(!best||conflict)){
    best={p:e.p,root:e.root,q:.86,weak:true,band:true};
   }else if(conflict&&(!locked||held(now)))best=null;
  }
  if(!locked||period>690){
   const bass=swingBass(now,e);
   if(bass&&(!locked||equivalent(bass.p,period)<.025))best=bass;
  }
  // A weak beat may drift slightly while the accompaniment continues
  // repeating exactly. When several bars independently corroborate it,
  // ease back to that tempo instead of declaring a new track.
  const stablePattern=e?.repeat?.top>.5&&e.fresh>.7;
  if(approved&&locked&&e&&(e.score>5.35&&e.fresh>.45||e.repeat&&e.fresh>-.18)&&
     equivalent(e.p,period)<(stablePattern?.035:.02)&&now-confirmed>period*1.3&&now-lastSound<210){
   confirmed=now-period*.7;
   if(!best||equivalent(best.p,period)>.04){
    // Anchor close to "now" first. Never integrate a correction backwards
    // across all the bars since the last unambiguous bass attack.
    const k=Math.round((now-zero)/period);
    ordinal+=k;zero+=k*period;
    period+=.08*(e.p*Math.round(2*period/e.p)/2-period);
   }
  }
  if(!best&&quiet)pending=null;
  if(!best)return;
  let side=0;
  if(!locked){
   side=kickSide(best.root,best.p,now);
   if(side<0){
    const t=best.root+best.p/2;
    best={...best,root:t<=now?t:t-best.p};
   }
  }else if(!verified){
   side=kickSide(zero,period,now);
   if(side>0)verified=true;
   opposed=side<0?opposed+1:0;
   if(opposed>=4){
    // Keep the internal kick grid exact. Blend late hi-hat corrections
    // into the visible clock instead of jumping back by half a beat.
    zero+=period/2;
    if(approved)parityAt=now;
    verified=true;opposed=0;
   }
  }
  if(locked){
   // Both subdivisions explain the same groove. Keep the chosen beat and
   // its parity when the bass and hi-hat trade prominence.
   const r=best.p/period;
   if(Math.abs(r*.5-1)<.034)best={...best,p:best.p*.5};
   else if(Math.abs(r*2-1)<.034)best={...best,p:best.p*2};
  }
  if(locked&&best.band&&equivalent(best.p,period)<.021&&now-start>900&&e.fresh>.38){
   confirm(best.root,now);pending=null;return;
  }
  if(locked&&Math.abs(best.p/period-1)<.062){
   // A gap can make four clean attacks on either side fit a slightly
   // different period. If both long and fresh bands still strongly favour
   // the old rate, keep it until the shorter window agrees.
   if(approved&&e?.score>12&&e.fresh>1&&equivalent(e.p,period)<.018&&equivalent(e.p,best.p)>.012){
    const pulse=e.p*Math.round(2*period/e.p)*.5;
    const strength=Meter.matches(pulse,1.6);
    if(strength>.34&&strength>Meter.matches(best.p,1.6)+.18){
     const k=Math.round((now-zero)/period);
     ordinal+=k;zero+=k*period;period+=(pulse-period)*.16;
     confirm(now-period*.65,now);pending=null;return;
    }
   }
   const k=Math.round((best.root-zero)/period),predicted=zero+k*period;
   const delta=best.root-predicted;
   if(Math.abs(delta)>period*.392&&Math.abs(best.p-period)<period*.019){
    // In a syncopated section the off-beat may dominate for several bars.
    // Maintain the previously established grid rather than inverting it.
    ordinal+=k;zero=predicted;period+=(best.p-period)*.08;confirm(best.root,now);pending=null;
    return;
   }
   if(Math.abs(delta)<period*.2){
    // Move the prediction a little at a time, never jump an entire beat.
    ordinal+=k;zero=predicted+delta*.34;period+=(best.p-period)*.3;
    quality+=.22*(best.q-quality);confirm(best.root,now);pending=null;
    return;
   }
  }
  // While counting in, identical half-time choices may alternate. Keep
  // the initial parity if a strong repeating signal supports both.
  if(!locked&&pending&&e&&e.score>12&&equivalent(best.p,pending.p)<.025&&
    equivalent(best.p,e.p)<.03&&Meter.matches(best.p)>.4){
   const r=best.p/pending.p;
   const p=best.p*(r>1.5?.5:r<.75?2:1);
   let root=best.root;
   const d=(root-pending.root)/p;
   if(Math.abs(d-Math.round(d))>.41)root-=p*.5;
   best={...best,p,root};
  }
  if(!pending||now-pending.root>3.2*pending.p||Math.abs(best.p/pending.p-1)>.043||
    Math.abs((best.root-pending.root)/best.p-Math.round((best.root-pending.root)/best.p))>.15){
   pending={...best,n:1};return;
  }
  if(best.root-pending.root<.55*best.p)return;
  pending.n++;pending.root=best.root;
  const noisy=!secondary&&events.length>8&&deviation<mean*.74;
  if(pending.n<(locked?5:noisy?4:best.weak||best.subdivision?3:2))return;
  if(held(now)&&equivalent(best.p,period)>.045&&pending.n<7)return;
  const samePulse=locked&&approved&&e&&e.score>7&&e.fresh>0&&equivalent(e.p,period)<.023&&Math.abs(best.p/period-1)<.035;
  if(steady(now)||samePulse){
   const ratio=best.p/period;
   if(Math.abs(ratio-1)<.035){
    // A displaced accent on an independently supported tempo is a
    // phase correction, even in the first bars. Do not start a new
    // probation for the same clock and flash a false unlock.
    const delta=best.root-zero;
    zero+=(delta-Math.round(delta/period)*period)*.08;
    confirmed=best.root;pending=null;return;
   }
   if(sampleStep>50&&equivalent(best.p,period)>.05&&Meter.matches(period,2.8)>Meter.matches(best.p,2.8)+.1&&
      Meter.matches(2*period,2.8)>.33)return;
   if(freshGap>53&&equivalent(best.p,period)>.05&&Meter.matches(period)>.2&&now-confirmed<period*3)return;
   if((Math.abs(ratio-4/3)<.05||Math.abs(ratio-.75)<.05)&&pending.n<9)return;
  }
  // Weak, irregular clusters of speech or incidental noises can fit a
  // short pulse train by chance. Require corroboration before adopting.
  if(!locked&&!Meter.articulated())return;
  if(!locked&&!e){
   if(freshGap>53&&best.p>420)return;
   const early=Meter.matches(best.p,.9);
   if(early===null||early<.78){
    const train=kickTrain(now,3650,4);
    if(!train||equivalent(train.p,best.p)>.03)return;
   }
  }
  if(!locked&&e&&e.partials[3]>10*(e.partials[0]+e.partials[1]+e.partials[2])&&e.coherence<.32)return;
  // Synchronous bursts across almost every band are a poor clock
  // unless the envelope itself repeats over the last few bars.
  if(!locked&&e&&e.coherence>.76&&e.score<17){
   const recent=Meter.matches(best.p,2);
   if(recent===null||recent<.32||e.coherence>.82&&(recent<.78||e.score<9))return;
  }
  if(!locked&&e&&e.size>135&&(!clear||equivalent(best.p,e.p)>.045)){
   const evidence=Meter.matches(best.p,2.4);
   if(evidence!==null&&evidence<.34&&best.q<.76&&e.size>200&&e.score>5&&e.fresh>1&&equivalent(best.p,e.p)>.045)return;
   if(evidence!==null&&evidence<.30&&pending.n<6)return;
   if(e.size>235&&e.score<6.6&&evidence!==null&&evidence<.32)return;
  }
  period=best.p;zero=confirmed=best.root;quality=best.q;
  // Keep the candidate private until new attacks support the prediction.
  // Re-reading the same old fit must never flash a success indication.
  seedBeat=confirmed;trialBeats=best.weak||quality<.76?1.72:.76;
  approved=quality>.95&&events.length>=5&&!best.weak&&confirmed-events[0].t>3000;
  ordinal=0;firstPeriod=period;barOrigin=null;parityAt=-Infinity;
  gridId++;recoveryEnd=-Infinity;
  locked=true;pending=null;start=now;verified=side!==0;opposed=0;
  strongFit=0;weakSince=Infinity;
 }
 // Share the entry/exit thresholds with the host gate. A quiet passage
 // may continue a confirmed clock even when it cannot start a new one.
 function threshold(){return locked&&approved ? .00044 : .0009}
 // Explicit media pauses and seeks reset immediately in song.js.
 function seasoned(now){return locked&&approved&&now-start>6500}
 // A hole in delivery is not a sequence of silent spectra. Only extrapolate
 // a clock which had already been published and was healthy at the last
 // delivery. A fresh grid, explicit media event, silence or prolonged loss
 // cannot inherit this grace. This budget never advances on a display tick.
 function canBridge(now){
  if(!locked||!approved||sparse||barOrigin===null||now<inputTime)return false;
  return now-inputTime<=(seasoned(inputTime)?1500:900)&&
   lastSample-lastSound<180&&lastSample-confirmed<period*patience(lastSample)&&
   now-confirmed<period*10+1500;
 }
 function feed(bins,now){
  if(!bins||bins.length!==128||!Number.isFinite(now))return;
  const gap=now-inputTime,resuming=gap>335&&canBridge(now),wasSparse=sparse;
  if(resuming){
   // Give the returning clock time to see fresh attacks. Do not manufacture
   // hits in the gap, or move the last confirmation to the resumption time.
   recoveryEnd=Math.min(confirmed+period*10+1500,now+Math.min(1500,period*3));
   previous=previous2=pending=null;weakSince=Infinity;
   batchAt=freshAt=-Infinity;batchSize=backlog=0;
  }else if(gap>(seasoned(now)?770:460)||gap<0)reset();
  // A slow render frame may deliver several audio callbacks together.
  // Infer their spacing from completed groups, placing the newest at or
  // before wall time. Normal single deliveries keep their exact timestamp.
  if(now-inputTime>=5){
   const interval=(now-batchAt)/batchSize;
   if(batchSize>1&&interval>12&&interval<75){
    stepMs=.75*stepMs+.25*interval;
    backlog=Math.min(155,(batchSize-1)*stepMs);
   }else backlog=0;
   batchAt=now;batchSize=1;
  }else{
   batchSize++;backlog=Math.max(0,backlog-stepMs);
  }
  inputTime=now;
  now=Math.max(lastSample,now-backlog);
  const dt=Math.min(115,Math.max(2,now-lastSample));lastSample=now;
  if(dt>6&&dt<90)sampleStep+=.05*(dt-sampleStep);
  let flux=0,loud=0,bass=0,thump=0;
  let norm=0,other=0,dot=0,up=0,down=0;
  const decay=1-Math.exp(-dt/750);
  for(let j=0;j<5;j++){
   let rise=0,energy=0,power=0;
   for(let i=ranges[j];i<ranges[j+1];i++){
    const l=bins[i],r=bins[i+64];
    const value=Math.min(32,(Number.isFinite(l)&&l>0?l:0)+(Number.isFinite(r)&&r>0?r:0))*.5;
    const change=value-priorBins[i],before=priorDiff[i];
    priorBins[i]=value;priorDiff[i]=change;
    norm+=change*change;other+=before*before;dot+=change*before;
    if(change>0)up+=change;else down-=change;
    const amp=Math.sqrt(value);
    if(i<6)thump+=(i<2?1.4:1)*(.4*value+.6*Math.max(0,value-last[i]*last[i]));
    rise+=Math.max(0,amp-last[i]);last[i]=amp;energy+=amp;
    loud=Math.max(loud,value);power+=value;
   }
   const width=ranges[j+1]-ranges[j];
   energyBands[j]=power/Math.sqrt(width);
   if(j<2)bass+=rise/(j?4:1);
   avg[j]+=(energy/width-avg[j])*decay;
   const attack=rise/width/(.022+avg[j]*.92);
   bandAttack[j]=rise/width;bandLevel[j]=energy/width;
   riseBands[j]=Math.log1p(attack*4);
   flux+=weight[j]*Math.min(2.6,attack);
  }
  // Identical spectra or in-between blends on an unchanged spectral slope
  // give no new timing information. Keep the silent intervals in the signal.
  // A single drum decaying coherently across all bands is still useful.
  if(Math.min(up,down)>.01*(up+down))mixedAt=now;
  const blend=dot>0&&dot*dot>norm*other*.999999&&now-mixedAt<2250;
  if(!loud||norm>1e-18&&!blend){
   if(Number.isFinite(freshAt))freshGap+=.19*(Math.min(220,now-freshAt)-freshGap);
   freshAt=now;
   if(freshGap>129&&!sparse){
    // Below ~8 fresh packets/s the delivery cadence can masquerade as
    // rhythm. Coast only from a recent published lock, never learn BPM
    // from these packets. Do not renew the allowance until reconfirmed.
    sparse=true;
    sparseUntil=approved&&locked&&barOrigin!==null&&now-confirmed<period*(steady(now)?6:3)&&now-lastSound<330?
     now+(seasoned(now)?4800:1800):-Infinity;
    if(now>=sparseUntil)release(now);
   }
   if(freshGap<108&&sparse){
    sparse=false;
    if(locked&&now<sparseUntil&&now-lastSound<330){
     recoveryEnd=now+Math.min(3100,period*6);
     weakSince=Infinity;flatTime=0;previous=previous2=pending=null;
    }else release(now);
   }
  }
  if(sparse){
   if(locked){
    if(changed(dt,now)){restart('colour');return}
    if(loud>=threshold())lastSound=now;
    if(now>=sparseUntil||now-lastSound>650||now-freshAt>420)release(now);
   }
   return;
  }
  if(locked&&norm===0&&now-freshAt>1500){reset();return}
  if(changed(dt,now)){restart('colour');return}
  stamp[cursor&mask]=now;kick[cursor&mask]=thump;cursor++;
  Meter.push(riseBands,now,bandAttack,bandLevel,resuming||wasSparse&&locked);
  if(loud>=threshold())lastSound=now;
  if(locked&&now-confirmed>period*6&&grace(now))confirmed=now-period*3;
  if(locked&&(now>=recoveryEnd&&now-confirmed>period*Math.max(3.4,patience(now))||now-lastSound>Math.max(seasoned(now)?780:640,period*1.35))){
   if(now-lastSound<240&&strongFit>.30){reason='drift';epoch++}
   release(now);
  }
  if(now-lastSound>1040){events.length=0;pending=previous=previous2=null;return}
  const gate=Math.max(.104,mean+deviation*.78,mean*1.44,peak*.14);
  peak=Math.max(flux,peak*Math.exp(-dt/1600));
  const rate=1-Math.exp(-dt/520);
  deviation+=(Math.abs(flux-mean)-deviation)*rate;mean+=(flux-mean)*rate;
  // A noisy bed after a pulse train must not keep extending an old pulse
  // merely because the short-term correlation still contains its last bars.
  flatTime=deviation<mean*.40?flatTime+dt:Math.max(0,flatTime-dt*2);
  if(locked&&flatTime>720){
   // Validate on the usual cadence. A mature grid can wait up to two
   // extra beats for support during a flat passage or a sparse return.
   if(repeating(now)||held(now)||Meter.matches(period)>.14||approved&&Meter.supports(now,period,zero))flatTime=260;
   else if(!steady(now)||now-start<24000||flatTime>720+Math.min(900,period*2)){reset();return}
  }
  // Keep the queue bounded even when a low-level input skips estimate().
  if(events.length>72)events.splice(0,events.length-72);
  let fitDelay=325;
  if(previous&&previous.flux>previous.gate&&previous.flux>=(previous2?.flux||0)&&previous.flux>flux){
   const back=events[events.length-1];
   const hit={t:previous.t,power:Math.min(5.5,Math.max(.08,previous.flux))**1.17*(.62+Math.min(3.0,previous.bass*1.62))};
   if(!back||hit.t-back.t>=116){events.push(hit);regrid(now)}
   else if(hit.power>back.power*1.13)events[events.length-1]=hit;
   if(events.length>=4)fitDelay=185;
  }
  if(now-lastFit>=fitDelay&&!(approved&&locked&&gap>125))check(now);
  previous2=previous;previous=resuming?null:{t:now,flux,gate,bass};
 }
 // Count in once. Compare the bass onsets nearest to real beats, not
 // the callback that happened to confirm BPM. If the accents are even,
 // count from the first solid hit. Never relabel a bar during a fill.
 function countIn(now){
  const fold=typeof Score==='undefined'?1:Score.pace(firstPeriod);
  const toBeat=time=>(ordinal+(time-zero)/period)/fold;
  const notes=new Map();
  function add(time,power){
   const x=toBeat(time),n=Math.round(x);
   if(time<now-8200||Math.abs(n-x)>.17||power<=0)return;
   notes.set(n,Math.max(notes.get(n)||0,power));
  }
  for(let i=Math.max(0,cursor-capacity);i<cursor;i++)add(stamp[i&mask],kick[i&mask]);
  if(notes.size<3||Math.max(...notes.values())<.002){
   notes.clear();
   for(const hit of events)add(hit.t,hit.power);
  }
  if(!notes.size)return 0;
  const peak=Math.max(...notes.values()),total=[0,0,0,0],counts=[0,0,0,0];
  let first;
  for(const [n,level] of notes){
   if(level<peak*.08)continue;
   if(first===undefined&&level>=peak*.45)first=n;
   const k=n&3;
   total[k]+=level/peak;counts[k]++;
  }
  const weight=total.map((v,i)=>counts[i]?v/counts[i]:0);
  let best=-1,origin=first;
  for(let n=first;n<first+4;n++){
   const k=n&3;
   const rank=weight[k]+.20*weight[(k+2)&3]+(n===first?.075:0);
   if(rank>best){best=rank;origin=n}
  }
  return origin;
 }
 function read(now){
  if(!locked||!approved)return null;
  if(sparse&&(now>=sparseUntil||now-lastSound>650||now-freshAt>420))return null;
  const coast=sparse||now-inputTime>180&&canBridge(now);
  if(!coast&&(now-lastSound>Math.max(seasoned(now)?750:600,period*1.08)||now-lastSample>(seasoned(now)?480:335)||
    now>=recoveryEnd&&now-confirmed>period*patience(now)))return null;
  // Decide the octave when publishing the first usable grid, not from
  // an unconfirmed candidate. An error of just 2 BPM near 86 / 172 could
  // otherwise put the entire song at half speed. Never refold mid-song.
  if(barOrigin===null){
   const bpm=60000/period,fast=bpm<115?2*bpm:bpm;
   if(Math.abs(fast-172)<5){
    const e=Meter.evidence(now);
    const coarse=sampleStep>43;
    if(now-start<(coarse?3400:1900)&&(!e||e.size<(coarse?208:138)))return null;
    firstPeriod=period;
    if(e&&e.score>6.5&&equivalent(e.p,period)<.029){
     // Use the longer estimate for octave selection. Keep the live
     // phase and local beat interval on the transient clock.
     firstPeriod=e.p*Math.round(2*period/e.p)/2;
    }
   }
  }
  // The first spectrum containing an onset typically arrives about half a
  // callback late. Correct only that quantization, not device latency.
  const position=positionAt(now);
  const age=Math.max(0,now-start);
  barOrigin??=countIn(now);
  return {bpm:60000/period,period,position,firstPeriod,barOrigin,phase:position-Math.floor(position),quality,age,strength:Math.min(1,age/period),now,gridId,coast};
 }
 // Display-only estimate. Never promote a tentative pulse to the playback clock.
 // The staff shows raw transient timing only during this search.
 function trace(now){
  if(sparse||now-lastSample>335||now-lastSound>560)return null;
  if(locked&&now-confirmed<period*2.2)return {events,p:period,root:zero,certainty:.64};
  if(pending&&now-pending.root<pending.p*1.65)
   return {events,p:pending.p,root:pending.root,certainty:Math.min(.57,.33+.08*pending.n)};
  const n=events.length;
  if(n>=3){
   const a=events[n-3].t,b=events[n-2].t,c=events[n-1].t,p=(c-a)*.5;
   if(p>=315&&p<=925&&now-c<1.35*p&&Math.abs(b-a-p)<Math.min(44,p*.09))
    return {events,p,root:c,certainty:.28};
   // Regular eighths can precede a clear bass. Wait for two consecutive pairs,
   // then preview only the stronger parity. Leave ambiguous trains unlabelled.
   if(n>=5&&p>=158&&p<315&&now-c<1.6*p){
    const start=events[n-5].t,half=(c-start)*.25;
    if(half>=158&&half<315&&Math.abs(a-start-2*half)<32&&
       Math.abs(b-start-3*half)<32&&Math.abs(events[n-4].t-start-half)<32){
     const u=(events[n-5].power+events[n-3].power+events[n-1].power)/3;
     const v=(events[n-4].power+events[n-2].power)/2;
     if(Math.abs(u-v)>.08*(u+v))return {events,p:half*2,root:u>v?c:b,certainty:.26};
    }
   }
  }
  return {events,p:0,root:0,certainty:0};
 }
 return {reset,restart,feed,read,trace,threshold,canBridge,get epoch(){return epoch},get reason(){return reason}};
})();

// Spectrum.processAudio / paintAudio: no canvas, animation assets or media metadata.
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi));
 const accents=[1,.79,.91,.79];

let loud=-Infinity;
const music=(()=>{
 let shown=false,due=Infinity,epoch=Tempo.epoch,lastSound=-Infinity;
 let lastPeriod=0,lastGrid=-Infinity;
 function arm(){
  shown=false;due=Infinity;
 }
 function sound(now){
  if(now-lastSound>800&&!Tempo.canBridge(now))arm();
  lastSound=now;
 }
 // Tempo.read already filters weak candidates. Share the same lock edge
 // as the BPM readout, including a fresh clock with the same BPM/title.
 function accent(now,beat){
  if(epoch!==Tempo.epoch){epoch=Tempo.epoch;due=Infinity}
  if(!beat){due=Infinity;return false}
  if(now-lastGrid>12000||lastPeriod&&Math.abs(beat.period/lastPeriod-1)>.09)arm();
  lastPeriod=beat.period;
  lastGrid=now;
  if(shown)return false;
  if(!Number.isFinite(due))due=now+beat.period*((1-beat.phase)%1);
  if(now+8<due)return false;
  shown=true;return true;
 }

 return {arm,sound,accent};
})();
function reset(){
 Tempo.reset();music.arm();loud=-Infinity;
}
function frame({bins,time:now}){
 if(!bins||bins.length!==128||!Number.isFinite(now))return;
 let max=0;
 for(let i=0;i<64;i++){
  const a=bins[i],b=bins[i+64];
  const level=((Number.isFinite(a)?clamp(a,0,32):0)+(Number.isFinite(b)?clamp(b,0,32):0))*.5;
  max=Math.max(max,level*(1+.025*i));
 }
 const threshold=Tempo.threshold();
 if(max<threshold&&!Number.isFinite(loud))return;
 if(max>=threshold){loud=now;music.sound(now)}
 Tempo.feed(bins,now);
}
function read(now){
 if(!Number.isFinite(loud))return null;
 if(now-loud>850&&!Tempo.canBridge(now)){reset();return null}
 const beat=Tempo.read(now);
 const grid=beat&&Score.grid(beat);
 const accent=!beat?.coast&&music.accent(now,grid);
 if(!beat)return null;
 // Display the detected BPM. Drive the character from the normalized four-beat grid.
 return {...grid,rawBpm:beat.bpm,gridId:beat.gridId,accent,coast:beat.coast};
}
return {frame,read,reset,accents};
}

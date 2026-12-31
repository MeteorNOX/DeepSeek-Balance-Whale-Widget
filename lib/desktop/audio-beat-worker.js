// Wallpaper Engine supplies two sets of 64 low-to-high spectrum levels.
// The desktop loopback supplies PCM. Only spectrum frames leave this node.
class WhaleBands {
  constructor(rate,emit) {
    this.rate=rate
    this.emit=emit
    this.size=rate>64000?4096:2048
    const n=this.size
    this.buf=[new Float32Array(n),new Float32Array(n)]
    this.re=new Float32Array(n)
    this.im=new Float32Array(n)
    this.cos=new Float32Array(n/2)
    this.sin=new Float32Array(n/2)
    this.reverse=new Uint16Array(n)
    this.window=new Float32Array(n)
    for(let i=0;i<n;i++) {
      const angle=2*Math.PI*i/n
      this.window[i]=.5-.5*Math.cos(angle)
      if(i<n/2) { this.cos[i]=Math.cos(angle); this.sin[i]=-Math.sin(angle) }
      this.reverse[i]=(this.reverse[i>>1]>>1)|((i&1)*(n>>1))
    }
    // Keep the first few bands narrow enough to separate kick and bass.
    const limit=Math.min(20000,rate/2)
    this.edges=Array.from({length:65},(_,i)=>
      Math.max(1,Math.round((40*i+(limit-2560)*(i/64)**3)*n/rate)))
    this.cursor=this.elapsed=0
  }
  spectrum(samples,out,offset) {
    const {size:n,reverse,re,im,cos,sin,edges}=this
    im.fill(0)
    for(let i=0;i<n;i++) re[reverse[i]]=samples[(this.cursor+i)&(n-1)]*this.window[i]
    for(let width=2;width<=n;width*=2) {
      const half=width/2,step=n/width
      for(let base=0;base<n;base+=width) {
        for(let i=base,k=0;i<base+half;i++,k+=step) {
          const j=i+half
          const x=re[j]*cos[k]-im[j]*sin[k],y=re[j]*sin[k]+im[j]*cos[k]
          re[j]=re[i]-x; im[j]=im[i]-y
          re[i]+=x; im[i]+=y
        }
      }
    }
    for(let band=0;band<64;band++) {
      let energy=0
      for(let k=edges[band];k<edges[band+1];k++) energy+=re[k]*re[k]+im[k]*im[k]
      out[offset+band]=Math.sqrt(energy)*4/n
    }
  }
  push(left,startMs,right=left) {
    const {buf,size,rate}=this
    for(let i=0;i<left.length;i++) {
      buf[0][this.cursor]=left[i]
      buf[1][this.cursor]=right[i]
      this.cursor=(this.cursor+1)&(size-1)
      this.elapsed+=30
      if(this.elapsed<rate) continue
      this.elapsed-=rate
      const bins=new Float32Array(128)
      this.spectrum(buf[0],bins,0)
      if(left===right) bins.copyWithin(64,0,64)
      else this.spectrum(buf[1],bins,64)
      // Timestamp the centre of the Hann window, in the same timebase as the press.
      this.emit({time:startMs+(i+1-size/2)*1000/rate,bins})
    }
  }
}
if(typeof registerProcessor==='function') {
  registerProcessor('whale-bands',class extends AudioWorkletProcessor {
    constructor() {
      super()
      this.bands=new WhaleBands(sampleRate,frame=>this.port.postMessage(frame,[frame.bins.buffer]))
    }
    process(inputs) {
      const [left,right]=inputs[0]
      if(left) this.bands.push(left,currentTime*1000,right)
      return true
    }
  })
} else window.WhaleBands=WhaleBands

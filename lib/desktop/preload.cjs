const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('whalePet',{
  send(name,value) {
    if (['track','drag','interactive','exit','ready','notice','openLink'].includes(name)) ipcRenderer.send('pet:'+name,value)
  },
  on(name,fn) {
    if (['display','cursor','windows','home','hands','released'].includes(name)) ipcRenderer.on('pet:'+name,(_,v)=>fn(v))
  }
})

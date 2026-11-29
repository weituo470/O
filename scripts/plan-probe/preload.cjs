const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('oProbe',{call:(op,id)=>ipcRenderer.invoke('o:plan-probe',op,id)});

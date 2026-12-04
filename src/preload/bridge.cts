import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '../shared/desktop.js';

// Sandboxed preload does not load local JS modules. Keep a narrow allowlist
// of named operations; renderer cannot open directories or choose IPC channels.
const bridge: DesktopBridge = {
  openLoops: (command) => ipcRenderer.invoke('all:open-loops', command),
  openLoopCount: () => ipcRenderer.invoke('all:open-loops',{op:'count'}),
  getWorkspaceStatus: () => ipcRenderer.invoke('all:workspace-status'),
  refreshDirectory: () => ipcRenderer.invoke('all:refresh-directory'),
  searchTitles: (query) => ipcRenderer.invoke('all:search-titles', query),
  workItems: (command) => ipcRenderer.invoke('all:work-items', command),
  continueItem: (id, action) => ipcRenderer.invoke('all:continue-item', id, action),
  hand: (command) => ipcRenderer.invoke('all:hand', command),
  review: (command) => ipcRenderer.invoke('all:review', command),
  sourcePermissions: (command) => ipcRenderer.invoke('all:sources-permission', command),
  onHandRequested: (listener) => {
    const event = () => listener();
    ipcRenderer.on('all:hand-requested', event);
    return () => ipcRenderer.removeListener('all:hand-requested', event);
  },
  flow: () => ipcRenderer.invoke('all:flow'),
  returnSuggestions: (command) => ipcRenderer.invoke('all:return-suggestions', command),
  continueSession: (ref, action) => ipcRenderer.invoke('all:continue-session', ref, action),
  setFlowTrack: (ref, track) => ipcRenderer.invoke('all:set-flow-track', ref, track),
  steward: (command) => ipcRenderer.invoke('all:steward', command),
  onStewardFocus: (listener) => {
    const event = () => listener();
    ipcRenderer.on('all:steward-focus', event);
    return () => ipcRenderer.removeListener('all:steward-focus', event);
  },
  onStewardChanged: (listener) => {
    const event = () => listener();
    ipcRenderer.on('all:steward-changed', event);
    return () => ipcRenderer.removeListener('all:steward-changed', event);
  },
  settlements:(command)=>ipcRenderer.invoke('all:task-settlements',command),
  dispatch:(command)=>ipcRenderer.invoke('all:steward-dispatch',command),
  broadcast:(command)=>ipcRenderer.invoke('o:steward-broadcast',command),
  grokSetup:(op)=>ipcRenderer.invoke('o:grok-setup',op),
  stewardIntent:(text)=>ipcRenderer.invoke('o:steward-intent',text),
  desktopTask:(command)=>ipcRenderer.invoke('o:desktop-task',command),
};
contextBridge.exposeInMainWorld('allDesktop', bridge);

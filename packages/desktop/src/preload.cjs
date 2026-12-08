'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const desktopApi = Object.freeze({
  isDesktop: true,
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('liora:minimize'),
  close: () => ipcRenderer.invoke('liora:close'),
  setFloatingMode: (enabled) => ipcRenderer.invoke('liora:set-floating', Boolean(enabled)),
  startOrbDrag: () => ipcRenderer.invoke('liora:orb-drag-start'),
  moveOrbBy: (dx, dy) => ipcRenderer.send('liora:orb-drag-move', dx, dy),
  endOrbDrag: () => ipcRenderer.invoke('liora:orb-drag-end'),
  captureScreenFrame: () => ipcRenderer.invoke('liora:capture-screen'),
  onDockState: (cb) => {
    if (typeof cb !== 'function') {
      return () => {};
    }
    const listener = (_event, payload) => {
      cb(payload);
    };
    ipcRenderer.on('liora:dock-state', listener);
    return () => {
      ipcRenderer.removeListener('liora:dock-state', listener);
    };
  },
});

contextBridge.exposeInMainWorld('lioraDesktop', desktopApi);

const markDesktopDocument = () => {
  const root = document.documentElement;
  if (root) {
    root.classList.add('is-desktop', 'desktop');
  }
};

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', markDesktopDocument, { once: true });
} else {
  markDesktopDocument();
}

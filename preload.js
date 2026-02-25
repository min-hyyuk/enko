const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 화면 영역 캡처
  captureScreenRegion: (regionRect) =>
    ipcRenderer.invoke('capture-screen-region', regionRect),

  // OCR (메인 프로세스에서 실행)
  ocrInit: (lang) =>
    ipcRenderer.invoke('ocr-init', lang),

  ocrRecognize: (imageDataUrl) =>
    ipcRenderer.invoke('ocr-recognize', imageDataUrl),

  onOcrProgress: (callback) =>
    ipcRenderer.on('ocr-progress', (event, data) => callback(data)),

  // 번역
  translateText: (text, fromLang, toLang) =>
    ipcRenderer.invoke('translate-text', text, fromLang, toLang),

  // 창 정보
  getWindowBounds: () =>
    ipcRenderer.invoke('get-window-bounds'),

  getScaleFactor: () =>
    ipcRenderer.invoke('get-scale-factor'),

  // 수동 캡처 트리거 (글로벌 단축키)
  onTriggerCapture: (callback) =>
    ipcRenderer.on('trigger-capture', callback),

  // 창 컨트롤
  windowMinimize: () => ipcRenderer.send('window-minimize'),
  windowMaximize: () => ipcRenderer.send('window-maximize'),
  windowClose: () => ipcRenderer.send('window-close'),
});

const { app, BrowserWindow, desktopCapturer, ipcMain, screen, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const Tesseract = require('tesseract.js');

// 패키징 모드에서 에러 로그를 파일로 저장
const logFile = path.join(app.getPath('userData'), 'debug.log');
function logToFile(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(logFile, line); } catch (e) {}
}
process.on('uncaughtException', (err) => {
  logToFile(`UNCAUGHT: ${err.stack || err}`);
  dialog.showErrorBox('Error', err.message);
});
process.on('unhandledRejection', (reason) => {
  logToFile(`UNHANDLED: ${reason}`);
});

// Windows에서 투명 창이 렌더링되려면 하드웨어 가속 비활성화 필요
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('enable-transparent-visuals');
app.commandLine.appendSwitch('disable-gpu');

let mainWindow;
let ocrWorker = null;
let ocrCurrentLang = null;

// ── OCR 워커 초기화 (메인 프로세스에서 Node.js worker_threads 사용) ──
async function initOCRWorker(lang) {
  if (ocrWorker && ocrCurrentLang === lang) return;
  if (ocrWorker) {
    await ocrWorker.terminate();
  }
  console.log(`OCR 워커 초기화: ${lang}`);
  // 패키징 후: process.resourcesPath/tessdata, 개발 모드: __dirname/tessdata
  const tessdataPath = app.isPackaged
    ? path.join(process.resourcesPath, 'tessdata')
    : path.join(__dirname, 'tessdata');
  ocrWorker = await Tesseract.createWorker(lang, 1, {
    langPath: tessdataPath,
    cachePath: tessdataPath,
    gzip: false,
    logger: (m) => {
      if (m.status && mainWindow) {
        mainWindow.webContents.send('ocr-progress', {
          status: m.status,
          progress: m.progress || 0
        });
      }
    }
  });
  ocrCurrentLang = lang;
  console.log(`OCR 워커 준비 완료: ${lang}`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 450,
    height: 550,
    x: 100,
    y: 100,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: false,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    }
  });

  mainWindow.once('ready-to-show', () => {
    logToFile('ready-to-show fired');
    mainWindow.show();
  });

  mainWindow.webContents.on('did-fail-load', (event, code, desc) => {
    logToFile(`did-fail-load: ${code} ${desc}`);
  });

  mainWindow.loadFile('renderer/index.html').then(() => {
    logToFile('loadFile success');
  }).catch((err) => {
    logToFile(`loadFile error: ${err}`);
  });

  // 개발 모드: 렌더러 콘솔 로그를 메인 프로세스로 전달
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    const levels = ['LOG', 'WARN', 'ERROR'];
    console.log(`[Renderer ${levels[level] || level}] ${message}`);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── IPC: 화면 영역 캡처 ──
ipcMain.handle('capture-screen-region', async (event, regionRect) => {
  try {
    const centerPoint = {
      x: regionRect.x + regionRect.width / 2,
      y: regionRect.y + regionRect.height / 2
    };
    const targetDisplay = screen.getDisplayNearestPoint(centerPoint);
    const scaleFactor = targetDisplay.scaleFactor;

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(targetDisplay.size.width * scaleFactor),
        height: Math.round(targetDisplay.size.height * scaleFactor)
      }
    });

    if (sources.length === 0) return null;

    const source = sources.find(s => s.display_id === String(targetDisplay.id)) || sources[0];
    const fullImage = source.thumbnail;

    const relativeX = regionRect.x - targetDisplay.bounds.x;
    const relativeY = regionRect.y - targetDisplay.bounds.y;

    const cropRect = {
      x: Math.max(0, Math.round(relativeX * scaleFactor)),
      y: Math.max(0, Math.round(relativeY * scaleFactor)),
      width: Math.round(regionRect.width * scaleFactor),
      height: Math.round(regionRect.height * scaleFactor)
    };

    const imgSize = fullImage.getSize();
    cropRect.width = Math.min(cropRect.width, imgSize.width - cropRect.x);
    cropRect.height = Math.min(cropRect.height, imgSize.height - cropRect.y);

    if (cropRect.width <= 0 || cropRect.height <= 0) return null;

    const cropped = fullImage.crop(cropRect);
    return cropped.toDataURL();
  } catch (err) {
    console.error('Screen capture error:', err);
    return null;
  }
});

// ── IPC: OCR 초기화 ──
ipcMain.handle('ocr-init', async (event, lang) => {
  try {
    await initOCRWorker(lang);
    return { success: true };
  } catch (err) {
    console.error('OCR init error:', err);
    return { success: false, error: err.message };
  }
});

// ── IPC: OCR 인식 ──
ipcMain.handle('ocr-recognize', async (event, imageDataUrl) => {
  try {
    if (!ocrWorker) {
      throw new Error('OCR worker not initialized');
    }
    const { data } = await ocrWorker.recognize(imageDataUrl);
    return { text: data.text, confidence: data.confidence };
  } catch (err) {
    console.error('OCR recognize error:', err);
    return { text: '', confidence: 0, error: err.message };
  }
});

// ── IPC: 번역 ──
let translateFn = null;

ipcMain.handle('translate-text', async (event, text, fromLang, toLang) => {
  try {
    if (!translateFn) {
      const mod = await import('google-translate-api-x');
      translateFn = mod.default || mod.translate;
    }
    const MAX_LEN = 4500;

    if (text.length <= MAX_LEN) {
      const res = await translateFn(text, { from: fromLang || 'auto', to: toLang || 'ko' });
      return { text: res.text, detectedLang: res.from?.language?.iso || fromLang };
    }

    const chunks = [];
    for (let i = 0; i < text.length; i += MAX_LEN) {
      chunks.push(text.slice(i, i + MAX_LEN));
    }
    const results = [];
    let detectedLang = fromLang;
    for (const chunk of chunks) {
      const res = await translateFn(chunk, { from: fromLang || 'auto', to: toLang || 'ko' });
      results.push(res.text);
      if (!detectedLang || detectedLang === 'auto') {
        detectedLang = res.from?.language?.iso || 'unknown';
      }
    }
    return { text: results.join(' '), detectedLang };
  } catch (err) {
    console.error('Translation error:', err);
    throw new Error(err.message || 'Translation failed');
  }
});

// ── IPC: 창 위치/크기 ──
ipcMain.handle('get-window-bounds', () => {
  if (!mainWindow) return null;
  return mainWindow.getBounds();
});

ipcMain.handle('get-scale-factor', () => {
  return screen.getPrimaryDisplay().scaleFactor;
});

// ── IPC: 창 컨트롤 ──
ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});

// ── 앱 생명주기 ──
app.whenReady().then(() => {
  logToFile(`app ready, isPackaged=${app.isPackaged}, __dirname=${__dirname}`);
  // Windows에서 enable-transparent-visuals 초기화에 딜레이 필요
  setTimeout(() => {
    createWindow();
  }, 500);

  globalShortcut.register('CommandOrControl+Shift+T', () => {
    if (mainWindow) {
      mainWindow.webContents.send('trigger-capture');
    }
  });
});

app.on('window-all-closed', () => {
  if (ocrWorker) ocrWorker.terminate();
  app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

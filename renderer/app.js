// ═══════════════════════════════════════════════════════
//  Screen Translator - Renderer Process
//  폴링 엔진 + 이미지 해시 비교 + UI 업데이트
//  OCR과 번역은 메인 프로세스에서 IPC로 처리
// ═══════════════════════════════════════════════════════

// ── DOM 요소 ──
const btnMinimize = document.getElementById('btn-minimize');
const btnMaximize = document.getElementById('btn-maximize');
const btnClose = document.getElementById('btn-close');
const btnAuto = document.getElementById('btn-auto');
const autoDot = document.getElementById('auto-dot');
const autoLabel = document.getElementById('auto-label');
const btnCapture = document.getElementById('btn-capture');
const statusText = document.getElementById('status-text');
const sourceLangSelect = document.getElementById('source-lang');
const targetLangSelect = document.getElementById('target-lang');
const resultContent = document.getElementById('result-content');
const detectedLangEl = document.getElementById('detected-lang');
const btnCopy = document.getElementById('btn-copy');
const btnToggleOriginal = document.getElementById('btn-toggle-original');
const originalTextEl = document.getElementById('original-text');
const magnifierHint = document.getElementById('magnifier-hint');
const magnifierArea = document.getElementById('magnifier-area');

// ── 창 컨트롤 ──
btnMinimize.addEventListener('click', () => window.electronAPI.windowMinimize());
btnMaximize.addEventListener('click', () => window.electronAPI.windowMaximize());
btnClose.addEventListener('click', () => window.electronAPI.windowClose());

// ── OCR 언어 → 번역 언어 매핑 ──
const ocrToTranslateLang = {
  'eng': 'en',
  'rus': 'ru',
  'chi_sim': 'zh-CN',
  'jpn': 'ja',
  'deu': 'de',
  'fra': 'fr',
  'kor': 'ko'
};

// ═══════════════════════════════════════════════════════
//  이미지 해시 계산 (8x8 축소 → 64비트 perceptual hash)
// ═══════════════════════════════════════════════════════
function computeImageHash(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 8;
      canvas.height = 8;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 8, 8);
      const pixels = ctx.getImageData(0, 0, 8, 8).data;

      let totalGray = 0;
      const grays = [];
      for (let i = 0; i < pixels.length; i += 4) {
        const gray = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
        grays.push(gray);
        totalGray += gray;
      }
      const avg = totalGray / 64;
      let hash = '';
      for (const g of grays) {
        hash += g >= avg ? '1' : '0';
      }
      resolve(hash);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

// ═══════════════════════════════════════════════════════
//  이미지 해시 유사도 (Hamming distance)
// ═══════════════════════════════════════════════════════
function hashSimilarity(hash1, hash2) {
  if (!hash1 || !hash2 || hash1.length !== hash2.length) return 0;
  let same = 0;
  for (let i = 0; i < hash1.length; i++) {
    if (hash1[i] === hash2[i]) same++;
  }
  return same / hash1.length;
}

// ═══════════════════════════════════════════════════════
//  TranslationEngine - 자동 감지 폴링 루프
//  OCR/번역은 IPC로 메인 프로세스에 요청
// ═══════════════════════════════════════════════════════
class TranslationEngine {
  constructor() {
    this.isRunning = false;
    this.pollIntervalMs = 1500;
    this.previousHash = null;
    this.previousText = null;
    this.isProcessing = false;
    this.ocrReady = false;
    this.timerId = null;
    this.noChangeCount = 0;
    this.titleBarHeight = 36;
  }

  getOCRLang() {
    const val = sourceLangSelect.value;
    if (val === 'auto') return 'eng';
    return val;
  }

  async initOCR() {
    const lang = this.getOCRLang();
    setStatus('OCR 엔진 로딩중...', 'processing');
    const result = await window.electronAPI.ocrInit(lang);
    if (result.success) {
      this.ocrReady = true;
      setStatus('대기중', '');
    } else {
      setStatus('OCR 초기화 실패: ' + result.error, 'error');
    }
  }

  async start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.previousHash = null;
    this.previousText = null;
    this.noChangeCount = 0;
    if (!this.ocrReady) {
      await this.initOCR();
    }
    if (this.ocrReady) {
      this.poll();
    }
  }

  stop() {
    this.isRunning = false;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    setStatus('대기중', '');
  }

  async poll() {
    if (!this.isRunning) return;

    if (!this.isProcessing) {
      this.isProcessing = true;
      try {
        await this.captureAndProcess();
      } catch (err) {
        console.error('Poll cycle error:', err);
        setStatus('오류: ' + err.message, 'error');
      } finally {
        this.isProcessing = false;
      }
    }

    if (!this.isRunning) return;

    let interval = this.pollIntervalMs;
    if (this.noChangeCount > 10) {
      interval = 3000;
    } else if (this.noChangeCount > 5) {
      interval = 2500;
    }

    this.timerId = setTimeout(() => this.poll(), interval);
  }

  async captureAndProcess() {
    // 1. 돋보기 영역의 화면 좌표 계산
    const bounds = await window.electronAPI.getWindowBounds();
    if (!bounds) return;

    const magnifierRect = magnifierArea.getBoundingClientRect();
    const regionRect = {
      x: bounds.x,
      y: bounds.y + this.titleBarHeight,
      width: bounds.width,
      height: magnifierRect.height
    };

    // 2. 화면 캡처
    setStatus('캡처중...', 'processing');
    const dataUrl = await window.electronAPI.captureScreenRegion(regionRect);
    if (!dataUrl) {
      setStatus('캡처 실패', 'error');
      return;
    }

    // 3. 이미지 해시 비교
    const hash = await computeImageHash(dataUrl);
    if (hash && this.previousHash) {
      const similarity = hashSimilarity(hash, this.previousHash);
      if (similarity > 0.90) {
        this.noChangeCount++;
        setStatus('변화 없음 (대기중)', '');
        return;
      }
    }
    this.previousHash = hash;
    this.noChangeCount = 0;

    // 4. OCR 실행 (메인 프로세스에서)
    setStatus('텍스트 인식중...', 'processing');
    const ocrResult = await window.electronAPI.ocrRecognize(dataUrl);

    if (ocrResult.error) {
      setStatus('OCR 오류: ' + ocrResult.error, 'error');
      return;
    }

    if (!ocrResult.text || ocrResult.text.trim().length === 0) {
      setStatus('텍스트 없음', '');
      return;
    }

    if (ocrResult.confidence < 20) {
      setStatus('인식 어려움 (신뢰도 낮음)', 'error');
      return;
    }

    const cleanText = ocrResult.text.trim();

    // 5. 이전 텍스트와 비교
    if (cleanText === this.previousText) {
      setStatus('번역 완료', 'done');
      return;
    }
    this.previousText = cleanText;

    // 6. 번역
    setStatus('번역중...', 'processing');
    const targetLang = targetLangSelect.value;
    const sourceLang = sourceLangSelect.value === 'auto'
      ? 'auto'
      : (ocrToTranslateLang[sourceLangSelect.value] || 'auto');

    try {
      const result = await window.electronAPI.translateText(cleanText, sourceLang, targetLang);

      resultContent.innerHTML = '';
      resultContent.textContent = result.text;
      originalTextEl.textContent = cleanText;

      if (result.detectedLang && result.detectedLang !== 'auto') {
        detectedLangEl.textContent = `감지: ${result.detectedLang}`;
      }

      magnifierHint.classList.add('hidden');
      setStatus('번역 완료', 'done');
    } catch (err) {
      setStatus('번역 실패: ' + err.message, 'error');
    }
  }

  async captureOnce() {
    if (this.isProcessing) return;
    this.isProcessing = true;
    this.previousHash = null;
    this.previousText = null;
    try {
      await this.captureAndProcess();
    } catch (err) {
      console.error('Manual capture error:', err);
      setStatus('오류: ' + err.message, 'error');
    } finally {
      this.isProcessing = false;
    }
  }
}

// ═══════════════════════════════════════════════════════
//  UI 업데이트 함수들
// ═══════════════════════════════════════════════════════
function setStatus(text, type) {
  statusText.textContent = text;
  statusText.className = 'status';
  if (type) {
    statusText.classList.add(type);
  }
  if (type === 'processing') {
    statusText.innerHTML = `<span class="spinner"></span>${text}`;
  }
}

// ═══════════════════════════════════════════════════════
//  초기화
// ═══════════════════════════════════════════════════════
const engine = new TranslationEngine();
let autoMode = false;

// OCR 진행 상황 수신 (메인 프로세스에서 전달)
window.electronAPI.onOcrProgress((data) => {
  const pct = Math.round(data.progress * 100);
  setStatus(`OCR: ${data.status} (${pct}%)`, 'processing');
});

// 자동 모드 토글
btnAuto.addEventListener('click', async () => {
  autoMode = !autoMode;
  btnAuto.classList.toggle('active', autoMode);
  autoLabel.textContent = autoMode ? '자동 감지 ON' : '자동 감지 OFF';

  if (autoMode) {
    await engine.start();
  } else {
    engine.stop();
  }
});

// 수동 캡처 버튼
btnCapture.addEventListener('click', async () => {
  if (!engine.ocrReady) {
    await engine.initOCR();
  }
  btnCapture.disabled = true;
  await engine.captureOnce();
  btnCapture.disabled = false;
});

// 글로벌 단축키
window.electronAPI.onTriggerCapture(async () => {
  if (!engine.ocrReady) {
    await engine.initOCR();
  }
  await engine.captureOnce();
});

// 복사 버튼
btnCopy.addEventListener('click', () => {
  const text = resultContent.textContent;
  if (text && !text.includes('여기에 번역 결과가')) {
    navigator.clipboard.writeText(text).then(() => {
      const origText = btnCopy.innerHTML;
      btnCopy.textContent = '복사됨!';
      setTimeout(() => { btnCopy.innerHTML = origText; }, 1500);
    });
  }
});

// 원문 보기 토글
btnToggleOriginal.addEventListener('click', () => {
  const isHidden = originalTextEl.style.display === 'none';
  originalTextEl.style.display = isHidden ? 'block' : 'none';
  btnToggleOriginal.textContent = isHidden ? '원문 숨기기' : '원문 보기';
});

// OCR 언어 변경
sourceLangSelect.addEventListener('change', async () => {
  if (engine.ocrReady) {
    const newLang = engine.getOCRLang();
    setStatus('OCR 언어 변경중...', 'processing');
    await window.electronAPI.ocrInit(newLang);
    engine.previousHash = null;
    engine.previousText = null;
    setStatus('대기중', '');
  }
});

// 창 위치/크기 저장
function saveWindowState() {
  window.electronAPI.getWindowBounds().then(bounds => {
    if (bounds) {
      localStorage.setItem('windowBounds', JSON.stringify(bounds));
    }
  });
}
setInterval(saveWindowState, 3000);

console.log('Screen Translator loaded');
setStatus('대기중', '');

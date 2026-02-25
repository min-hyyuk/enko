// OCR 언어 데이터 다운로드 스크립트
// 사용법: npm run setup
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TESSDATA_DIR = path.join(__dirname, 'tessdata');
const BASE_URL = 'https://tessdata.projectnaptha.com/4.0.0';

const languages = {
  'eng': 'English',
};

async function download(lang) {
  const url = `${BASE_URL}/${lang}.traineddata.gz`;
  const outPath = path.join(TESSDATA_DIR, `${lang}.traineddata`);

  if (fs.existsSync(outPath)) {
    console.log(`  [skip] ${lang} - already exists`);
    return;
  }

  return new Promise((resolve, reject) => {
    console.log(`  [download] ${lang} (${languages[lang]})...`);
    https.get(url, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        https.get(res.headers.location, (res2) => {
          const gunzip = zlib.createGunzip();
          const file = fs.createWriteStream(outPath);
          res2.pipe(gunzip).pipe(file);
          file.on('finish', () => { file.close(); console.log(`  [done] ${lang}`); resolve(); });
        }).on('error', reject);
        return;
      }
      const gunzip = zlib.createGunzip();
      const file = fs.createWriteStream(outPath);
      res.pipe(gunzip).pipe(file);
      file.on('finish', () => { file.close(); console.log(`  [done] ${lang}`); resolve(); });
    }).on('error', reject);
  });
}

async function main() {
  console.log('OCR 언어 데이터 다운로드');
  console.log('========================');

  if (!fs.existsSync(TESSDATA_DIR)) {
    fs.mkdirSync(TESSDATA_DIR, { recursive: true });
  }

  for (const lang of Object.keys(languages)) {
    await download(lang);
  }

  console.log('\n완료! npm start로 앱을 실행하세요.');
}

main().catch(console.error);

// Electron 실행 헬퍼
// npx가 ELECTRON_RUN_AS_NODE=1을 설정하는 문제를 우회
const { spawn } = require('child_process');
const path = require('path');

const electronPath = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
const appPath = __dirname;

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [appPath], {
  stdio: 'inherit',
  env: env,
  windowsHide: false
});

child.on('close', (code) => {
  process.exit(code || 0);
});

process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));

/**
 * Windows x64 桌面版打包——免下载手工装配。
 *
 * electron-packager 在本机抽取 zip 阶段静默退出（调试日志停在 Extracting，
 * 进程以 0 码结束），不折腾它了：运行时就是 electron.exe + 我们的应用目录，
 * 直接拷贝装配，秒级完成、完全确定。
 *
 *   node scripts/pack-win.cjs
 *
 * 产物结构（Electron 约定 resources/app 为应用目录）：
 *   release/dspark-monitor-win32-x64/
 *     dspark-monitor.exe        ← electron.exe 改名（位置无关，随 exe 定位 resources）
 *     *.dll / icudtl.dat ...    ← Chromium 内核
 *     resources/app/            ← package.json + electron/ + server/ + config/ + dist/
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const OUT = path.join(ROOT, 'release', 'dspark-monitor-win32-x64');
const APP_DIR = path.join(OUT, 'resources', 'app');

// 应用目录内容：运行时真正需要的部分
const APP_ENTRIES = ['electron', 'server', 'config', 'dist'];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.endsWith('.asar')) continue; // 默认演示应用，我们自带 resources/app，跳过
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

if (!fs.existsSync(path.join(ELECTRON_DIST, 'electron.exe'))) {
  console.error('未找到 Electron 二进制，请先安装依赖：npm install');
  process.exit(1);
}

console.log('清理旧产物…');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

console.log('拷贝 Chromium 内核（electron/dist）…');
copyDir(ELECTRON_DIST, OUT);

console.log('重命名主程序 dspark-monitor.exe…');
fs.renameSync(path.join(OUT, 'electron.exe'), path.join(OUT, 'dspark-monitor.exe'));

console.log('装配应用目录 resources/app…');
fs.mkdirSync(APP_DIR, { recursive: true });
for (const entry of APP_ENTRIES) {
  copyDir(path.join(ROOT, entry), path.join(APP_DIR, entry));
}
// 打包版 package.json：指向桌面壳入口（保留运行时读取 name/version）
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(APP_DIR, 'package.json'), JSON.stringify({
  name: 'dspark-monitor',
  version: pkg.version,
  description: 'DGX Spark Cluster 监控控制台（桌面版）',
  main: 'electron/main.cjs',
}, null, 2));

// 启动批处理：双击即用（纯 ASCII，避免 cmd 代码页问题；
// 显式清空 ELECTRON_RUN_AS_NODE——从注入了该变量的工具链里启动时也能正常工作）
fs.writeFileSync(path.join(OUT, 'start.bat'), [
  '@echo off',
  'cd /d "%~dp0"',
  'set ELECTRON_RUN_AS_NODE=',
  'start "" "dspark-monitor.exe"',
  '',
].join('\r\n'));

const size = (() => {
  let total = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  walk(OUT);
  return (total / 1024 / 1024).toFixed(0);
})();
console.log(`打包完成：${OUT}（${size} MB）`);
console.log('双击 dspark-monitor.exe 即可运行（免装 Node，内含网关与静态服务器）。');

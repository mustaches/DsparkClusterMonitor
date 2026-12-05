/**
 * Linux 桌面版打包（x64 / ARM64）——免 electron-packager，手工装配。
 *
 * 本机 node_modules 里只有宿主平台（win32）的 Electron 内核，跨平台打包需要
 * 从 npmmirror 镜像下载对应架构的内核 zip，解压后与应用目录装配。
 *
 *   node scripts/pack-linux.cjs            # 两个架构都打
 *   node scripts/pack-linux.cjs arm64      # 只打 ARM64（如 DGX Spark 本机）
 *   node scripts/pack-linux.cjs x64        # 只打 x64
 *
 * 产物：release/dspark-monitor-linux-<arch>/dspark-monitor（ELF，chmod +x 后运行）
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT_BASE = path.join(ROOT, 'release');
const CACHE = path.join(OUT_BASE, '.cache');
const ELECTRON_VERSION = require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;
const MIRROR = process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron';
const APP_ENTRIES = ['electron', 'server', 'config', 'dist'];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.endsWith('.asar')) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** 下载并解压对应架构的 Electron 内核；返回解压目录 */
function ensureDist(arch) {
  const zipName = `electron-v${ELECTRON_VERSION}-linux-${arch}.zip`;
  const zipPath = path.join(CACHE, zipName);
  const distDir = path.join(CACHE, `dist-linux-${arch}`);
  if (!fs.existsSync(zipPath)) {
    fs.mkdirSync(CACHE, { recursive: true });
    const url = `${MIRROR}/${ELECTRON_VERSION}/${zipName}`;
    console.log(`下载内核：${url}`);
    execFileSync('curl', ['-fSL', '-o', zipPath, url], { stdio: 'inherit' });
  }
  if (!fs.existsSync(path.join(distDir, 'electron'))) {
    console.log(`解压 ${zipName} …`);
    fs.rmSync(distDir, { recursive: true, force: true });
    fs.mkdirSync(distDir, { recursive: true });
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force '${zipPath}' '${distDir}'`], { stdio: 'inherit' });
  }
  return distDir;
}

function pack(arch) {
  const distDir = ensureDist(arch);
  const out = path.join(OUT_BASE, `dspark-monitor-linux-${arch}`);
  console.log(`\n==> 装配 dspark-monitor-linux-${arch}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  console.log('拷贝 Chromium 内核…');
  copyDir(distDir, out);

  console.log('重命名主程序 dspark-monitor…');
  fs.renameSync(path.join(out, 'electron'), path.join(out, 'dspark-monitor'));

  console.log('装配应用目录 resources/app…');
  const appDir = path.join(out, 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  for (const entry of APP_ENTRIES) copyDir(path.join(ROOT, entry), path.join(appDir, entry));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
    name: 'dspark-monitor',
    version: pkg.version,
    description: 'DGX Spark Cluster 监控控制台（桌面版）',
    main: 'electron/main.cjs',
  }, null, 2));

  // Linux 启动脚本：./start.sh（LF；DISPLAY 缺失时给出明确提示）
  const startSh = `#!/usr/bin/env bash
# DGX Spark 监控控制台 · Linux 启动脚本
cd "$(dirname "$0")"
if [ -z "$DISPLAY" ] && [ -z "$WAYLAND_DISPLAY" ]; then
  echo "未检测到图形环境（DISPLAY / WAYLAND_DISPLAY 为空）。"
  echo "桌面版需要 X11/Wayland；无桌面服务器请改用 systemd 网关方案 + 浏览器。"
  exit 1
fi
exec ./dspark-monitor --no-sandbox "$@"
`;
  fs.writeFileSync(path.join(out, 'start.sh'), startSh);

  // Linux 启动说明与桌面入口
  fs.writeFileSync(path.join(out, 'README.txt'), [
    'DGX Spark Cluster 监控控制台 · Linux 桌面版',
    '',
    `架构：${arch} · Electron v${ELECTRON_VERSION}`,
    '',
    '运行：',
    '  chmod +x dspark-monitor start.sh && ./start.sh',
    '',
    '需要桌面环境（X11/Wayland）。无桌面的服务器请改用 deploy/gateway 的',
    'systemd 网关方案 + 浏览器访问。',
    '',
    '可选：首次运行如遇 sandbox 报错，加 --no-sandbox（start.sh 已内置）。',
    '',
  ].join('\n'));

  const total = (() => { let t = 0; const w = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else t += fs.statSync(p).size; } }; w(out); return (t / 1024 / 1024).toFixed(0); })();
  console.log(`完成：${out}（${total} MB）`);
}

const archs = process.argv.slice(2);
const targets = archs.length > 0 ? archs : ['x64', 'arm64'];
for (const a of targets) {
  if (!['x64', 'arm64'].includes(a)) { console.error(`未知架构：${a}（支持 x64 / arm64）`); process.exit(1); }
  pack(a);
}

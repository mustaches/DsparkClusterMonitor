/**
 * DGX Spark 监控控制台 · Electron 桌面壳
 *
 * 一个 exe 包含全部运行时：
 *   主进程 = Node 运行时 → 拉起内置网关（server/gateway.mjs，:9000）
 *   + 零依赖静态服务器（server/static.mjs，:8080）→ BrowserWindow 加载页面
 *
 * 开发：   npm run dev（另开终端）→ npm run desktop
 * 打包：   npm run pack:win（输出 release/dspark-monitor-win32-x64/）
 *
 * 与 NetServerWebUI（Flutter + webview_cef）同样的「自带内核」思路：
 * 用户不需要装 Node、不需要跑部署脚本，双击即用。
 */
const electron = require('electron');

// 环境兼容：某些宿主（如运行在 Electron-as-Node 下的工具链）会全局注入
// ELECTRON_RUN_AS_NODE=1，把 `electron .` 变成纯 Node 执行。
// 此时 require('electron') 返回的是二进制路径字符串——用它重新以 GUI 模式拉起自己。
if (typeof electron === 'string') {
  const { spawn } = require('node:child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // stdio 用日志文件：父进程退出后继承的管道句柄会失效
  const out = require('node:fs').openSync(require('node:path').join(require('node:os').tmpdir(), 'dspark-electron.log'), 'a');
  const appDir = require('node:path').join(__dirname, '..');
  // 打包版主程序已改名，require('electron') 返回的可能是旧路径；缺失时退回自身
  const target = require('node:fs').existsSync(electron) ? electron : process.execPath;
  spawn(target, [appDir], { env, cwd: appDir, stdio: ['ignore', out, out], detached: true })
    .on('error', (err) => require('node:fs').writeSync(out, `re-exec 失败: ${err.message}\n`));
  process.exit(0);
}

const { app, BrowserWindow, shell } = electron;
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

// 单实例：重复双击只聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

const GATEWAY_PORT = Number(process.env.GATEWAY_PORT ?? 9000);
const WEB_PORT = Number(process.env.WEB_PORT ?? 8080);
const DATA_MODE = process.env.GATEWAY_DATA_MODE ?? 'real';

/** 端口自适应：首选端口被占用时向后顺延（最多 20 个），三平台桌面版通用 */
function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = require('node:net').createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '0.0.0.0');
  });
}
async function allocPort(preferred, taken = new Set()) {
  for (let p = preferred; p < preferred + 20; p++) {
    if (!taken.has(p) && (await isPortFree(p))) return p;
  }
  console.error(`端口自适应失败：${preferred}-${preferred + 19} 均被占用`);
  return preferred; // 兜底：让子进程报 EADDRINUSE，错误信息最直观
}

/** 应用根目录：开发时是项目根，打包后是 resources/app */
const APP_DIR = app.isPackaged ? path.join(process.resourcesPath, 'app') : app.getAppPath();

const children = [];
let mainWindow = null;

/** 以 Node 模式拉起一个 .mjs 子进程（打包后 process.execPath 是 electron.exe） */
function runNode(script, env) {
  const child = spawn(process.execPath, [path.join(APP_DIR, script)], {
    cwd: APP_DIR,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${path.basename(script)}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${path.basename(script)}] ${d}`));
  child.on('exit', (code) => console.log(`[${script}] exited, code=${code}`));
  children.push(child);
  return child;
}

/** 轮询等待 HTTP 就绪 */
function waitHttp(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const probe = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('error', retry);
      req.on('timeout', () => { req.destroy(); retry(); });
    };
    const retry = () => (Date.now() < deadline ? setTimeout(probe, 300) : resolve(false));
    probe();
  });
}

let currentUrl = `http://127.0.0.1:${WEB_PORT}/`;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'DGX Spark Cluster · 监控控制台',
    backgroundColor: '#0a0e06',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  // 外链（如面板里的 WebUI / SillyTavern 地址）交给系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.loadURL(currentUrl);
}

async function boot() {
  const taken = new Set();
  const gatewayPort = await allocPort(GATEWAY_PORT, taken); taken.add(gatewayPort);
  const webPort = await allocPort(WEB_PORT, taken); taken.add(webPort);
  if (gatewayPort !== GATEWAY_PORT || webPort !== WEB_PORT) {
    console.log(`端口自适应：网关 ${GATEWAY_PORT}→${gatewayPort}，页面 ${WEB_PORT}→${webPort}`);
  }

  runNode('server/gateway.mjs', {
    GATEWAY_DATA_MODE: DATA_MODE,
    ...(process.env.CLUSTER_ID ? { CLUSTER_ID: process.env.CLUSTER_ID } : {}),
    PORT: String(gatewayPort),
  });
  runNode('server/static.mjs', { PORT: String(webPort) });

  const ok = await Promise.all([waitHttp(gatewayPort), waitHttp(webPort)]).then((r) => r.every(Boolean));
  if (!ok) console.warn('内置服务等待超时，仍然尝试打开页面（稍后刷新即可）');
  // 网关端口若偏离构建默认 9000，通过查询参数把真实地址交给前端
  const gwParam = gatewayPort === 9000 ? '' : `?gw=http://127.0.0.1:${gatewayPort}`;
  currentUrl = `http://127.0.0.1:${webPort}/${gwParam}`;
  createWindow();
}

app.on('second-instance', () => {
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
});
app.on('ready', boot);
app.on('window-all-closed', () => {
  for (const c of children) c.kill();
  app.quit();
});
app.on('will-quit', () => { for (const c of children) c.kill(); });

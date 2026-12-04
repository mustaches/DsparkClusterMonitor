/**
 * 零依赖静态文件服务器：托管前端生产构建（dist/）。
 * 三平台（Windows x64 / Linux x64 / Linux ARM64）通用，只需 Node.js >= 18。
 *
 *   npm run build
 *   node server/static.mjs            # 默认 8080 端口
 *   PORT=80 node server/static.mjs
 *
 * SPA 回退：未知路径返回 index.html；/api/* 不回退（避免掩盖网关配置错误）。
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../dist', import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = join(ROOT, path);

  // 防目录穿越
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }

  if (!existsSync(file) || !statSync(file).isFile()) {
    if (url.pathname.startsWith('/api/')) { res.writeHead(404); res.end('{"error":"not found"}'); return; }
    file = join(ROOT, 'index.html'); // SPA 回退
    if (!existsSync(file)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('前端尚未构建：请先运行 npm run build');
      return;
    }
  }

  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=604800',
  });
  createReadStream(file).pipe(res);
});

server.listen(PORT, () => {
  console.log(`[static] DGX Spark Console: http://localhost:${PORT} （根目录 ${ROOT}）`);
});

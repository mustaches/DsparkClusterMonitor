/**
 * 发布包版本归档：把 release/ 下三个平台目录打成带版本号与提交哈希的压缩包。
 *
 *   node scripts/archive-release.cjs            # 按 package.json 版本归档
 *   node scripts/archive-release.cjs 1.2.0      # 指定版本号
 *
 * 产物：release/archive/dspark-monitor-v<version>-<hash>-{win32-x64.zip,linux-x64.tar.gz,linux-arm64.tar.gz}
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const RELEASE = path.join(ROOT, 'release');
const version = process.argv[2] ?? JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
let hash = 'nogit';
try { hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* 非 git 环境 */ }

const ARCHIVE_DIR = path.join(RELEASE, 'archive');
fs.mkdirSync(ARCHIVE_DIR, { recursive: true });

const TARGETS = [
  { dir: 'dspark-monitor-win32-x64', out: `dspark-monitor-v${version}-${hash}-win32-x64.zip`, kind: 'zip' },
  { dir: 'dspark-monitor-linux-x64', out: `dspark-monitor-v${version}-${hash}-linux-x64.tar.gz`, kind: 'tgz' },
  { dir: 'dspark-monitor-linux-arm64', out: `dspark-monitor-v${version}-${hash}-linux-arm64.tar.gz`, kind: 'tgz' },
];

for (const t of TARGETS) {
  const src = path.join(RELEASE, t.dir);
  if (!fs.existsSync(src)) { console.warn(`跳过（目录不存在）：${t.dir}`); continue; }
  const out = path.join(ARCHIVE_DIR, t.out);
  fs.rmSync(out, { force: true });
  console.log(`打包 ${t.out} …`);
  if (t.kind === 'zip') {
    execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${src}\\*' -DestinationPath '${out}' -CompressionLevel Optimal`], { stdio: 'inherit' });
  } else {
    execFileSync('tar', ['czf', out, '-C', RELEASE, t.dir], { stdio: 'inherit' });
  }
  const mb = (fs.statSync(out).size / 1024 / 1024).toFixed(0);
  console.log(`  完成（${mb} MB）`);
}

// 归档清单，便于回溯
const manifest = TARGETS.map((t) => `${t.out}`).join('\n');
fs.writeFileSync(path.join(ARCHIVE_DIR, `manifest-v${version}-${hash}.txt`), [
  `DGX Spark Cluster 监控控制台 · 桌面版归档`,
  `版本：v${version} · 提交：${hash} · 时间：${new Date().toISOString()}`,
  '',
  manifest,
  '',
  'Windows：解压 zip 后双击 start.bat',
  'Linux：解压后 chmod +x dspark-monitor start.sh && ./start.sh',
  '',
].join('\n'));
console.log(`\n归档完成：${ARCHIVE_DIR}`);

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// 与 server/gateway.mjs 同一约定：本地真实配置 cluster.config.local.json（git 忽略）
// 存在时，前端构建也改用它内联集群声明（顶栏集群切换的 baseUrl 等），否则用脱敏模板。
const LOCAL_CONFIG = resolve(__dirname, 'config/cluster.config.local.json');
const CONFIG_ALIAS = existsSync(LOCAL_CONFIG)
  ? [{ find: /^\.\.\/\.\.\/config\/cluster\.config\.json$/, replacement: LOCAL_CONFIG }]
  : [];

export default defineConfig({
  plugins: [react()],
  resolve: { alias: CONFIG_ALIAS },
  server: {
    host: true,
    strictPort: false,
  },
});

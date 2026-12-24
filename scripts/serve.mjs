#!/usr/bin/env node
// 本機預覽用的極簡靜態伺服器：node scripts/serve.mjs [dist] [port]
// 只監聽本機（127.0.0.1）。要讓同網段的手機連進來測試時，自行設定 HOST=0.0.0.0。
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', process.argv[2] || 'dist');
const port = Number(process.argv[3] || 4173);
const host = process.env.HOST || '127.0.0.1';
const TYPES = { '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8' };
createServer(async (req, res) => {
  try {
    let p = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    // 只能讀指定資料夾裡面的檔案：比對時要帶路徑分隔符，否則 dist 會連同層的 dist-spa 一起放行
    if (p !== root && !p.startsWith(root + sep)) throw new Error('forbidden');
    if ((await stat(p)).isDirectory()) p = join(p, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(await readFile(p));
  } catch {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(await readFile(join(root, '404.html')).catch(() => 'not found'));
  }
}).listen(port, host, () => console.log(`http://localhost:${port}`));

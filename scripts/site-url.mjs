// 決定網站的正式網址（canonical、og:url、sitemap、robots 都用它）。
// 順序：SITE_URL（明確指定）→ 代管平台提供的環境變數 → 預設值。
//   Vercel：VERCEL_PROJECT_PRODUCTION_URL 是專案的正式網域（不含協定）。
//   Cloudflare Pages：CF_PAGES_URL 是「這一次部署」的網址（https://<8 碼雜湊>.<專案>.pages.dev），
//     每次部署都不同，不能直接當 canonical；去掉前面的雜湊才是專案固定的 pages.dev 網域。
//     綁了自訂網域時平台不會告訴建置程式，要自己設 SITE_URL。
//   GitHub Pages：由 .github/workflows/pages.yml 以 SITE_URL 傳入。
export const DEFAULT_SITE_URL = 'https://shengqian-luopan.vercel.app';

const clean = (u) => String(u).trim().replace(/\/+$/, '');
// 只接受 https；本機預覽（localhost）例外
const isHttps = (u) => {
  try {
    const x = new URL(u);
    const local = x.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(x.hostname);
    return (x.protocol === 'https:' || local) && !x.search && !x.hash && !x.username;
  } catch { return false; }
};

export function resolveSiteUrl(env = process.env) {
  if (env.SITE_URL) {
    const url = clean(env.SITE_URL);
    if (!isHttps(url)) throw new Error(`SITE_URL 必須是 https 網址（不含查詢字串）：${env.SITE_URL}`);
    return { url, from: 'SITE_URL' };
  }
  if (env.VERCEL_PROJECT_PRODUCTION_URL) {
    const url = clean('https://' + String(env.VERCEL_PROJECT_PRODUCTION_URL).replace(/^https?:\/\//, ''));
    if (isHttps(url)) return { url, from: 'VERCEL_PROJECT_PRODUCTION_URL' };
  }
  if (env.CF_PAGES_URL && isHttps(clean(env.CF_PAGES_URL))) {
    const host = new URL(env.CF_PAGES_URL).hostname;
    const m = host.match(/^[0-9a-f]{8}\.([a-z0-9-]+\.pages\.dev)$/);
    // 認不出格式時寧可用預設值並提醒，也不要把單次部署的網址寫進 canonical
    if (m) return { url: 'https://' + m[1], from: 'CF_PAGES_URL' };
    if (/^[a-z0-9-]+\.pages\.dev$/.test(host)) return { url: 'https://' + host, from: 'CF_PAGES_URL' };
  }
  const hosted = env.CI || env.VERCEL || env.CF_PAGES || env.GITHUB_ACTIONS;
  return {
    url: DEFAULT_SITE_URL, from: 'default',
    warning: hosted ? `提醒：沒有設定 SITE_URL，也讀不到代管平台的正式網域，canonical 與 sitemap 會使用預設的 ${DEFAULT_SITE_URL}。網域不同時請設定環境變數 SITE_URL 後重新部署。` : undefined,
  };
}

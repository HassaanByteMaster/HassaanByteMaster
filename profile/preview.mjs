// Shows README.md in light and dark at GitHub's README width.
//   npm run preview                          starts http://localhost:4173
//   node profile/preview.mjs --out page.html writes one page with every card inside it
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const PORT = Number(process.env.PORT ?? 4173);

async function page(inline) {
  const readme = await readFile(new URL('README.md', root), 'utf8');
  const show = async (mode) => {
    let html = readme.replace(/<picture><source[^>]*srcset="([^"]+)"><img src="([^"]+)"([^>]*)><\/picture>/g, (_, dark, light, rest) => `<img src="${mode === 'dark' ? dark : light}"${rest}>`);
    if (inline) {
      for (const [, file] of [...html.matchAll(/src="([^"]+\.svg)"/g)]) {
        const svg = await readFile(new URL(file, root));
        html = html.replace(`src="${file}"`, `src="data:image/svg+xml;base64,${svg.toString('base64')}"`);
      }
    }
    return html.replace(/<a href="(https:[^"]+)"/g, '<a target="_blank" rel="noopener" href="$1"');
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Profile README preview</title>
<style>
  body { margin: 0; font: 15px/1.5 -apple-system, "Segoe UI", sans-serif; background: #fff; color: #1f2328; }
  body.dark { background: #0d1117; color: #f0f6fc; }
  nav { position: sticky; top: 0; z-index: 1; display: flex; gap: 8px; justify-content: center; padding: 10px 16px; background: inherit; border-bottom: 1px solid #8b949e55; }
  button { min-height: 44px; padding: 0 20px; font: inherit; color: inherit; background: none; border: 1px solid #8b949e88; border-radius: 8px; cursor: pointer; }
  button[aria-pressed="true"] { border-color: #e1141a; box-shadow: inset 0 0 0 1px #e1141a; }
  button:focus-visible { outline: 2px solid #e1141a; outline-offset: 2px; }
  article { box-sizing: border-box; width: 100%; max-width: 878px; margin: 0 auto; padding: 16px; }
  article p { margin: 0 0 16px; }
  img { max-width: 100%; vertical-align: middle; }
  [hidden] { display: none; }
</style>
</head>
<body>
<nav aria-label="GitHub theme">
  <button type="button" data-mode="light">Light</button>
  <button type="button" data-mode="dark">Dark</button>
</nav>
<main>
<article data-show="light">${await show('light')}</article>
<article data-show="dark" hidden>${await show('dark')}</article>
</main>
<script>
  const pick = (mode) => {
    document.body.classList.toggle('dark', mode === 'dark');
    for (const a of document.querySelectorAll('article')) a.hidden = a.dataset.show !== mode;
    for (const b of document.querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  };
  for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => pick(b.dataset.mode));
  pick(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
</script>
</body>
</html>
`;
}

const out = process.argv.indexOf('--out');
if (out > 0) {
  await writeFile(process.argv[out + 1], await page(true));
  console.log(`Wrote ${process.argv[out + 1]}`);
} else {
  createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    try {
      if (path === '/') {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        response.end(await page(false));
      } else if (/^\/profile\/cards\/[\w-]+\.svg$/.test(path)) {
        response.setHeader('content-type', 'image/svg+xml');
        response.end(await readFile(new URL(`.${path}`, root)));
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  }).listen(PORT, '127.0.0.1', () => console.log(`Preview: http://localhost:${PORT}`));
}

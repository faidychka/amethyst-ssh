// Готовит папку www для Capacitor: копирует веб-интерфейс из ../frontend/dist,
// кладёт рядом мобильный шим и подключает его в index.html перед app.js.
import { cp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, '..', 'frontend', 'dist');
const www = join(root, 'www');

if (!existsSync(src)) {
  console.error('Нет папки веб-интерфейса:', src);
  process.exit(1);
}

await rm(www, { recursive: true, force: true });
await mkdir(www, { recursive: true });
await cp(src, www, { recursive: true });

// шим рядом с app.js
await cp(join(root, 'src', 'wails-shim.js'), join(www, 'wails-shim.js'));

// подключить шим до app.js
const indexPath = join(www, 'index.html');
let html = await readFile(indexPath, 'utf8');
if (!html.includes('wails-shim.js')) {
  html = html.replace('<script src="app.js"></script>', '<script src="wails-shim.js"></script>\n<script src="app.js"></script>');
  await writeFile(indexPath, html);
}

console.log('www готова:', www);

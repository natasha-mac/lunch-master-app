// Copies the self-hosted font files from node_modules into public/fonts (the CSP allows only same-origin fonts).
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'fonts');
mkdirSync(out, { recursive: true });

const files = {
  'fraunces.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-opsz-normal.woff2',
  'inter-400.woff2': '@fontsource/inter/files/inter-latin-400-normal.woff2',
  'inter-500.woff2': '@fontsource/inter/files/inter-latin-500-normal.woff2',
  'inter-600.woff2': '@fontsource/inter/files/inter-latin-600-normal.woff2',
};
for (const [name, src] of Object.entries(files)) {
  const from = join(root, 'node_modules', src);
  if (!existsSync(from)) throw new Error(`Missing ${src}. Run npm ci first.`);
  copyFileSync(from, join(out, name));
}
console.log(`Copied ${Object.keys(files).length} font files to public/fonts`);

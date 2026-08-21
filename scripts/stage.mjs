// Stages the deployable site into dist/ — just the files the browser needs,
// no scripts, node_modules or README.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dist = path.join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const item of ['index.html', 'app.html', 'hero', 'about.html', 'faq.html', 'privacy.html', '_headers', '_redirects',
  'brown_example_livingroom.png', 'livingroom_angle.png', 'example_livingroom.jpeg',
  'favicon.ico', 'favicon-32x32.png', 'favicon-16x16.png', 'apple-touch-icon.png',
  'css', 'js', 'data', 'art', 'rooms', 'gallery', 'frames', 'demo-art',
  'vendor', 'models']) { // onnxruntime-web + SegFormer (in-browser wall detection)
  if (!existsSync(path.join(root, item))) continue;
  cpSync(path.join(root, item), path.join(dist, item), { recursive: true });
}

console.log('staged site into dist/');

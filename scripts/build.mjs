/**
 * 构建 dist/Aether.js：Surge 直接加载的单个脚本，运行时无第三方依赖。
 *
 * 1. 打包管理页前端 src/web/main.jsx（Preact），得到脚本、样式与图标文本，按内容计算哈希；
 * 2. 打包 src/main.js，前端产物通过虚拟模块 aether:web 内嵌其中。
 *
 * 用法：node scripts/build.mjs [--dev]（--dev 不压缩，便于调试）
 */
import { build } from 'esbuild';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dev = process.argv.includes('--dev');
const preact = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/preact/package.json'), 'utf8'));
const lucide = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/lucide/package.json'), 'utf8'));

const web = await build({
  entryPoints: [path.join(root, 'src/web/main.jsx')],
  outdir: path.join(root, 'dist/web'),
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['safari16', 'chrome110', 'firefox115'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  minify: !dev,
  legalComments: 'none',
  charset: 'utf8',
  banner: { js: `/*! Aether | Preact ${preact.version}, ${preact.license} License, https://preactjs.com | Lucide ${lucide.version}, ${lucide.license} License, https://lucide.dev | Twemoji country flags, CC-BY 4.0, https://github.com/talkjs/country-flag-emoji-polyfill */` },
  logLevel: 'error',
});
const pick = ext => web.outputFiles.find(f => f.path.endsWith(ext)).text;
const assets = { js: pick('.js'), css: pick('.css'), icon: fs.readFileSync(path.join(root, 'src/web/icon.svg'), 'utf8').trim() };
assets.hash = crypto.createHash('sha256').update(assets.js + assets.css + assets.icon).digest('hex').slice(0, 10);

const webModule = {
  name: 'aether-web',
  setup(b) {
    b.onResolve({ filter: /^aether:web$/ }, () => ({ path: 'aether:web', namespace: 'aether-web' }));
    b.onLoad({ filter: /.*/, namespace: 'aether-web' }, () => ({ contents: 'export default ' + JSON.stringify(assets), loader: 'js' }));
  },
};

const result = await build({
  entryPoints: [path.join(root, 'src/main.js')],
  outfile: path.join(root, 'dist/Aether.js'),
  bundle: true,
  format: 'iife',
  platform: 'neutral',
  target: 'es2020',
  minify: !dev,
  legalComments: 'none',
  charset: 'utf8',
  plugins: [webModule],
  banner: { js: `/*! Aether ${pkg.version} | https://github.com/Smart-zsw/Aether | ${pkg.license} */` },
  metafile: true,
  logLevel: 'error',
});

const kb = n => (n / 1024).toFixed(0) + ' KB';
const out = Object.values(result.metafile.outputs)[0];
console.log('dist/Aether.js', kb(out.bytes), '（管理页脚本 ' + kb(assets.js.length) + '，样式 ' + kb(assets.css.length) + '）');

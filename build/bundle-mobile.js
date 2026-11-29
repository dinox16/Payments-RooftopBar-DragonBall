// Đóng gói app Android: giao diện + lõi tính lương vào thư mục www/ cho Capacitor
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'www');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const shim = path.join(root, 'mobile', 'shim-empty.js');
esbuild.buildSync({
  entryPoints: [path.join(root, 'mobile', 'bridge.js')],
  bundle: true, platform: 'browser', format: 'iife', target: ['chrome89'], minify: true,
  outfile: path.join(out, 'bridge.js'), logLevel: 'warning',
  alias: { exceljs: path.join(root, 'node_modules', 'exceljs', 'dist', 'exceljs.min.js'), path: 'path-browserify', fs: shim, crypto: shim, buffer: shim },
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
});
for (const [from, to] of [['renderer/app.js', 'app.js'], ['renderer/styles.css', 'styles.css'], ['node_modules/sql.js/dist/sql-wasm.wasm', 'sql-wasm.wasm'], ['resources/mau_thanh_toan.xlsx', 'mau_thanh_toan.xlsx'], ['build/icon.png', 'icon.png']]) {
  fs.copyFileSync(path.join(root, from), path.join(out, to));
}
// index.html cho điện thoại: thêm viewport, CSP chặt, nạp bridge trước app.js
let html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,
  `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#17211c">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://docs.google.com https://*.googleusercontent.com https://api.github.com; object-src 'none'; base-uri 'none'; form-action 'none'">`);
html = html.replace('<script src="app.js"></script>', '<script src="bridge.js"></script>\n  <script src="app.js"></script>');
html = html.replace('<body>', '<body class="mobile">');
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('www/ ready', (fs.statSync(path.join(out, 'bridge.js')).size / 1024).toFixed(0) + ' KB');

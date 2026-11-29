'use strict';
// Lớp đọc/ghi file dùng chung cho máy tính (Node/Electron) và điện thoại (Capacitor).
// Mặc định dùng fs/path của Node; app điện thoại gọi setPlatform() để thay bằng Filesystem của Capacitor.
const { sha256: sha256Hex } = require('js-sha256');

const nodeFs = () => require('fs');
const nodePath = () => require('path');

const P = {
  name: 'node',
  join: (...parts) => nodePath().join(...parts),
  basename: (p) => nodePath().basename(p),
  async exists(p) { return nodeFs().existsSync(p); },
  async mkdir(p) { nodeFs().mkdirSync(p, { recursive: true }); },
  async readFile(p) { return new Uint8Array(nodeFs().readFileSync(p)); },
  async writeFile(p, bytes) { nodeFs().writeFileSync(p, Buffer.from(bytes)); },
  async remove(p) { nodeFs().rmSync(p, { force: true }); },
};

function setPlatform(impl) { Object.assign(P, impl); }

/** SHA-256 (hex) của chuỗi hoặc mảng byte; thuần JS nên chạy được cả trên điện thoại. */
function sha256(data) { return sha256Hex(typeof data === 'string' ? data : new Uint8Array(data)); }

module.exports = { P, setPlatform, sha256 };

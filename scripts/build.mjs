import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(root, 'build');
const distDir = path.join(root, 'dist');
const publicDir = path.join(root, 'public');
const toolsDir = path.join(root, '.tools');
const isWindows = process.platform === 'win32';

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(toolsDir, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} завершился с кодом ${result.status}`);
  }
}

function which(command) {
  const probe = spawnSync(isWindows ? 'where' : 'which', [command], { encoding: 'utf8' });
  if (probe.status === 0) return probe.stdout.split(/\r?\n/)[0].trim();
  return null;
}

function findZig() {
  if (process.env.BYAZEN_ZIG && fs.existsSync(process.env.BYAZEN_ZIG)) return process.env.BYAZEN_ZIG;
  const inPath = which('zig');
  if (inPath) return inPath;
  const tmpZig = '/tmp/zig/ziglang/zig';
  if (!isWindows && fs.existsSync(tmpZig)) return tmpZig;
  const bundled = path.join(toolsDir, 'zig', 'ziglang', isWindows ? 'zig.exe' : 'zig');
  if (fs.existsSync(bundled)) return bundled;
  console.log('→ Zig не найден. Устанавливаю ziglang (MinGW-w64 toolchain) из PyPI…');
  const python = which('python3') || which('python');
  if (!python) throw new Error('Нужен Python 3, чтобы установить ziglang, либо задайте BYAZEN_ZIG.');
  run(python, ['-m', 'pip', 'install', '--no-cache-dir', '--target', path.join(toolsDir, 'zig'), 'ziglang']);
  if (!fs.existsSync(bundled)) throw new Error('ziglang установлен, но бинарник zig не найден.');
  return bundled;
}

/* ------------------------------ Иконка ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return Math.hypot(px - x, py - y);
}

function makeIconPng(size) {
  const samples = size <= 32 ? 4 : 3;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const stroke = size * 0.115;
  const cross = size * 0.072;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      let ink = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          const left = distanceToSegment(px, py, size * 0.22, size * 0.8, size * 0.5, size * 0.18);
          const right = distanceToSegment(px, py, size * 0.5, size * 0.18, size * 0.78, size * 0.8);
          const bar = distanceToSegment(px, py, size * 0.32, size * 0.59, size * 0.68, size * 0.59);
          const onA = left <= stroke / 2 || right <= stroke / 2 || bar <= cross / 2;
          const border =
            x === 0 || y === 0 || x === size - 1 || y === size - 1
              ? Math.max(0, 1 - Math.min(x, y, size - 1 - x, size - 1 - y))
              : 0;
          ink += onA ? 1 : border * 0.28;
        }
      }
      const coverage = Math.min(1, ink / (samples * samples));
      const offset = row + 1 + x * 4;
      const value = Math.round(5 + coverage * 250);
      raw[offset] = value;
      raw[offset + 1] = value;
      raw[offset + 2] = value;
      raw[offset + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeIco(target) {
  const sizes = [16, 32, 48, 256];
  const images = sizes.map((size) => ({ size, data: makeIconPng(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size >= 256 ? 0 : image.size;
    entry[1] = image.size >= 256 ? 0 : image.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.data.length;
    entries.push(entry);
  }
  fs.writeFileSync(target, Buffer.concat([header, ...entries, ...images.map((image) => image.data)]));
}

/* ------------------------------ Сборка ------------------------------ */

function viteBuild() {
  const npx = isWindows ? 'npx.cmd' : 'npx';
  run(npx, ['vite', 'build']);
}

function writeAppHtmlHeader(htmlPath, headerPath) {
  const html = fs.readFileSync(htmlPath);
  const lines = ['#pragma once', '#include <cstddef>', 'static const char kByAzenAppHtml[] ='];
  const step = 120;
  for (let i = 0; i < html.length; i += step) {
    let line = '  "';
    const end = Math.min(html.length, i + step);
    for (let j = i; j < end; j++) {
      const b = html[j];
      if (b === 0x22) line += '\\"';
      else if (b === 0x5c) line += '\\\\';
      else if (b === 0x0a) line += '\\n';
      else if (b === 0x0d) line += '\\r';
      else if (b >= 32 && b <= 126 && b !== 0x3f) line += String.fromCharCode(b);
      else line += `\\x${b.toString(16).padStart(2, '0')}" "`;
    }
    line += '"';
    lines.push(line);
  }
  lines.push(`;\nstatic const std::size_t kByAzenAppHtmlLen = ${html.length}u;\n`);
  fs.writeFileSync(headerPath, lines.join('\n'));
}

function compileExe(htmlPath, outputPath) {
  const realGpp = which('x86_64-w64-mingw32-g++');
  const zig = realGpp ? null : findZig();

  const work = path.join(buildDir, 'win');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  writeAppHtmlHeader(htmlPath, path.join(work, 'app_html_data.h'));
  fs.copyFileSync(path.join(root, 'scripts', 'byazem.rc'), path.join(work, 'byazem.rc'));
  fs.copyFileSync(path.join(root, 'scripts', 'byazem.manifest'), path.join(work, 'byazem.manifest'));
  makeIco(path.join(work, 'byazem.ico'));

  const toolchainBin = path.join(buildDir, 'toolchain');
  fs.mkdirSync(toolchainBin, { recursive: true });
  let gpp = realGpp;
  let windres = which('x86_64-w64-mingw32-windres');

  if (!gpp) {
    // MinGW-w64 C++ target через Zig: windows-gnu использует заголовки и CRT MinGW-w64 со статической линковкой.
    gpp = path.join(toolchainBin, 'x86_64-w64-mingw32-g++');
    fs.writeFileSync(
      gpp,
      `#!/bin/sh\nexec "${zig}" c++ -target x86_64-windows-gnu "$@"\n`,
      { mode: 0o755 },
    );
  }
  if (!windres) {
    windres = path.join(toolchainBin, 'x86_64-w64-mingw32-windres');
    fs.writeFileSync(
      windres,
      `#!/bin/sh\ninput=""\noutput=""\nwhile [ $# -gt 0 ]; do\n  case "$1" in\n    -i) input="$2"; shift 2;;\n    -o) output="$2"; shift 2;;\n    -O) shift 2;;\n    *) shift;;\n  esac\ndone\nexec "${zig}" rc "$input" "$output"\n`,
      { mode: 0o755 },
    );
  }

  const resourceObject = path.join(work, 'byazem.res.o');
  const resourceRes = path.join(work, 'byazem.res');
  if (realGpp && windres && !windres.includes('toolchain')) {
    run(windres, ['byazem.rc', '-O', 'coff', '-o', resourceObject], { cwd: work });
  } else {
    run(windres, ['-i', 'byazem.rc', '-o', resourceRes], { cwd: work });
  }
  const resourceInput = fs.existsSync(resourceObject) ? resourceObject : resourceRes;

  const args = [
    '-std=c++17',
    '-O2',
    ...(realGpp ? ['-static', '-static-libgcc', '-static-libstdc++'] : []),
    `-I${work}`,
    `-I${path.join(root, 'scripts')}`,
    `-I${path.join(root, 'scripts', 'native')}`,
    path.join(root, 'scripts', 'desktop_app.cc'),
    resourceInput,
    '-o',
    outputPath,
    '-Wl,--subsystem,windows',
    '-ldwmapi',
    '-lwinhttp',
    '-lole32',
    '-lshlwapi',
    '-lversion',
    '-ladvapi32',
    '-lshell32',
    '-luser32',
    '-lgdi32',
    '-lcomdlg32',
  ];
  run(gpp, args, { cwd: work });
  if (!fs.existsSync(outputPath)) throw new Error('MinGW не создал ByAzen.exe');
}

console.log('① Сборка автономного HTML (проход 1 — без вложенного EXE)…');
const npx = isWindows ? 'npx.cmd' : 'npx';
const base64AssetPath = path.join(root, 'src', 'assets', 'byazem.exe.base64.txt');
fs.mkdirSync(path.dirname(base64AssetPath), { recursive: true });
fs.rmSync(path.join(publicDir, 'ByAzen.exe'), { force: true });
fs.writeFileSync(base64AssetPath, '');
run(npx, ['tsc', '--noEmit']);
viteBuild();
const passOne = path.join(buildDir, 'ByAzen-pass1.html');
fs.copyFileSync(path.join(distDir, 'index.html'), passOne);

console.log('② Сборка настоящего Win32 ByAzen.exe через x86_64-w64-mingw32-gcc…');
const exePath = path.join(buildDir, 'ByAzen.exe');
compileExe(passOne, exePath);
const exeBase64 = fs.readFileSync(exePath).toString('base64');
fs.writeFileSync(base64AssetPath, exeBase64);
console.log(`   EXE: ${(fs.statSync(exePath).size / 1024 / 1024).toFixed(2)} МБ`);

console.log('③ Финальная сборка dist/index.html со встроенным EXE…');
viteBuild();
const rootExePath = path.join(root, 'ByAzen.exe');
fs.mkdirSync(publicDir, { recursive: true });
fs.copyFileSync(exePath, rootExePath);
fs.copyFileSync(exePath, path.join(publicDir, 'ByAzen.exe'));
fs.copyFileSync(exePath, path.join(distDir, 'ByAzen.exe'));
fs.copyFileSync(path.join(distDir, 'index.html'), path.join(distDir, 'ByAzen.html'));

const hash = createHash('sha256').update(fs.readFileSync(path.join(distDir, 'index.html'))).digest('hex');
const exeHash = createHash('sha256').update(fs.readFileSync(rootExePath)).digest('hex');
console.log(`✓ Готово: ByAzen.exe, dist/ByAzen.exe, dist/index.html, dist/ByAzen.html`);
console.log(`  sha256(ByAzen.exe) = ${exeHash}`);
console.log(`  sha256(index.html) = ${hash}`);

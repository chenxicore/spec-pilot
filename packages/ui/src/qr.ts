import { createElement } from 'react';

// QR Model 2, byte mode, error correction M. Versions 1–6 use equal-size
// Reed–Solomon blocks and an eight-bit byte count. [data words, blocks, parity per block]
const layouts = [
  [16, 1, 10],
  [28, 1, 16],
  [44, 1, 26],
  [64, 2, 18],
  [86, 2, 24],
  [108, 4, 16],
];
export const qrCapacity = 106;

function multiply(a: number, b: number) {
  let value = 0;
  while (b) {
    if (b & 1) value ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>= 1;
  }
  return value;
}

function parity(data: number[], degree: number) {
  let polynomial = [1],
    root = 1;
  for (let i = 0; i < degree; i++) {
    const next = [...polynomial, 0];
    polynomial.forEach((v, j) => (next[j + 1] ^= multiply(v, root)));
    polynomial = next;
    root = multiply(root, 2);
  }
  const work = [...data, ...Array<number>(degree).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = work[i];
    polynomial.forEach((v, j) => (work[i + j] ^= multiply(v, factor)));
  }
  return work.slice(data.length);
}

function codewords(bytes: Uint8Array, [capacity, count, degree]: number[]) {
  // The four-bit terminator aligns the header + payload to whole bytes.
  const data = [0x40 | (bytes.length >> 4)];
  let low = bytes.length & 15;
  for (const byte of bytes) {
    data.push((low << 4) | (byte >> 4));
    low = byte & 15;
  }
  data.push(low << 4);
  for (let i = 0; data.length < capacity; i++) data.push(i % 2 ? 0x11 : 0xec);
  const length = capacity / count;
  const blocks = Array.from({ length: count }, (_, i) => {
    const block = data.slice(i * length, (i + 1) * length);
    return [...block, ...parity(block, degree)];
  });
  const words: number[] = [];
  for (let i = 0; i < length + degree; i++) for (const block of blocks) words.push(block[i]);
  return words;
}

const masks = [
  (x: number, y: number) => (x + y) % 2,
  (_x: number, y: number) => y % 2,
  (x: number) => x % 3,
  (x: number, y: number) => (x + y) % 3,
  (x: number, y: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2,
  (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3),
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2,
  (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2,
];

function penalty(rows: number[][]) {
  const n = rows.length;
  let dark = 0,
    score = 0;
  for (let i = 0; i < n; i++) {
    for (const line of [rows[i], rows.map((row) => row[i])]) {
      let run = 1;
      for (let j = 1; j < n; j++) {
        run = line[j] === line[j - 1] ? run + 1 : 1;
        score += run === 5 ? 3 : run > 5 ? 1 : 0;
      }
      score += 40 * (line.join('').match(/(?=00001011101|10111010000)/g)?.length ?? 0);
    }
    rows[i].forEach((v, j) => {
      dark += v;
      if (i && j && v === rows[i - 1][j] && v === rows[i][j - 1] && v === rows[i - 1][j - 1]) score += 3;
    });
  }
  return score + 10 * Math.floor(Math.abs((20 * dark) / (n * n) - 10));
}

export function qrMatrix(value: string) {
  const bytes = new TextEncoder().encode(value);
  const index = layouts.findIndex(([size]) => bytes.length + 2 <= size);
  if (index < 0) throw new RangeError('地址超过二维码容量');
  const n = 21 + 4 * index;
  const words = codewords(bytes, layouts[index]);
  const grid = Array.from({ length: n }, () => Array<number>(n).fill(-1));
  for (let i = 0; i < n; i++) grid[i][6] = grid[6][i] = 1 - (i % 2);
  for (const [cx, cy] of [
    [3, 3],
    [n - 4, 3],
    [3, n - 4],
  ]) {
    for (let y = -4; y <= 4; y++)
      for (let x = -4; x <= 4; x++) {
        if (cx + x < 0 || cy + y < 0 || cx + x >= n || cy + y >= n) continue;
        const d = Math.max(Math.abs(x), Math.abs(y));
        grid[cy + y][cx + x] = +(d !== 2 && d !== 4);
      }
  }
  if (index > 0) {
    for (let y = -2; y <= 2; y++)
      for (let x = -2; x <= 2; x++) grid[n - 7 + y][n - 7 + x] = +(Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }
  grid[n - 8][8] = 1;
  let best: number[][] = [],
    minimum = Infinity;
  masks.forEach((mask, id) => {
    const matrix = grid.map((row) => row.slice());
    // ECC M has format prefix 00. BCH(15,5), then the standard format mask.
    let rem = id << 10;
    for (let i = 14; i >= 10; i--) if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
    const format = ((id << 10) | rem) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const bit = (format >> i) & 1;
      if (i < 8) matrix[i < 6 ? i : i + 1][8] = bit;
      else matrix[8][i === 8 ? 7 : 14 - i] = bit;
      if (i < 8) matrix[8][n - 1 - i] = bit;
      else matrix[n - 15 + i][8] = bit;
    }
    let bit = 0,
      up = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let row = 0; row < n; row++) {
        const y = up ? n - 1 - row : row;
        for (let x = col; x > col - 2; x--) {
          if (matrix[y][x] !== -1) continue;
          const value = ((words[bit >> 3] ?? 0) >> (7 - (bit % 8))) & 1;
          matrix[y][x] = value ^ +(mask(x, y) === 0);
          bit++;
        }
      }
      up = !up;
    }
    const score = penalty(matrix);
    if (score < minimum) {
      minimum = score;
      best = matrix;
    }
  });
  return best;
}

export function PairQR({ url }: { url: string }) {
  if (new TextEncoder().encode(url).length > qrCapacity)
    return createElement('small', null, '地址较长，请复制上方链接打开。');
  const rows = qrMatrix(url);
  const side = rows.length + 8;
  const path = rows
    .map((row, y) => row.map((v, x) => (v ? 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z' : '')).join(''))
    .join('');
  return createElement(
    'svg',
    {
      role: 'img',
      'aria-label': '配对地址二维码',
      viewBox: '0 0 ' + side + ' ' + side,
      shapeRendering: 'crispEdges',
    },
    createElement('rect', { width: side, height: side, fill: '#fff' }),
    createElement('path', { d: path, fill: '#000' }),
  );
}

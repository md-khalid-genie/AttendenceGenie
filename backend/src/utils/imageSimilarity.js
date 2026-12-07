'use strict';

const sharp = require('sharp');

/**
 * Workplace-background similarity, no facial recognition and no biometrics.
 *
 * We answer one question: "does this photo look like it was taken in the same
 * place as the approved reference photo?" Three independent, deliberately
 * cheap signals are combined, because each fails differently:
 *
 *   pHash      - low-frequency structure. Robust to JPEG noise, resolution and
 *                mild blur; fooled by a photo-of-a-photo.
 *   histogram  - global colour distribution. Catches a completely different
 *                room with similar geometry; fooled by lighting changes.
 *   blockMean  - 8x8 luminance layout compared with Pearson correlation, so a
 *                uniformly brighter or darker frame still correlates.
 *
 * None of these is a security boundary on its own. A low score routes the
 * punch to a human reviewer rather than rejecting the employee outright.
 */

const HASH_SIZE = 8; // 8x8 = 64-bit pHash
const DCT_SIZE = 32; // DCT input resolution
const HIST_BUCKETS = 32; // per channel
const BLOCK_GRID = 8; // 8x8 luminance grid

const WEIGHTS = { phash: 0.45, histogram: 0.25, structure: 0.3 };

// Below this pixel variance the frame carries no usable detail — a covered
// lens, a blank wall at arm's length, or a fully blown-out exposure.
const MIN_DETAIL_VARIANCE = 0.0015;

// ── DCT ──────────────────────────────────────────────────────────────────

// Precompute cos((pi/N)*(n+0.5)*k) once; the DCT runs on every upload.
const COS_TABLE = (() => {
  const t = new Float64Array(DCT_SIZE * DCT_SIZE);
  for (let k = 0; k < DCT_SIZE; k += 1) {
    for (let n = 0; n < DCT_SIZE; n += 1) {
      t[k * DCT_SIZE + n] = Math.cos((Math.PI / DCT_SIZE) * (n + 0.5) * k);
    }
  }
  return t;
})();

function dct1d(input, output) {
  for (let k = 0; k < DCT_SIZE; k += 1) {
    let sum = 0;
    for (let n = 0; n < DCT_SIZE; n += 1) {
      sum += input[n] * COS_TABLE[k * DCT_SIZE + n];
    }
    output[k] = sum;
  }
}

/** Separable 2D DCT-II of a DCT_SIZE x DCT_SIZE grayscale plane. */
function dct2d(pixels) {
  const rows = new Float64Array(DCT_SIZE * DCT_SIZE);
  const vec = new Float64Array(DCT_SIZE);
  const res = new Float64Array(DCT_SIZE);

  for (let y = 0; y < DCT_SIZE; y += 1) {
    for (let x = 0; x < DCT_SIZE; x += 1) vec[x] = pixels[y * DCT_SIZE + x];
    dct1d(vec, res);
    for (let x = 0; x < DCT_SIZE; x += 1) rows[y * DCT_SIZE + x] = res[x];
  }

  const out = new Float64Array(DCT_SIZE * DCT_SIZE);
  for (let x = 0; x < DCT_SIZE; x += 1) {
    for (let y = 0; y < DCT_SIZE; y += 1) vec[y] = rows[y * DCT_SIZE + x];
    dct1d(vec, res);
    for (let y = 0; y < DCT_SIZE; y += 1) out[y * DCT_SIZE + x] = res[y];
  }
  return out;
}

function median(values) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ── Fingerprint ──────────────────────────────────────────────────────────

async function computePhash(buffer) {
  const { data } = await sharp(buffer)
    .greyscale()
    .resize(DCT_SIZE, DCT_SIZE, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = new Float64Array(DCT_SIZE * DCT_SIZE);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = data[i];

  const coeffs = dct2d(pixels);

  // Low-frequency HASH_SIZE x HASH_SIZE block, minus the DC term which only
  // encodes overall brightness.
  const low = [];
  for (let y = 0; y < HASH_SIZE; y += 1) {
    for (let x = 0; x < HASH_SIZE; x += 1) {
      if (x === 0 && y === 0) continue;
      low.push(coeffs[y * DCT_SIZE + x]);
    }
  }

  const med = median(low);
  let bits = '';
  // Re-walk in the same order, emitting the DC position as a fixed 0 so the
  // hash is a clean 64 bits.
  for (let y = 0; y < HASH_SIZE; y += 1) {
    for (let x = 0; x < HASH_SIZE; x += 1) {
      if (x === 0 && y === 0) {
        bits += '0';
        continue;
      }
      bits += coeffs[y * DCT_SIZE + x] > med ? '1' : '0';
    }
  }

  // 64 bits -> 16 hex chars
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

async function computeHistogramAndBlocks(buffer) {
  const { data, info } = await sharp(buffer)
    .resize(128, 128, { fit: 'fill' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels; // 3 after removeAlpha
  const width = info.width;
  const height = info.height;

  const hist = new Float64Array(HIST_BUCKETS * 3);
  const blockSums = new Float64Array(BLOCK_GRID * BLOCK_GRID);
  const blockCounts = new Float64Array(BLOCK_GRID * BLOCK_GRID);

  let lumaSum = 0;
  let lumaSqSum = 0;
  const pixelCount = width * height;
  const bucketWidth = 256 / HIST_BUCKETS;

  for (let y = 0; y < height; y += 1) {
    const by = Math.min(BLOCK_GRID - 1, Math.floor((y / height) * BLOCK_GRID));
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * channels;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      hist[Math.min(HIST_BUCKETS - 1, Math.floor(r / bucketWidth))] += 1;
      hist[HIST_BUCKETS + Math.min(HIST_BUCKETS - 1, Math.floor(g / bucketWidth))] += 1;
      hist[2 * HIST_BUCKETS + Math.min(HIST_BUCKETS - 1, Math.floor(b / bucketWidth))] += 1;

      // Rec. 601 luma, normalised to 0-1
      const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      lumaSum += luma;
      lumaSqSum += luma * luma;

      const bx = Math.min(BLOCK_GRID - 1, Math.floor((x / width) * BLOCK_GRID));
      const bi = by * BLOCK_GRID + bx;
      blockSums[bi] += luma;
      blockCounts[bi] += 1;
    }
  }

  // Normalise each channel to sum 1 so histograms of different sizes compare.
  const histogram = new Array(HIST_BUCKETS * 3);
  for (let c = 0; c < 3; c += 1) {
    for (let i = 0; i < HIST_BUCKETS; i += 1) {
      histogram[c * HIST_BUCKETS + i] = hist[c * HIST_BUCKETS + i] / pixelCount;
    }
  }

  const blockMean = Array.from(blockSums, (s, i) =>
    blockCounts[i] ? s / blockCounts[i] : 0
  );

  const mean = lumaSum / pixelCount;
  const variance = Math.max(0, lumaSqSum / pixelCount - mean * mean);

  return { histogram, blockMean, variance };
}

/**
 * Build a comparable fingerprint from raw image bytes.
 * @param {Buffer} buffer
 * @returns {Promise<{phash:string, histogram:number[], blockMean:number[],
 *                    width:number, height:number, variance:number}>}
 */
async function fingerprint(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('fingerprint(): empty image buffer');
  }

  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw new Error('Unreadable or corrupt image file');
  }
  if (!meta.width || !meta.height) {
    throw new Error('Unreadable or corrupt image file');
  }

  const [phash, stats] = await Promise.all([
    computePhash(buffer),
    computeHistogramAndBlocks(buffer),
  ]);

  return {
    phash,
    histogram: stats.histogram,
    blockMean: stats.blockMean,
    variance: stats.variance,
    width: meta.width,
    height: meta.height,
  };
}

// ── Comparison ───────────────────────────────────────────────────────────

const HEX_BITS = { 0: 0, 1: 1, 2: 1, 3: 2, 4: 1, 5: 2, 6: 2, 7: 3, 8: 1, 9: 2, a: 2, b: 3, c: 2, d: 3, e: 3, f: 4 };

/** Normalised pHash agreement, 0-1. */
function phashSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    distance += HEX_BITS[x.toString(16)] ?? 0;
  }
  const bits = a.length * 4;
  return 1 - distance / bits;
}

/** Histogram intersection averaged over the three channels, 0-1. */
function histogramSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let intersection = 0;
  for (let i = 0; i < a.length; i += 1) intersection += Math.min(a[i], b[i]);
  // Each of 3 channels sums to 1, so a perfect match intersects to 3.
  return Math.max(0, Math.min(1, intersection / 3));
}

/**
 * Pearson correlation of the 8x8 luminance grids, remapped to 0-1.
 * Correlation (rather than absolute difference) is what makes this tolerate
 * the office being brighter at 9am than at 6pm.
 */
function structureSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) {
    return 0;
  }
  const n = a.length;
  const meanA = a.reduce((s, v) => s + v, 0) / n;
  const meanB = b.reduce((s, v) => s + v, 0) / n;

  let num = 0;
  let devA = 0;
  let devB = 0;
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    devA += da * da;
    devB += db * db;
  }

  // A flat grid on either side has no structure to correlate. Treat two flat
  // grids as similar only if their levels nearly match.
  if (devA === 0 || devB === 0) {
    return Math.abs(meanA - meanB) < 0.05 ? 0.5 : 0;
  }

  const r = num / Math.sqrt(devA * devB);
  return Math.max(0, Math.min(1, (r + 1) / 2));
}

/**
 * Compare a candidate fingerprint against a stored reference fingerprint.
 *
 * @returns {{score:number, metrics:{phash:number, histogram:number, structure:number}}}
 */
function compare(candidate, reference) {
  const metrics = {
    phash: phashSimilarity(candidate.phash, reference.phash),
    histogram: histogramSimilarity(candidate.histogram, reference.histogram),
    structure: structureSimilarity(candidate.blockMean, reference.blockMean),
  };

  const score =
    metrics.phash * WEIGHTS.phash +
    metrics.histogram * WEIGHTS.histogram +
    metrics.structure * WEIGHTS.structure;

  return {
    score: Math.round(Math.max(0, Math.min(1, score)) * 10000) / 10000,
    metrics: {
      phash: Math.round(metrics.phash * 10000) / 10000,
      histogram: Math.round(metrics.histogram * 10000) / 10000,
      structure: Math.round(metrics.structure * 10000) / 10000,
    },
  };
}

/** True when the frame is too featureless to verify against anything. */
function lacksDetail(fp) {
  return Number(fp?.variance ?? 1) < MIN_DETAIL_VARIANCE;
}

module.exports = {
  fingerprint,
  compare,
  lacksDetail,
  phashSimilarity,
  histogramSimilarity,
  structureSimilarity,
  WEIGHTS,
  MIN_DETAIL_VARIANCE,
};

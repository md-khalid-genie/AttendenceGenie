'use strict';

const sharp = require('sharp');

/**
 * Deterministic synthetic "office scene" generator, shared by the seed script
 * and the end-to-end test.
 *
 * Why this exists: the similarity engine rejects featureless images, so a flat
 * colour swatch cannot be used as a reference or a test subject. This builds a
 * repeatable scene with real high-frequency detail (posters, tile grid, window
 * mullions) so that:
 *   - the same `seed` always produces a byte-identical image, and therefore an
 *     identical fingerprint — which is how the e2e test can prove a matching
 *     background scores as 'verified';
 *   - a different `seed` produces a genuinely different scene, which is how it
 *     proves a mismatched background is caught.
 *
 * These are NOT photographs. Replace the seeded references with real workplace
 * photos before using the system for actual attendance.
 */
function buildSyntheticOffice({ seed = 1, width = 1200, height = 900 } = {}) {
  // Lehmer LCG — tiny, deterministic, good enough for scene layout.
  let state = (seed * 48271 + 11) % 2147483647;
  const rand = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };

  const parts = [];

  // Wall / floor split
  parts.push(`<rect x="0" y="0" width="${width}" height="${height * 0.62}" fill="#D9DEE6"/>`);
  parts.push(
    `<rect x="0" y="${height * 0.62}" width="${width}" height="${height * 0.38}" fill="#8C7A66"/>`
  );

  // Window with mullions
  parts.push(
    `<rect x="${width * 0.08}" y="${height * 0.12}" width="${width * 0.3}" height="${
      height * 0.34
    }" fill="#AFCBE3" stroke="#5C6A7A" stroke-width="10"/>`
  );
  parts.push(
    `<line x1="${width * 0.23}" y1="${height * 0.12}" x2="${width * 0.23}" y2="${
      height * 0.46
    }" stroke="#5C6A7A" stroke-width="8"/>`
  );

  // Desk and monitor
  parts.push(
    `<rect x="${width * 0.45}" y="${height * 0.5}" width="${width * 0.48}" height="${
      height * 0.1
    }" rx="8" fill="#5A4636"/>`
  );
  parts.push(
    `<rect x="${width * 0.56}" y="${height * 0.28}" width="${width * 0.24}" height="${
      height * 0.2
    }" rx="6" fill="#23303D"/>`
  );

  // Notice board — the detail the perceptual hash actually keys on.
  for (let i = 0; i < 9; i += 1) {
    const w = 60 + rand() * 90;
    const h = 50 + rand() * 80;
    const x = width * 0.42 + rand() * (width * 0.5);
    const y = height * 0.05 + rand() * (height * 0.16);
    const hue = Math.floor(rand() * 360);
    parts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="hsl(${hue}, 45%, 62%)" stroke="#FFFFFF" stroke-width="4"/>`
    );
  }

  // Floor tile grid
  for (let i = 1; i < 10; i += 1) {
    const y = height * 0.62 + i * (height * 0.038);
    parts.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#6F5F4D" stroke-width="3"/>`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join(
    ''
  )}</svg>`;

  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

/**
 * A stand-in for a selfie. The system never performs facial recognition, so
 * the content is irrelevant — it only has to be a valid, non-blank image.
 */
function buildSyntheticSelfie({ seed = 5, size = 720 } = {}) {
  let state = (seed * 16807 + 7) % 2147483647;
  const rand = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };

  const parts = [
    `<rect x="0" y="0" width="${size}" height="${size}" fill="#C9D6E4"/>`,
    `<circle cx="${size / 2}" cy="${size * 0.42}" r="${size * 0.2}" fill="#E8C39E"/>`,
    `<rect x="${size * 0.22}" y="${size * 0.64}" width="${size * 0.56}" height="${
      size * 0.36
    }" rx="${size * 0.1}" fill="#2F4A6B"/>`,
  ];
  // Scatter some texture so the frame is never flagged as featureless.
  for (let i = 0; i < 24; i += 1) {
    parts.push(
      `<circle cx="${rand() * size}" cy="${rand() * size}" r="${
        2 + rand() * 7
      }" fill="rgba(255,255,255,0.28)"/>`
    );
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${parts.join(
    ''
  )}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

/**
 * A scene from somewhere that is NOT the office — used to prove the
 * similarity engine actually discriminates.
 *
 * This matters more than it looks. Calling `buildSyntheticOffice` with a
 * different seed only reshuffles the posters on the same wall: the window,
 * desk, monitor and tile grid stay put, so the perceptual hash and the
 * luminance layout still agree and the pair scores ~0.95. That is arguably
 * the *right* answer for two photos of one room — but it means a different
 * seed is useless as a negative fixture.
 *
 * So this builds a structurally unrelated composition: dark sky above, bright
 * road below (inverting the office's light-wall/dark-floor luminance split),
 * vertical poles instead of horizontal tile lines, and a completely different
 * colour distribution.
 */
function buildSyntheticElsewhere({ seed = 101, width = 1200, height = 900 } = {}) {
  let state = (seed * 69621 + 3) % 2147483647;
  const rand = () => {
    state = (state * 69621) % 2147483647;
    return state / 2147483647;
  };

  const parts = [];

  // Dark sky over a bright road — the inverse of the office's split.
  parts.push(`<rect x="0" y="0" width="${width}" height="${height * 0.45}" fill="#1B2430"/>`);
  parts.push(
    `<rect x="0" y="${height * 0.45}" width="${width}" height="${height * 0.55}" fill="#C8C2B4"/>`
  );

  // Vertical poles — orthogonal to the office's horizontal tile grid.
  for (let i = 0; i < 7; i += 1) {
    const x = (i + 0.5) * (width / 7) + rand() * 30;
    parts.push(
      `<rect x="${x}" y="${height * 0.1}" width="14" height="${height * 0.6}" fill="#4A4F57"/>`
    );
  }

  // Lane markings
  for (let i = 0; i < 8; i += 1) {
    parts.push(
      `<rect x="${i * (width / 8) + 40}" y="${height * 0.78}" width="${width / 16}" height="12" fill="#F2EFE6"/>`
    );
  }

  // Scattered foliage blobs, high saturation and nothing like office furniture.
  for (let i = 0; i < 14; i += 1) {
    const r = 30 + rand() * 70;
    parts.push(
      `<circle cx="${rand() * width}" cy="${height * 0.08 + rand() * (height * 0.3)}" r="${r}" fill="hsl(${
        90 + rand() * 50
      }, 55%, ${22 + rand() * 18}%)"/>`
    );
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join(
    ''
  )}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

module.exports = { buildSyntheticOffice, buildSyntheticSelfie, buildSyntheticElsewhere };

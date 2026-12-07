'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const config = require('../config/env');
const ApiError = require('../utils/ApiError');

/**
 * One interface, two drivers.
 *
 * Attendance selfies are personal data. Under the local driver they are NOT
 * served by express.static — they live outside any public mount and are only
 * reachable through GET /api/files/:category/:filename, which checks a JWT and
 * the caller's relationship to the record. Under the Cloudinary driver they are
 * uploaded as `type: private`, so the raw delivery URL 403s and the app serves
 * time-limited signed URLs instead.
 */

const CATEGORIES = ['selfies', 'backgrounds', 'references', 'profiles', 'documents'];

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Onboarding paperwork is the one place a non-image upload is accepted: a PDF
 * is how an offer letter, a degree certificate or a police clearance actually
 * arrives. A PDF cannot be re-encoded the way sharp re-encodes an image, so
 * the three defences that replace that are: the magic-byte check below, a
 * random stored filename, and `Content-Disposition: attachment` when it is
 * served (file.controller.js) so the browser never renders it in our origin.
 */
const DOCUMENT_MIME = new Set([...ALLOWED_MIME, 'application/pdf']);

const PDF_MAGIC = Buffer.from('%PDF-');

function assertCategory(category) {
  if (!CATEGORIES.includes(category)) {
    throw new Error(`storage: unknown category "${category}"`);
  }
}

/** Random, unguessable filename — never derived from user input. */
function buildKey(category, ext = 'jpg') {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `${category}/${stamp}-${crypto.randomBytes(12).toString('hex')}.${ext}`;
}

/**
 * Re-encode every upload through sharp before it touches disk. This strips
 * EXIF (including embedded GPS, which we must not trust or retain), normalises
 * orientation, caps dimensions, and — most importantly — guarantees the bytes
 * we store really are an image and not a polyglot payload.
 */
async function normaliseImage(buffer, { maxDimension = 1600, quality = 82 } = {}) {
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch {
    throw ApiError.badRequest('That file is not a readable image.', {
      code: 'INVALID_IMAGE',
    });
  }
  if (!meta.width || !meta.height) {
    throw ApiError.badRequest('That file is not a readable image.', {
      code: 'INVALID_IMAGE',
    });
  }

  const out = await sharp(buffer)
    .rotate() // apply EXIF orientation, then drop the metadata
    .resize(maxDimension, maxDimension, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();

  return { buffer: out, width: meta.width, height: meta.height, ext: 'jpg' };
}

// ── Local driver ─────────────────────────────────────────────────────────

const localDriver = {
  name: 'local',

  async save(category, buffer, { ext = 'jpg' } = {}) {
    assertCategory(category);
    const key = buildKey(category, ext);
    const dest = path.join(config.storage.uploadDir, key);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buffer);
    return { key, url: `/api/files/${key}`, driver: 'local' };
  },

  async read(key) {
    const resolved = this.resolve(key);
    return fs.readFile(resolved);
  },

  async remove(key) {
    try {
      await fs.unlink(this.resolve(key));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  },

  /**
   * Resolve a storage key to an absolute path, refusing anything that escapes
   * the upload root. Without this check a key of "../../.env" would read
   * arbitrary files.
   */
  resolve(key) {
    const root = path.resolve(config.storage.uploadDir);
    const target = path.resolve(root, key);
    const rel = path.relative(root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw ApiError.badRequest('Invalid file reference.', { code: 'INVALID_KEY' });
    }
    return target;
  },

  // Local files are always served through the authenticated route.
  async signedUrl(key) {
    return `/api/files/${key}`;
  },
};

// ── Cloudinary driver ────────────────────────────────────────────────────

let cloudinaryClient = null;
function getCloudinary() {
  if (cloudinaryClient) return cloudinaryClient;
  const { cloudName, apiKey, apiSecret } = config.storage.cloudinary;
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error(
      'STORAGE_DRIVER=cloudinary but CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET are not all set'
    );
  }
  // eslint-disable-next-line global-require
  const { v2 } = require('cloudinary');
  v2.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
  cloudinaryClient = v2;
  return cloudinaryClient;
}

const cloudinaryDriver = {
  name: 'cloudinary',

  async save(category, buffer) {
    assertCategory(category);
    const cloud = getCloudinary();
    const folder = `${config.storage.cloudinary.folder}/${category}`;

    const result = await new Promise((resolve, reject) => {
      const stream = cloud.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
          // Private: the plain URL is rejected; access needs a signed URL.
          type: 'private',
          // Belt and braces — we already stripped EXIF in normaliseImage.
          invalidate: true,
        },
        (err, res) => (err ? reject(err) : resolve(res))
      );
      stream.end(buffer);
    });

    return {
      key: result.public_id,
      url: `/api/files/cloudinary/${encodeURIComponent(result.public_id)}`,
      driver: 'cloudinary',
    };
  },

  async read(key) {
    const cloud = getCloudinary();
    const url = cloud.utils.private_download_url(key, 'jpg', {
      expires_at: Math.floor(Date.now() / 1000) + 60,
    });
    const res = await fetch(url);
    if (!res.ok) throw ApiError.notFound('Stored image is no longer available.');
    return Buffer.from(await res.arrayBuffer());
  },

  async remove(key) {
    const cloud = getCloudinary();
    await cloud.uploader.destroy(key, { type: 'private', resource_type: 'image' });
  },

  async signedUrl(key, { ttlSeconds = 300 } = {}) {
    const cloud = getCloudinary();
    return cloud.utils.private_download_url(key, 'jpg', {
      expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
    });
  },
};

// ── Facade ───────────────────────────────────────────────────────────────

const driver = config.storage.driver === 'cloudinary' ? cloudinaryDriver : localDriver;

/**
 * Validate, normalise and store an uploaded image.
 * @param {string} category one of CATEGORIES
 * @param {{buffer:Buffer, mimetype:string, size:number}} file a multer memory file
 * @returns {Promise<{key:string, url:string, driver:string, buffer:Buffer}>}
 */
async function saveImage(category, file, opts = {}) {
  if (!file || !file.buffer?.length) {
    throw ApiError.badRequest('No image was uploaded.', { code: 'NO_IMAGE' });
  }
  if (!ALLOWED_MIME.has(file.mimetype)) {
    throw ApiError.badRequest('Only JPEG, PNG and WebP images are accepted.', {
      code: 'UNSUPPORTED_IMAGE_TYPE',
    });
  }
  if (file.size > config.storage.maxUploadBytes) {
    throw ApiError.badRequest(
      `Image is too large. Maximum size is ${Math.round(
        config.storage.maxUploadBytes / (1024 * 1024)
      )} MB.`,
      { code: 'IMAGE_TOO_LARGE' }
    );
  }

  const normalised = await normaliseImage(file.buffer, opts);
  const stored = await driver.save(category, normalised.buffer, { ext: normalised.ext });
  // The caller usually needs the bytes again for fingerprinting; hand them
  // back rather than making it re-read from storage.
  return { ...stored, buffer: normalised.buffer };
}

/**
 * Validate and store an onboarding document.
 *
 * Images take exactly the saveImage path — re-encoded through sharp, EXIF
 * stripped — because a photographed Aadhaar card carries the same GPS payload
 * a selfie does and we must not retain it. A PDF is stored byte-for-byte
 * after its header is checked, since there is no lossless way to rewrite one.
 *
 * @param {{buffer:Buffer, mimetype:string, size:number, originalname?:string}} file
 */
async function saveDocument(file) {
  if (!file || !file.buffer?.length) {
    throw ApiError.badRequest('No file was uploaded.', { code: 'NO_FILE' });
  }
  if (!DOCUMENT_MIME.has(file.mimetype)) {
    throw ApiError.badRequest('Only PDF, JPEG, PNG and WebP files are accepted.', {
      code: 'UNSUPPORTED_DOCUMENT_TYPE',
    });
  }
  if (file.size > config.storage.maxUploadBytes) {
    throw ApiError.badRequest(
      `File is too large. Maximum size is ${Math.round(
        config.storage.maxUploadBytes / (1024 * 1024)
      )} MB.`,
      { code: 'FILE_TOO_LARGE' }
    );
  }

  if (file.mimetype !== 'application/pdf') {
    const stored = await saveImage('documents', file, { maxDimension: 2400, quality: 88 });
    return { ...stored, mime: 'image/jpeg', sizeBytes: stored.buffer.length };
  }

  // A declared mimetype is just a client claim; the header is the evidence.
  if (!file.buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    throw ApiError.badRequest('That file is not a readable PDF.', {
      code: 'INVALID_PDF',
    });
  }

  if (driver.name === 'cloudinary') {
    // The Cloudinary driver uploads with resource_type 'image'; storing PDFs
    // there needs 'raw' and a separate signed-delivery path. Rather than
    // silently mangle the upload, say so.
    throw ApiError.badRequest(
      'PDF uploads are not supported on the Cloudinary storage driver. ' +
        'Upload an image of the document instead, or run with STORAGE_DRIVER=local.',
      { code: 'PDF_UNSUPPORTED_DRIVER' }
    );
  }

  const stored = await driver.save('documents', file.buffer, { ext: 'pdf' });
  return { ...stored, mime: 'application/pdf', sizeBytes: file.buffer.length };
}

/** Decode a data: URL (the webcam capture path) into a multer-shaped file. */
function fileFromDataUrl(dataUrl, fallbackName = 'capture.jpg') {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!m) {
    throw ApiError.badRequest('Captured image is not in a supported format.', {
      code: 'INVALID_IMAGE',
    });
  }
  const buffer = Buffer.from(m[2], 'base64');
  return {
    originalname: fallbackName,
    mimetype: m[1].toLowerCase(),
    size: buffer.length,
    buffer,
  };
}

module.exports = {
  CATEGORIES,
  ALLOWED_MIME,
  DOCUMENT_MIME,
  driverName: driver.name,
  saveImage,
  saveDocument,
  normaliseImage,
  fileFromDataUrl,
  read: (key) => driver.read(key),
  remove: (key) => driver.remove(key),
  signedUrl: (key, opts) => driver.signedUrl(key, opts),
  resolveLocal: (key) => localDriver.resolve(key),
};

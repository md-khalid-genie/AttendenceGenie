'use strict';

const config = require('../config/env');
const { BackgroundReference } = require('../models');
const similarity = require('../utils/imageSimilarity');

/**
 * Decide whether a captured workplace photo matches an approved reference.
 *
 * Deliberate design choices:
 *  - A low score never auto-rejects an employee's attendance. It routes the
 *    punch to `pending_review` so a human decides. Only an unusable frame
 *    (covered lens, no detail) or an outright mismatch below the review floor
 *    lands on `failed`.
 *  - When no reference image is configured, BACKGROUND_REQUIRED decides
 *    between `pending_review` (default, safe) and `skipped`. We never silently
 *    pass an unverified background.
 *  - The best-matching reference wins, so an office can register several
 *    approved angles (entrance, floor, reception).
 */

const STATUS = {
  VERIFIED: 'verified',
  PENDING: 'pending_review',
  FAILED: 'failed',
  SKIPPED: 'skipped',
};

/**
 * @param {Buffer} imageBuffer the normalised captured background
 * @param {string} officeLocationId
 * @returns {Promise<{status:string, score:number|null, threshold:number|null,
 *   reference:object|null, detail:string, metrics:object}>}
 */
async function verifyBackground(imageBuffer, officeLocationId) {
  const references = await BackgroundReference.find({
    officeLocation: officeLocationId,
    isActive: true,
  }).lean();

  if (!references.length) {
    return {
      status: config.background.required ? STATUS.PENDING : STATUS.SKIPPED,
      score: null,
      threshold: null,
      reference: null,
      detail: config.background.required
        ? 'No approved workplace reference image is configured for this office. Sent for manual review.'
        : 'Background verification is not enforced for this office.',
      metrics: {},
    };
  }

  let candidate;
  try {
    candidate = await similarity.fingerprint(imageBuffer);
  } catch (err) {
    return {
      status: STATUS.FAILED,
      score: null,
      threshold: null,
      reference: null,
      detail: `Captured background could not be processed: ${err.message}`,
      metrics: {},
    };
  }

  if (similarity.lacksDetail(candidate)) {
    return {
      status: STATUS.FAILED,
      score: 0,
      threshold: null,
      reference: null,
      detail:
        'The background photo is blank or too dark to verify. Make sure the camera is uncovered and pointed at your workplace.',
      metrics: {},
    };
  }

  // Score against every approved angle; keep the best.
  let best = null;
  for (const ref of references) {
    const result = similarity.compare(candidate, ref.fingerprint);
    const threshold = ref.threshold ?? config.background.passThreshold;
    if (!best || result.score > best.result.score) {
      best = { ref, result, threshold };
    }
  }

  const { ref, result, threshold } = best;
  const pct = (result.score * 100).toFixed(1);

  let status;
  let detail;
  if (result.score >= threshold) {
    status = STATUS.VERIFIED;
    detail = `Workplace background matched "${ref.name}" at ${pct}% similarity.`;
  } else if (result.score >= config.background.reviewThreshold) {
    status = STATUS.PENDING;
    detail =
      `Background similarity to "${ref.name}" was ${pct}%, below the ` +
      `${(threshold * 100).toFixed(0)}% pass mark. Sent to an administrator for review.`;
  } else {
    status = STATUS.FAILED;
    detail =
      `Background similarity was only ${pct}%, which does not match any approved ` +
      `workplace reference for this office.`;
  }

  return {
    status,
    score: result.score,
    threshold,
    reference: ref,
    detail,
    metrics: result.metrics,
  };
}

/** Build the stored fingerprint for a newly uploaded reference image. */
async function fingerprintReference(imageBuffer) {
  const fp = await similarity.fingerprint(imageBuffer);
  if (similarity.lacksDetail(fp)) {
    const err = new Error(
      'This reference image has almost no visual detail, so nothing could ever match it reliably. Upload a clearer photo of the workplace.'
    );
    err.status = 400;
    throw err;
  }
  return {
    phash: fp.phash,
    histogram: fp.histogram,
    blockMean: fp.blockMean,
    width: fp.width,
    height: fp.height,
  };
}

module.exports = { verifyBackground, fingerprintReference, STATUS };

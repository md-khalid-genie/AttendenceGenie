'use strict';

const crypto = require('crypto');

/**
 * A new 24-character ObjectId-shaped hex id, without Mongoose.
 *
 * The ids cannot change shape in the move to Postgres. Every primary key is
 * `text` holding a 24-char hex string, those strings are embedded in the
 * signed QR tokens already printed and stuck on the office wall, and the
 * frontend treats them as opaque ids in URLs. A switch to uuid would
 * invalidate every existing row and every QR code in circulation.
 *
 * The layout is the BSON ObjectId layout, so a generated id is
 * indistinguishable from one Mongo produced and can still be fed back into a
 * MongoDB query during the migration:
 *
 *   bytes 0-3  seconds since the epoch, big-endian
 *   bytes 4-8  a random value, fixed for the life of the process
 *   bytes 9-11 a counter, big-endian, starting from a random offset
 *
 * The leading timestamp is what makes ids sort by creation time, which some
 * list views rely on, so it is not simply 12 random bytes.
 */

const PROCESS_RANDOM = crypto.randomBytes(5);
const COUNTER_MAX = 0xffffff;
let counter = crypto.randomBytes(3).readUIntBE(0, 3);

function newObjectId() {
  const buf = Buffer.allocUnsafe(12);
  buf.writeUInt32BE(Math.floor(Date.now() / 1000), 0);
  PROCESS_RANDOM.copy(buf, 4);
  counter = (counter + 1) % (COUNTER_MAX + 1);
  buf.writeUIntBE(counter, 9, 3);
  return buf.toString('hex');
}

/** True for a string that could be one of our ids. */
const isObjectId = (v) => typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v);

module.exports = { newObjectId, isObjectId };

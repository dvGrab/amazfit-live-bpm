"use strict";

/**
 * NIST B-163 Elliptic Curve Diffie-Hellman (ECDH) for Huami 2021 / Zepp OS BLE Auth.
 * Exact port of Gadgetbridge's ECDH_B163 (tiny-ECDH-c, NIST B-163) using BigInt.
 */

const crypto = require("crypto");

const CURVE_DEGREE = 163;
const ECC_PRV_KEY_SIZE = 24;
const ECC_PUB_KEY_SIZE = 48; // 2 * 24 bytes (X little-endian 24B + Y little-endian 24B)

function wordsToBigInt(words) {
  const buf = Buffer.alloc(24);
  for (let i = 0; i < 6; i++) {
    buf.writeUInt32LE(words[i], i * 4);
  }
  return bufToBigIntLE(buf);
}

function bufToBigIntLE(buf) {
  let res = 0n;
  for (let i = buf.length - 1; i >= 0; i--) {
    res = (res << 8n) | BigInt(buf[i]);
  }
  return res;
}

function bigIntToBufLE(val, len) {
  const buf = Buffer.alloc(len);
  let x = val;
  for (let i = 0; i < len; i++) {
    buf[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return buf;
}

function bitLength(n) {
  return n === 0n ? 0 : n.toString(2).length;
}

// NIST B-163 parameters (exact match to Gadgetbridge ECDH_B163)
const POLY = wordsToBigInt([0x000000c9, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000008]);
const COEFF_B = wordsToBigInt([0x4a3205fd, 0x512f7874, 0x1481eb10, 0xb8c953ca, 0x0a601907, 0x00000002]);
const BASE_X = wordsToBigInt([0xe8343e36, 0xd4994637, 0xa0991168, 0x86a2d57e, 0xf0eba162, 0x00000003]);
const BASE_Y = wordsToBigInt([0x797324f1, 0xb11c5c0c, 0xa2cdd545, 0x71a0094f, 0xd51fbc6c, 0x00000000]);
const BASE_ORDER = wordsToBigInt([0xa4234c33, 0x77e70c12, 0x000292fe, 0x00000000, 0x00000000, 0x00000004]);
const BASE_ORDER_BITS = bitLength(BASE_ORDER); // 163
const DEGREE_MASK = 1n << BigInt(CURVE_DEGREE);

function gf2Mul(a, b) {
  let res = 0n;
  let aa = a;
  let bb = b;
  while (bb > 0n) {
    if (bb & 1n) res ^= aa;
    aa <<= 1n;
    if (aa & DEGREE_MASK) aa ^= POLY;
    bb >>= 1n;
  }
  return res;
}

function gf2Inv(a) {
  if (a === 0n) throw new Error("Inverse of 0 in GF(2^163)");
  let u = a;
  let v = POLY;
  let g1 = 1n;
  let g2 = 0n;
  while (u !== 1n) {
    let j = bitLength(u) - bitLength(v);
    if (j < 0) {
      [u, v] = [v, u];
      [g1, g2] = [g2, g1];
      j = -j;
    }
    const shift = BigInt(j);
    u ^= v << shift;
    g1 ^= g2 << shift;
  }
  return g1;
}

function gf2PointOnCurve(x, y) {
  if (x === 0n && y === 0n) return false;
  const x2 = gf2Mul(x, x);
  const x3 = gf2Mul(x2, x);
  const lhs = x3 ^ x2 ^ COEFF_B;
  const rhs = gf2Mul(y, y) ^ gf2Mul(x, y);
  return lhs === rhs;
}

function gf2PointDouble(x, y) {
  if (x === 0n) return [0n, 0n];
  const lam = x ^ gf2Mul(y, gf2Inv(x));
  const xNew = gf2Mul(lam, lam) ^ lam ^ 1n;
  const yNew = gf2Mul(x, x) ^ gf2Mul(lam ^ 1n, xNew);
  return [xNew, yNew];
}

function gf2PointAdd(x1, y1, x2, y2) {
  if (x1 === 0n && y1 === 0n) return [x2, y2];
  if (x2 === 0n && y2 === 0n) return [x1, y1];
  if (x1 === x2) {
    if (y1 === y2) return gf2PointDouble(x1, y1);
    return [0n, 0n];
  }
  const lam = gf2Mul(y1 ^ y2, gf2Inv(x1 ^ x2));
  const x3 = gf2Mul(lam, lam) ^ lam ^ x1 ^ x2 ^ 1n;
  const y3 = gf2Mul(lam, x1 ^ x3) ^ x3 ^ y1;
  return [x3, y3];
}

function gf2PointMul(x, y, k) {
  let rx = 0n;
  let ry = 0n;
  let qx = x;
  let qy = y;
  let kk = k;
  while (kk > 0n) {
    if (kk & 1n) [rx, ry] = gf2PointAdd(rx, ry, qx, qy);
    [qx, qy] = gf2PointDouble(qx, qy);
    kk >>= 1n;
  }
  return [rx, ry];
}

function clampPrivate(privateKey) {
  if (!Buffer.isBuffer(privateKey) || privateKey.length !== ECC_PRV_KEY_SIZE) {
    throw new Error(`Private key must be ${ECC_PRV_KEY_SIZE} bytes`);
  }
  const k = bufToBigIntLE(privateKey);
  const mask = (1n << BigInt(BASE_ORDER_BITS - 1)) - 1n;
  return k & mask;
}

function ecdhGeneratePublic(privateKey) {
  const k = clampPrivate(privateKey);
  const [x, y] = gf2PointMul(BASE_X, BASE_Y, k);
  return Buffer.concat([bigIntToBufLE(x, ECC_PRV_KEY_SIZE), bigIntToBufLE(y, ECC_PRV_KEY_SIZE)]);
}

function generateKeypair() {
  while (true) {
    const priv = crypto.randomBytes(ECC_PRV_KEY_SIZE);
    const k = clampPrivate(priv);
    if (bitLength(k) >= Math.floor(CURVE_DEGREE / 2)) {
      const pub = ecdhGeneratePublic(priv);
      return { privateKey: priv, publicKey: pub };
    }
  }
}

function ecdhGenerateShared(privateKey, remotePublic) {
  if (!Buffer.isBuffer(remotePublic) || remotePublic.length !== ECC_PUB_KEY_SIZE) {
    throw new Error(`Remote public key must be ${ECC_PUB_KEY_SIZE} bytes`);
  }
  const rx = bufToBigIntLE(remotePublic.subarray(0, ECC_PRV_KEY_SIZE));
  const ry = bufToBigIntLE(remotePublic.subarray(ECC_PRV_KEY_SIZE));
  if (!gf2PointOnCurve(rx, ry)) {
    throw new Error("Remote public key is not on NIST B-163 curve");
  }
  const k = clampPrivate(privateKey);
  const [sx, sy] = gf2PointMul(rx, ry, k);
  return Buffer.concat([bigIntToBufLE(sx, ECC_PRV_KEY_SIZE), bigIntToBufLE(sy, ECC_PRV_KEY_SIZE)]);
}

module.exports = {
  generateKeypair,
  ecdhGeneratePublic,
  ecdhGenerateShared,
  gf2PointOnCurve,
  BASE_X,
  BASE_Y,
};

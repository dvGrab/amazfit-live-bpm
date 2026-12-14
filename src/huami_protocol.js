"use strict";

const crypto = require("crypto");
const zlib = require("zlib");

function aesEcbEncrypt(data, key) {
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function aesEcbDecrypt(data, key) {
  const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

class Huami2021ChunkedEncoder {
  constructor(mtu = 23) {
    this.mtu = Math.max(23, mtu);
    this.writeHandle = 0;
    this.encryptedSeqNr = 0;
    this.sharedSessionKey = null;
  }

  setEncryption(seqNr, sessionKey) {
    this.encryptedSeqNr = seqNr >>> 0;
    this.sharedSessionKey = sessionKey;
  }

  encode(endpoint, payload, extendedFlags = true, encrypt = false) {
    this.writeHandle = (this.writeHandle + 1) & 0xff;
    const length = payload.length;
    let data = payload;

    if (extendedFlags && encrypt) {
      if (!this.sharedSessionKey) {
        throw new Error("No shared session key for encryption");
      }
      const msgKey = Buffer.alloc(16);
      for (let i = 0; i < 16; i++) {
        msgKey[i] = this.sharedSessionKey[i] ^ this.writeHandle;
      }
      let encLen = length + 8;
      if (encLen % 16 !== 0) encLen += 16 - (encLen % 16);
      const buf = Buffer.alloc(encLen);
      data.copy(buf, 0);
      buf.writeUInt32LE(this.encryptedSeqNr >>> 0, length);
      this.encryptedSeqNr = (this.encryptedSeqNr + 1) >>> 0;
      const crc = zlib.crc32(buf.subarray(0, length + 4)) >>> 0;
      buf.writeUInt32LE(crc, length + 4);
      data = aesEcbEncrypt(buf, msgKey);
    }

    const chunks = [];
    let remaining = data.length;
    let offset = 0;
    let count = 0;
    let headerSize = extendedFlags ? 11 : 10;

    while (remaining > 0) {
      let maxChunk = this.mtu - 3 - headerSize;
      if (maxChunk <= 0) maxChunk = 8;
      const take = Math.min(remaining, maxChunk);

      let flags = 0;
      if (encrypt) flags |= 0x08;
      if (count === 0) flags |= 0x01;
      if (remaining <= maxChunk) flags |= 0x06;

      const pktHeader = [];
      pktHeader.push(0x03, flags);
      if (extendedFlags) pktHeader.push(0x00);
      pktHeader.push(this.writeHandle, count & 0xff);

      let meta = Buffer.alloc(0);
      if (count === 0) {
        meta = Buffer.alloc(6);
        meta.writeUInt32LE(length >>> 0, 0);
        meta.writeUInt16LE(endpoint & 0xffff, 4);
      }

      const chunk = Buffer.concat([
        Buffer.from(pktHeader),
        meta,
        data.subarray(offset, offset + take),
      ]);
      chunks.push(chunk);

      offset += take;
      remaining -= take;
      headerSize = extendedFlags ? 5 : 4;
      count++;
    }

    return chunks;
  }
}

class Huami2021ChunkedDecoder {
  constructor(extendedFlags = true) {
    this.extendedFlags = extendedFlags;
    this.sharedSessionKey = null;
    this.currentHandle = null;
    this.currentType = 0;
    this.currentLength = 0;
    this.buffers = [];
    this.lastHandle = 0;
    this.lastCount = 0;
  }

  setEncryption(sessionKey) {
    this.sharedSessionKey = sessionKey;
  }

  decode(data) {
    if (!Buffer.isBuffer(data) || data.length < 5 || data[0] !== 0x03) {
      return { needsAck: false, result: null };
    }

    let i = 1;
    const flags = data[i++];
    const encrypted = (flags & 0x08) !== 0;
    const firstChunk = (flags & 0x01) !== 0;
    const lastChunk = (flags & 0x02) !== 0;
    const needsAck = (flags & 0x04) !== 0;

    if (this.extendedFlags) i++;
    const handle = data[i++];
    const count = data[i++];

    if (this.currentHandle !== null && this.currentHandle !== handle) {
      return { needsAck: false, result: null };
    }

    this.lastHandle = handle;
    this.lastCount = count;

    if (firstChunk) {
      this.currentLength = data.readUInt32LE(i);
      i += 4;
      this.currentType = data.readUInt16LE(i);
      i += 2;
      this.currentHandle = handle;
      this.buffers = [];
    }

    this.buffers.push(data.subarray(i));

    let result = null;
    if (lastChunk) {
      let payload = Buffer.concat(this.buffers);
      if (encrypted && this.sharedSessionKey) {
        const msgKey = Buffer.alloc(16);
        for (let j = 0; j < 16; j++) {
          msgKey[j] = this.sharedSessionKey[j] ^ handle;
        }
        payload = aesEcbDecrypt(payload, msgKey).subarray(0, this.currentLength);
      }
      result = { endpoint: this.currentType, payload };
      this.currentHandle = null;
      this.currentType = 0;
      this.buffers = [];
    }

    return { needsAck, result };
  }
}

module.exports = {
  aesEcbEncrypt,
  aesEcbDecrypt,
  Huami2021ChunkedEncoder,
  Huami2021ChunkedDecoder,
};

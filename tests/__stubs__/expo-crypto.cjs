"use strict";
const { Buffer } = require("node:buffer");
const { randomBytes } = require("node:crypto");
exports.getRandomBytes = (n) => new Uint8Array(randomBytes(n));
exports.getRandomValues = (typedArray) => {
  typedArray.set(randomBytes(typedArray.byteLength));
  return typedArray;
};
exports.randomUUID = () => require("node:crypto").randomUUID();
exports.digestStringAsync = async () => "";
exports.CryptoDigestAlgorithm = {
  SHA1: "SHA1",
  SHA256: "SHA256",
  MD5: "MD5",
  MD4: "MD4",
  MD2: "MD2",
  SHA384: "SHA384",
  SHA512: "SHA512",
};
exports.CryptoEncoding = { BASE64: "base64", HEX: "hex" };
const { createCipheriv, createDecipheriv } = require("node:crypto");
exports.AESSealedData = { fromCombined: (bytes) => Buffer.from(bytes) };
exports.aesEncryptAsync = async (bytes, key, { additionalData }) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(additionalData);
  const data = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  return { combined: async () => data };
};
exports.aesDecryptAsync = async (data, key, { additionalData }) => {
  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(additionalData);
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
};

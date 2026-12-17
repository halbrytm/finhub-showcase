/** Independent receiver: Node/OpenSSL ECDH, explicit HMAC extract/expand, AES-GCM.
 * RFC 8291 §3.4 and Appendix A, not product helpers or Web Crypto. Public RFC fixtures only. */
import { createECDH, createHmac, createDecipheriv } from 'node:crypto';
export const receiverPrivate = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';
export const receiverPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
export const authSecret = 'BTBZMqHH6r4Tts7J_aSIgg';
export const vector = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
export function decrypt(wire: Uint8Array, secret = authSecret): Buffer {
  const b = Buffer.from(wire);
  if (b[20] !== 65 || b[21] !== 4 || b.readUInt32BE(16) <= b.length - 86) throw Error('invalid single-record header');
  const sender = b.subarray(21, 86);
  const ec = createECDH('prime256v1');
  ec.setPrivateKey(Buffer.from(receiverPrivate, 'base64url'));
  const hmac = (key: Uint8Array, input: Uint8Array) => createHmac('sha256', key).update(input).digest();
  const prkKey = hmac(Buffer.from(secret, 'base64url'), ec.computeSecret(sender));
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), ec.getPublicKey(), sender, Buffer.from([1])]));
  const prk = hmac(b.subarray(0, 16), ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(b.subarray(-16));
  const padded = Buffer.concat([decipher.update(b.subarray(86, -16)), decipher.final()]);
  let i = padded.length - 1;
  while (padded[i] === 0) i--;
  if (padded[i] !== 2) throw Error('invalid final delimiter');
  return padded.subarray(0, i);
}

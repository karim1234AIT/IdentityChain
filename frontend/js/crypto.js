// ─────────────────────────────────────────────────────────────────────────────
// IdentityChain — cryptographie côté client
//   • AES-256-GCM (WebCrypto)  : chiffrement des données et des justificatifs
//   • Keccak-256 (ethers)      : empreintes d'intégrité + dérivation de clés
//   • ECDH secp256k1 (ethers)  : enveloppement de la clé AES pour chaque personne autorisée
// Aucune donnée en clair ne quitte le navigateur.
// ─────────────────────────────────────────────────────────────────────────────
import { ethers } from 'ethers';

const enc = new TextEncoder();
const dec = new TextDecoder();
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export const SCHEMA = 'identitychain/employee/v1';

// ── utilitaires ──────────────────────────────────────────────────────────────
export const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

export function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** JSON canonique : clés triées, sans espaces → même objet = même empreinte. */
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .filter((k) => value[k] !== undefined)
    .map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

/** Keccak-256 d'octets ou de texte → 0x… (32 octets) */
export const keccak = (data) => ethers.keccak256(typeof data === 'string' ? enc.encode(data) : data);

/** Clé de données (DEK) aléatoire de 256 bits, une par identité. */
export const newDataKey = () => randomBytes(32);

// ── AES-256-GCM ─────────────────────────────────────────────────────────────
const aad = (...parts) => enc.encode(['IdentityChain', ...parts].join('|'));

async function aesKey(raw, usage) {
  if (raw.length !== 32) throw new Error('Clé AES-256 invalide (32 octets attendus)');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [usage]);
}

export async function aesEncrypt(key32, plaintext, additionalData) {
  const iv = randomBytes(12); // IV de 96 bits, jamais réutilisé (aléatoire à chaque chiffrement)
  const key = await aesKey(key32, 'encrypt');
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, plaintext);
  return { iv, ct: new Uint8Array(ct) }; // ct = chiffré + tag d'authentification (16 octets)
}

export async function aesDecrypt(key32, iv, ct, additionalData) {
  const key = await aesKey(key32, 'decrypt');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, ct);
    return new Uint8Array(pt);
  } catch {
    throw new Error('Déchiffrement AES-GCM refusé : clé incorrecte ou données altérées');
  }
}

// ── Dossier personnel ───────────────────────────────────────────────────────
/**
 * Chiffre le dossier personnel d'un employé.
 * Un sel aléatoire est ajouté AVANT de calculer l'empreinte : impossible de retrouver
 * des données courtes (date de naissance, CIN…) en testant des valeurs depuis la blockchain.
 */
export async function sealIdentityData(dek, did, fields, salt = ethers.hexlify(randomBytes(16))) {
  // (le sel est réutilisé uniquement lors d'une rotation de clé : mêmes données → même empreinte)
  const record = { ...fields, _schema: SCHEMA, _salt: salt };
  const canonical = canonicalize(record);
  const plaintext = enc.encode(canonical);
  const dataHash = keccak(plaintext);
  const { iv, ct } = await aesEncrypt(dek, plaintext, aad(did, 'data'));
  const envelope = {
    app: 'IdentityChain', v: 1, kind: 'identity-data', alg: 'AES-256-GCM',
    did, iv: toB64(iv), ciphertext: toB64(ct),
  };
  return { envelope, dataHash, record };
}

/** Déchiffre le dossier et recalcule son empreinte Keccak-256. */
export async function openIdentityData(dek, did, envelope) {
  if (envelope?.app !== 'IdentityChain' || envelope.kind !== 'identity-data') throw new Error('Fichier IPFS inattendu');
  if (envelope.did?.toLowerCase() !== did.toLowerCase()) throw new Error('Ce fichier appartient à une autre identité');
  const plaintext = await aesDecrypt(dek, fromB64(envelope.iv), fromB64(envelope.ciphertext), aad(did, 'data'));
  const record = JSON.parse(dec.decode(plaintext));
  return { record, dataHash: keccak(enc.encode(canonicalize(record))) };
}

/** Empreinte d'un dossier exporté (JSON en clair) — utilisée par la page « Vérifier ». */
export const hashRecord = (record) => keccak(enc.encode(canonicalize(record)));

// ── Justificatifs ───────────────────────────────────────────────────────────
export async function sealDocument(dek, did, { name, type, bytes }) {
  const fileHash = keccak(bytes);
  const meta = enc.encode(JSON.stringify({ name, type: type || 'application/octet-stream', size: bytes.length }));
  const m = await aesEncrypt(dek, meta, aad(did, 'doc-meta', fileHash));
  const c = await aesEncrypt(dek, bytes, aad(did, 'doc', fileHash));
  const envelope = {
    app: 'IdentityChain', v: 1, kind: 'document', alg: 'AES-256-GCM', did,
    meta: { iv: toB64(m.iv), ciphertext: toB64(m.ct) },
    iv: toB64(c.iv), ciphertext: toB64(c.ct),
  };
  return { envelope, fileHash };
}

export async function openDocument(dek, did, fileHash, envelope) {
  if (envelope?.app !== 'IdentityChain' || envelope.kind !== 'document') throw new Error('Fichier IPFS inattendu');
  const meta = JSON.parse(dec.decode(
    await aesDecrypt(dek, fromB64(envelope.meta.iv), fromB64(envelope.meta.ciphertext), aad(did, 'doc-meta', fileHash)),
  ));
  const bytes = await aesDecrypt(dek, fromB64(envelope.iv), fromB64(envelope.ciphertext), aad(did, 'doc', fileHash));
  return { meta, bytes, actualHash: keccak(bytes) };
}

// ── Clé de chiffrement personnelle (dérivée d'une signature MetaMask) ───────
export function keyDerivationMessage(address, chainId, contract) {
  return [
    'IdentityChain — activation du chiffrement',
    '',
    'Signez ce message pour obtenir votre clé de chiffrement personnelle.',
    'Cette signature est gratuite et n\'autorise aucune transaction.',
    'Ne signez ce message que dans l\'application IdentityChain.',
    '',
    `Compte : ${ethers.getAddress(address)}`,
    `Réseau : ${chainId}`,
    `Contrat : ${ethers.getAddress(contract)}`,
    'Version : 1',
  ].join('\n');
}

/**
 * Signature (déterministe, RFC 6979) → Keccak-256 → clé privée secp256k1.
 * La même adresse retrouve donc toujours la même clé, sans rien stocker.
 */
export function deriveEncryptionKey(signature) {
  let seed = ethers.keccak256(ethers.concat([enc.encode('IdentityChain/enc-key/v1'), signature]));
  while (BigInt(seed) === 0n || BigInt(seed) >= SECP256K1_N) seed = ethers.keccak256(seed);
  return new ethers.SigningKey(seed);
}

function randomSigningKey() {
  for (;;) {
    const k = ethers.hexlify(randomBytes(32));
    if (BigInt(k) !== 0n && BigInt(k) < SECP256K1_N) return new ethers.SigningKey(k);
  }
}

const WRAP_LABEL = enc.encode('IdentityChain/key-wrap/v1');
function kek(sharedPoint, ephPub, recipientPub) {
  const x = ethers.getBytes(sharedPoint).slice(1, 33); // coordonnée X du point ECDH
  return ethers.getBytes(ethers.keccak256(ethers.concat([WRAP_LABEL, x, ephPub, recipientPub])));
}

/**
 * Enveloppe la clé de données pour un destinataire (ECIES) :
 *   clé éphémère → secret ECDH → Keccak-256 → clé AES qui chiffre la DEK.
 * Résultat : 33 (clé publique éphémère) + 12 (IV) + 48 (DEK chiffrée + tag) = 93 octets.
 */
export async function wrapKey(dek, recipientPublicKey, did, grantee) {
  const recipient = ethers.SigningKey.computePublicKey(recipientPublicKey, true);
  const eph = randomSigningKey();
  const ephPub = eph.compressedPublicKey;
  const shared = eph.computeSharedSecret(recipient);
  const { iv, ct } = await aesEncrypt(kek(shared, ephPub, recipient), dek, aad('wrap', did.toLowerCase(), grantee.toLowerCase()));
  return ethers.hexlify(ethers.concat([ephPub, iv, ct]));
}

export async function unwrapKey(wrapped, mySigningKey, did, me) {
  const b = ethers.getBytes(wrapped);
  if (b.length !== 93) throw new Error('Clé enveloppée invalide');
  const ephPub = ethers.hexlify(b.slice(0, 33));
  const shared = mySigningKey.computeSharedSecret(ephPub);
  return aesDecrypt(kek(shared, ephPub, mySigningKey.compressedPublicKey), b.slice(33, 45), b.slice(45),
    aad('wrap', did.toLowerCase(), me.toLowerCase()));
}

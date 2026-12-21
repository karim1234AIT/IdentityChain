// Tests de la couche cryptographique (node --test). Node fournit WebCrypto comme le navigateur.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import * as C from '../frontend/js/crypto.js';

const did = ethers.hexlify(ethers.randomBytes(32));
const fields = { matricule: 'EMP-0007', nom: 'Benali', prenom: 'Sara', email: 'sara.benali@exemple.ma', poste: 'Analyste SOC' };

test('JSON canonique : l\'ordre des clés ne change pas l\'empreinte', () => {
  assert.equal(C.canonicalize({ b: 1, a: { d: 2, c: [3, 'x'] } }), '{"a":{"c":[3,"x"],"d":2},"b":1}');
  assert.equal(C.hashRecord({ a: 1, b: 2 }), C.hashRecord({ b: 2, a: 1 }));
});

test('dossier : chiffrement AES-256-GCM puis déchiffrement + empreinte identique', async () => {
  const dek = C.newDataKey();
  const { envelope, dataHash, record } = await C.sealIdentityData(dek, did, fields);
  assert.ok(!JSON.stringify(envelope).includes('Benali'), 'aucune donnée en clair dans l\'enveloppe');
  assert.equal(record._salt.length, 34);
  const out = await C.openIdentityData(dek, did, envelope);
  assert.equal(out.record.nom, 'Benali');
  assert.equal(out.dataHash, dataHash);
  assert.equal(C.hashRecord(out.record), dataHash);
});

test('dossier : même contenu, sel différent → empreinte différente', async () => {
  const dek = C.newDataKey();
  const a = await C.sealIdentityData(dek, did, fields);
  const b = await C.sealIdentityData(dek, did, fields);
  assert.notEqual(a.dataHash, b.dataHash);
});

test('dossier : altération, mauvaise clé ou mauvais DID → refus', async () => {
  const dek = C.newDataKey();
  const { envelope } = await C.sealIdentityData(dek, did, fields);
  const ct = C.fromB64(envelope.ciphertext); ct[5] ^= 1;
  await assert.rejects(C.openIdentityData(dek, did, { ...envelope, ciphertext: C.toB64(ct) }), /altérées/);
  await assert.rejects(C.openIdentityData(C.newDataKey(), did, envelope), /altérées/);
  const other = ethers.hexlify(ethers.randomBytes(32));
  await assert.rejects(C.openIdentityData(dek, other, { ...envelope, did: other }), /altérées/); // AAD liée au DID
});

test('justificatif : chiffrement, déchiffrement, empreinte Keccak-256 du fichier', async () => {
  const dek = C.newDataKey();
  const bytes = ethers.randomBytes(200_000);
  const { envelope, fileHash } = await C.sealDocument(dek, did, { name: 'contrat.pdf', type: 'application/pdf', bytes });
  assert.equal(fileHash, ethers.keccak256(bytes));
  const out = await C.openDocument(dek, did, fileHash, envelope);
  assert.equal(out.meta.name, 'contrat.pdf');
  assert.equal(out.actualHash, fileHash);
  assert.deepEqual(out.bytes, bytes);
  await assert.rejects(C.openDocument(dek, did, ethers.ZeroHash, envelope)); // AAD liée à l'empreinte
});

test('clé personnelle : même signature → même clé ; enveloppe ECIES réservée au destinataire', async () => {
  const wallet = ethers.Wallet.createRandom();
  const msg = C.keyDerivationMessage(wallet.address, 312, ethers.ZeroAddress.replace(/0$/, '1'));
  const k1 = C.deriveEncryptionKey(await wallet.signMessage(msg));
  const k2 = C.deriveEncryptionKey(await wallet.signMessage(msg));
  assert.equal(k1.compressedPublicKey, k2.compressedPublicKey);

  const dek = C.newDataKey();
  const wrapped = await C.wrapKey(dek, k1.compressedPublicKey, did, wallet.address);
  assert.equal(ethers.getBytes(wrapped).length, 93);
  assert.deepEqual(await C.unwrapKey(wrapped, k1, did, wallet.address), dek);

  const intruder = C.deriveEncryptionKey(await ethers.Wallet.createRandom().signMessage(msg));
  await assert.rejects(C.unwrapKey(wrapped, intruder, did, wallet.address));
  await assert.rejects(C.unwrapKey(wrapped, k1, ethers.ZeroHash, wallet.address)); // AAD liée au DID
});

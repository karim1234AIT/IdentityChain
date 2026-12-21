// Tests du smart contract sur le réseau Hardhat en mémoire (EVM cancun).
// Lancer : npm test   (compile d'abord avec scripts/compile.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import hre from 'hardhat';
import * as C from '../frontend/js/crypto.js';
import { revertName } from '../frontend/js/errors.js';

const artifact = JSON.parse(readFileSync(new URL('../artifacts/IdentityChain.json', import.meta.url), 'utf8'));
const iface = new ethers.Interface(artifact.abi);
const Role = { None: 0, Employee: 1, HR: 2, Admin: 3 };
const Status = { None: 0, Active: 1, Suspended: 2, Revoked: 3 };

const provider = new ethers.BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 }); // pas de cache : appels identiques successifs
const signers = await Promise.all([0, 1, 2, 3, 4].map((i) => provider.getSigner(i)));
const [admin, hr, emp, verifier, outsider] = signers;

// Chaque compte possède une clé de chiffrement dérivée de sa signature
const encKeys = new Map();
async function encKeyOf(signer, contract) {
  const addr = await signer.getAddress();
  if (!encKeys.has(addr)) {
    const msg = C.keyDerivationMessage(addr, 31337, await contract.getAddress());
    encKeys.set(addr, C.deriveEncryptionKey(await signer.signMessage(msg)));
  }
  return encKeys.get(addr);
}

async function expectRevert(promise, name) {
  await assert.rejects(promise, (e) => {
    const got = revertName(e, iface) ?? e.message;
    assert.ok(String(got).includes(name), `attendu ${name}, obtenu ${got}`);
    return true;
  });
}

async function deploy() {
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, admin);
  const c = await factory.deploy();
  await c.waitForDeployment();
  await (await c.setRole(hr.address, Role.HR)).wait();
  for (const s of [admin, hr, emp, verifier]) {
    const k = await encKeyOf(s, c);
    await (await c.connect(s).registerEncryptionKey(k.compressedPublicKey)).wait();
  }
  encKeys.clear();
  return c;
}

async function createIdentity(c, { dek = C.newDataKey(), docs = [] } = {}) {
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const did = await c.computeDID(emp.address, salt);
  const { envelope, dataHash } = await C.sealIdentityData(dek, did, { nom: 'Benali', prenom: 'Sara' });
  const grants = [];
  for (const who of [emp, hr]) {
    const pub = await c.encryptionKeys(who.address);
    grants.push({ grantee: who.address, wrappedKey: await C.wrapKey(dek, pub, did, who.address), expiresAt: 0 });
  }
  const tx = await c.connect(hr).createIdentity(
    { wallet: emp.address, salt, dataCID: 'bafy-data-' + envelope.iv, dataHash }, docs, grants);
  await tx.wait();
  return { did, dek, dataHash, envelope };
}

test('déploiement : le déployeur est Admin', async () => {
  const c = await deploy();
  assert.equal(await c.roles(admin.address), BigInt(Role.Admin));
  assert.equal(await c.roles(hr.address), BigInt(Role.HR));
  assert.equal(await c.adminCount(), 1n);
});

test('rôles : seul l\'Admin attribue ; le dernier Admin est protégé', async () => {
  const c = await deploy();
  await expectRevert(c.connect(hr).setRole(outsider.address, Role.HR), 'NotAuthorized');
  await expectRevert(c.setRole(admin.address, Role.HR), 'LastAdmin');
  await (await c.setRole(outsider.address, Role.Admin)).wait();
  await (await c.setRole(admin.address, Role.HR)).wait();
  assert.equal(await c.adminCount(), 1n);
  const [accounts, roles] = await c.getMembers();
  assert.ok(accounts.includes(outsider.address));
  assert.equal(roles[accounts.indexOf(admin.address)], BigInt(Role.HR));
});

test('clé de chiffrement : format compressé obligatoire', async () => {
  const c = await deploy();
  await expectRevert(c.connect(outsider).registerEncryptionKey('0x1234'), 'InvalidInput');
  const k = await encKeyOf(outsider, c);
  await expectRevert(c.connect(outsider).registerEncryptionKey(k.publicKey), 'InvalidInput'); // non compressée
});

test('création : DID unique, empreinte et rôle Employé enregistrés', async () => {
  const c = await deploy();
  const { did, dataHash } = await createIdentity(c);
  const id = await c.getIdentity(did);
  assert.equal(id.wallet, emp.address);
  assert.equal(id.dataHash, dataHash);
  assert.equal(id.issuer, hr.address);
  assert.equal(id.status, BigInt(Status.Active));
  assert.equal(await c.identityOf(emp.address), did);
  assert.equal(await c.roles(emp.address), BigInt(Role.Employee));
  assert.equal(await c.identityCount(), 1n);
  assert.deepEqual([...(await c.getDids(0, 10))], [did]);
  await expectRevert(createIdentity(c), 'AlreadyExists'); // une seule identité par employé
});

test('création : réservée au RH et à l\'Admin', async () => {
  const c = await deploy();
  await expectRevert(c.connect(emp).createIdentity(
    { wallet: outsider.address, salt: ethers.ZeroHash, dataCID: 'x', dataHash: ethers.id('x') }, [], []), 'NotAuthorized');
});

test('accès : l\'employé et le RH déchiffrent, pas un tiers', async () => {
  const c = await deploy();
  const { did, dek } = await createIdentity(c);
  for (const s of [emp, hr]) {
    assert.equal(await c.hasAccess(did, s.address), true);
    const g = await c.getGrant(did, s.address);
    assert.deepEqual(await C.unwrapKey(g.wrappedKey, await encKeyOf(s, c), did, s.address), dek);
  }
  assert.equal(await c.hasAccess(did, verifier.address), false);
});

test('partage : le titulaire autorise puis révoque un vérificateur', async () => {
  const c = await deploy();
  const { did, dek } = await createIdentity(c);
  const pub = await c.encryptionKeys(verifier.address);
  const wrapped = await C.wrapKey(dek, pub, did, verifier.address);
  await (await c.connect(emp).grantAccess(did, verifier.address, wrapped, 0)).wait();
  assert.equal(await c.hasAccess(did, verifier.address), true);
  assert.deepEqual([...(await c.getSharedWith(verifier.address))], [did]);
  const g = await c.getGrant(did, verifier.address);
  assert.deepEqual(await C.unwrapKey(g.wrappedKey, await encKeyOf(verifier, c), did, verifier.address), dek);

  await expectRevert(c.connect(outsider).revokeAccess(did, verifier.address), 'NotAuthorized');
  await expectRevert(c.connect(emp).revokeAccess(did, hr.address), 'NotAuthorized'); // accordé par le RH
  await expectRevert(c.connect(hr).revokeAccess(did, emp.address), 'InvalidInput'); // le titulaire garde l'accès
  await (await c.connect(emp).revokeAccess(did, verifier.address)).wait();
  assert.equal(await c.hasAccess(did, verifier.address), false);
  assert.equal((await c.getGrant(did, verifier.address)).wrappedKey, '0x');
});

test('partage : refusé si le bénéficiaire n\'a pas de clé, ou par un tiers', async () => {
  const c = await deploy();
  const { did } = await createIdentity(c);
  await expectRevert(c.connect(hr).grantAccess(did, outsider.address, '0x01', 0), 'NoEncryptionKey');
  await expectRevert(c.connect(verifier).grantAccess(did, verifier.address, '0x01', 0), 'NotAuthorized');
});

test('partage : accès temporaire qui expire', async () => {
  const c = await deploy();
  const { did, dek } = await createIdentity(c);
  const now = (await provider.getBlock('latest')).timestamp;
  const wrapped = await C.wrapKey(dek, await c.encryptionKeys(verifier.address), did, verifier.address);
  await (await c.connect(hr).grantAccess(did, verifier.address, wrapped, now + 3600)).wait();
  assert.equal(await c.hasAccess(did, verifier.address), true);
  await hre.network.provider.send('evm_increaseTime', [3601]);
  await hre.network.provider.send('evm_mine');
  assert.equal(await c.hasAccess(did, verifier.address), false);
});

test('justificatifs : vérification par empreinte, révocation', async () => {
  const c = await deploy();
  const dek = C.newDataKey();
  const bytes = ethers.toUtf8Bytes('Contrat de travail — CDI');
  const fileHash = ethers.keccak256(bytes);
  const { did } = await createIdentity(c, { dek, docs: [{ docType: 'CONTRAT', cid: 'bafy-doc', fileHash }] });
  let v = await c.verifyDocument(fileHash);
  assert.equal(v.found, true); assert.equal(v.valid, true); assert.equal(v.did, did);
  assert.equal(v.doc.docType, 'CONTRAT');
  assert.equal((await c.verifyDocument(ethers.id('inconnu'))).found, false);
  await expectRevert(c.connect(hr).addDocuments(did, [{ docType: 'COPIE', cid: 'x', fileHash }]), 'DocumentAlreadyRegistered');
  await (await c.connect(hr).revokeDocument(did, 0)).wait();
  v = await c.verifyDocument(fileHash);
  assert.equal(v.found, true); assert.equal(v.valid, false);
  assert.equal(await c.totalDocuments(), 1n);
});

test('mise à jour : nouvelle version et nouvelle empreinte', async () => {
  const c = await deploy();
  const { did, dek } = await createIdentity(c);
  const { dataHash } = await C.sealIdentityData(dek, did, { nom: 'Benali', prenom: 'Sara', poste: 'Lead SOC' });
  await expectRevert(c.connect(emp).updateIdentity(did, 'bafy-v2', dataHash), 'NotAuthorized');
  await (await c.connect(hr).updateIdentity(did, 'bafy-v2', dataHash)).wait();
  const id = await c.getIdentity(did);
  assert.equal(id.version, 2n); assert.equal(id.dataCID, 'bafy-v2');
  assert.equal((await c.verifyIdentity(did, dataHash)).valid, true);
});

test('rotation de clé : l\'accès révoqué ne revient pas, les autres sont conservés', async () => {
  const c = await deploy();
  const fileHash = ethers.id('fichier');
  const { did, dek } = await createIdentity(c, { docs: [{ docType: 'CIN', cid: 'bafy-old', fileHash }] });
  // le titulaire partage avec le vérificateur, puis le RH le révoque
  await (await c.connect(emp).grantAccess(did, verifier.address,
    await C.wrapKey(dek, await c.encryptionKeys(verifier.address), did, verifier.address), 0)).wait();
  await (await c.connect(hr).revokeAccess(did, verifier.address)).wait();

  const newDek = C.newDataKey();
  const grants = [];
  for (const who of [emp, hr]) {
    grants.push({ grantee: who.address, expiresAt: 0,
      wrappedKey: await C.wrapKey(newDek, await c.encryptionKeys(who.address), did, who.address) });
  }
  await expectRevert(c.connect(hr).rotateKey(did, 'bafy-new', [], grants), 'InvalidInput'); // 1 CID par justificatif
  await (await c.connect(hr).rotateKey(did, 'bafy-new', ['bafy-doc-new'], grants)).wait();

  const id = await c.getIdentity(did);
  assert.equal(id.keyVersion, 2n);
  assert.equal((await c.getDocuments(did))[0].cid, 'bafy-doc-new');
  assert.equal((await c.getGrant(did, emp.address)).grantedBy, hr.address); // auteur d'origine conservé
  for (const s of [emp, hr]) {
    assert.equal(await c.hasAccess(did, s.address), true);
    const g = await c.getGrant(did, s.address);
    assert.deepEqual(await C.unwrapKey(g.wrappedKey, await encKeyOf(s, c), did, s.address), newDek);
  }
  assert.equal(await c.hasAccess(did, verifier.address), false);
});

test('statut : suspension (RH), révocation définitive (Admin) = crypto-shredding', async () => {
  const c = await deploy();
  const { did, dataHash } = await createIdentity(c);
  await (await c.connect(hr).setIdentityStatus(did, Status.Suspended)).wait();
  assert.equal((await c.verifyIdentity(did, dataHash)).valid, false);
  await expectRevert(c.connect(hr).grantAccess(did, verifier.address, '0x01', 0), 'IdentityNotActive');
  await (await c.connect(hr).setIdentityStatus(did, Status.Active)).wait();
  assert.equal((await c.verifyIdentity(did, dataHash)).valid, true);

  await expectRevert(c.connect(hr).setIdentityStatus(did, Status.Revoked), 'NotAuthorized');
  await (await c.connect(admin).setIdentityStatus(did, Status.Revoked)).wait();
  assert.equal(await c.hasAccess(did, emp.address), false);
  assert.equal((await c.getGrant(did, emp.address)).wrappedKey, '0x');
  assert.equal(await c.identityOf(emp.address), ethers.ZeroHash);
  await expectRevert(c.connect(admin).setIdentityStatus(did, Status.Active), 'IdentityNotActive');
  const v = await c.verifyIdentity(did, dataHash);
  assert.equal(v.valid, false); assert.equal(v.status, BigInt(Status.Revoked));
  await createIdentity(c); // réembauche : nouvelle identité possible
});

test('événements : journal d\'audit interrogeable', async () => {
  const c = await deploy();
  const { did } = await createIdentity(c);
  const from = await c.deploymentBlock();
  const logs = await c.queryFilter(c.filters.AccessGranted(did), from);
  assert.equal(logs.length, 2);
  const all = await c.queryFilter('*', from);
  assert.ok(all.some((l) => l.fragment?.name === 'IdentityCreated'));
});

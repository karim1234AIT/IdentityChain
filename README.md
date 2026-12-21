<div align="center">

# IdentityChain

**Employee digital identities that anyone can verify, and only authorised people can read.**

A decentralized app on ZKsync Era: personal data stays encrypted in the browser, the blockchain only keeps the proofs.

[![Solidity](https://img.shields.io/badge/Solidity-0.8-363636?logo=solidity)](contracts/IdentityChain.sol)
[![ZKsync Era](https://img.shields.io/badge/ZKsync_Era-Testnet_312-1E69FF)](https://docs.zksync.io)
[![ethers.js](https://img.shields.io/badge/ethers.js-v6-2535A0)](https://docs.ethers.org/v6/)
[![IPFS](https://img.shields.io/badge/IPFS-Pinata-65C2CB?logo=ipfs&logoColor=white)](https://docs.pinata.cloud)
[![Tests](https://img.shields.io/badge/tests-20%2F20_passing-2E7D4F)](#tests)
[![License](https://img.shields.io/badge/license-MIT-E07B2C)](LICENSE)

[Quick start](#quick-start) · [Deployment](#deployment) · [Architecture](#architecture) · [Security model](#security-model) · [Screenshots](#screenshots) · [Full report (FR)](docs/Rapport-IdentityChain.pdf)

<img src="docs/images/carte-dechiffree.jpg" width="760" alt="Decrypted employee identity card in the DApp">

</div>

---

## The problem

An HR file holds an employee's civil status, national ID, contract and diplomas. In a central database it can be changed without leaving a trace, leaked all at once, and an outside party (a recruiter, a bank) has no simple way to check that a document is the one the company actually issued.

Putting that data on a blockchain doesn't fix it: everything on-chain is public and permanent, which conflicts with data protection laws such as the GDPR or Moroccan Law 09-08.

## The approach

IdentityChain separates **the data** from **the proof**:

| Where | What is stored |
|---|---|
| **Browser** | Key generation, AES-256-GCM encryption, Keccak-256 fingerprints. Nothing leaves in clear text. |
| **IPFS (Pinata)** | The encrypted record and encrypted supporting documents, nothing else. |
| **ZKsync Era contract** | DID, CIDs, fingerprints, roles, status, audit trail, and one **wrapped key** (ECIES) per authorised reader. |

Anyone can prove a document is genuine, nobody can read it without permission, and a revoked identity becomes unreadable for everyone, even on an immutable ledger.

## Features

- **Decentralized identifier (DID)** per employee: `Keccak-256(chainId, contract, wallet, salt)`.
- **Three on-chain roles**: Admin, HR, Employee, plus an external verifier with no role.
- **Controlled sharing**: grant read access with or without an expiry date, revoke it at any time.
- **Key rotation**: new AES key, files re-encrypted, new CIDs, keys re-wrapped only for the readers that keep access.
- **Reversible suspension** and **permanent revocation** through crypto-shredding.
- **Public verification, no account needed**: a dropped PDF is hashed locally and checked against the contract.
- **Audit trail** rebuilt from contract events, each entry linked to its transaction.

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/images/creation-identite.jpg" alt="Identity creation"><br><sub>Creation: DID, AES-256-GCM, IPFS upload, ECIES wrapping, then the transaction</sub></td>
<td width="50%"><img src="docs/images/verification-complete.jpg" alt="Full verification"><br><sub>Full verification by an authorised account</sub></td>
</tr>
<tr>
<td><img src="docs/images/verif-authentique.jpg" alt="Authentic document"><br><sub>Original contract: authentic</sub></td>
<td><img src="docs/images/verif-falsifie.jpg" alt="Tampered document"><br><sub>A few words changed: unknown fingerprint</sub></td>
</tr>
<tr>
<td><img src="docs/images/rotation-etapes.jpg" alt="Key rotation"><br><sub>Key rotation: only the remaining readers receive the new key</sub></td>
<td><img src="docs/images/acces.jpg" alt="Access list"><br><sub>Access list: one row per wrapped key stored on-chain</sub></td>
</tr>
<tr>
<td><img src="docs/images/identite-suspendue.jpg" alt="Suspended identity"><br><sub>Reversible suspension</sub></td>
<td><img src="docs/images/identite-revoquee.jpg" alt="Revoked identity"><br><sub>Permanent revocation, publicly visible</sub></td>
</tr>
</table>

<sub>The interface is in French. Personal data in the screenshots is blurred.</sub>

## Architecture

<p align="center"><img src="docs/images/01-architecture.png" width="820" alt="Architecture"></p>

<details>
<summary><b>Use case diagram</b></summary>
<p align="center"><img src="docs/images/02-cas-utilisation.png" width="760"></p>
</details>

<details>
<summary><b>Identity creation sequence</b></summary>
<p align="center"><img src="docs/images/05-sequence-creation.png" width="820"></p>
</details>

<details>
<summary><b>Document verification flowchart</b></summary>
<p align="center"><img src="docs/images/06-logigramme-verification.png" width="700"></p>
</details>

## Security model

<p align="center"><img src="docs/images/04-flux-crypto.png" width="820" alt="Cryptographic pipeline"></p>

1. **Data encryption key (DEK)**: one random AES-256 key per identity. The record (canonical JSON plus a 16-byte salt) and each document are encrypted with AES-256-GCM, with associated data bound to the DID.
2. **Fingerprints**: computed **before** encryption, on the real content, so they stay valid after a key rotation.
3. **Personal encryption key**: derived from a MetaMask signature over a fixed message. It is recomputed on demand and never stored; only the public key is published.
4. **ECIES envelope** (secp256k1 + Keccak-256 + AES-GCM, 93 bytes): the DEK is wrapped for each authorised reader.

<details>
<summary><b>How an envelope is opened</b></summary>
<p align="center"><img src="docs/images/09-ecies.png" width="820"></p>
</details>

### Who can do what

Permissions combine **the role** (enforced by the contract) and **holding the key** (enforced by cryptography).

| Operation | Admin | HR | Owner | Verifier |
|---|:-:|:-:|:-:|:-:|
| Assign a role, revoke an identity permanently | ✓ | | | |
| Suspend / reactivate, revoke a document | ✓ | ✓ | | |
| Remove an access | ✓ | ✓ | own shares | |
| Create an identity | ✓ | ✓ | | |
| Edit the record, add a document, rotate the key | key | key | | |
| Grant access | key | key | key | |
| Read an identity | key | key | key | key |
| Public verification, audit trail | ✓ | ✓ | ✓ | ✓ |

<sub>"key": only if the account holds a valid wrapped key for that identity.</sub>

### Known limits

- Someone who has read a version can keep a copy. Rotation protects every **later** version, not the past.
- Metadata (who holds an identity, who has access) is visible on-chain; the content never is.
- The Pinata JWT lives in the browser and is scoped to *Files: Write* only.

## Quick start

**Requirements**: MetaMask, some test ETH on ZKsync Era Testnet (chain 312), a Pinata key with *Files: Write*, Node.js 18+ for the tests.

```bash
git clone https://github.com/karim1234AIT/IdentityChain.git
cd IdentityChain
npm install
npm test              # compiles the contract and runs the 20 tests
```

Then deploy your own contract with one of the two options below. On Windows, `lancer-dapp.bat` starts the DApp.

**Deployed contract**: [`0xbEdFA90E901b90215F098Fde5c8e65389DEB9138`](https://block-explorer.zksync-era-testnet.zksync.dev/address/0xbEdFA90E901b90215F098Fde5c8e65389DEB9138) on ZKsync Era Testnet. This is the demo instance: its Admin belongs to the authors, so deploy your own contract to develop.

> The former ZKsync Era Sepolia testnet (chain 300) was shut down on 11 December 2026. This project uses its replacement, ZKsync Era Testnet (chain 312), which still settles on Sepolia.

## Deployment

Whichever option you choose, the deploying account becomes Admin. Paste the contract address in the DApp settings (or in `frontend/js/config.js`), together with your Pinata JWT.

### Option A: local Hardhat node

```bash
npm run node          # terminal 1
npm run deploy:local  # terminal 2
npm start             # terminal 3
```

In MetaMask, add the network `http://127.0.0.1:8545` (chain 31337) and import a few of the accounts printed by `npm run node`.

### Option B: Remix IDE on ZKsync Era Testnet

1. Bridge a small amount of Sepolia ETH to ZKsync Era Testnet (`portal.zksync.io`, network *Era Testnet*).
2. Open [Remix](https://remix.ethereum.org). On the home tab, use *Import from GitHub* (or *Clone* this repository) and load `contracts/IdentityChain.sol`.
3. In *Solidity compiler*, open *Advanced configurations*: compiler 0.8.24 or later, EVM version **cancun**, optimizer **enabled, 200 runs**. The optimizer is required: without it the bytecode sits right at the 24 KB limit.
4. In *Deploy & run transactions*, choose *Injected Provider – MetaMask*, switch MetaMask to ZKsync Era Testnet (chain 312), then click *Deploy*.
5. Copy the deployed address into the DApp settings and run `npm start` (or `lancer-dapp.bat`).

A step-by-step walkthrough with screenshots, in French, is in [docs/GUIDE.md](docs/GUIDE.md).

## Tests

```text
ok 1  - deployment: the deployer is Admin
ok 2  - roles: only the Admin assigns roles; the last Admin is protected
...
ok 12 - key rotation: a revoked reader stays out, the others keep access
ok 13 - status: suspension (HR), permanent revocation (Admin) = crypto-shredding
...
ok 20 - personal key: same signature -> same key; ECIES envelope opens only for its recipient
# tests 20  # pass 20  # fail 0
```

14 tests cover the contract (local Hardhat network) and 6 cover the DApp's cryptography.

<details>
<summary><b>Gas cost per operation</b></summary>
<p align="center"><img src="docs/images/08-gas.png" width="720"></p>
</details>

## Repository layout

```text
IdentityChain/
├── contracts/IdentityChain.sol   # roles, identities, documents, access, rotation
├── frontend/                     # static DApp (HTML, CSS, JS modules)
│   └── js/
│       ├── app.js                # pages and operation flows
│       ├── crypto.js             # AES-GCM, Keccak-256, key derivation, ECIES
│       ├── chain.js              # MetaMask, network, contract
│       └── ipfs.js               # Pinata upload and download
├── test/                         # contract and cryptography tests
├── scripts/                      # compile.mjs (solc + ABI), deploy-local.mjs
└── docs/                         # guide, report, diagrams, screenshots
```

## Contributing

Issues and pull requests are welcome. Add a test for any contract change and keep `npm test` green. After editing the contract, `npm run compile` regenerates `frontend/js/abi.js`.

## Tech stack

`Solidity 0.8` · `Remix IDE` · `ZKsync Era` · `MetaMask` · `ethers.js v6` · `IPFS / Pinata` · `Web Crypto API` · `Hardhat` · `Node.js`

## Roadmap

- [ ] Automatically unpin old files after a rotation
- [ ] Selective disclosure with zero-knowledge proofs (prove "active employee" without revealing the record)
- [ ] W3C Verifiable Credentials format
- [ ] ZKsync paymaster so employees don't need ETH
- [ ] Contract audit before any production deployment

## Authors

Built by **Karim AIT MBAREK** and **Youssef IDCHAOUDI**, engineering students in Network and Information Security at ENIAD Berkane (Mohammed First University, Oujda), for the *Blockchain Technology* module supervised by Pr. Mohamed FARTITCHOU.

## License

Released under the [MIT License](LICENSE).

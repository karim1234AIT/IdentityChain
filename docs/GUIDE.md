# IdentityChain — guide étape par étape

DApp de gestion décentralisée des identités numériques des employés sur **ZKsync Era (testnet Sepolia)**.
Solidity · Remix · MetaMask · ethers.js v6 · IPFS/Pinata · AES-256-GCM · Keccak-256

> ⚠️ **Réseau : utilise la chain 312, pas la 300.**
> L'ancien testnet « ZKsync Era Sepolia » (chain ID 300) est arrêté le **11 décembre 2026**.
> Son remplaçant officiel, toujours adossé à Ethereum Sepolia, est **ZKsync Era Testnet (chain ID 312)**.
> Source : <https://www.zksync.io/blog/zksync-era-testnet-chain-312> et <https://docs.zksync.io/zksync-network/zksync-era/network-details>.

---

## Sommaire

0. [Vue d'ensemble](#0-vue-densemble)
1. [Préparer MetaMask (4 comptes)](#1-préparer-metamask)
2. [Obtenir de l'ETH de test](#2-obtenir-de-leth-de-test)
3. [Créer la clé Pinata](#3-créer-la-clé-pinata)
4. [Déployer le contrat avec Remix](#4-déployer-le-contrat-avec-remix)
5. [Lancer la DApp](#5-lancer-la-dapp)
6. [Scénario de démo complet](#6-scénario-de-démo-complet)
7. [Comment ça marche (crypto)](#7-comment-ça-marche)
8. [Sécurité, limites, RGPD / loi 09-08](#8-sécurité-limites-et-protection-des-données)
9. [Tests automatisés](#9-tests-automatisés)
10. [Dépannage](#10-dépannage)

---

## 0. Vue d'ensemble

```mermaid
flowchart LR
  subgraph Navigateur["Navigateur (DApp)"]
    F[Formulaire RH] --> E["AES-256-GCM<br/>chiffrement"]
    F --> H["Keccak-256<br/>empreintes"]
    E --> W["ECIES secp256k1<br/>clé enveloppée par personne"]
  end
  E -- fichiers chiffrés --> I[(IPFS · Pinata)]
  H -- empreintes + CID --> Z[(ZKsync Era<br/>contrat IdentityChain)]
  W -- clés enveloppées --> Z
  M[MetaMask] -- signe les transactions --> Z
```

| Où ? | Quoi ? |
|---|---|
| **IPFS (Pinata)** | Dossier personnel et justificatifs, **chiffrés** (illisibles sans clé) |
| **Blockchain (contrat)** | DID, CID IPFS, empreintes Keccak-256, rôles, statut, clés AES *enveloppées*, historique (événements) |
| **Navigateur uniquement** | Données en clair, clé AES, clé privée de chiffrement (jamais stockées) |

Les 8 fonctionnalités demandées :

| Fonctionnalité | Où c'est implémenté |
|---|---|
| Créer une identité | `createIdentity()` + page *Nouvelle identité* |
| Identifiant numérique unique | `computeDID()` = Keccak-256(chainId, contrat, wallet, sel aléatoire) |
| Chiffrer les informations | `crypto.js` : AES-256-GCM (WebCrypto), IV aléatoire, AAD liée au DID |
| Justificatifs sur IPFS | `ipfs.js` : API Pinata v3 (`uploads.pinata.cloud/v3/files`) |
| Empreintes + références on-chain | `dataHash`, `fileHash`, `dataCID`, `cid` dans le contrat |
| Rôles Admin / RH / Employé | `enum Role`, `setRole()`, modificateurs `onlyAdmin`, `onlyStaff` |
| Autoriser / révoquer | `grantAccess()`, `revokeAccess()`, `rotateKey()` (révocation forte), expiration |
| Vérifier authenticité / intégrité | `verifyDocument()`, `verifyIdentity()`, page *Vérifier*, bouton *Vérifier l'intégrité* |

Structure du projet :

```
identitychain/
├── contracts/IdentityChain.sol   ← le smart contract (à coller dans Remix)
├── frontend/                     ← la DApp (HTML/CSS/JS, aucune compilation)
│   ├── index.html
│   ├── css/style.css
│   ├── js/config.js              ← adresse du contrat (optionnel), réseaux
│   ├── js/abi.js                 ← ABI du contrat
│   ├── js/crypto.js              ← AES-256-GCM, Keccak-256, ECIES
│   ├── js/ipfs.js                ← Pinata / passerelles IPFS
│   ├── js/chain.js               ← MetaMask, réseau, ethers.js
│   ├── js/errors.js              ← messages d'erreur lisibles
│   ├── js/app.js                 ← interface
│   └── vendor/ethers.min.js      ← ethers.js 6.17.0 (local, pas besoin de CDN)
├── artifacts/IdentityChain.json  ← ABI + bytecode compilés
├── test/                         ← 20 tests automatisés (contrat + crypto)
└── scripts/compile.mjs
```

---

## 1. Préparer MetaMask

1. Installe l'extension MetaMask (Chrome, Brave ou Firefox).
2. Crée **4 comptes** (*Ajouter un compte*) et renomme-les pour la démo :
   - `Admin` (celui qui déploie le contrat)
   - `RH`
   - `Employé`
   - `Vérificateur` (ex : une banque ou une autre entreprise)
3. Ajoute le réseau **ZKsync Era Testnet** (*Réseaux → Ajouter un réseau manuellement*) :

| Champ | Valeur |
|---|---|
| Nom du réseau | ZKsync Era Testnet |
| URL RPC | `https://rpc.zksync-era-testnet.zksync.dev` |
| ID de chaîne | `312` |
| Symbole | `ETH` |
| Explorateur | `https://block-explorer.zksync-era-testnet.zksync.dev` |

> La DApp sait aussi ajouter le réseau toute seule : *Paramètres → Ajouter le réseau à MetaMask*.

---

## 2. Obtenir de l'ETH de test

Il faut un peu d'ETH sur **chaque** compte (chaque compte signe au moins une transaction : activer son chiffrement). Les frais sont minuscules : 0,02 ETH au total suffit largement.

1. **ETH Sepolia (L1)** sur le compte `Admin`, via un faucet Sepolia :
   - Google Cloud Web3 Faucet (compte Google) : <https://cloud.google.com/application/web3/faucet/ethereum/sepolia>
   - Alchemy : <https://www.alchemy.com/faucets/ethereum-sepolia>
   - QuickNode : <https://faucet.quicknode.com/ethereum/sepolia>
2. **Bridge vers ZKsync Era Testnet** : <https://portal.zksync.io/?network=era-testnet> → *Deposit* depuis Sepolia (quelques minutes).
3. **Distribue** depuis `Admin` vers `RH`, `Employé`, `Vérificateur` (≈ 0,003 ETH chacun) avec *Envoyer* dans MetaMask, sur le réseau ZKsync Era Testnet.

> Les faucets « ZKsync Sepolia » directs (Alchemy, Chainstack…) visent souvent l'ancienne chain 300 : passe par le bridge pour être sûr d'arriver sur la 312.

---

## 3. Créer la clé Pinata

1. Crée un compte gratuit sur <https://app.pinata.cloud>.
2. *API Keys → New Key* : coche uniquement **Files → Write** (principe du moindre privilège), puis copie le **JWT**.
3. *Gateways* : note ton domaine de passerelle dédiée, du type `ton-nom.mypinata.cloud`.

Tu colleras ces deux valeurs dans *Paramètres* de la DApp (étape 5). Seul le compte RH en a besoin.

---

## 4. Déployer le contrat avec Remix

ZKsync Era exécute maintenant le bytecode EVM standard (interpréteur EVM, version Cancun) : Remix fonctionne **sans plugin**.

1. Ouvre <https://remix.ethereum.org>, crée `IdentityChain.sol` et colle le contenu de `contracts/IdentityChain.sol`.
2. Onglet **Solidity Compiler** :
   - Compiler : `0.8.39` (ou toute version `0.8.24+`)
   - *Advanced Configurations* → **EVM Version : `cancun`**
   - ✅ **Enable optimization** (200 runs). **Important** : sans optimiseur, le contrat fait 24,2 Ko, presque la limite de 24 Ko ; avec, 14 Ko.
   - *Compile IdentityChain.sol* (aucun avertissement attendu).
3. Onglet **Deploy & Run** :
   - Environment : **Injected Provider – MetaMask**, compte `Admin`, réseau ZKsync Era Testnet (vérifie « Custom (312) network »).
   - Contract : `IdentityChain` → **Deploy** → confirme dans MetaMask.
4. Copie l'adresse du contrat (sous *Deployed Contracts*). Vérifie-la dans l'explorateur :
   `https://block-explorer.zksync-era-testnet.zksync.dev/address/<adresse>`.
5. (Facultatif) Test rapide dans Remix : `roles(<adresse Admin>)` doit renvoyer `3`.

> Rôles : `0 = Aucun`, `1 = Employé`, `2 = RH`, `3 = Admin`. Statuts : `1 = Active`, `2 = Suspendue`, `3 = Révoquée`.
> Tu peux appeler `setRole(<adresse RH>, 2)` directement dans Remix, ou le faire dans la DApp.

---

## 5. Lancer la DApp

La DApp est un site statique, mais elle doit être servie en **http://** (pas `file://`), sinon MetaMask ne s'injecte pas.

```bash
cd identitychain/frontend
python -m http.server 8080        # ou : npx serve . -l 8080   ou l'extension VS Code « Live Server »
```

Ouvre <http://localhost:8080>, puis *Paramètres* :

- Réseau : **ZKsync Era Testnet · Sepolia (312)**
- Adresse du contrat : celle de Remix
- JWT Pinata + passerelle dédiée
- *Enregistrer*, puis *Tester la clé Pinata*

> Astuce démo : mets l'adresse dans `frontend/js/config.js` (`CONTRACT_ADDRESS`) pour ne pas la recoller sur chaque navigateur.
> Bonus « 100 % décentralisé » : envoie le dossier `frontend/` sur Pinata (upload de dossier) et ouvre-le via `https://ton-nom.mypinata.cloud/ipfs/<CID>/`.

---

## 6. Scénario de démo complet

Change de compte dans MetaMask entre les étapes : la DApp se met à jour toute seule.

| # | Compte | Action dans la DApp | Ce que ça montre |
|---|---|---|---|
| 1 | Admin | *Tableau de bord → Activer mon chiffrement* (1 signature + 1 transaction) | Clé de chiffrement dérivée de la signature |
| 2 | Admin | *Administration* → `RH` reçoit le rôle **RH** | Gestion des rôles |
| 3 | Employé, Vérificateur, RH | Chacun se connecte et clique *Activer mon chiffrement* | Publication des clés publiques |
| 4 | RH | *Nouvelle identité* : adresse de l'employé, dossier, un PDF (contrat) → *Chiffrer et créer* | Les 7 étapes s'affichent : DID, AES-256-GCM, Keccak-256, IPFS, enveloppes, transaction |
| 5 | — | Clique un lien « Fichier chiffré » | Sur IPFS il n'y a que du chiffré (JSON avec `ciphertext`) |
| 6 | Employé | *Mon identité → Déchiffrer le dossier* | Bandeau vert « Intégrité vérifiée » |
| 7 | Employé | *Accès → Autoriser* l'adresse `Vérificateur`, durée 24 h | Partage avec consentement, accès temporaire |
| 8 | Vérificateur | *Partagées avec moi* → ouvrir → *Vérifier l'intégrité* puis *Déchiffrer et télécharger* | Vérification complète (dossier + chaque justificatif) |
| 9 | n'importe qui | *Vérifier* → déposer le PDF original → **Authentique** ; déposer un PDF modifié d'un caractère → **Inconnu** | Intégrité par empreinte Keccak-256, sans portefeuille |
| 10 | RH | *Accès → Retirer l'accès* du Vérificateur, puis *Rotation de clé* | Révocation simple puis révocation forte (re-chiffrement) |
| 11 | Vérificateur | Rouvrir l'identité | « Vous n'avez pas accès » |
| 12 | Employé | *Exporter le dossier* ; Vérificateur : *Vérifier → Une identité* avec ce fichier | Vérification d'un dossier remis hors ligne |
| 13 | RH / Admin | *Suspendre*, puis Admin *Révoquer définitivement* | Statuts ; révocation = suppression de toutes les clés (crypto-shredding) |

Chaque action a un lien « voir la transaction » vers l'explorateur, et la section *Historique* reconstruit le journal d'audit à partir des événements du contrat.

---

## 7. Comment ça marche

### Identifiant unique (DID)
`did = Keccak-256(abi.encode(chainId, adresseContrat, walletEmployé, sel aléatoire 32 octets))`
Affiché sous la forme `did:idchain:312:0x…`. Le sel rend le DID impossible à deviner, l'inclusion du chainId et du contrat évite toute collision entre déploiements. Une seule identité active par employé.

### Chiffrement des données (AES-256-GCM)
- Une **clé de données (DEK)** aléatoire de 256 bits par identité.
- IV aléatoire de 96 bits à chaque chiffrement, tag d'authentification de 128 bits.
- **AAD** (données authentifiées) = `IdentityChain|<DID>|data` (ou `|doc|<empreinte>`) : un fichier chiffré ne peut pas être « recollé » sur une autre identité, le déchiffrement échouerait.

### Empreintes (Keccak-256)
- Dossier : `Keccak-256(JSON canonique + sel de 16 octets)`. Le sel empêche de retrouver une date de naissance ou un n° de CIN en testant des valeurs contre l'empreinte publique.
- Justificatifs : `Keccak-256(octets du fichier)`. N'importe qui ayant une copie peut la vérifier.
- Triple contrôle d'intégrité : tag AES-GCM → empreinte du clair → statut on-chain.

### Autoriser / révoquer (clés enveloppées)
1. Chaque utilisateur signe un message fixe avec MetaMask. Comme les signatures sont déterministes (RFC 6979), `Keccak-256(signature)` donne toujours la même **clé privée secp256k1 de chiffrement** : rien à stocker, elle se recalcule. Seule la clé publique (33 octets) est publiée via `registerEncryptionKey()`.
2. **Autoriser** quelqu'un = chiffrer la DEK pour sa clé publique (ECIES : clé éphémère + ECDH secp256k1 → Keccak-256 → AES-256-GCM), puis `grantAccess()` stocke ces 93 octets on-chain.
3. **Révoquer** = `revokeAccess()` supprime la clé enveloppée.
4. **Révocation forte** = `rotateKey()` : nouvelle DEK, tout est re-chiffré, nouveaux CID, et la clé n'est ré-enveloppée que pour les accès conservés. Une copie de l'ancienne clé ne sert plus à rien.

Règles d'accès (vérifiées par le contrat) :

| Action | Admin | RH | Employé (titulaire) | Autre |
|---|:-:|:-:|:-:|:-:|
| Attribuer un rôle | ✅ | | | |
| Créer / modifier une identité, ajouter un justificatif | ✅ | ✅ | | |
| Suspendre / réactiver | ✅ | ✅ | | |
| Révoquer définitivement | ✅ | | | |
| Autoriser un accès | ✅ | ✅ | ✅ | |
| Retirer un accès | ✅ (sauf titulaire) | ✅ (sauf titulaire) | ses propres partages | |
| Rotation de clé | ✅ | ✅ | | |
| Vérifier un DID / justificatif | ✅ | ✅ | ✅ | ✅ |

Principe du moindre privilège : l'Admin gère les rôles mais **ne lit pas** les dossiers tant qu'on ne lui a pas donné accès.

---

## 8. Sécurité, limites et protection des données

- **Aucune donnée personnelle en clair on-chain ni sur IPFS.** Le test bout en bout vérifie qu'aucun nom n'apparaît dans les fichiers IPFS.
- **Blockchain = public et immuable** : d'où le chiffrement hors chaîne et les empreintes salées.
- **Loi marocaine 09-08 (CNDP) / RGPD, droit à l'effacement** : la révocation définitive supprime les clés enveloppées de l'état du contrat (*crypto-shredding*) ; on peut aussi désépingler les fichiers sur Pinata. Limite honnête : l'historique de la blockchain garde les anciennes transactions, et quelqu'un qui a déjà déchiffré a pu copier les données.
- **JWT Pinata dans le navigateur** : acceptable pour une démo (clé limitée à *Files : Write*). En production : un petit backend ou des *presigned URLs* Pinata.
- **Clé dérivée d'une signature** : le message indique de ne le signer que dans IdentityChain (anti-hameçonnage). Si un portefeuille produisait des signatures non déterministes, la DApp le détecte et propose de réenregistrer la clé.
- **Contrat** : pas d'ETH manipulé (pas de réentrance), erreurs personnalisées, dernier Admin protégé, révocation définitive irréversible.
- **ZKsync** : EraVM est en cours de remplacement par ZKsync Atlas ; le contrat, en bytecode EVM standard, se redéploie tel quel.

Pistes d'amélioration : attestations signées EIP-712 (vérifiables hors ligne), multisig pour l'Admin, paymaster ZKsync pour que les employés n'aient pas besoin d'ETH, preuves à divulgation nulle (prouver « employé actif » sans révéler l'identité).

---

## 9. Tests automatisés

```bash
cd identitychain
npm install
npm test      # compile avec solc 0.8.39 (optimiseur, EVM cancun) puis lance 20 tests
```

- `test/contract.test.mjs` (14 tests) : rôles, dernier admin, création, unicité, accès, partage par le titulaire, expiration, justificatifs, mise à jour, rotation de clé, suspension et révocation, journal d'événements.
- `test/crypto.test.mjs` (6 tests) : JSON canonique, AES-GCM aller-retour, sel, détection d'altération, AAD, ECIES.

La DApp a aussi été testée de bout en bout dans Chrome (chaîne Hardhat locale, MetaMask et Pinata simulés) sur le scénario de la section 6.

---

## 10. Dépannage

| Problème | Solution |
|---|---|
| Le bouton MetaMask ne fait rien | Ouvre la DApp via `http://localhost:8080`, pas en double-cliquant sur `index.html` |
| « Votre rôle ne permet pas cette action » | Vérifie le compte actif dans MetaMask et son rôle (*Administration*) |
| « Ce compte n'a pas encore activé son chiffrement » | Le compte concerné doit se connecter une fois et cliquer *Activer mon chiffrement* |
| « Solde insuffisant » | Envoie un peu d'ETH de test sur ce compte (réseau 312) |
| « Pinata refuse le JWT » | Recrée une clé avec *Files : Write* et recolle le **JWT** (pas l'API Key) |
| « Fichier IPFS introuvable » | Propagation IPFS : réessaie après quelques secondes ; renseigne ta passerelle dédiée |
| Historique vide | Le nœud RPC limite `eth_getLogs` : utilise le lien vers l'explorateur |
| Remix : erreur de déploiement / gas | Active l'optimiseur, EVM `cancun`, vérifie que MetaMask est sur la chain 312 |
| « La clé dérivée ne correspond pas » | *Paramètres → Réenregistrer ma clé*, puis demande qu'on te ré-accorde les accès |
| Données d'un autre compte encore affichées | Change de compte : la DApp efface les clés et données déchiffrées de la mémoire |

Licence MIT · ethers.js (MIT) inclus dans `frontend/vendor/`.

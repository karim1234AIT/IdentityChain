// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title  IdentityChain
 * @notice Gestion décentralisée des identités numériques des employés (ZKsync Era, testnet Sepolia).
 *
 * Principe : AUCUNE donnée personnelle en clair sur la blockchain.
 *  - Les données et justificatifs sont chiffrés dans le navigateur (AES-256-GCM)
 *    puis stockés sur IPFS (Pinata).
 *  - Le contrat ne conserve que : les références IPFS (CID), les empreintes Keccak-256,
 *    les rôles, le statut des identités et, pour chaque personne autorisée,
 *    la clé AES de l'identité "enveloppée" (chiffrée avec sa clé publique, ECIES secp256k1).
 *  - Autoriser = déposer une clé enveloppée ; révoquer = la supprimer ;
 *    révocation forte = rotation de clé (tout est re-chiffré avec une nouvelle clé).
 */
contract IdentityChain {
    // ───────────────────────────── Types ─────────────────────────────

    enum Role { None, Employee, HR, Admin }
    enum Status { None, Active, Suspended, Revoked }

    struct Identity {
        bytes32 did;          // identifiant numérique unique (Keccak-256)
        address wallet;       // adresse de l'employé (titulaire)
        string  dataCID;      // CID IPFS du dossier personnel chiffré
        bytes32 dataHash;     // empreinte Keccak-256 des données en clair (salées)
        address issuer;       // RH / Admin qui a créé l'identité
        uint64  createdAt;
        uint64  updatedAt;
        uint32  version;      // +1 à chaque mise à jour des données
        uint32  keyVersion;   // +1 à chaque rotation de clé
        Status  status;
    }

    struct Document {
        string  docType;      // ex : "CONTRAT", "DIPLOME", "CIN"
        string  cid;          // CID IPFS du justificatif chiffré
        bytes32 fileHash;     // empreinte Keccak-256 du fichier original
        address addedBy;
        uint64  addedAt;
        bool    revoked;
    }

    struct Grant {
        bytes   wrappedKey;   // clé AES de l'identité chiffrée pour le bénéficiaire
        address grantedBy;
        uint64  grantedAt;
        uint64  expiresAt;    // 0 = sans expiration
        uint32  keyVersion;   // version de clé au moment de l'autorisation
        bool    active;
    }

    struct IdentityInput { address wallet; bytes32 salt; string dataCID; bytes32 dataHash; }
    struct DocumentInput { string docType; string cid; bytes32 fileHash; }
    struct GrantInput    { address grantee; bytes wrappedKey; uint64 expiresAt; }

    struct DocRef { bytes32 did; uint32 index; bool exists; }

    // ───────────────────────────── Stockage ─────────────────────────────

    uint256 public immutable deploymentBlock;
    uint256 public adminCount;
    uint256 public totalDocuments;

    mapping(address => Role) public roles;
    address[] private members;
    mapping(address => bool) private isMember;

    /// Clé publique de chiffrement (secp256k1 compressée, 33 octets) de chaque utilisateur.
    mapping(address => bytes) public encryptionKeys;

    mapping(bytes32 => Identity) private identities;
    mapping(address => bytes32) public identityOf;
    bytes32[] private allDids;

    mapping(bytes32 => Document[]) private documents;
    mapping(bytes32 => DocRef) private documentIndex;   // fileHash → justificatif

    mapping(bytes32 => mapping(address => Grant)) private grants;
    mapping(bytes32 => address[]) private granteeList;
    mapping(bytes32 => mapping(address => bool)) private inGranteeList;
    mapping(address => bytes32[]) private sharedWith;
    mapping(address => mapping(bytes32 => bool)) private inSharedWith;

    // ───────────────────────────── Événements ─────────────────────────────

    event RoleUpdated(address indexed account, Role role, address indexed by);
    event EncryptionKeyRegistered(address indexed account, bytes publicKey);
    event IdentityCreated(bytes32 indexed did, address indexed wallet, address indexed issuer, bytes32 dataHash, string dataCID);
    event IdentityUpdated(bytes32 indexed did, uint32 version, bytes32 dataHash, string dataCID, address indexed by);
    event IdentityStatusChanged(bytes32 indexed did, Status status, address indexed by);
    event DocumentAdded(bytes32 indexed did, uint256 index, string docType, bytes32 fileHash, address indexed by);
    event DocumentRevoked(bytes32 indexed did, uint256 index, address indexed by);
    event AccessGranted(bytes32 indexed did, address indexed grantee, address indexed by, uint64 expiresAt, uint32 keyVersion);
    event AccessRevoked(bytes32 indexed did, address indexed grantee, address indexed by);
    event KeyRotated(bytes32 indexed did, uint32 keyVersion, address indexed by);

    // ───────────────────────────── Erreurs ─────────────────────────────

    error NotAuthorized();
    error InvalidAddress();
    error InvalidInput();
    error AlreadyExists();
    error IdentityNotFound();
    error IdentityNotActive();
    error NoEncryptionKey();
    error LastAdmin();
    error DocumentAlreadyRegistered();
    error GrantNotFound();

    // ───────────────────────────── Modificateurs ─────────────────────────────

    modifier onlyAdmin() {
        if (roles[msg.sender] != Role.Admin) revert NotAuthorized();
        _;
    }

    modifier onlyStaff() {
        if (!isStaff(msg.sender)) revert NotAuthorized();
        _;
    }

    constructor() {
        deploymentBlock = block.number;
        _setRole(msg.sender, Role.Admin);
    }

    // ───────────────────────────── Rôles ─────────────────────────────

    /// @notice Attribue un rôle (Admin uniquement). Le dernier Admin ne peut pas être rétrogradé.
    function setRole(address account, Role role) external onlyAdmin {
        if (account == address(0)) revert InvalidAddress();
        _setRole(account, role);
    }

    function isStaff(address account) public view returns (bool) {
        Role r = roles[account];
        return r == Role.HR || r == Role.Admin;
    }

    function _setRole(address account, Role role) internal {
        Role old = roles[account];
        if (old == Role.Admin && role != Role.Admin) {
            if (adminCount <= 1) revert LastAdmin();
            adminCount--;
        } else if (old != Role.Admin && role == Role.Admin) {
            adminCount++;
        }
        roles[account] = role;
        if (!isMember[account]) {
            isMember[account] = true;
            members.push(account);
        }
        emit RoleUpdated(account, role, msg.sender);
    }

    // ───────────────────────────── Clés de chiffrement ─────────────────────────────

    /// @notice Enregistre la clé publique de chiffrement de l'appelant (secp256k1 compressée).
    function registerEncryptionKey(bytes calldata publicKey) external {
        if (publicKey.length != 33 || (publicKey[0] != bytes1(0x02) && publicKey[0] != bytes1(0x03))) {
            revert InvalidInput();
        }
        encryptionKeys[msg.sender] = publicKey;
        emit EncryptionKeyRegistered(msg.sender, publicKey);
    }

    // ───────────────────────────── Identités ─────────────────────────────

    /// @notice DID = Keccak-256(chainId, contrat, wallet, sel aléatoire) → unique et non devinable.
    function computeDID(address wallet, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), wallet, salt));
    }

    /// @notice Crée l'identité numérique d'un employé (RH / Admin).
    /// @param input      wallet de l'employé, sel, CID des données chiffrées, empreinte des données
    /// @param docs       justificatifs chiffrés déjà envoyés sur IPFS
    /// @param initialGrants clés enveloppées (au minimum pour l'employé et pour le créateur)
    function createIdentity(
        IdentityInput calldata input,
        DocumentInput[] calldata docs,
        GrantInput[] calldata initialGrants
    ) external onlyStaff returns (bytes32 did) {
        if (input.wallet == address(0)) revert InvalidAddress();
        if (bytes(input.dataCID).length == 0 || input.dataHash == bytes32(0)) revert InvalidInput();
        if (identityOf[input.wallet] != bytes32(0)) revert AlreadyExists();

        did = computeDID(input.wallet, input.salt);
        if (identities[did].status != Status.None) revert AlreadyExists();

        Identity storage id = identities[did];
        id.did = did;
        id.wallet = input.wallet;
        id.dataCID = input.dataCID;
        id.dataHash = input.dataHash;
        id.issuer = msg.sender;
        id.createdAt = uint64(block.timestamp);
        id.updatedAt = uint64(block.timestamp);
        id.version = 1;
        id.keyVersion = 1;
        id.status = Status.Active;

        identityOf[input.wallet] = did;
        allDids.push(did);
        if (roles[input.wallet] == Role.None) _setRole(input.wallet, Role.Employee);

        emit IdentityCreated(did, input.wallet, msg.sender, input.dataHash, input.dataCID);

        _addDocuments(did, docs);
        for (uint256 i; i < initialGrants.length; ++i) {
            _grant(did, initialGrants[i], false);
        }
    }

    /// @notice Met à jour les données (nouveau CID + nouvelle empreinte, même clé).
    function updateIdentity(bytes32 did, string calldata dataCID, bytes32 dataHash) external onlyStaff {
        Identity storage id = _activeIdentity(did);
        if (bytes(dataCID).length == 0 || dataHash == bytes32(0)) revert InvalidInput();
        id.dataCID = dataCID;
        id.dataHash = dataHash;
        id.version += 1;
        id.updatedAt = uint64(block.timestamp);
        emit IdentityUpdated(did, id.version, dataHash, dataCID, msg.sender);
    }

    /// @notice Suspendre / réactiver (RH, Admin) ou révoquer définitivement (Admin).
    /// La révocation définitive supprime toutes les clés enveloppées (crypto-shredding).
    function setIdentityStatus(bytes32 did, Status status) external onlyStaff {
        Identity storage id = identities[did];
        if (id.status == Status.None) revert IdentityNotFound();
        if (status == Status.None || status == id.status) revert InvalidInput();
        if (id.status == Status.Revoked) revert IdentityNotActive();
        if (status == Status.Revoked) {
            if (roles[msg.sender] != Role.Admin) revert NotAuthorized();
            address[] storage list = granteeList[did];
            for (uint256 i; i < list.length; ++i) {
                Grant storage g = grants[did][list[i]];
                if (g.active) {
                    g.active = false;
                    delete g.wrappedKey;
                    emit AccessRevoked(did, list[i], msg.sender);
                }
            }
            identityOf[id.wallet] = bytes32(0); // permet une nouvelle identité en cas de réembauche
        }
        id.status = status;
        id.updatedAt = uint64(block.timestamp);
        emit IdentityStatusChanged(did, status, msg.sender);
    }

    // ───────────────────────────── Justificatifs ─────────────────────────────

    function addDocuments(bytes32 did, DocumentInput[] calldata docs) external onlyStaff {
        Identity storage id = _activeIdentity(did);
        if (docs.length == 0) revert InvalidInput();
        _addDocuments(did, docs);
        id.updatedAt = uint64(block.timestamp);
    }

    function revokeDocument(bytes32 did, uint256 index) external onlyStaff {
        if (identities[did].status == Status.None) revert IdentityNotFound();
        Document[] storage list = documents[did];
        if (index >= list.length || list[index].revoked) revert InvalidInput();
        list[index].revoked = true;
        emit DocumentRevoked(did, index, msg.sender);
    }

    function _addDocuments(bytes32 did, DocumentInput[] calldata docs) internal {
        Document[] storage list = documents[did];
        for (uint256 i; i < docs.length; ++i) {
            DocumentInput calldata d = docs[i];
            if (bytes(d.cid).length == 0 || d.fileHash == bytes32(0)) revert InvalidInput();
            if (documentIndex[d.fileHash].exists) revert DocumentAlreadyRegistered();
            documentIndex[d.fileHash] = DocRef(did, uint32(list.length), true);
            list.push(Document(d.docType, d.cid, d.fileHash, msg.sender, uint64(block.timestamp), false));
            totalDocuments++;
            emit DocumentAdded(did, list.length - 1, d.docType, d.fileHash, msg.sender);
        }
    }

    // ───────────────────────────── Accès ─────────────────────────────

    /// @notice Autorise `grantee` à lire l'identité. Appelant : RH / Admin ou le titulaire.
    function grantAccess(bytes32 did, address grantee, bytes calldata wrappedKey, uint64 expiresAt) external {
        Identity storage id = _activeIdentity(did);
        if (!isStaff(msg.sender) && id.wallet != msg.sender) revert NotAuthorized();
        _grant(did, GrantInput(grantee, wrappedKey, expiresAt), false);
    }

    /// @notice Révoque un accès. RH / Admin : tout accès sauf celui du titulaire.
    /// Le titulaire : uniquement les partages qu'il a lui-même accordés.
    function revokeAccess(bytes32 did, address grantee) external {
        Identity storage id = identities[did];
        if (id.status == Status.None) revert IdentityNotFound();
        if (grantee == id.wallet) revert InvalidInput();
        Grant storage g = grants[did][grantee];
        if (!g.active) revert GrantNotFound();
        if (!isStaff(msg.sender) && !(id.wallet == msg.sender && g.grantedBy == msg.sender)) revert NotAuthorized();
        g.active = false;
        delete g.wrappedKey;
        emit AccessRevoked(did, grantee, msg.sender);
    }

    /// @notice Révocation forte : nouvelle clé AES, données re-chiffrées (nouveaux CID),
    /// clés ré-enveloppées uniquement pour les accès conservés. Empreintes inchangées.
    function rotateKey(
        bytes32 did,
        string calldata newDataCID,
        string[] calldata newDocCIDs,
        GrantInput[] calldata newGrants
    ) external onlyStaff {
        Identity storage id = _activeIdentity(did);
        Document[] storage list = documents[did];
        if (bytes(newDataCID).length == 0 || newDocCIDs.length != list.length) revert InvalidInput();
        id.keyVersion += 1;
        id.dataCID = newDataCID;
        id.updatedAt = uint64(block.timestamp);
        for (uint256 i; i < list.length; ++i) {
            if (bytes(newDocCIDs[i]).length == 0) revert InvalidInput();
            list[i].cid = newDocCIDs[i];
        }
        emit KeyRotated(did, id.keyVersion, msg.sender);
        for (uint256 i; i < newGrants.length; ++i) {
            _grant(did, newGrants[i], true);
        }
    }

    function _grant(bytes32 did, GrantInput memory gi, bool preserve) internal {
        if (gi.grantee == address(0)) revert InvalidAddress();
        if (gi.wrappedKey.length == 0) revert InvalidInput();
        if (encryptionKeys[gi.grantee].length == 0) revert NoEncryptionKey();
        if (gi.expiresAt != 0 && gi.expiresAt <= block.timestamp) revert InvalidInput();

        Grant storage g = grants[did][gi.grantee];
        bool keep = preserve && g.active;
        uint32 kv = identities[did].keyVersion;

        g.wrappedKey = gi.wrappedKey;
        if (!keep) {
            g.grantedBy = msg.sender;
            g.grantedAt = uint64(block.timestamp);
        }
        g.expiresAt = gi.expiresAt;
        g.keyVersion = kv;
        g.active = true;

        if (!inGranteeList[did][gi.grantee]) {
            inGranteeList[did][gi.grantee] = true;
            granteeList[did].push(gi.grantee);
        }
        if (!inSharedWith[gi.grantee][did]) {
            inSharedWith[gi.grantee][did] = true;
            sharedWith[gi.grantee].push(did);
        }
        emit AccessGranted(did, gi.grantee, msg.sender, gi.expiresAt, kv);
    }

    function _activeIdentity(bytes32 did) internal view returns (Identity storage id) {
        id = identities[did];
        if (id.status == Status.None) revert IdentityNotFound();
        if (id.status != Status.Active) revert IdentityNotActive();
    }

    // ───────────────────────────── Lecture ─────────────────────────────

    /// @notice Accès valide = actif, à la version de clé courante et non expiré.
    function hasAccess(bytes32 did, address account) public view returns (bool) {
        Grant storage g = grants[did][account];
        return g.active
            && g.keyVersion == identities[did].keyVersion
            && (g.expiresAt == 0 || g.expiresAt >= block.timestamp);
    }

    function getIdentity(bytes32 did) external view returns (Identity memory) {
        return identities[did];
    }

    function getDocuments(bytes32 did) external view returns (Document[] memory) {
        return documents[did];
    }

    function getGrant(bytes32 did, address account) external view returns (Grant memory) {
        return grants[did][account];
    }

    function getGrantees(bytes32 did) external view returns (address[] memory) {
        return granteeList[did];
    }

    function getSharedWith(address account) external view returns (bytes32[] memory) {
        return sharedWith[account];
    }

    function identityCount() external view returns (uint256) {
        return allDids.length;
    }

    function getDids(uint256 offset, uint256 limit) external view returns (bytes32[] memory page) {
        uint256 n = allDids.length;
        if (offset >= n) return new bytes32[](0);
        uint256 end = offset + limit > n ? n : offset + limit;
        page = new bytes32[](end - offset);
        for (uint256 i = offset; i < end; ++i) page[i - offset] = allDids[i];
    }

    function getMembers() external view returns (address[] memory accounts, Role[] memory memberRoles) {
        accounts = members;
        memberRoles = new Role[](accounts.length);
        for (uint256 i; i < accounts.length; ++i) memberRoles[i] = roles[accounts[i]];
    }

    // ───────────────────────────── Vérification ─────────────────────────────

    /// @notice Vérifie une empreinte de données pour un DID (intégrité + authenticité de l'émetteur).
    function verifyIdentity(bytes32 did, bytes32 dataHash)
        external
        view
        returns (bool valid, Status status, address issuer, bool issuerIsStaff, uint32 version, uint64 updatedAt)
    {
        Identity storage id = identities[did];
        status = id.status;
        issuer = id.issuer;
        issuerIsStaff = isStaff(id.issuer);
        version = id.version;
        updatedAt = id.updatedAt;
        valid = status == Status.Active && id.dataHash == dataHash && dataHash != bytes32(0);
    }

    /// @notice Vérifie un justificatif à partir de l'empreinte Keccak-256 du fichier.
    function verifyDocument(bytes32 fileHash)
        external
        view
        returns (bool found, bool valid, bytes32 did, uint256 index, Document memory doc, Status identityStatus)
    {
        DocRef storage ref = documentIndex[fileHash];
        if (!ref.exists) return (false, false, bytes32(0), 0, doc, Status.None);
        found = true;
        did = ref.did;
        index = ref.index;
        doc = documents[did][index];
        identityStatus = identities[did].status;
        valid = !doc.revoked && identityStatus == Status.Active;
    }
}

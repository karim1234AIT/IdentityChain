// ─────────────────────────────────────────────────────────────────────────────
// Configuration. Après le déploiement dans Remix, vous pouvez coller l'adresse du
// contrat ici (CONTRACT_ADDRESS) OU directement dans l'onglet « Paramètres » de la DApp.
// ─────────────────────────────────────────────────────────────────────────────

export const CONTRACT_ADDRESS = '0xbEdFA90E901b90215F098Fde5c8e65389DEB9138'; // déployé le 11/12/2026 sur ZKsync Era Testnet (312)
export const DEFAULT_CHAIN_ID = 312;     // ZKsync Era Testnet (Sepolia)
export const DEFAULT_GATEWAY = '';       // ex : 'mon-nom.mypinata.cloud' (passerelle dédiée Pinata)

export const NETWORKS = {
  312: {
    chainId: 312,
    name: 'ZKsync Era Testnet',
    label: 'ZKsync Era Testnet · Sepolia (312)',
    rpc: 'https://rpc.zksync-era-testnet.zksync.dev',
    explorer: 'https://block-explorer.zksync-era-testnet.zksync.dev',
    note: 'Testnet officiel de ZKsync Era sur Sepolia (remplace la chain 300).',
  },
  300: {
    chainId: 300,
    name: 'ZKsync Era Sepolia (ancien)',
    label: 'ZKsync Era Sepolia · ancien (300)',
    rpc: 'https://sepolia.era.zksync.dev',
    explorer: 'https://sepolia.explorer.zksync.io',
    note: 'Ancien testnet, arrêt annoncé pour le 11 décembre 2026 : utilisez la chain 312.',
  },
  31337: {
    chainId: 31337,
    name: 'Hardhat local',
    label: 'Hardhat local (31337)',
    rpc: 'http://127.0.0.1:8545',
    explorer: '',
    note: 'Blockchain locale de développement.',
  },
};

export const DOC_TYPES = {
  CONTRAT: 'Contrat de travail',
  DIPLOME: 'Diplôme',
  CIN: 'Carte nationale d\'identité',
  ATTESTATION: 'Attestation de travail',
  RIB: 'Relevé d\'identité bancaire',
  AUTRE: 'Autre justificatif',
};

/** Champs du dossier personnel (chiffrés, jamais en clair sur la blockchain). */
export const FIELDS = [
  { key: 'matricule', label: 'Matricule', required: true, placeholder: 'EMP-2026-014' },
  { key: 'nom', label: 'Nom', required: true },
  { key: 'prenom', label: 'Prénom', required: true },
  { key: 'email', label: 'E-mail professionnel', type: 'email', required: true },
  { key: 'telephone', label: 'Téléphone', type: 'tel' },
  { key: 'dateNaissance', label: 'Date de naissance', type: 'date' },
  { key: 'cin', label: 'N° CIN' },
  { key: 'poste', label: 'Poste', required: true },
  { key: 'departement', label: 'Département', required: true },
  { key: 'dateEmbauche', label: 'Date d\'embauche', type: 'date', required: true },
];

export const MAX_FILE_MB = 10;

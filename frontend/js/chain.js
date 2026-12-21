// Connexion MetaMask, réseau ZKsync et accès au contrat (ethers.js v6).
import { ethers } from 'ethers';
import { IDENTITY_CHAIN_ABI } from './abi.js';
import { CONTRACT_ADDRESS, DEFAULT_CHAIN_ID, DEFAULT_GATEWAY, NETWORKS } from './config.js';

export const iface = new ethers.Interface(IDENTITY_CHAIN_ABI);
export const ROLE = { None: 0, Employee: 1, HR: 2, Admin: 3 };
export const STATUS = { None: 0, Active: 1, Suspended: 2, Revoked: 3 };

const KEY = 'identitychain.settings';
let cachedSettings;

export function settings() {
  if (!cachedSettings) {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* stockage indisponible */ }
    cachedSettings = {
      chainId: DEFAULT_CHAIN_ID, contractAddress: CONTRACT_ADDRESS, pinataJwt: '', gateway: DEFAULT_GATEWAY, ...stored,
    };
  }
  return cachedSettings;
}

export function saveSettings(patch) {
  cachedSettings = { ...settings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cachedSettings)); } catch { /* stockage indisponible */ }
  resetProviders();
}

export const network = () => NETWORKS[settings().chainId] ?? NETWORKS[DEFAULT_CHAIN_ID];
export const hasContract = () => ethers.isAddress(settings().contractAddress || '');

export const explorerTx = (h) => (network().explorer ? `${network().explorer}/tx/${h}` : '');
export const explorerAddress = (a) => (network().explorer ? `${network().explorer}/address/${a}` : '');

// ── état de session (la clé de chiffrement n'est jamais écrite sur disque) ──
export const session = {
  account: null,
  walletChainId: null,
  role: ROLE.None,
  encKey: null,
  deks: new Map(),       // did:keyVersion → clé AES déchiffrée (mémoire uniquement)
};

let readProvider;
let browserProvider;

function resetProviders() {
  readProvider = undefined;
  browserProvider = undefined;
}

export function getReadProvider() {
  if (session.account && window.ethereum && session.walletChainId === network().chainId) {
    browserProvider ??= new ethers.BrowserProvider(window.ethereum, undefined, { cacheTimeout: -1 });
    return browserProvider;
  }
  readProvider ??= new ethers.JsonRpcProvider(network().rpc, network().chainId, { staticNetwork: true, cacheTimeout: -1 });
  return readProvider;
}

export function readContract() {
  if (!hasContract()) throw new Error('Adresse du contrat non configurée (onglet Paramètres).');
  return new ethers.Contract(settings().contractAddress, IDENTITY_CHAIN_ABI, getReadProvider());
}

export async function writeContract() {
  if (!session.account) throw new Error('Connectez d\'abord MetaMask.');
  await ensureNetwork();
  browserProvider ??= new ethers.BrowserProvider(window.ethereum, undefined, { cacheTimeout: -1 });
  const signer = await browserProvider.getSigner(session.account);
  return new ethers.Contract(settings().contractAddress, IDENTITY_CHAIN_ABI, signer);
}

export async function getSigner() {
  await ensureNetwork();
  browserProvider ??= new ethers.BrowserProvider(window.ethereum, undefined, { cacheTimeout: -1 });
  return browserProvider.getSigner(session.account);
}

export async function connectWallet() {
  if (!window.ethereum) throw new Error('MetaMask n\'est pas détecté. Installez l\'extension puis rechargez la page.');
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  session.account = accounts[0] ? ethers.getAddress(accounts[0]) : null;
  session.walletChainId = Number(await window.ethereum.request({ method: 'eth_chainId' }));
  return session.account;
}

/** Bascule MetaMask sur le bon réseau (et l'ajoute s'il est inconnu). */
export async function ensureNetwork() {
  const net = network();
  const current = Number(await window.ethereum.request({ method: 'eth_chainId' }));
  session.walletChainId = current;
  if (current === net.chainId) return;
  const hex = '0x' + net.chainId.toString(16);
  try {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
    await addNetworkToWallet();
  }
  session.walletChainId = net.chainId;
  resetProviders();
}

export async function addNetworkToWallet() {
  const net = network();
  await window.ethereum.request({
    method: 'wallet_addEthereumChain',
    params: [{
      chainId: '0x' + net.chainId.toString(16),
      chainName: net.name,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: [net.rpc],
      ...(net.explorer ? { blockExplorerUrls: [net.explorer] } : {}),
    }],
  });
}

/** Envoie une transaction et attend sa confirmation. */
export async function send(txPromise) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  if (receipt?.status !== 1) throw new Error('La transaction a échoué.');
  return { hash: tx.hash, receipt };
}

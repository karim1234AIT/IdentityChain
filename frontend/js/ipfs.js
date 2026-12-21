// IPFS via Pinata (API v3). Seuls des fichiers CHIFFRÉS sont envoyés.
import { settings } from './chain.js';

const UPLOAD_URL = 'https://uploads.pinata.cloud/v3/files';
const FALLBACK_GATEWAYS = ['https://gateway.pinata.cloud', 'https://ipfs.io', 'https://dweb.link'];

const cleanDomain = (d) => (d || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

export function gatewayUrl(cid) {
  const domain = cleanDomain(settings().gateway);
  return `${domain ? 'https://' + domain : FALLBACK_GATEWAYS[0]}/ipfs/${cid}`;
}

/** Envoie un objet JSON (enveloppe chiffrée) sur IPFS public et renvoie son CID. */
export async function uploadJSON(obj, name) {
  const jwt = settings().pinataJwt?.trim();
  if (!jwt) throw new Error('Ajoutez votre JWT Pinata dans Paramètres pour envoyer des fichiers sur IPFS.');
  const form = new FormData();
  form.append('file', new Blob([JSON.stringify(obj)], { type: 'application/json' }), name);
  form.append('network', 'public');
  form.append('name', name);
  const res = await fetch(UPLOAD_URL, { method: 'POST', headers: { Authorization: `Bearer ${jwt}` }, body: form });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 160);
    if (res.status === 401 || res.status === 403) throw new Error(`Pinata refuse le JWT (${res.status}). Vérifiez la clé et la permission Files : Write.`);
    throw new Error(`Envoi IPFS impossible (Pinata ${res.status}) ${detail}`);
  }
  const json = await res.json();
  const cid = json?.data?.cid;
  if (!cid) throw new Error('Réponse Pinata inattendue (CID absent).');
  return cid;
}

const cache = new Map();

/** Récupère un JSON depuis IPFS en essayant plusieurs passerelles. */
export async function fetchJSON(cid) {
  if (cache.has(cid)) return cache.get(cid);
  const domain = cleanDomain(settings().gateway);
  const bases = [...new Set([domain && 'https://' + domain, ...FALLBACK_GATEWAYS].filter(Boolean))];
  let lastError;
  for (const base of bases) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(`${base}/ipfs/${cid}`, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`${base} → HTTP ${res.status}`);
      const json = await res.json();
      cache.set(cid, json);
      return json;
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Fichier IPFS introuvable pour le moment (${cid.slice(0, 12)}…). Réessayez dans quelques secondes. ${lastError?.message ?? ''}`);
}

export async function testPinata() {
  const jwt = settings().pinataJwt?.trim();
  if (!jwt) throw new Error('JWT Pinata manquant.');
  const res = await fetch('https://api.pinata.cloud/data/testAuthentication', { headers: { Authorization: `Bearer ${jwt}` } });
  if (!res.ok) throw new Error(`JWT refusé (HTTP ${res.status}).`);
  return true;
}

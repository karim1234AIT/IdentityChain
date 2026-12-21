// ─────────────────────────────────────────────────────────────────────────────
// IdentityChain — interface (vanilla JS, modules ES)
// ─────────────────────────────────────────────────────────────────────────────
import { ethers } from 'ethers';
import * as C from './crypto.js';
import { FIELDS, DOC_TYPES, NETWORKS, MAX_FILE_MB } from './config.js';
import {
  settings, saveSettings, network, hasContract, explorerTx, explorerAddress, session,
  readContract, writeContract, getSigner, connectWallet, ensureNetwork, addNetworkToWallet, send, ROLE, STATUS, iface,
} from './chain.js';
import { uploadJSON, fetchJSON, gatewayUrl, testPinata } from './ipfs.js';
import { friendlyError } from './errors.js';

// ── petits utilitaires ─────────────────────────────────────────────────────
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const view = $('#view');
const ZERO = ethers.ZeroHash;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (h, a = 6, b = 4) => (h ? `${h.slice(0, a)}…${h.slice(-b)}` : '');
const ROLE_NAMES = ['Aucun rôle', 'Employé', 'RH', 'Administrateur'];
const STATUS_NAMES = ['Inconnue', 'Active', 'Suspendue', 'Révoquée'];
const STATUS_CLASS = ['muted', 'ok', 'warn', 'bad'];
const fmtDate = (s) => (Number(s) ? new Date(Number(s) * 1000).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const isStaff = () => session.role === ROLE.HR || session.role === ROLE.Admin;
const same = (a, b) => (a || '').toLowerCase() === (b || '').toLowerCase();
const records = new Map(); // did → { record, dataHash, ok } (mémoire uniquement)

const addr = (a) => {
  const url = explorerAddress(a);
  const label = `<span class="mono" title="${esc(a)}">${esc(short(a))}</span>`;
  return url ? `<a href="${url}" target="_blank" rel="noopener">${label}</a>` : label;
};
const txLink = (h) => (explorerTx(h) ? `<a href="${explorerTx(h)}" target="_blank" rel="noopener">voir la transaction</a>` : `<span class="mono">${short(h)}</span>`);
const badge = (status) => `<span class="badge ${STATUS_CLASS[Number(status)]}">${STATUS_NAMES[Number(status)]}</span>`;

// ── toasts & boîtes de dialogue ────────────────────────────────────────────
function toast(message, kind = 'info', html = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<p>${esc(message)}</p>${html}`;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 9000 : 6000);
}

const dialog = $('#dialog');
let dialogLocked = false;
dialog.addEventListener('cancel', (e) => { if (dialogLocked) e.preventDefault(); });
function openDialog(html, { locked = false } = {}) {
  dialogLocked = locked;
  $('#dialog-body').innerHTML = html;
  if (!dialog.open) dialog.showModal();
}
function closeDialog() { dialogLocked = false; dialog.close(); }

function confirmDialog({ title, body, confirm = 'Confirmer', danger = false }) {
  return new Promise((resolve) => {
    openDialog(`<h2 id="dialog-title">${esc(title)}</h2><div class="prose">${body}</div>
      <div class="dialog-actions"><button class="btn" type="button" id="dlg-no">Annuler</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" id="dlg-yes">${esc(confirm)}</button></div>`);
    $('#dlg-no').onclick = () => { closeDialog(); resolve(false); };
    $('#dlg-yes').onclick = () => { closeDialog(); resolve(true); };
    dialog.addEventListener('close', () => resolve(false), { once: true });
  });
}

/** Fenêtre de progression : chaque étape cryptographique / IPFS / blockchain est affichée. */
function pipeline(title, steps) {
  openDialog(`<h2 id="dialog-title">${esc(title)}</h2>
    <ol class="pipeline">${steps.map((s, i) => `<li data-i="${i}"><span class="dot" aria-hidden="true"></span>
      <div><span class="step-name">${esc(s)}</span><div class="step-detail"></div></div></li>`).join('')}</ol>
    <div class="pipeline-result" id="pipeline-result"></div>
    <div class="dialog-actions"><button class="btn" type="button" id="pipeline-close" disabled>Fermer</button></div>`, { locked: true });
  const li = (i) => $(`.pipeline li[data-i="${i}"]`);
  const close = $('#pipeline-close');
  close.onclick = closeDialog;
  return {
    async step(i, fn) {
      li(i).className = 'running';
      li(i).setAttribute('aria-current', 'step');
      try {
        const out = await fn((html) => { li(i).querySelector('.step-detail').innerHTML = html; });
        li(i).className = 'done';
        li(i).removeAttribute('aria-current');
        return out;
      } catch (e) {
        li(i).className = 'failed';
        li(i).querySelector('.step-detail').textContent = friendlyError(e, iface);
        dialogLocked = false;
        close.disabled = false;
        e.handled = true;
        throw e;
      }
    },
    finish(html) {
      $('#pipeline-result').innerHTML = html;
      dialogLocked = false;
      close.disabled = false;
      close.focus();
    },
  };
}

function report(e) {
  console.error(e);
  if (!e?.handled) toast(friendlyError(e, iface), 'error');
}

// ── clé de chiffrement personnelle ─────────────────────────────────────────
async function ensureEncKey({ allowRegister = true, force = false } = {}) {
  if (session.encKey && !force) return session.encKey;
  if (!session.account) throw new Error('Connectez d\'abord MetaMask.');
  const c = readContract();
  const registered = await c.encryptionKeys(session.account);
  const signer = await getSigner();
  const msg = C.keyDerivationMessage(session.account, network().chainId, settings().contractAddress);
  const key = C.deriveEncryptionKey(await signer.signMessage(msg));
  const hasKey = registered && registered !== '0x';
  if (hasKey && !same(registered, key.compressedPublicKey) && !force) {
    throw new Error('La clé dérivée ne correspond pas à celle enregistrée. Réenregistrez-la dans Paramètres (les accès existants devront être ré-accordés).');
  }
  if (!hasKey || force) {
    if (!allowRegister) throw new Error('Activez d\'abord votre chiffrement (tableau de bord).');
    const w = await writeContract();
    const { hash } = await send(w.registerEncryptionKey(key.compressedPublicKey));
    toast('Chiffrement activé pour ce compte.', 'ok', txLink(hash));
    session.myKey = key.compressedPublicKey;
  }
  session.encKey = key;
  renderChrome();
  return key;
}

/** Récupère (et met en cache) la clé AES d'une identité en déballant notre accès. */
async function getDek(did) {
  const c = readContract();
  const [id, grant, ok] = await Promise.all([c.getIdentity(did), c.getGrant(did, session.account), c.hasAccess(did, session.account)]);
  if (!ok) throw new Error('Vous n\'avez pas (ou plus) d\'accès valide à cette identité.');
  const cacheKey = `${did}:${id.keyVersion}`;
  if (session.deks.has(cacheKey)) return session.deks.get(cacheKey);
  const key = await ensureEncKey({ allowRegister: false });
  const dek = await C.unwrapKey(grant.wrappedKey, key, did, session.account);
  session.deks.set(cacheKey, dek);
  return dek;
}

async function decryptRecord(did) {
  const c = readContract();
  const id = await c.getIdentity(did);
  const dek = await getDek(did);
  const envelope = await fetchJSON(id.dataCID);
  const { record, dataHash } = await C.openIdentityData(dek, did, envelope);
  const entry = { record, dataHash, ok: same(dataHash, id.dataHash) };
  records.set(did, entry);
  return entry;
}

const fullName = (r) => [r?.prenom, r?.nom].filter(Boolean).join(' ');

// ── session & habillage ────────────────────────────────────────────────────
async function refreshSession() {
  session.encKey = null;
  session.deks.clear();
  records.clear();
  session.role = ROLE.None;
  session.myDid = ZERO;
  session.myKey = '0x';
  if (session.account && hasContract()) {
    try {
      const c = readContract();
      const [role, myDid, myKey] = await Promise.all([c.roles(session.account), c.identityOf(session.account), c.encryptionKeys(session.account)]);
      Object.assign(session, { role: Number(role), myDid, myKey });
    } catch (e) {
      console.warn(e);
      toast('Contrat injoignable : vérifiez l\'adresse et le réseau dans Paramètres.', 'error');
    }
  }
  renderChrome();
  await router();
}

function renderChrome() {
  const net = network();
  const wrong = session.account && session.walletChainId !== net.chainId;
  $('#topbar-status').innerHTML = `
    <span class="pill ${wrong ? 'pill-warn' : ''}" title="${esc(net.note)}">${esc(net.label)}</span>
    ${wrong ? '<button class="btn btn-small" type="button" data-action="switch-network">Basculer MetaMask sur ce réseau</button>' : ''}
    ${session.account ? `<span class="pill pill-role">${ROLE_NAMES[session.role]}${session.encKey ? ' · clé déverrouillée' : ''}</span>` : ''}`;
  const btn = $('#connect-btn');
  btn.textContent = session.account ? short(session.account) : 'Connecter MetaMask';
  btn.classList.toggle('btn-primary', !session.account);
  btn.title = session.account || '';
  const show = {
    account: !!session.account,
    identity: session.myDid && session.myDid !== ZERO,
    staff: isStaff(),
    admin: session.role === ROLE.Admin,
  };
  $$('[data-need]').forEach((el) => { el.hidden = !show[el.dataset.need]; });
  $('#sidebar-foot').innerHTML = hasContract()
    ? `Contrat ${addr(settings().contractAddress)}`
    : '<a href="#/settings">Configurer l\'adresse du contrat</a>';
}

// ── routeur ─────────────────────────────────────────────────────────────────
const routes = {
  '': renderDashboard,
  me: renderMe,
  shared: renderShared,
  create: renderCreate,
  directory: renderDirectory,
  identity: renderIdentity,
  verify: renderVerify,
  admin: renderAdmin,
  settings: renderSettings,
};
const PUBLIC = new Set(['', 'settings', 'verify']);

async function router() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, arg] = path.split('/');
  $$('#sidebar a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.route === (name || 'dashboard')));
  if (!PUBLIC.has(name) && !hasContract()) return renderNeedsContract();
  const fn = routes[name] ?? renderDashboard;
  view.innerHTML = '<p class="loading">Chargement…</p>';
  try {
    await fn(arg, new URLSearchParams(query));
  } catch (e) {
    console.error(e);
    view.innerHTML = `<section class="empty"><h1>Impossible d'afficher cette page</h1><p>${esc(friendlyError(e, iface))}</p>
      <p><a class="btn" href="#/settings">Vérifier les paramètres</a></p></section>`;
  }
}

function renderNeedsContract() {
  view.innerHTML = `<section class="empty"><h1>Reliez la DApp à votre contrat</h1>
    <p>Collez l'adresse du contrat IdentityChain déployé avec Remix dans les paramètres.</p>
    <p><a class="btn btn-primary" href="#/settings">Ouvrir les paramètres</a></p></section>`;
}

function needAccount() {
  if (session.account) return false;
  view.innerHTML = `<section class="empty"><h1>Connectez votre portefeuille</h1><p>Cette page dépend de votre compte MetaMask.</p>
    <p><button class="btn btn-primary" type="button" data-action="connect">Connecter MetaMask</button></p></section>`;
  return true;
}

// ── carte d'identité numérique (élément signature) ────────────────────────
function guillocheSvg() {
  const paths = [];
  for (let k = 0; k < 16; k++) {
    let d = '';
    for (let x = 0; x <= 640; x += 8) {
      const y = 120 + Math.sin(x / 38 + k * 0.42) * (34 + k * 2.2) * Math.cos(x / 190 - k * 0.11);
      d += `${x ? 'L' : 'M'}${x} ${y.toFixed(1)}`;
    }
    paths.push(`<path d="${d}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240" preserveAspectRatio="none"><g fill="none" stroke="#1E5F8C" stroke-opacity=".16" stroke-width=".8">${paths.join('')}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
document.documentElement.style.setProperty('--guilloche', guillocheSvg());

function mrz(did, hash, version, keyVersion) {
  const line1 = `IDC<${network().chainId}<${(did || ZERO).slice(2).toUpperCase()}`;
  const line2 = `${(hash || ZERO).slice(2).toUpperCase()}<V${version ?? 0}<K${keyVersion ?? 0}`;
  return `<div class="mrz" aria-label="Identifiant et empreinte"><span>${line1}</span><span>${line2}</span></div>`;
}

function idCard({ did, id, entry, sample = false }) {
  const r = entry?.record;
  const name = r ? fullName(r) : '';
  const initials = r ? `${(r.prenom || '?')[0]}${(r.nom || '?')[0]}`.toUpperCase() : '';
  const status = Number(id?.status ?? STATUS.Active);
  return `<article class="idcard ${status !== STATUS.Active ? 'idcard-' + STATUS_CLASS[status] : ''}">
    <div class="idcard-head"><span>Identité numérique d'employé</span><span>${esc(network().name)}</span></div>
    <div class="idcard-main">
      <div class="idcard-photo ${r ? '' : 'locked'}" aria-hidden="true">${r ? esc(initials) : lockIcon()}</div>
      <div class="idcard-fields">
        <p class="idcard-name">${r ? esc(name) : sample ? 'Données chiffrées' : 'Dossier chiffré'}</p>
        <p class="idcard-role">${r ? esc([r.poste, r.departement].filter(Boolean).join(' — ')) : 'Déchiffrable uniquement par les comptes autorisés'}</p>
        <dl>
          <div><dt>Matricule</dt><dd>${r ? esc(r.matricule) : '••••••'}</dd></div>
          <div><dt>Titulaire</dt><dd class="mono">${id ? esc(short(id.wallet, 8, 6)) : '0x••••…••••'}</dd></div>
          <div><dt>Version</dt><dd>${id ? `v${id.version} · clé ${id.keyVersion}` : 'v1 · clé 1'}</dd></div>
        </dl>
      </div>
      <div class="idcard-stamp ${STATUS_CLASS[status]}">${STATUS_NAMES[status]}</div>
    </div>
    ${mrz(did, id?.dataHash ?? (sample ? C.keccak('dossier-exemple') : ZERO), id?.version ?? 1, id?.keyVersion ?? 1)}
  </article>`;
}
const lockIcon = () => '<svg viewBox="0 0 24 24" width="28" height="28"><path fill="none" stroke="currentColor" stroke-width="1.6" d="M7 11V8a5 5 0 0110 0v3M5.5 11h13v9h-13z"/></svg>';

// ── Tableau de bord ────────────────────────────────────────────────────────
async function renderDashboard() {
  const net = network();
  let html = '';
  if (!session.account) {
    html += `<section class="hero">
      <div class="hero-text">
        <h1>Les identités de vos employés, chiffrées et vérifiables.</h1>
        <p>Les dossiers et justificatifs sont chiffrés dans votre navigateur, stockés sur IPFS, et seules leurs empreintes sont inscrites sur ${esc(net.name)}. Chaque accès se donne et se retire depuis cette page.</p>
        <div class="row"><button class="btn btn-primary" type="button" data-action="connect">Connecter MetaMask</button>
        <a class="btn" href="#/verify">Vérifier un justificatif</a></div>
      </div>
      <div class="hero-card">${idCard({ did: C.keccak('exemple'), sample: true })}</div>
    </section>`;
  } else {
    html += `<header class="page-head"><h1>Tableau de bord</h1><p>Connecté en tant que <strong>${ROLE_NAMES[session.role]}</strong> · ${addr(session.account)}</p></header>`;
    html += setupChecklist();
  }

  if (hasContract()) {
    try {
      const c = readContract();
      const [count, docs, members, admins] = await Promise.all([c.identityCount(), c.totalDocuments(), c.getMembers(), c.adminCount()]);
      html += `<section class="stats" aria-label="Chiffres clés">
        <div><strong>${count}</strong><span>identités</span></div>
        <div><strong>${docs}</strong><span>justificatifs</span></div>
        <div><strong>${members[0].length}</strong><span>comptes avec un rôle</span></div>
        <div><strong>${admins}</strong><span>administrateur${admins > 1n ? 's' : ''}</span></div>
      </section>
      <section class="panel"><h2>Activité récente</h2><div id="activity"><p class="loading">Lecture des événements…</p></div></section>`;
    } catch (e) {
      html += `<section class="panel"><p class="error">Lecture du contrat impossible : ${esc(friendlyError(e, iface))}</p></section>`;
    }
  }
  html += architecturePanel();
  view.innerHTML = html;
  if (hasContract() && $('#activity')) loadActivity($('#activity'));
}

function setupChecklist() {
  const net = network();
  const steps = [
    { ok: !!session.account, label: 'Portefeuille connecté', detail: addr(session.account) },
    { ok: session.walletChainId === net.chainId, label: `MetaMask sur ${net.name}`, action: '<button class="btn btn-small" type="button" data-action="switch-network">Basculer</button>' },
    { ok: hasContract(), label: 'Contrat configuré', action: '<a class="btn btn-small" href="#/settings">Paramètres</a>' },
    { ok: session.myKey && session.myKey !== '0x', label: 'Chiffrement activé pour ce compte', detail: 'Une signature, puis une transaction qui publie votre clé publique.', action: '<button class="btn btn-small btn-primary" type="button" data-action="activate-key">Activer mon chiffrement</button>' },
  ];
  if (isStaff()) steps.push({ ok: !!settings().pinataJwt, label: 'Clé Pinata enregistrée (envoi IPFS)', action: '<a class="btn btn-small" href="#/settings">Ajouter</a>' });
  if (session.role === ROLE.None) steps.push({ ok: false, label: 'Rôle attribué par un administrateur', detail: 'Sans rôle, vous pouvez recevoir des partages et vérifier des justificatifs.' });
  return `<section class="panel"><h2>Mise en route</h2><ol class="checklist">${steps.map((s) => `
    <li class="${s.ok ? 'ok' : ''}"><span class="check" aria-hidden="true"></span><div><strong>${esc(s.label)}</strong>${s.detail ? `<p>${s.detail}</p>` : ''}</div>
    ${!s.ok && s.action ? s.action : ''}</li>`).join('')}</ol></section>`;
}

function architecturePanel() {
  return `<section class="panel"><h2>Où va chaque information</h2>
    <div class="flow">
      <div class="flow-node"><h3>Votre navigateur</h3><p>Chiffre avec AES-256-GCM, calcule les empreintes Keccak-256, enveloppe la clé pour chaque personne autorisée.</p></div>
      <div class="flow-arrow" aria-hidden="true"></div>
      <div class="flow-split">
        <div class="flow-node"><h3>IPFS · Pinata</h3><p>Fichiers chiffrés uniquement : dossier personnel et justificatifs.</p></div>
        <div class="flow-node"><h3>${esc(network().name)}</h3><p>DID, CID IPFS, empreintes, rôles, statut et clés enveloppées. Aucune donnée personnelle en clair.</p></div>
      </div>
    </div></section>`;
}

function describe(log) {
  const a = log.args;
  switch (log.fragment?.name) {
    case 'RoleUpdated': return `${short(a.account)} reçoit le rôle ${ROLE_NAMES[Number(a.role)]}`;
    case 'EncryptionKeyRegistered': return `${short(a.account)} active son chiffrement`;
    case 'IdentityCreated': return `Identité créée pour ${short(a.wallet)}`;
    case 'IdentityUpdated': return `Dossier mis à jour (version ${a.version})`;
    case 'IdentityStatusChanged': return `Identité ${STATUS_NAMES[Number(a.status)].toLowerCase()}`;
    case 'DocumentAdded': return `Justificatif ajouté : ${DOC_TYPES[a.docType] ?? a.docType}`;
    case 'DocumentRevoked': return `Justificatif n° ${Number(a.index) + 1} révoqué`;
    case 'AccessGranted': return `Accès accordé à ${short(a.grantee)}${Number(a.expiresAt) ? ` jusqu'au ${fmtDate(a.expiresAt)}` : ''}`;
    case 'AccessRevoked': return `Accès retiré à ${short(a.grantee)}`;
    case 'KeyRotated': return `Rotation de clé (version ${a.keyVersion})`;
    default: return log.fragment?.name ?? 'Événement';
  }
}

async function loadEvents(filter) {
  const c = readContract();
  const from = await c.deploymentBlock();
  return c.queryFilter(filter, from);
}

async function loadActivity(target, did) {
  try {
    const c = readContract();
    let logs;
    if (did) {
      const names = ['IdentityCreated', 'IdentityUpdated', 'IdentityStatusChanged', 'DocumentAdded', 'DocumentRevoked', 'AccessGranted', 'AccessRevoked', 'KeyRotated'];
      logs = (await Promise.all(names.map((n) => loadEvents(c.filters[n](did))))).flat();
    } else {
      logs = await loadEvents('*');
    }
    logs.sort((x, y) => y.blockNumber - x.blockNumber || y.index - x.index);
    logs = logs.slice(0, did ? 40 : 8);
    if (!logs.length) { target.innerHTML = '<p class="muted">Aucun événement pour le moment.</p>'; return; }
    const provider = c.runner;
    const blocks = new Map();
    await Promise.all([...new Set(logs.map((l) => l.blockNumber))].map(async (n) => blocks.set(n, await provider.getBlock(n))));
    target.innerHTML = `<ol class="timeline">${logs.map((l) => `<li>
      <time>${fmtDate(blocks.get(l.blockNumber)?.timestamp)}</time>
      <span>${esc(describe(l))}</span>
      ${l.args?.did && !did ? `<a href="#/identity/${l.args.did}">identité ${short(l.args.did, 8, 4)}</a>` : ''}
      ${txLink(l.transactionHash)}</li>`).join('')}</ol>`;
  } catch (e) {
    const url = explorerAddress(settings().contractAddress);
    target.innerHTML = `<p class="muted">Historique indisponible depuis ce nœud RPC. ${url ? `<a href="${url}" target="_blank" rel="noopener">Voir le contrat dans l'explorateur</a>` : ''}</p>`;
    console.warn(e);
  }
}

// ── Mon identité & partages ────────────────────────────────────────────────
async function renderMe() {
  if (needAccount()) return;
  if (!session.myDid || session.myDid === ZERO) {
    view.innerHTML = `<section class="empty"><h1>Aucune identité pour ce compte</h1>
      <p>Les RH créent votre identité à partir de votre adresse ${addr(session.account)}. Activez d'abord votre chiffrement pour qu'ils puissent vous donner accès.</p>
      ${session.myKey === '0x' ? '<p><button class="btn btn-primary" type="button" data-action="activate-key">Activer mon chiffrement</button></p>' : ''}</section>`;
    return;
  }
  return renderIdentity(session.myDid);
}

async function renderShared() {
  if (needAccount()) return;
  const c = readContract();
  const dids = [...(await c.getSharedWith(session.account))].filter((d) => !same(d, session.myDid));
  const rows = await Promise.all(dids.map(async (did) => ({ did, id: await c.getIdentity(did), ok: await c.hasAccess(did, session.account) })));
  view.innerHTML = `<header class="page-head"><h1>Partagées avec moi</h1><p>Identités dont on vous a confié la clé de lecture.</p></header>
    ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Identité</th><th>Titulaire</th><th>Statut</th><th>Votre accès</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><a class="mono" href="#/identity/${r.did}">${short(r.did, 10, 6)}</a></td><td>${addr(r.id.wallet)}</td><td>${badge(r.id.status)}</td>
      <td>${r.ok ? '<span class="badge ok">Valide</span>' : '<span class="badge muted">Retiré ou expiré</span>'}</td></tr>`).join('')}
    </tbody></table></div>` : '<section class="empty"><p>Personne n\'a encore partagé d\'identité avec ce compte. Communiquez votre adresse à l\'employé ou aux RH.</p></section>'}`;
}

// ── Annuaire (RH / Admin) ──────────────────────────────────────────────────
async function renderDirectory() {
  if (needAccount()) return;
  const c = readContract();
  const dids = [...(await c.getDids(0, 500))].reverse();
  const items = await Promise.all(dids.map(async (did) => ({ did, id: await c.getIdentity(did), mine: await c.hasAccess(did, session.account) })));
  view.innerHTML = `<header class="page-head"><h1>Annuaire des identités</h1>
    <p>${items.length} identité${items.length > 1 ? 's' : ''} enregistrée${items.length > 1 ? 's' : ''}. Les noms n'apparaissent qu'après déchiffrement.</p></header>
    <div class="toolbar"><label class="search"><span class="sr">Filtrer</span><input type="search" id="dir-filter" placeholder="Filtrer par adresse, DID ou nom déchiffré"></label>
    <a class="btn btn-primary" href="#/create">Nouvelle identité</a></div>
    ${items.length ? `<div class="table-wrap"><table id="dir-table"><thead><tr><th>Identité</th><th>Titulaire</th><th>Nom</th><th>Statut</th><th>Mise à jour</th><th>Votre accès</th></tr></thead><tbody>
    ${items.map(({ did, id, mine }) => { const n = fullName(records.get(did)?.record); return `<tr data-search="${esc([did, id.wallet, n].join(' ').toLowerCase())}">
      <td><a class="mono" href="#/identity/${did}">${short(did, 10, 6)}</a></td><td>${addr(id.wallet)}</td><td>${n ? esc(n) : '<span class="muted">chiffré</span>'}</td>
      <td>${badge(id.status)}</td><td>${fmtDate(id.updatedAt)}</td><td>${mine ? 'Oui' : '<span class="muted">Non</span>'}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<section class="empty"><p>Aucune identité. Commencez par en créer une.</p></section>'}`;
  $('#dir-filter')?.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase().trim();
    $$('#dir-table tbody tr').forEach((tr) => { tr.hidden = q && !tr.dataset.search.includes(q); });
  });
}

// ── Création d'identité ────────────────────────────────────────────────────
function fieldInputs(values = {}) {
  return FIELDS.map((f) => `<label class="field"><span>${esc(f.label)}${f.required ? ' <em>requis</em>' : ''}</span>
    <input name="${f.key}" type="${f.type || 'text'}" ${f.required ? 'required' : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} value="${esc(values[f.key] ?? '')}" autocomplete="off"></label>`).join('');
}

const docTypeOptions = () => Object.entries(DOC_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
const docRow = () => `<div class="doc-row"><select name="docType" aria-label="Type de justificatif">${docTypeOptions()}</select>
  <input type="file" name="docFile" aria-label="Fichier"><button class="btn btn-small btn-ghost" type="button" data-action="remove-doc-row">Retirer</button></div>`;

async function renderCreate() {
  if (needAccount()) return;
  if (!isStaff()) { view.innerHTML = '<section class="empty"><h1>Réservé aux RH</h1><p>Seuls les comptes RH ou Administrateur créent des identités.</p></section>'; return; }
  view.innerHTML = `<header class="page-head"><h1>Nouvelle identité</h1>
    <p>Tout est chiffré dans ce navigateur avant l'envoi. La blockchain ne reçoit que le DID, les CID et les empreintes.</p></header>
    <form class="panel form" id="create-form" novalidate>
      <h2>Compte de l'employé</h2>
      <label class="field wide"><span>Adresse MetaMask de l'employé <em>requis</em></span>
        <input name="wallet" required placeholder="0x…" autocomplete="off" spellcheck="false"><small id="wallet-hint">L'employé doit avoir activé son chiffrement dans IdentityChain.</small></label>
      <h2>Dossier personnel</h2>
      <div class="grid">${fieldInputs()}</div>
      <h2>Justificatifs</h2>
      <p class="muted">PDF ou image, ${MAX_FILE_MB} Mo maximum chacun. Leur empreinte Keccak-256 permettra à n'importe qui de vérifier une copie.</p>
      <div id="doc-rows">${docRow()}</div>
      <button class="btn btn-small" type="button" data-action="add-doc-row">Ajouter un justificatif</button>
      <div class="form-actions"><button class="btn btn-primary" type="submit">Chiffrer et créer l'identité</button></div>
    </form>`;
  $('#create-form [name=wallet]').addEventListener('change', checkEmployeeWallet);
}

async function checkEmployeeWallet(e) {
  const hint = $('#wallet-hint');
  const value = e.target.value.trim();
  if (!ethers.isAddress(value)) { hint.textContent = 'Adresse invalide.'; hint.className = 'error'; return; }
  const c = readContract();
  const [key, existing] = await Promise.all([c.encryptionKeys(value), c.identityOf(value)]);
  if (existing !== ZERO) { hint.innerHTML = `Ce compte a déjà une identité : <a href="#/identity/${existing}">l'ouvrir</a>.`; hint.className = 'error'; }
  else if (key === '0x') { hint.textContent = 'Ce compte n\'a pas encore activé son chiffrement : demandez à l\'employé de se connecter et de l\'activer.'; hint.className = 'error'; }
  else { hint.textContent = 'Compte prêt : clé de chiffrement trouvée.'; hint.className = 'ok'; }
}

async function readFiles(form) {
  const rows = $$('.doc-row', form);
  const docs = [];
  for (const row of rows) {
    const file = $('[name=docFile]', row).files[0];
    if (!file) continue;
    if (file.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`${file.name} dépasse ${MAX_FILE_MB} Mo.`);
    docs.push({ docType: $('[name=docType]', row).value, name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return docs;
}

async function submitCreate(form) {
  const data = Object.fromEntries(new FormData(form));
  const wallet = (data.wallet || '').trim();
  if (!ethers.isAddress(wallet)) throw new Error('Adresse de l\'employé invalide.');
  const missing = FIELDS.filter((f) => f.required && !String(data[f.key] || '').trim()).map((f) => f.label);
  if (missing.length) throw new Error(`Champs requis : ${missing.join(', ')}.`);
  const fields = Object.fromEntries(FIELDS.map((f) => [f.key, String(data[f.key] || '').trim()]).filter(([, v]) => v));
  const files = await readFiles(form);
  const employee = ethers.getAddress(wallet);
  const c = readContract();

  const p = pipeline('Création de l\'identité', [
    'Vérification des comptes et des clés publiques',
    'Génération du DID et de la clé AES-256',
    'Chiffrement du dossier (AES-256-GCM) et empreinte Keccak-256',
    `Chiffrement des justificatifs (${files.length})`,
    'Envoi des fichiers chiffrés sur IPFS',
    'Enveloppement de la clé pour l\'employé et pour vous',
    'Transaction createIdentity sur ZKsync',
  ]);
  try {
    const keys = await p.step(0, async (out) => {
      const [empKey, existing] = await Promise.all([c.encryptionKeys(employee), c.identityOf(employee)]);
      if (existing !== ZERO) throw new Error('Cet employé possède déjà une identité active.');
      if (empKey === '0x') throw new Error('L\'employé n\'a pas activé son chiffrement : il doit se connecter une fois à la DApp.');
      const myKey = await ensureEncKey();
      out(`Employé ${short(employee)} : clé trouvée. Vous : clé ${short(myKey.compressedPublicKey, 8, 4)}.`);
      return { empKey, myKey: myKey.compressedPublicKey };
    });
    const { did, salt, dek } = await p.step(1, async (out) => {
      const saltHex = ethers.hexlify(C.randomBytes(32));
      const d = await c.computeDID(employee, saltHex);
      out(`<span class="mono">did:idchain:${network().chainId}:${short(d, 10, 8)}</span>`);
      return { did: d, salt: saltHex, dek: C.newDataKey() };
    });
    const sealed = await p.step(2, async (out) => {
      const s = await C.sealIdentityData(dek, did, fields);
      out(`Empreinte <span class="mono">${short(s.dataHash, 10, 8)}</span>`);
      return s;
    });
    const docs = await p.step(3, async (out) => {
      const list = [];
      for (const f of files) {
        const s = await C.sealDocument(dek, did, f);
        list.push({ ...s, docType: f.docType, name: f.name });
      }
      out(list.length ? list.map((d) => `${esc(d.name)} → <span class="mono">${short(d.fileHash, 8, 6)}</span>`).join('<br>') : 'Aucun justificatif joint.');
      const hashes = new Set();
      for (const d of list) {
        if (hashes.has(d.fileHash)) throw new Error(`Le fichier ${d.name} est joint deux fois.`);
        hashes.add(d.fileHash);
        const v = await c.verifyDocument(d.fileHash);
        if (v.found) throw new Error(`${d.name} est déjà enregistré sur une autre identité.`);
      }
      return list;
    });
    const cids = await p.step(4, async (out) => {
      const tag = did.slice(2, 10);
      const dataCID = await uploadJSON(sealed.envelope, `identitychain-${tag}-dossier.json`);
      const docCIDs = [];
      for (const [i, d] of docs.entries()) docCIDs.push(await uploadJSON(d.envelope, `identitychain-${tag}-justificatif-${i + 1}.json`));
      out([dataCID, ...docCIDs].map((cid) => `<a class="mono" href="${gatewayUrl(cid)}" target="_blank" rel="noopener">${short(cid, 10, 6)}</a>`).join('<br>'));
      return { dataCID, docCIDs };
    });
    const grants = await p.step(5, async (out) => {
      const list = [{ grantee: employee, wrappedKey: await C.wrapKey(dek, keys.empKey, did, employee), expiresAt: 0 }];
      if (!same(employee, session.account)) {
        list.push({ grantee: session.account, wrappedKey: await C.wrapKey(dek, keys.myKey, did, session.account), expiresAt: 0 });
      }
      out(`${list.length} clé${list.length > 1 ? 's' : ''} enveloppée${list.length > 1 ? 's' : ''} (ECIES secp256k1, 93 octets chacune).`);
      return list;
    });
    const { hash } = await p.step(6, async (out) => {
      out('Confirmez la transaction dans MetaMask…');
      const w = await writeContract();
      const res = await send(w.createIdentity(
        { wallet: employee, salt, dataCID: cids.dataCID, dataHash: sealed.dataHash },
        docs.map((d, i) => ({ docType: d.docType, cid: cids.docCIDs[i], fileHash: d.fileHash })),
        grants,
      ));
      out(txLink(res.hash));
      return res;
    });
    session.deks.set(`${did}:1`, dek);
    records.set(did, { record: sealed.record, dataHash: sealed.dataHash, ok: true });
    p.finish(`<p class="ok">Identité créée. ${txLink(hash)}</p><p><a class="btn btn-primary" href="#/identity/${did}" data-action="close-dialog">Ouvrir l'identité</a></p>`);
    form.reset();
  } catch (e) {
    if (!e.handled) throw e;
  }
}

// ── Détail d'une identité ──────────────────────────────────────────────────
async function renderIdentity(did) {
  if (!did || !ethers.isHexString(did, 32)) throw new Error('DID invalide.');
  const c = readContract();
  const id = await c.getIdentity(did);
  if (Number(id.status) === STATUS.None) throw new Error('Aucune identité ne correspond à ce DID.');
  const [docs, grantees, membersRaw] = await Promise.all([c.getDocuments(did), c.getGrantees(did), c.getMembers()]);
  const grants = await Promise.all(grantees.map(async (a) => ({ address: a, g: await c.getGrant(did, a), valid: await c.hasAccess(did, a) })));
  const roleOf = new Map(membersRaw[0].map((a, i) => [a.toLowerCase(), Number(membersRaw[1][i])]));
  const me = session.account;
  const status = Number(id.status);
  const active = status === STATUS.Active;
  const isOwner = me && same(me, id.wallet);
  const myAccess = me ? await c.hasAccess(did, me) : false;
  const staff = isStaff();
  if (!myAccess) records.delete(did); // accès retiré : on oublie aussi la copie déchiffrée en mémoire
  const entry = records.get(did);
  const canEdit = staff && myAccess && active;
  const now = Math.floor(Date.now() / 1000);

  const grantState = ({ g, valid }) => {
    if (!g.active) return '<span class="badge muted">Retiré</span>';
    if (valid) return '<span class="badge ok">Valide</span>';
    if (Number(g.expiresAt) && Number(g.expiresAt) < now) return '<span class="badge muted">Expiré</span>';
    return '<span class="badge warn">Clé obsolète</span>';
  };
  const canRevoke = ({ address, g }) => g.active && !same(address, id.wallet) && !same(address, me)
    && (staff || (isOwner && same(g.grantedBy, me)));
  const who = (a) => `${addr(a)} <span class="muted">${same(a, id.wallet) ? 'titulaire' : ROLE_NAMES[roleOf.get(a.toLowerCase()) ?? 0]}${same(a, me) ? ' · vous' : ''}</span>`;

  view.innerHTML = `
    <header class="page-head"><h1>${isOwner ? 'Mon identité' : 'Identité'}</h1>
      <p class="mono did" title="${esc(did)}">did:idchain:${network().chainId}:${esc(did)}</p></header>
    <div class="identity-top">
      ${idCard({ did, id, entry })}
      <aside class="panel facts">
        <dl>
          <div><dt>Titulaire</dt><dd>${addr(id.wallet)}</dd></div>
          <div><dt>Émise par</dt><dd>${addr(id.issuer)} <span class="muted">${ROLE_NAMES[roleOf.get(id.issuer.toLowerCase()) ?? 0]}</span></dd></div>
          <div><dt>Créée le</dt><dd>${fmtDate(id.createdAt)}</dd></div>
          <div><dt>Mise à jour</dt><dd>${fmtDate(id.updatedAt)}</dd></div>
          <div><dt>Dossier IPFS</dt><dd><a class="mono" href="${gatewayUrl(id.dataCID)}" target="_blank" rel="noopener" title="Fichier chiffré">${esc(short(id.dataCID, 10, 6))}</a></dd></div>
          <div><dt>Votre accès</dt><dd>${myAccess ? '<span class="badge ok">Autorisé</span>' : '<span class="badge muted">Aucun</span>'}</dd></div>
        </dl>
        <div class="actions">
          ${myAccess ? `<button class="btn btn-primary" type="button" data-action="decrypt" data-did="${did}">${entry ? 'Déchiffrer à nouveau' : 'Déchiffrer le dossier'}</button>
            <button class="btn" type="button" data-action="verify-all" data-did="${did}">Vérifier l'intégrité</button>` : ''}
          ${myAccess && entry ? `<button class="btn" type="button" data-action="export" data-did="${did}">Exporter le dossier</button>` : ''}
          ${canEdit ? `<button class="btn" type="button" data-action="edit" data-did="${did}">Modifier</button>
            <button class="btn" type="button" data-action="add-doc" data-did="${did}">Ajouter un justificatif</button>
            <button class="btn" type="button" data-action="rotate" data-did="${did}">Rotation de clé</button>` : ''}
          ${staff && status === STATUS.Active ? `<button class="btn" type="button" data-action="status" data-did="${did}" data-status="${STATUS.Suspended}">Suspendre</button>` : ''}
          ${staff && status === STATUS.Suspended ? `<button class="btn" type="button" data-action="status" data-did="${did}" data-status="${STATUS.Active}">Réactiver</button>` : ''}
          ${session.role === ROLE.Admin && status !== STATUS.Revoked ? `<button class="btn btn-danger" type="button" data-action="status" data-did="${did}" data-status="${STATUS.Revoked}">Révoquer définitivement</button>` : ''}
          <button class="btn btn-ghost" type="button" data-action="copy" data-text="${location.origin}${location.pathname}#/verify?did=${did}">Copier le lien de vérification</button>
        </div>
      </aside>
    </div>

    <section class="panel" id="record-panel"><h2>Dossier personnel</h2>${recordSection(entry, myAccess)}</section>

    <section class="panel"><h2>Justificatifs</h2>
      ${docs.length ? `<div class="table-wrap"><table><thead><tr><th>Type</th><th>Empreinte Keccak-256</th><th>Ajouté le</th><th>État</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
      ${docs.map((d, i) => `<tr><td>${esc(DOC_TYPES[d.docType] ?? d.docType)}</td><td><span class="mono" title="${d.fileHash}">${short(d.fileHash, 10, 8)}</span></td>
        <td>${fmtDate(d.addedAt)}</td><td>${d.revoked ? '<span class="badge bad">Révoqué</span>' : '<span class="badge ok">Valide</span>'}</td>
        <td class="cell-actions">${myAccess ? `<button class="btn btn-small" type="button" data-action="download" data-did="${did}" data-index="${i}">Déchiffrer et télécharger</button>` : ''}
        <a class="btn btn-small btn-ghost" href="${gatewayUrl(d.cid)}" target="_blank" rel="noopener">Fichier chiffré</a>
        ${staff && !d.revoked ? `<button class="btn btn-small btn-ghost" type="button" data-action="revoke-doc" data-did="${did}" data-index="${i}">Révoquer</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Aucun justificatif.</p>'}
    </section>

    <section class="panel"><h2>Accès</h2>
      <p class="muted">Chaque ligne correspond à une clé enveloppée stockée sur la blockchain. Retirer un accès supprime la clé ; la rotation de clé rend aussi inutilisable toute copie déjà obtenue.</p>
      <div class="table-wrap"><table><thead><tr><th>Compte</th><th>Accordé par</th><th>Le</th><th>Expire</th><th>État</th><th><span class="sr">Actions</span></th></tr></thead><tbody>
      ${grants.map((x) => `<tr><td>${who(x.address)}</td><td>${Number(x.g.grantedAt) ? addr(x.g.grantedBy) : '—'}</td><td>${fmtDate(x.g.grantedAt)}</td>
        <td>${Number(x.g.expiresAt) ? fmtDate(x.g.expiresAt) : 'Jamais'}</td><td>${grantState(x)}</td>
        <td class="cell-actions">${canRevoke(x) ? `<button class="btn btn-small btn-ghost" type="button" data-action="revoke-access" data-did="${did}" data-address="${x.address}">Retirer l'accès</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>
      ${(staff || isOwner) && active ? (myAccess ? `<form class="grant-form" id="grant-form" data-did="${did}">
        <label class="field"><span>Autoriser une adresse</span><input name="grantee" placeholder="0x… (le compte doit avoir activé son chiffrement)" required autocomplete="off" spellcheck="false"></label>
        <label class="field"><span>Durée</span><select name="duration"><option value="0">Sans limite</option><option value="3600">1 heure</option><option value="86400">24 heures</option><option value="604800">7 jours</option><option value="2592000">30 jours</option></select></label>
        <button class="btn btn-primary" type="submit">Autoriser</button></form>`
        : '<p class="muted">Pour accorder un accès, vous devez vous-même détenir la clé de cette identité.</p>') : ''}
    </section>

    <section class="panel"><h2>Historique</h2><div id="history"><p class="loading">Lecture des événements…</p></div></section>`;
  loadActivity($('#history'), did);
}

function recordSection(entry, myAccess) {
  if (!entry) {
    return myAccess
      ? '<p class="muted">Le dossier est chiffré. Déchiffrez-le pour l\'afficher : une signature MetaMask déverrouille votre clé, rien n\'est envoyé.</p>'
      : '<p class="muted">Vous n\'avez pas accès à ce dossier. Le titulaire ou les RH peuvent vous l\'accorder.</p>';
  }
  const r = entry.record;
  return `<div class="integrity ${entry.ok ? 'ok' : 'bad'}">${entry.ok
    ? `Intégrité vérifiée : l'empreinte Keccak-256 recalculée correspond à celle enregistrée sur la blockchain (<span class="mono">${short(entry.dataHash, 10, 8)}</span>).`
    : 'Alerte : l\'empreinte recalculée ne correspond pas à celle de la blockchain. Le dossier a été modifié.'}</div>
    <dl class="record">${FIELDS.filter((f) => r[f.key]).map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(r[f.key])}</dd></div>`).join('')}</dl>`;
}

// ── Actions sur une identité ───────────────────────────────────────────────
async function actDecrypt(did) {
  const entry = await decryptRecord(did);
  toast(entry.ok ? 'Dossier déchiffré, intégrité vérifiée.' : 'Dossier déchiffré, mais l\'empreinte ne correspond pas.', entry.ok ? 'ok' : 'error');
  await renderIdentity(did);
}

async function actVerifyAll(did) {
  const c = readContract();
  const [id, docs] = await Promise.all([c.getIdentity(did), c.getDocuments(did)]);
  const p = pipeline('Vérification complète', ['Récupération de votre clé d\'accès', 'Dossier : déchiffrement et empreinte', ...docs.map((d, i) => `Justificatif ${i + 1} : ${DOC_TYPES[d.docType] ?? d.docType}`)]);
  try {
    const dek = await p.step(0, async (out) => { const k = await getDek(did); out('Clé AES-256 récupérée et déballée.'); return k; });
    const results = [];
    await p.step(1, async (out) => {
      const env = await fetchJSON(id.dataCID);
      const { record, dataHash } = await C.openIdentityData(dek, did, env);
      const ok = same(dataHash, id.dataHash);
      records.set(did, { record, dataHash, ok });
      results.push(ok);
      out(`${ok ? 'Conforme' : 'NON conforme'} — calculée <span class="mono">${short(dataHash, 10, 6)}</span> / enregistrée <span class="mono">${short(id.dataHash, 10, 6)}</span>`);
      if (!ok) throw new Error('Empreinte du dossier différente de la blockchain.');
    });
    for (const [i, d] of docs.entries()) {
      await p.step(i + 2, async (out) => {
        const { actualHash, meta } = await C.openDocument(dek, did, d.fileHash, await fetchJSON(d.cid));
        const ok = same(actualHash, d.fileHash);
        results.push(ok);
        out(`${esc(meta.name)} — ${ok ? 'conforme' : 'NON conforme'}${d.revoked ? ' (révoqué par les RH)' : ''}`);
        if (!ok) throw new Error('Empreinte du justificatif différente.');
      });
    }
    p.finish(`<p class="ok">Tout est conforme : ${results.length} empreinte${results.length > 1 ? 's' : ''} vérifiée${results.length > 1 ? 's' : ''}, chiffrement AES-GCM authentifié, statut ${STATUS_NAMES[Number(id.status)].toLowerCase()}.</p>`);
  } catch (e) {
    if (!e.handled) throw e;
  }
  await renderIdentity(did);
}

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function actDownload(did, index) {
  const c = readContract();
  const d = (await c.getDocuments(did))[index];
  const dek = await getDek(did);
  const { meta, bytes, actualHash } = await C.openDocument(dek, did, d.fileHash, await fetchJSON(d.cid));
  if (!same(actualHash, d.fileHash)) throw new Error('Empreinte différente : fichier altéré, téléchargement bloqué.');
  download(bytes, meta.name, meta.type);
  toast(`${meta.name} déchiffré : empreinte conforme.`, 'ok');
}

async function actExport(did) {
  const entry = records.get(did) ?? await decryptRecord(did);
  const out = { app: 'IdentityChain', kind: 'identity-export', did, chainId: network().chainId, contract: settings().contractAddress, dataHash: entry.dataHash, record: entry.record };
  download(new TextEncoder().encode(JSON.stringify(out, null, 2)), `dossier-${did.slice(2, 10)}.json`, 'application/json');
  toast('Dossier exporté. Un vérificateur peut le contrôler dans l\'onglet Vérifier.', 'ok');
}

async function actEdit(did) {
  const entry = records.get(did) ?? await decryptRecord(did);
  openDialog(`<h2 id="dialog-title">Modifier le dossier</h2>
    <form id="edit-form" data-did="${did}" class="form"><div class="grid">${fieldInputs(entry.record)}</div>
    <p class="muted">Le dossier sera re-chiffré avec un nouveau sel, envoyé sur IPFS, puis la nouvelle empreinte sera inscrite (version suivante).</p>
    <div class="dialog-actions"><button class="btn" type="button" data-action="close-dialog">Annuler</button><button class="btn btn-primary" type="submit">Enregistrer</button></div></form>`);
}

async function submitEdit(form) {
  const did = form.dataset.did;
  const data = Object.fromEntries(new FormData(form));
  const missing = FIELDS.filter((f) => f.required && !String(data[f.key] || '').trim()).map((f) => f.label);
  if (missing.length) throw new Error(`Champs requis : ${missing.join(', ')}.`);
  const fields = Object.fromEntries(FIELDS.map((f) => [f.key, String(data[f.key] || '').trim()]).filter(([, v]) => v));
  const p = pipeline('Mise à jour du dossier', ['Récupération de la clé', 'Chiffrement et nouvelle empreinte', 'Envoi sur IPFS', 'Transaction updateIdentity']);
  try {
    const dek = await p.step(0, async () => getDek(did));
    const sealed = await p.step(1, async (out) => { const s = await C.sealIdentityData(dek, did, fields); out(`<span class="mono">${short(s.dataHash, 10, 8)}</span>`); return s; });
    const cid = await p.step(2, async (out) => { const x = await uploadJSON(sealed.envelope, `identitychain-${did.slice(2, 10)}-dossier.json`); out(`<span class="mono">${short(x, 10, 6)}</span>`); return x; });
    const { hash } = await p.step(3, async (out) => { const w = await writeContract(); const r = await send(w.updateIdentity(did, cid, sealed.dataHash)); out(txLink(r.hash)); return r; });
    records.set(did, { record: sealed.record, dataHash: sealed.dataHash, ok: true });
    p.finish(`<p class="ok">Dossier mis à jour. ${txLink(hash)}</p>`);
  } catch (e) { if (!e.handled) throw e; }
  await renderIdentity(did);
}

function actAddDoc(did) {
  openDialog(`<h2 id="dialog-title">Ajouter un justificatif</h2>
    <form id="adddoc-form" data-did="${did}" class="form"><div id="doc-rows">${docRow()}</div>
    <div class="dialog-actions"><button class="btn" type="button" data-action="close-dialog">Annuler</button><button class="btn btn-primary" type="submit">Chiffrer et ajouter</button></div></form>`);
}

async function submitAddDoc(form) {
  const did = form.dataset.did;
  const files = await readFiles(form);
  if (!files.length) throw new Error('Choisissez un fichier.');
  const c = readContract();
  const p = pipeline('Ajout de justificatif', ['Récupération de la clé', 'Chiffrement et empreinte Keccak-256', 'Envoi sur IPFS', 'Transaction addDocuments']);
  try {
    const dek = await p.step(0, async () => getDek(did));
    const sealed = await p.step(1, async (out) => {
      const list = [];
      for (const f of files) {
        const s = await C.sealDocument(dek, did, f);
        if ((await c.verifyDocument(s.fileHash)).found) throw new Error(`${f.name} est déjà enregistré.`);
        list.push({ ...s, docType: f.docType, name: f.name });
      }
      out(list.map((d) => `${esc(d.name)} → <span class="mono">${short(d.fileHash, 8, 6)}</span>`).join('<br>'));
      return list;
    });
    const cids = await p.step(2, async () => Promise.all(sealed.map((d, i) => uploadJSON(d.envelope, `identitychain-${did.slice(2, 10)}-ajout-${Date.now()}-${i}.json`))));
    const { hash } = await p.step(3, async (out) => {
      const w = await writeContract();
      const r = await send(w.addDocuments(did, sealed.map((d, i) => ({ docType: d.docType, cid: cids[i], fileHash: d.fileHash }))));
      out(txLink(r.hash)); return r;
    });
    p.finish(`<p class="ok">Justificatif ajouté. ${txLink(hash)}</p>`);
  } catch (e) { if (!e.handled) throw e; }
  await renderIdentity(did);
}

async function actRevokeDoc(did, index) {
  const ok = await confirmDialog({ title: 'Révoquer ce justificatif ?', body: '<p>Il restera visible dans l\'historique, mais toute vérification indiquera qu\'il n\'est plus valide.</p>', confirm: 'Révoquer', danger: true });
  if (!ok) return;
  const w = await writeContract();
  const { hash } = await send(w.revokeDocument(did, index));
  toast('Justificatif révoqué.', 'ok', txLink(hash));
  await renderIdentity(did);
}

async function actStatus(did, status) {
  const texts = {
    [STATUS.Suspended]: ['Suspendre cette identité ?', '<p>Les vérifications la signaleront comme suspendue et aucun nouvel accès ne pourra être accordé. Vous pourrez la réactiver.</p>', 'Suspendre', false],
    [STATUS.Active]: ['Réactiver cette identité ?', '<p>Elle redeviendra valide lors des vérifications.</p>', 'Réactiver', false],
    [STATUS.Revoked]: ['Révoquer définitivement ?', '<p>Action irréversible. Toutes les clés enveloppées sont supprimées de l\'état du contrat (crypto-shredding) : plus personne ne pourra déchiffrer le dossier depuis la DApp. L\'employé pourra recevoir une nouvelle identité.</p>', 'Révoquer définitivement', true],
  }[status];
  if (!(await confirmDialog({ title: texts[0], body: texts[1], confirm: texts[2], danger: texts[3] }))) return;
  const w = await writeContract();
  const { hash } = await send(w.setIdentityStatus(did, status));
  toast(`Identité ${STATUS_NAMES[status].toLowerCase()}.`, 'ok', txLink(hash));
  if (status === STATUS.Revoked) { records.delete(did); await refreshSession(); return; }
  await renderIdentity(did);
}

async function submitGrant(form) {
  const did = form.dataset.did;
  const data = Object.fromEntries(new FormData(form));
  if (!ethers.isAddress((data.grantee || '').trim())) throw new Error('Adresse invalide.');
  const grantee = ethers.getAddress(data.grantee.trim());
  const c = readContract();
  const pub = await c.encryptionKeys(grantee);
  if (pub === '0x') throw new Error('Ce compte n\'a pas encore activé son chiffrement : il doit se connecter une fois à IdentityChain.');
  if (await c.hasAccess(did, grantee)) throw new Error('Ce compte a déjà un accès valide.');
  const duration = Number(data.duration || 0);
  const dek = await getDek(did);
  const wrapped = await C.wrapKey(dek, pub, did, grantee);
  const latest = await c.runner.getBlock('latest');
  const expiresAt = duration ? Number(latest.timestamp) + duration : 0;
  const w = await writeContract();
  const { hash } = await send(w.grantAccess(did, grantee, wrapped, expiresAt));
  toast(`Accès accordé à ${short(grantee)}.`, 'ok', txLink(hash));
  await renderIdentity(did);
}

async function actRevokeAccess(did, grantee) {
  const ok = await confirmDialog({
    title: 'Retirer cet accès ?',
    body: `<p>La clé enveloppée de ${addr(grantee)} sera supprimée. Si ce compte a déjà déchiffré le dossier, lancez ensuite une <strong>rotation de clé</strong> pour que son ancienne copie de la clé ne serve plus à rien.</p>`,
    confirm: 'Retirer l\'accès', danger: true,
  });
  if (!ok) return;
  const w = await writeContract();
  const { hash } = await send(w.revokeAccess(did, grantee));
  toast('Accès retiré.', 'ok', txLink(hash));
  await renderIdentity(did);
}

/** Révocation forte : nouvelle clé, tout est re-chiffré, seuls les accès valides sont ré-enveloppés. */
async function actRotate(did) {
  const ok = await confirmDialog({
    title: 'Lancer une rotation de clé ?',
    body: '<p>Une nouvelle clé AES-256 est générée, le dossier et tous les justificatifs sont re-chiffrés et renvoyés sur IPFS, puis la clé est ré-enveloppée uniquement pour les accès encore valides. Les empreintes ne changent pas.</p>',
    confirm: 'Lancer la rotation',
  });
  if (!ok) return;
  const c = readContract();
  const [id, docs, grantees] = await Promise.all([c.getIdentity(did), c.getDocuments(did), c.getGrantees(did)]);
  const p = pipeline('Rotation de clé', ['Récupération de l\'ancienne clé', 'Déchiffrement du dossier et des justificatifs', 'Nouvelle clé AES-256 et re-chiffrement', 'Envoi sur IPFS', 'Enveloppement pour les accès conservés', 'Transaction rotateKey']);
  try {
    const oldDek = await p.step(0, async () => getDek(did));
    const plain = await p.step(1, async (out) => {
      const { record, dataHash } = await C.openIdentityData(oldDek, did, await fetchJSON(id.dataCID));
      if (!same(dataHash, id.dataHash)) throw new Error('Empreinte du dossier non conforme : rotation annulée.');
      const files = [];
      for (const d of docs) {
        const o = await C.openDocument(oldDek, did, d.fileHash, await fetchJSON(d.cid));
        if (!same(o.actualHash, d.fileHash)) throw new Error('Justificatif non conforme : rotation annulée.');
        files.push({ name: o.meta.name, type: o.meta.type, bytes: o.bytes });
      }
      out(`Dossier + ${files.length} justificatif${files.length > 1 ? 's' : ''} déchiffrés et conformes.`);
      return { record, files };
    });
    const newDek = C.newDataKey();
    const sealed = await p.step(2, async () => {
      // On garde le même sel : mêmes données → même empreinte qu'avant
      const { _schema, _salt, ...fields } = plain.record;
      const s = await C.sealIdentityData(newDek, did, fields, _salt);
      if (!same(s.dataHash, id.dataHash)) throw new Error('Empreinte modifiée pendant le re-chiffrement.');
      const d = [];
      for (const f of plain.files) d.push(await C.sealDocument(newDek, did, f));
      return { data: s, docs: d };
    });
    const cids = await p.step(3, async () => ({
      data: await uploadJSON(sealed.data.envelope, `identitychain-${did.slice(2, 10)}-dossier-k${Number(id.keyVersion) + 1}.json`),
      docs: await Promise.all(sealed.docs.map((d, i) => uploadJSON(d.envelope, `identitychain-${did.slice(2, 10)}-justificatif-${i + 1}-k${Number(id.keyVersion) + 1}.json`))),
    }));
    const grants = await p.step(4, async (out) => {
      const list = [];
      for (const a of grantees) {
        if (!(await c.hasAccess(did, a))) continue;
        const g = await c.getGrant(did, a);
        list.push({ grantee: a, wrappedKey: await C.wrapKey(newDek, await c.encryptionKeys(a), did, a), expiresAt: g.expiresAt });
      }
      out(`${list.length} accès conservé${list.length > 1 ? 's' : ''} : ${list.map((g) => short(g.grantee)).join(', ')}`);
      return list;
    });
    const { hash } = await p.step(5, async (out) => {
      const w = await writeContract();
      const r = await send(w.rotateKey(did, cids.data, cids.docs, grants));
      out(txLink(r.hash)); return r;
    });
    session.deks.set(`${did}:${Number(id.keyVersion) + 1}`, newDek);
    p.finish(`<p class="ok">Rotation terminée (clé version ${Number(id.keyVersion) + 1}). Les accès retirés ne peuvent plus rien déchiffrer. ${txLink(hash)}</p>`);
  } catch (e) { if (!e.handled) throw e; }
  await renderIdentity(did);
}

// ── Vérifier (public, sans portefeuille) ───────────────────────────────────
async function renderVerify(_arg, params) {
  const did = params.get('did') || '';
  view.innerHTML = `<header class="page-head"><h1>Vérifier</h1>
    <p>Aucun compte nécessaire : la vérification lit directement le contrat sur ${esc(network().name)}.</p></header>
    ${hasContract() ? '' : '<p class="error">Configurez d\'abord l\'adresse du contrat dans Paramètres.</p>'}
    <div class="verify-grid">
      <section class="panel">
        <h2>Un justificatif</h2>
        <p class="muted">Déposez la copie reçue (PDF, image…). Son empreinte Keccak-256 est calculée ici, le fichier ne quitte pas votre ordinateur.</p>
        <label class="drop" id="drop"><input type="file" id="verify-file"><span>Déposer un fichier ou <u>parcourir</u></span></label>
        <div id="verify-doc-result" aria-live="polite"></div>
      </section>
      <section class="panel">
        <h2>Une identité</h2>
        <form id="verify-id-form" class="form">
          <label class="field"><span>DID</span><input name="did" value="${esc(did)}" placeholder="0x… (64 caractères hexadécimaux)" required spellcheck="false"></label>
          <label class="field"><span>Dossier exporté (facultatif)</span><input type="file" name="export" accept="application/json,.json"><small>Fichier « dossier-….json » fourni par l'employé : son empreinte sera comparée à la blockchain.</small></label>
          <button class="btn btn-primary" type="submit">Vérifier l'identité</button>
        </form>
        <div id="verify-id-result" aria-live="polite"></div>
      </section>
    </div>`;
  const input = $('#verify-file');
  const drop = $('#drop');
  input.addEventListener('change', () => input.files[0] && verifyFile(input.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) verifyFile(e.dataTransfer.files[0]); });
  if (did && hasContract()) submitVerifyId($('#verify-id-form')).catch(report);
}

async function verifyFile(file) {
  const out = $('#verify-doc-result');
  out.innerHTML = '<p class="loading">Calcul de l\'empreinte…</p>';
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = C.keccak(bytes);
  const v = await readContract().verifyDocument(hash);
  const head = `<p class="hash-line">Keccak-256 de ${esc(file.name)} <span class="mono">${hash}</span></p>`;
  if (!v.found) {
    out.innerHTML = `<div class="verdict bad"><strong>Inconnu</strong><p>Aucun justificatif enregistré ne possède cette empreinte. Le fichier est différent de l'original (même un octet modifié change l'empreinte) ou n'a jamais été enregistré.</p></div>${head}`;
    return;
  }
  const reason = v.doc.revoked ? 'Ce justificatif a été révoqué par les RH.' : Number(v.identityStatus) !== STATUS.Active ? `L'identité associée est ${STATUS_NAMES[Number(v.identityStatus)].toLowerCase()}.` : '';
  out.innerHTML = `<div class="verdict ${v.valid ? 'ok' : 'warn'}"><strong>${v.valid ? 'Authentique' : 'Authentique mais plus valide'}</strong>
    <p>${esc(DOC_TYPES[v.doc.docType] ?? v.doc.docType)} enregistré le ${fmtDate(v.doc.addedAt)} par ${addr(v.doc.addedBy)}. ${esc(reason)}</p>
    <p><a href="#/verify?did=${v.did}">Identité ${short(v.did, 10, 6)}</a></p></div>${head}`;
}

async function submitVerifyId(form) {
  const out = $('#verify-id-result');
  const data = new FormData(form);
  const did = String(data.get('did') || '').trim();
  if (!ethers.isHexString(did, 32)) throw new Error('DID invalide : 0x suivi de 64 caractères hexadécimaux.');
  const c = readContract();
  const id = await c.getIdentity(did);
  if (Number(id.status) === STATUS.None) { out.innerHTML = '<div class="verdict bad"><strong>Introuvable</strong><p>Aucune identité avec ce DID sur ce contrat.</p></div>'; return; }
  let extra = '';
  const file = data.get('export');
  if (file && file.size) {
    let exported;
    try { exported = JSON.parse(await file.text()); } catch { throw new Error('Le fichier n\'est pas un JSON valide.'); }
    if (!same(exported.did, did)) throw new Error('Ce dossier exporté concerne un autre DID.');
    const hash = C.hashRecord(exported.record);
    const v = await c.verifyIdentity(did, hash);
    extra = v.valid
      ? `<div class="verdict ok"><strong>Dossier conforme</strong><p>L'empreinte recalculée <span class="mono">${short(hash, 10, 8)}</span> correspond à la version ${v.version} enregistrée par ${addr(v.issuer)}${v.issuerIsStaff ? ' (RH / Admin)' : ''}.</p>
         <dl class="record">${FIELDS.filter((f) => exported.record[f.key]).map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(exported.record[f.key])}</dd></div>`).join('')}</dl></div>`
      : `<div class="verdict bad"><strong>Dossier non conforme</strong><p>L'empreinte ne correspond pas à la version actuelle${Number(v.status) !== STATUS.Active ? ' ou l\'identité n\'est plus active' : ''} : données modifiées ou obsolètes.</p></div>`;
  }
  out.innerHTML = `<div class="verdict ${Number(id.status) === STATUS.Active ? 'ok' : 'warn'}"><strong>Identité ${STATUS_NAMES[Number(id.status)].toLowerCase()}</strong>
    <p>Titulaire ${addr(id.wallet)}, émise le ${fmtDate(id.createdAt)} par ${addr(id.issuer)}. Version ${id.version}, mise à jour le ${fmtDate(id.updatedAt)}.</p></div>${extra}`;
}

// ── Administration ─────────────────────────────────────────────────────────
async function renderAdmin() {
  if (needAccount()) return;
  if (session.role !== ROLE.Admin) { view.innerHTML = '<section class="empty"><h1>Réservé aux administrateurs</h1></section>'; return; }
  const c = readContract();
  const [[accounts, roles], block, admins] = await Promise.all([c.getMembers(), c.deploymentBlock(), c.adminCount()]);
  const keys = await Promise.all(accounts.map((a) => c.encryptionKeys(a)));
  view.innerHTML = `<header class="page-head"><h1>Administration</h1><p>Seul un administrateur attribue les rôles. Le dernier administrateur ne peut pas être retiré.</p></header>
    <form class="panel form role-form" id="role-form">
      <h2>Attribuer un rôle</h2>
      <div class="row-fields"><label class="field"><span>Adresse</span><input name="account" required placeholder="0x…" spellcheck="false" autocomplete="off"></label>
      <label class="field"><span>Rôle</span><select name="role"><option value="2">RH</option><option value="1">Employé</option><option value="3">Administrateur</option><option value="0">Aucun rôle</option></select></label>
      <button class="btn btn-primary" type="submit">Enregistrer le rôle</button></div>
    </form>
    <section class="panel"><h2>Comptes</h2><div class="table-wrap"><table><thead><tr><th>Adresse</th><th>Rôle</th><th>Chiffrement</th></tr></thead><tbody>
      ${accounts.map((a, i) => `<tr><td>${addr(a)}${same(a, session.account) ? ' <span class="muted">vous</span>' : ''}</td><td>${ROLE_NAMES[Number(roles[i])]}</td>
        <td>${keys[i] !== '0x' ? '<span class="badge ok">Activé</span>' : '<span class="badge muted">Pas encore</span>'}</td></tr>`).join('')}
    </tbody></table></div></section>
    <section class="panel"><h2>Contrat</h2><dl class="record">
      <div><dt>Adresse</dt><dd>${addr(settings().contractAddress)}</dd></div>
      <div><dt>Réseau</dt><dd>${esc(network().label)}</dd></div>
      <div><dt>Bloc de déploiement</dt><dd>${block}</dd></div>
      <div><dt>Administrateurs</dt><dd>${admins}</dd></div></dl></section>`;
}

async function submitRole(form) {
  const data = Object.fromEntries(new FormData(form));
  if (!ethers.isAddress((data.account || '').trim())) throw new Error('Adresse invalide.');
  const w = await writeContract();
  const { hash } = await send(w.setRole(ethers.getAddress(data.account.trim()), Number(data.role)));
  toast(`Rôle ${ROLE_NAMES[Number(data.role)]} enregistré.`, 'ok', txLink(hash));
  await refreshSession();
}

// ── Paramètres ─────────────────────────────────────────────────────────────
async function renderSettings() {
  const s = settings();
  view.innerHTML = `<header class="page-head"><h1>Paramètres</h1><p>Enregistrés dans ce navigateur uniquement.</p></header>
    <form class="panel form" id="settings-form">
      <h2>Blockchain</h2>
      <label class="field"><span>Réseau</span><select name="chainId">${Object.values(NETWORKS).map((n) => `<option value="${n.chainId}" ${n.chainId === Number(s.chainId) ? 'selected' : ''}>${esc(n.label)}</option>`).join('')}</select>
        <small>${esc(network().note)}</small></label>
      <label class="field"><span>Adresse du contrat IdentityChain</span><input name="contractAddress" value="${esc(s.contractAddress)}" placeholder="0x… (copiée depuis Remix après le déploiement)" spellcheck="false" autocomplete="off"></label>
      <h2>IPFS · Pinata</h2>
      <label class="field"><span>JWT Pinata</span><input name="pinataJwt" type="password" value="${esc(s.pinataJwt)}" placeholder="eyJhbGciOi…" autocomplete="off">
        <small>Nécessaire pour les comptes RH qui envoient des fichiers. Utilisez une clé limitée à Files : Write.</small></label>
      <label class="field"><span>Passerelle dédiée (facultatif)</span><input name="gateway" value="${esc(s.gateway)}" placeholder="mon-nom.mypinata.cloud" spellcheck="false"></label>
      <div class="form-actions"><button class="btn btn-primary" type="submit">Enregistrer</button>
        <button class="btn" type="button" data-action="test-pinata">Tester la clé Pinata</button>
        <button class="btn" type="button" data-action="add-network">Ajouter le réseau à MetaMask</button></div>
    </form>
    ${session.account ? `<section class="panel"><h2>Clé de chiffrement</h2>
      <p class="muted">Votre clé est recalculée à partir d'une signature MetaMask. Ne la réenregistrez que si la DApp signale qu'elle ne correspond plus : les accès existants devront alors être ré-accordés.</p>
      <button class="btn" type="button" data-action="reset-key">Réenregistrer ma clé</button></section>` : ''}`;
}

async function submitSettings(form) {
  const data = Object.fromEntries(new FormData(form));
  const contractAddress = (data.contractAddress || '').trim();
  if (contractAddress && !ethers.isAddress(contractAddress)) throw new Error('Adresse de contrat invalide.');
  saveSettings({ chainId: Number(data.chainId), contractAddress: contractAddress ? ethers.getAddress(contractAddress) : '', pinataJwt: (data.pinataJwt || '').trim(), gateway: (data.gateway || '').trim() });
  if (contractAddress) {
    try {
      const code = await readContract().runner.getCode(contractAddress);
      if (code === '0x') toast('Attention : aucun contrat à cette adresse sur ce réseau.', 'error');
    } catch { /* réseau injoignable : on garde quand même */ }
  }
  toast('Paramètres enregistrés.', 'ok');
  await refreshSession();
}

// ── écouteurs globaux ──────────────────────────────────────────────────────
const actions = {
  connect: async () => { await connectWallet(); await refreshSession(); },
  'switch-network': async () => { await ensureNetwork(); await refreshSession(); },
  'activate-key': async () => { await ensureEncKey(); await refreshSession(); },
  'reset-key': async () => {
    if (await confirmDialog({ title: 'Réenregistrer votre clé ?', body: '<p>Les identités déjà partagées avec ce compte ne seront plus déchiffrables tant qu\'on ne vous aura pas ré-accordé l\'accès.</p>', confirm: 'Réenregistrer' })) {
      await ensureEncKey({ force: true });
      await refreshSession();
    }
  },
  'add-doc-row': () => $('#doc-rows').insertAdjacentHTML('beforeend', docRow()),
  'remove-doc-row': (el) => el.closest('.doc-row').remove(),
  'close-dialog': () => closeDialog(),
  decrypt: (el) => actDecrypt(el.dataset.did),
  'verify-all': (el) => actVerifyAll(el.dataset.did),
  download: (el) => actDownload(el.dataset.did, Number(el.dataset.index)),
  export: (el) => actExport(el.dataset.did),
  edit: (el) => actEdit(el.dataset.did),
  'add-doc': (el) => actAddDoc(el.dataset.did),
  'revoke-doc': (el) => actRevokeDoc(el.dataset.did, Number(el.dataset.index)),
  status: (el) => actStatus(el.dataset.did, Number(el.dataset.status)),
  rotate: (el) => actRotate(el.dataset.did),
  'revoke-access': (el) => actRevokeAccess(el.dataset.did, el.dataset.address),
  copy: async (el) => { await navigator.clipboard.writeText(el.dataset.text); toast('Lien copié.', 'ok'); },
  'test-pinata': async () => { await testPinata(); toast('Clé Pinata valide.', 'ok'); },
  'add-network': async () => { if (!window.ethereum) throw new Error('MetaMask non détecté.'); await addNetworkToWallet(); toast('Réseau proposé à MetaMask.', 'ok'); },
};

const forms = {
  'create-form': submitCreate,
  'edit-form': submitEdit,
  'adddoc-form': submitAddDoc,
  'grant-form': submitGrant,
  'verify-id-form': submitVerifyId,
  'role-form': submitRole,
  'settings-form': submitSettings,
};

async function busy(el, fn) {
  if (el?.disabled) return;
  if (el) { el.disabled = true; el.setAttribute('aria-busy', 'true'); }
  try { await fn(); } catch (e) { report(e); } finally { if (el) { el.disabled = false; el.removeAttribute('aria-busy'); } }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  if (el.tagName === 'A' && el.dataset.action === 'close-dialog') { closeDialog(); return; }
  e.preventDefault();
  busy(el, () => actions[el.dataset.action](el));
});

document.addEventListener('submit', (e) => {
  const handler = forms[e.target.id];
  if (!handler) return;
  e.preventDefault();
  busy(e.target.querySelector('[type=submit]'), () => handler(e.target));
});

$('#connect-btn').addEventListener('click', () => busy($('#connect-btn'), async () => {
  if (session.account) { location.hash = '#/'; return; }
  await connectWallet();
  await refreshSession();
}));

window.addEventListener('hashchange', router);

if (window.ethereum) {
  window.ethereum.on?.('accountsChanged', async (accounts) => {
    session.account = accounts[0] ? ethers.getAddress(accounts[0]) : null;
    await refreshSession();
  });
  window.ethereum.on?.('chainChanged', async (id) => {
    session.walletChainId = Number(id);
    saveSettings({}); // réinitialise les fournisseurs
    await refreshSession();
  });
  // reconnexion silencieuse si le site est déjà autorisé
  window.ethereum.request({ method: 'eth_accounts' }).then(async (accounts) => {
    if (accounts[0]) {
      session.account = ethers.getAddress(accounts[0]);
      session.walletChainId = Number(await window.ethereum.request({ method: 'eth_chainId' }));
    }
    await refreshSession();
  }).catch(() => refreshSession());
} else {
  refreshSession();
}

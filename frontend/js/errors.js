// Traduction des erreurs (MetaMask, ethers, erreurs personnalisées du contrat) en messages clairs.
import { ethers } from 'ethers';

export const CONTRACT_ERRORS = {
  NotAuthorized: 'Votre rôle ne permet pas cette action.',
  InvalidAddress: 'Adresse invalide.',
  InvalidInput: 'Donnée invalide ou action impossible dans cet état.',
  AlreadyExists: 'Cet employé possède déjà une identité active.',
  IdentityNotFound: 'Identité introuvable.',
  IdentityNotActive: 'Identité suspendue ou révoquée : action impossible.',
  NoEncryptionKey: 'Ce compte n\'a pas encore activé son chiffrement dans IdentityChain.',
  LastAdmin: 'Impossible de retirer le dernier administrateur.',
  DocumentAlreadyRegistered: 'Ce justificatif (même empreinte) est déjà enregistré.',
  GrantNotFound: 'Aucun accès actif pour cette adresse.',
};

/** Retrouve le nom de l'erreur personnalisée, où qu'elle soit cachée dans l'objet d'erreur. */
export function revertName(err, iface) {
  if (err?.revert?.name) return err.revert.name;
  let text = '';
  try {
    text = JSON.stringify(err, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch { /* objet circulaire */ }
  text += ' ' + (err?.message ?? '');
  for (const hex of text.match(/0x[0-9a-fA-F]{8,}/g) ?? []) {
    try {
      const parsed = iface.parseError(hex);
      if (parsed) return parsed.name;
    } catch { /* pas une erreur du contrat */ }
  }
  return null;
}

export function friendlyError(err, iface) {
  if (err?.code === 'ACTION_REJECTED' || err?.code === 4001 || err?.info?.error?.code === 4001) {
    return 'Opération annulée dans MetaMask.';
  }
  const name = iface ? revertName(err, iface) : null;
  if (name) return CONTRACT_ERRORS[name] ?? `Le contrat a refusé l'opération (${name}).`;
  if (err?.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(err?.message ?? '')) {
    return 'Solde insuffisant pour payer les frais : ajoutez de l\'ETH de test à ce compte.';
  }
  const msg = err?.shortMessage || err?.info?.error?.message || err?.message || String(err);
  return msg.length > 220 ? msg.slice(0, 220) + '…' : msg;
}

export const isAddress = (a) => ethers.isAddress(a);

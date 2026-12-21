// Utilisé uniquement pour les tests locaux (réseau Hardhat en mémoire, EVM "cancun"
// comme l'interpréteur EVM de ZKsync Era). Le déploiement réel se fait avec Remix.
module.exports = {
  solidity: { version: '0.8.39', settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun' } },
  networks: { hardhat: { hardfork: 'cancun', chainId: 31337 } },
};

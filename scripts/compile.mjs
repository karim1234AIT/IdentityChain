// Compile contracts/IdentityChain.sol avec solc-js (mêmes réglages que dans Remix :
// optimiseur activé 200 runs, EVM "cancun" = version ciblée par l'interpréteur EVM de ZKsync Era).
// Produit : artifacts/IdentityChain.json et frontend/js/abi.js
import solc from 'solc';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const source = readFileSync(new URL('../contracts/IdentityChain.sol', import.meta.url), 'utf8');
const input = {
  language: 'Solidity',
  sources: { 'IdentityChain.sol': { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'cancun',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
  },
};

const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter((e) => e.severity === 'error');
for (const e of out.errors || []) console.log(e.formattedMessage);
if (errors.length) process.exit(1);

const c = out.contracts['IdentityChain.sol'].IdentityChain;
const size = c.evm.deployedBytecode.object.length / 2;
mkdirSync(new URL('../artifacts/', import.meta.url), { recursive: true });
writeFileSync(
  new URL('../artifacts/IdentityChain.json', import.meta.url),
  JSON.stringify({ contractName: 'IdentityChain', compiler: solc.version(), abi: c.abi, bytecode: '0x' + c.evm.bytecode.object }, null, 2),
);
writeFileSync(
  new URL('../frontend/js/abi.js', import.meta.url),
  '// ABI généré par scripts/compile.mjs — à régénérer si vous modifiez le contrat\n' +
    'export const IDENTITY_CHAIN_ABI = ' + JSON.stringify(c.abi, null, 2) + ';\n',
);
console.log(`OK — solc ${solc.version()} — taille du bytecode déployé : ${size} octets (limite 24576)`);

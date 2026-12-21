// Deploys IdentityChain to a local Hardhat node (http://127.0.0.1:8545).
// Start the node first with `npm run node`, then run `npm run deploy:local`.
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';

const rpc = process.env.RPC_URL || 'http://127.0.0.1:8545';
const { abi, bytecode } = JSON.parse(readFileSync(new URL('../artifacts/IdentityChain.json', import.meta.url), 'utf8'));
const provider = new ethers.JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });
const deployer = await provider.getSigner(0);
const contract = await new ethers.ContractFactory(abi, bytecode, deployer).deploy();
await contract.waitForDeployment();
const { chainId } = await provider.getNetwork();
console.log(`IdentityChain deployed at ${await contract.getAddress()} (chain ${chainId})`);
console.log(`Admin (deployer): ${await deployer.getAddress()}`);
console.log('Paste the address in the DApp settings, or in frontend/js/config.js (CONTRACT_ADDRESS).');

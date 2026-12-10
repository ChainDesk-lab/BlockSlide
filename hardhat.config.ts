import "dotenv/config";
import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    profiles: {
      default: {
        version: "0.8.28",
      },
      production: {
        version: "0.8.28",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  // Contract verification (docs/runbooks/BADGES_GO_LIVE_RUNBOOK.md): Celoscan through Etherscan's V2 API
  // (one Etherscan API key covers Celo), plus Blockscout and Sourcify, which need no key. The key is only
  // read when `hardhat verify` runs.
  verify: {
    etherscan: {
      apiKey: configVariable("ETHERSCAN_API_KEY"),
    },
  },
  // Celo isn't among Hardhat's built-in chains. No chainType here: the celoFork network sets its own
  // ("op"), and a descriptor without a matching chainType leaves forking exactly as before.
  chainDescriptors: {
    42220: {
      name: "Celo",
      blockExplorers: {
        etherscan: {
          name: "Celoscan",
          url: "https://celoscan.io",
          apiUrl: "https://api.etherscan.io/v2/api",
        },
        blockscout: {
          name: "Celo Blockscout",
          url: "https://celo.blockscout.com",
          apiUrl: "https://celo.blockscout.com/api",
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
    },
    hardhatOp: {
      type: "edr-simulated",
      chainType: "op",
    },
    sepolia: {
      type: "http",
      chainType: "l1",
      url: configVariable("SEPOLIA_RPC_URL"),
      accounts: [configVariable("SEPOLIA_PRIVATE_KEY")],
    },
    // Celo Sepolia testnet (replaces Alfajores — deprecated June 2025)
    celoSepolia: {
      type: "http",
      chainType: "l1",
      url: "https://forno.celo-sepolia.celo-testnet.org",
      accounts: [configVariable("CELO_PRIVATE_KEY")],
    },
    // Celo mainnet
    celo: {
      type: "http",
      chainType: "l1",
      url: "https://forno.celo.org",
      accounts: [configVariable("CELO_PRIVATE_KEY")],
    },
    // Celo mainnet with no account, for `hardhat verify` and other read-only tasks: `--network celo` asks for
    // CELO_PRIVATE_KEY even when nothing is signed.
    celoReadOnly: {
      type: "http",
      chainType: "l1",
      url: "https://forno.celo.org",
    },
  },
});

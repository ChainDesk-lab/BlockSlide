/**
 * The project's config plus one network, `celoFork`: a local simulation of Celo mainnet (OP stack,
 * chain id 42220) forked from CELO_FORK_URL, for rehearsals only. Nothing on it reaches mainnet.
 *
 *   CELO_FORK_URL=https://rpc.ankr.com/celo npx hardhat --config hardhat.celo-fork.config.ts \
 *     node --network celoFork --build-profile production
 *
 * Optional: CELO_FORK_BLOCK=<number> (default: the RPC's latest block).
 *
 * Why a separate file: in Hardhat 3.8.0, `hardhat node --fork <url> --chain-id <id>` accepts both flags but
 * never applies them (the node task builds the override and doesn't pass it to network.create), so the node
 * silently starts an empty local chain with chain id 31337. Defining the fork as a network works.
 */
import { defineConfig } from "hardhat/config";
import base from "./hardhat.config.js";

export default defineConfig({
  ...base,
  networks: {
    ...base.networks,
    celoFork: {
      type: "edr-simulated",
      chainType: "op",
      chainId: 42220,
      forking: {
        url: process.env.CELO_FORK_URL ?? "https://rpc.ankr.com/celo",
        ...(process.env.CELO_FORK_BLOCK ? { blockNumber: Number(process.env.CELO_FORK_BLOCK) } : {}),
      },
    },
  },
});

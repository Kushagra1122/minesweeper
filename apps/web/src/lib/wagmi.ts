import { createConfig, http } from "wagmi";
import { mainnet, sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { env } from "@minesweeper/env/web";

// Include both chains so TypeScript is satisfied; VITE_CONTRACT_ADDRESS
// and VITE_CHAIN_ID control which one is actually used at runtime.
export const wagmiConfig = createConfig({
  chains: [mainnet, sepolia],
  connectors: [injected()],
  transports: {
    [mainnet.id]: http(),
    [sepolia.id]: http(),
  },
});

export const CONTRACT_ADDRESS = env.VITE_CONTRACT_ADDRESS as `0x${string}`;

export const MINESWEEPER_STATE_ABI = [
  {
    name: "publishResult",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "gameId", type: "bytes32" },
      { name: "xpEarned", type: "uint256" },
      { name: "won", type: "bool" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  {
    name: "getPlayerStats",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "player", type: "address" }],
    outputs: [
      { name: "totalXP", type: "uint256" },
      { name: "gamesPlayed", type: "uint256" },
      { name: "gamesWon", type: "uint256" },
    ],
  },
  {
    name: "GameResultPublished",
    type: "event",
    inputs: [
      { name: "player", type: "address", indexed: true },
      { name: "gameId", type: "bytes32", indexed: true },
      { name: "xpEarned", type: "uint256", indexed: false },
      { name: "won", type: "bool", indexed: false },
    ],
  },
] as const;

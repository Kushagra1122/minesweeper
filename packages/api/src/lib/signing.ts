import { keccak256, encodePacked, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { env } from "@minesweeper/env/server";

/**
 * Generate the ECDSA signature the smart contract expects for publishResult().
 *
 * Contract verifies:
 *   keccak256(abi.encodePacked(gameId, msg.sender, xpEarned, won))
 *   wrapped in the Ethereum Signed Message prefix via toEthSignedMessageHash().
 */
export async function signGameResult({
  gameIdBytes32,
  playerAddress,
  xpEarned,
  won,
}: {
  gameIdBytes32: `0x${string}`;
  playerAddress: `0x${string}`;
  xpEarned: bigint;
  won: boolean;
}): Promise<`0x${string}`> {
  if (!env.SIGNING_PRIVATE_KEY) {
    throw new Error("SIGNING_PRIVATE_KEY is not set");
  }

  const pk = env.SIGNING_PRIVATE_KEY.startsWith("0x")
    ? (env.SIGNING_PRIVATE_KEY as `0x${string}`)
    : (`0x${env.SIGNING_PRIVATE_KEY}` as `0x${string}`);

  const account = privateKeyToAccount(pk);

  // Mirror: keccak256(abi.encodePacked(gameId, msg.sender, xpEarned, won))
  const dataHash = keccak256(
    encodePacked(
      ["bytes32", "address", "uint256", "bool"],
      [gameIdBytes32, playerAddress, xpEarned, won],
    ),
  );

  // account.signMessage applies \x19Ethereum Signed Message:\n32 prefix automatically
  const signature = await account.signMessage({ message: { raw: toBytes(dataHash) } });

  return signature;
}

/**
 * Convert a UUID string to a bytes32 hex value by hashing it.
 * This matches the approach expected by the contract (stable, collision-resistant).
 */
export function uuidToBytes32(uuid: string): `0x${string}` {
  return keccak256(new TextEncoder().encode(uuid) as Uint8Array);
}

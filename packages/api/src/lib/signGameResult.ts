import { encodePacked, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** Matches MinesweeperState: keccak256(abi.encodePacked(gameId, player, xp, won)) with UUID session id as UTF-8. */
export function sessionUuidToGameIdBytes32(sessionIdUuid: string): `0x${string}` {
  return keccak256(toBytes(sessionIdUuid));
}

export async function signGameResult(params: {
  sessionIdUuid: string;
  playerAddress: `0x${string}`;
  xp: number;
  won: boolean;
  privateKey: `0x${string}`;
}): Promise<`0x${string}`> {
  const gameIdBytes32 = sessionUuidToGameIdBytes32(params.sessionIdUuid);
  const dataHash = keccak256(
    encodePacked(
      ["bytes32", "address", "uint256", "bool"],
      [gameIdBytes32, params.playerAddress, BigInt(params.xp), params.won],
    ),
  );
  const account = privateKeyToAccount(params.privateKey);
  return account.signMessage({ message: { raw: dataHash } });
}

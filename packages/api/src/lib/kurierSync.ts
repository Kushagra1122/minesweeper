import prisma from "@minesweeper/db";
import { queryKurierStatus } from "@minesweeper/proving_system/prove";
import { VerificationStatus as KurierVerificationStatus } from "@minesweeper/proving_system/type";

/** Kurier lifecycle values we persist to `VerificationJob` (matches on-chain publish gate + UI). */
const SAVEABLE_PRISMA_STATUSES = new Set([
  "INCLUDED_IN_BLOCK",
  "FINALIZED",
  "AGGREGATION_PENDING",
  "AGGREGATED",
  "FAILED",
]);

const KURIER_TO_PRISMA: Record<KurierVerificationStatus, string> = {
  [KurierVerificationStatus.FAILED]: "FAILED",
  [KurierVerificationStatus.QUEUED]: "QUEUED",
  [KurierVerificationStatus.VALID]: "VALID",
  [KurierVerificationStatus.SUBMITTED]: "SUBMITTED",
  [KurierVerificationStatus.INCLUDED_IN_BLOCK]: "INCLUDED_IN_BLOCK",
  [KurierVerificationStatus.FINALIZED]: "FINALIZED",
  [KurierVerificationStatus.AGGREGATION_PENDING]: "AGGREGATION_PENDING",
  [KurierVerificationStatus.AGGREGATED]: "AGGREGATED",
};

function kurierToPrismaStatus(v: KurierVerificationStatus): string {
  const out = KURIER_TO_PRISMA[v];
  if (!out) throw new Error(`Unknown Kurier verification status: ${String(v)}`);
  return out;
}

/**
 * Pull latest status from Kurier and persist when it reaches a saveable milestone.
 * Safe to call often (e.g. getGame poll); no-ops if Kurier is still behind SUBMITTED.
 */
export async function syncKurierJobToDatabase(kurierJobId: string): Promise<void> {
  try {
    const statusResult = await queryKurierStatus(kurierJobId);
    const prismaStatus = kurierToPrismaStatus(statusResult.verificationStatus);
    if (!SAVEABLE_PRISMA_STATUSES.has(prismaStatus)) return;

    await prisma.verificationJob.update({
      where: { kurierJobId },
      data: {
        verificationStatus: prismaStatus as any,
        txHash: statusResult.txHash,
        aggregationId: statusResult.aggregationId,
        aggregationDetails: (statusResult.aggregationDetails as any) ?? undefined,
      },
    });
  } catch (err) {
    console.warn(`[KurierSync] syncKurierJobToDatabase(${kurierJobId}) failed:`, err);
  }
}

export function verificationStatusNeedsKurierPull(
  status: string | null | undefined,
): boolean {
  if (status == null) return true;
  return !["INCLUDED_IN_BLOCK", "FINALIZED", "AGGREGATED", "FAILED"].includes(status);
}

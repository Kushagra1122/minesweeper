import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { env } from "@minesweeper/env/server";
import prisma from "@minesweeper/db";
import { syncKurierJobToDatabase } from "./kurierSync";

const connection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
});

export const KURIER_SYNC_QUEUE_NAME = "kurier-status-sync";

// 1. Setup the queue for repeatable jobs
export const kurierSyncQueue = new Queue(KURIER_SYNC_QUEUE_NAME, {
  connection,
});

// 2. Schedule the recurring job every 3 minutes
export async function scheduleKurierSync() {
  console.log(`[KurierSync] Scheduling Kurier sync job...`);
  await kurierSyncQueue.add(
    "sync-job",
    {}, // no payload needed, runs globally against db
    {
      repeat: {
        every: 60000, // 1 minute fallback when getGame / worker path misses a beat
      },
      jobId: "kurier-sync-repeater", // Ensure only one repeatable job is registered
    },
  );
}

// 3. Worker logic
export function initKurierSyncWorker() {
  console.log(`[KurierSync] Initializing Kurier sync worker`);

  const worker = new Worker(
    KURIER_SYNC_QUEUE_NAME,
    async (job) => {
      console.log(`[KurierSync Worker] Job ${job.id} started.`);
      
      // We want to skip jobs that are in terminal states
      const jobsToSync = await prisma.verificationJob.findMany({
        where: {
          OR: [
            { verificationStatus: null },
            {
              verificationStatus: {
                notIn: ["AGGREGATED", "FAILED"], // Terminal states to ignore
              },
            },
          ],
        },
      });

      console.log(`[KurierSync Worker] Found ${jobsToSync.length} jobs to sync.`);

      for (const verificationJob of jobsToSync) {
        try {
          await syncKurierJobToDatabase(verificationJob.kurierJobId);
        } catch (error) {
          console.error(
            `[KurierSync Worker] Failed to correctly sync job ${verificationJob.kurierJobId}`,
            error,
          );
        }
      }

      console.log(`[KurierSync Worker] Sync cycle completed.`);
    },
    {
      connection,
      concurrency: 1, // safe concurrency for this background task
    }
  );

  worker.on("error", (err) => {
    console.error(`[KurierSync Worker] Uncaught error:`, err);
  });

  return worker;
}

export async function initKurierPoller() {
  await scheduleKurierSync();
  initKurierSyncWorker();
}

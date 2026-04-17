import { createContext } from "@minesweeper/api/context";
import { appRouter } from "@minesweeper/api/routers/index";
import { env } from "@minesweeper/env/server";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import cors from "cors";
import express from "express";

import { initProofWorker } from "@minesweeper/api/lib/proofQueue";
import { initKurierPoller } from "@minesweeper/api/lib/kurierPoller";

import { fileURLToPath } from "url";
import { dirname } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();

app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "ngrok-skip-browser-warning"],
  }),
);

app.use(
  "/trpc",
  createExpressMiddleware({
    router: appRouter,
    createContext,
  }),
);

app.use(express.json());

app.get("/", (_req, res) => {
  res.status(200).send("OK");
});

app.listen(3000, () => {
  initProofWorker();
  initKurierPoller();
  console.log("Server is running on http://localhost:3000");
});

import "dotenv/config";
import express from "express";
import cors from "cors";
import { MongoClient } from "mongodb";

const port = Number(process.env.PORT) || 3000;
const mongoUri = process.env.MONGODB_URI;
const mongoDbName = process.env.MONGODB_DB || "surveillance_game";

if (!mongoUri) {
  throw new Error("MONGODB_URI is required");
}

const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(cors({
  origin(origin, callback) {
    if (!origin || corsOrigins.length === 0 || corsOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`Origin not allowed: ${origin}`));
    }
  },
}));

const mongo = new MongoClient(mongoUri);
await mongo.connect();
const db = mongo.db(mongoDbName);
const gameCollection = db.collection("game");

const defaultState = {
  _id: "shared-game",
  nextPlayerId: 1,
  players: [],
  rules: {
    playerTimerSeconds: 300,
    fist: 2,
    "raised-fist": 3,
    "middle-finger": 5,
    "open-mouth": 1,
    "lowered-brows": 1,
    "both-arms-raised": 2,
    "arms-spread": 2,
  },
  updatedAt: new Date(),
};

async function getState() {
  return await gameCollection.findOneAndUpdate(
    { _id: "shared-game" },
    { $setOnInsert: defaultState },
    { upsert: true, returnDocument: "after" },
  );
}

function validPlayerId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

app.get("/health", (_request, response) => {
  response.json({ ok: true });
});

app.get("/api/game", async (_request, response, next) => {
  try {
    response.json(await getState());
  } catch (error) {
    next(error);
  }
});

app.put("/api/game/rules", async (request, response, next) => {
  try {
    const rules = request.body && typeof request.body === "object" ? request.body : {};
    const cleanRules = {};

    for (const [key, value] of Object.entries(rules)) {
      if (Number.isFinite(value)) cleanRules[key] = Number(value);
    }

    const state = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { rules: cleanRules, updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );
    response.json(state);
  } catch (error) {
    next(error);
  }
});

app.post("/api/game/players", async (request, response, next) => {
  try {
    const body = request.body ?? {};
    const id = validPlayerId(body.id);
    if (!id) return response.status(400).json({ error: "A positive integer player id is required" });

    const player = {
      id,
      points: Number.isFinite(body.points) ? Number(body.points) : 0,
      timerAdjustmentSeconds: Number.isFinite(body.timerAdjustmentSeconds)
        ? Number(body.timerAdjustmentSeconds)
        : 0,
      timerEndsAtEpochMs: Number.isFinite(body.timerEndsAtEpochMs)
        ? Number(body.timerEndsAtEpochMs)
        : undefined,
      actions: body.actions && typeof body.actions === "object" ? body.actions : {},
      updatedAt: new Date(),
    };

    const state = await getState();
    const players = state.players ?? [];
    const existingIndex = players.findIndex((entry) => entry.id === id);
    if (existingIndex >= 0) players[existingIndex] = player;
    else players.push(player);

    const nextPlayerId = Math.max(state.nextPlayerId ?? 1, id + 1);
    const updatedState = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { players, nextPlayerId, updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );
    response.status(existingIndex >= 0 ? 200 : 201).json(updatedState);
  } catch (error) {
    next(error);
  }
});

app.post("/api/game/players/:id/adjust", async (request, response, next) => {
  try {
    const id = validPlayerId(request.params.id);
    const amount = Number(request.body?.amount);
    if (!id) return response.status(400).json({ error: "Invalid player id" });
    if (!Number.isFinite(amount) || amount === 0) {
      return response.status(400).json({ error: "A non-zero numeric amount is required" });
    }

    const state = await getState();
    const players = state.players ?? [];
    const now = Date.now();

    for (const player of players) {
      const change = player.id === id ? amount : -amount;
      player.points = (Number(player.points) || 0) + change;
      player.timerAdjustmentSeconds = (Number(player.timerAdjustmentSeconds) || 0) + change;
      if (Number.isFinite(player.timerEndsAtEpochMs)) {
        player.timerEndsAtEpochMs = Math.max(now, player.timerEndsAtEpochMs + change * 1000);
      }
      player.updatedAt = new Date();
    }

    const updatedState = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { players, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    response.json(updatedState);
  } catch (error) {
    next(error);
  }
});

app.delete("/api/game/players/expired", async (request, response, next) => {
  try {
    const now = Number(request.body?.nowEpochMs) || Date.now();
    const state = await getState();
    const activePlayers = (state.players ?? []).filter((player) =>
      !Number.isFinite(player.timerEndsAtEpochMs) || player.timerEndsAtEpochMs > now,
    );

    const updatedState = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { players: activePlayers, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    response.json(updatedState);
  } catch (error) {
    next(error);
  }
});

app.delete("/api/game/players/:id", async (request, response, next) => {
  try {
    const id = validPlayerId(request.params.id);
    if (!id) return response.status(400).json({ error: "Invalid player id" });

    const state = await getState();
    const players = (state.players ?? []).filter((player) => player.id !== id);
    const updatedState = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { players, updatedAt: new Date() } },
      { returnDocument: "after" },
    );
    response.json(updatedState);
  } catch (error) {
    next(error);
  }
});

app.post("/api/game/reset", async (_request, response, next) => {
  try {
    const updatedState = await gameCollection.findOneAndUpdate(
      { _id: "shared-game" },
      { $set: { nextPlayerId: 1, players: [], updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );
    response.json(updatedState);
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ error: error.message });
});

const server = app.listen(port, () => {
  console.log(`Game API listening on port ${port}`);
});

async function shutdown() {
  server.close();
  await mongo.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

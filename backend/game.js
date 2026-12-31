import {
  DrawingUtils,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
import {
  classifyFace,
  createFaceLandmarker,
  drawFaceMesh,
  drawPlayerFrames,
  getFaceBounds,
} from "./face-tracking.js";
import {
  classifyGesture,
  createHandLandmarker,
  drawHands,
} from "./hand-tracking.js";
import {
  classifyPose,
  createPoseLandmarker,
  drawPoses,
} from "./pose-tracking.js";
import {
  CUES,
  DEFAULT_PLAYER_TIMER_SECONDS,
  LEGACY_STORAGE_KEY,
  PLAYER_UPDATES_CHANNEL,
  RULES_STORAGE_KEY,
  STORAGE_KEY,
  DEFAULT_QUEST_HOLD_SECONDS,
} from "./game-settings.js";
import { createQuestAssignments } from "./quests.js";
import {
  readSharedGameState,
  writeSharedGameState,
  subscribeToSharedGameState,
} from "./shared-game.js";

// Set model limits, frame cadence, track lifetime, and per-cue repeat cooldown.
const MAX_FACES = 20;
const MAX_HANDS = 40;
const MAX_POSES = 20;
const INFERENCE_INTERVAL_MS = 1000 / 12;
const TRACK_TIMEOUT_MS = 3500;
const CUE_COOLDOWN_MS = 1200;
const WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

const cueById = new Map(CUES.map((cue) => [cue.id, cue]));

// Load only saved game data and tolerate missing, invalid, or blocked storage.
function readSavedGame() {
  try {
    const savedValue = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    const saved = JSON.parse(savedValue ?? "null");
    const storedPlayerScores = Array.isArray(saved?.playerScores)
      ? saved.playerScores.filter((score) => Number.isInteger(score.id) && Number.isFinite(score.points))
      : Array.isArray(saved?.faceScores)
        ? saved.faceScores.filter((score) => Number.isInteger(score.id) && Number.isFinite(score.points))
      : Array.isArray(saved?.players)
        ? saved.players.filter((score) => Number.isInteger(score.id) && Number.isFinite(score.points))
      : [];
    const playerScores = storedPlayerScores.map((score) => {
      const previousAction = typeof score.lastEvent === "string"
        ? score.lastEvent.replace(/\s+\+\d+(?:\.\d+)?$/, "")
        : "";
      const actions = {};
      if (Array.isArray(score.actions)) {
        for (const action of score.actions) {
          const cue = CUES.find(({ label }) => label === action);
          if (cue) actions[cue.id] = 1;
        }
      } else if (score.actions && typeof score.actions === "object") {
        for (const cue of CUES) {
          const count = score.actions[cue.id];
          if (Number.isInteger(count) && count > 0) actions[cue.id] = count;
        }
      } else if (previousAction && !["Ready for cues", "No recent cue", "Points cleared"].includes(previousAction)) {
        const cue = CUES.find(({ label }) => label === previousAction);
        if (cue) actions[cue.id] = 1;
      }
      return {
        id: score.id,
        points: score.points,
        actions,
        timerAdjustmentSeconds: Number.isFinite(score.timerAdjustmentSeconds)
          ? score.timerAdjustmentSeconds
          : 0,
        timerAdjustmentUpdatedAt: Number.isFinite(score.timerAdjustmentUpdatedAt)
          ? score.timerAdjustmentUpdatedAt
          : undefined,
        timerEndsAtEpochMs: Number.isFinite(score.timerEndsAtEpochMs)
          ? score.timerEndsAtEpochMs
          : undefined,
        inGameElapsedSeconds: Number.isFinite(score.inGameElapsedSeconds)
          ? Math.max(0, score.inGameElapsedSeconds)
          : 0,
        timeLeftSeconds: Number.isFinite(score.timeLeftSeconds)
          ? Math.max(0, score.timeLeftSeconds)
          : undefined,
        hitPoseCount: Number.isInteger(score.hitPoseCount)
          ? Math.max(0, score.hitPoseCount)
          : Object.values(score.actions ?? {}).reduce((total, count) =>
            total + (Number.isInteger(count) && count > 0 ? count : 0), 0),
      };
    });
    const unassignedScores = Array.isArray(saved?.unassignedScores)
      ? saved.unassignedScores.filter(Number.isFinite)
      : [];
    const highestId = playerScores.reduce((highest, score) => Math.max(highest, score.id), 0);
    return {
      nextPlayerId: Math.max(highestId + 1, Number(saved?.nextPlayerId) || Number(saved?.nextFaceId) || 1),
      playerScores,
      unassignedScores,
      settings: saved?.settings && typeof saved.settings === "object" ? saved.settings : {},
    };
  } catch {
    return { nextPlayerId: 1, playerScores: [], unassignedScores: [], settings: {} };
  }
}

const savedGame = readSavedGame();
function readGlobalRules() {
  try {
    const storedRules = JSON.parse(localStorage.getItem(RULES_STORAGE_KEY) ?? "null");
    return storedRules && typeof storedRules === "object" ? storedRules : {};
  } catch {
    return {};
  }
}

const globalRules = { ...savedGame.settings, ...readGlobalRules() };
const gameSettings = {
  ...Object.fromEntries(CUES.map((cue) => [
    cue.id,
    Number.isFinite(globalRules[cue.id])
      ? Math.max(0, Math.min(10, globalRules[cue.id]))
      : cue.defaultPoints,
  ])),
  playerTimerSeconds: Number.isFinite(globalRules.playerTimerSeconds)
    ? Math.max(5, Math.min(3600, globalRules.playerTimerSeconds))
    : DEFAULT_PLAYER_TIMER_SECONDS,
  questHoldSeconds: Number.isFinite(globalRules.questHoldSeconds)
    ? Math.max(1, Math.min(60, globalRules.questHoldSeconds))
    : DEFAULT_QUEST_HOLD_SECONDS,
  posePenalties: globalRules.posePenalties && typeof globalRules.posePenalties === "object"
    ? globalRules.posePenalties
    : {},
};
try {
  if (!localStorage.getItem(RULES_STORAGE_KEY) && Object.keys(savedGame.settings).length > 0) {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(gameSettings));
  }
} catch {
  // Keep the saved-game settings as the fallback when browser storage is unavailable.
}
const playerScores = new Map(savedGame.playerScores.map((score) => [score.id, score]));
let unassignedScores = savedGame.unassignedScores;
// Keep active pose tracks in memory; only the scoreboard is persisted.
let nextPlayerId = savedGame.nextPlayerId;
let storageEnabled = true;
let faceLandmarker;
let handLandmarker;
let poseLandmarker;
let cameraStream;
let animationFrameId;
let timerPersistenceIntervalId;
let lastSharedSaveAt = 0;
let sharedSaveTimeoutId;
let pendingSharedGameState;
let lastInferenceAt = 0;
const poseTracks = new Map();
let quests = { global: null, players: [] };
let appliedPlayerTimerUpdatedAt = 0;
const alertedZeroTimerIds = new Set();
const playerUpdatesChannel = typeof BroadcastChannel === "function"
  ? new BroadcastChannel(PLAYER_UPDATES_CHANNEL)
  : undefined;

// Cache the controls and output elements used by the game page.
const startButton = document.querySelector("#start-button");
const stopButton = document.querySelector("#stop-button");
const deleteSavedDataButton = document.querySelector("#delete-saved-data-button");
const statusElement = document.querySelector("#status");
const video = document.querySelector("#camera");
const overlay = document.querySelector("#tracking-overlay");
const overlayContext = overlay.getContext("2d");
const faceCount = document.querySelector("#face-count");
const handCount = document.querySelector("#hand-count");
const poseCount = document.querySelector("#pose-count");
const scoreList = document.querySelector("#score-list");
const questList = document.querySelector("#quest-list");
const zeroTimeAlert = document.querySelector("#zero-time-alert");
const drawingUtils = new DrawingUtils(overlayContext);

// Show camera, permission, and storage feedback in the page's live status region.
function setStatus(message) {
  if (statusElement) statusElement.textContent = message;
}

function queueSharedGameSave(gameState) {
  pendingSharedGameState = gameState;
  window.clearTimeout(sharedSaveTimeoutId);
  const delay = Math.max(0, 250 - (Date.now() - lastSharedSaveAt));
  sharedSaveTimeoutId = window.setTimeout(() => {
    const latestState = pendingSharedGameState;
    pendingSharedGameState = undefined;
    lastSharedSaveAt = Date.now();
    writeSharedGameState(latestState)
      .then(() => {
        playerUpdatesChannel?.postMessage({ type: "players-updated" });
        if (location.pathname.endsWith("index.html") || location.pathname.endsWith("/")) {
          setStatus("Camera live. Player data saved to Supabase.");
        }
      })
      .catch((error) => {
        console.error("Supabase game-state save failed:", error);
        setStatus("Player data is local, but Supabase could not save it.");
      });
  }, delay);
}

function flushSharedGameSave() {
  window.clearTimeout(sharedSaveTimeoutId);
  if (!pendingSharedGameState) return;
  const latestState = pendingSharedGameState;
  pendingSharedGameState = undefined;
  lastSharedSaveAt = Date.now();
  writeSharedGameState(latestState).catch((error) => {
    console.error("Supabase final game-state save failed:", error);
  });
}

// Persist the scoreboard and cue settings unless the user deleted saved data this session.
function updateInGameElapsed(track, nowEpochMs = Date.now()) {
  if (!track) return 0;
  if (!Number.isFinite(track.inGameElapsedSeconds)) track.inGameElapsedSeconds = 0;
  if (!Number.isFinite(track.inGameElapsedUpdatedAtEpochMs)) {
    track.inGameElapsedUpdatedAtEpochMs = nowEpochMs;
  }
  const elapsedDeltaSeconds = Math.max(
    0,
    (nowEpochMs - track.inGameElapsedUpdatedAtEpochMs) / 1000,
  );
  track.inGameElapsedSeconds += elapsedDeltaSeconds;
  track.inGameElapsedUpdatedAtEpochMs = nowEpochMs;
  return track.inGameElapsedSeconds;
}

// Persist the scoreboard and cue settings unless the user deleted saved data this session.
function saveGame() {
  if (!storageEnabled) return;

  try {
    const now = performance.now();
    const nowEpochMs = Date.now();
    for (const track of poseTracks.values()) {
      updateInGameElapsed(track, nowEpochMs);
    }
    const savedPlayerScores = [...playerScores.values()].map((score) => {
      const track = poseTracks.get(score.id);
      const hitPoseCount = Object.values(score.actions ?? {}).reduce(
        (total, count) => total + (Number.isInteger(count) && count > 0 ? count : 0),
        0,
      );
      if (track) {
        score.inGameElapsedSeconds = track.inGameElapsedSeconds;
        const timeLeftSeconds = Math.max(0, Math.ceil((track.timerEndsAt - now) / 1000));
        return {
          ...score,
          timeLeftSeconds,
          hitPoseCount,
          timerEndsAtEpochMs: nowEpochMs + Math.max(0, track.timerEndsAt - now),
          inGameElapsedSeconds: track.inGameElapsedSeconds,
        };
      }
      return {
        ...score,
        timeLeftSeconds: Number.isFinite(score.timeLeftSeconds)
          ? Math.max(0, score.timeLeftSeconds)
          : 0,
        hitPoseCount,
        inGameElapsedSeconds: Number.isFinite(score.inGameElapsedSeconds)
          ? score.inGameElapsedSeconds
          : 0,
      };
    });
    const savedData = {
      nextPlayerId,
      playerScores: savedPlayerScores,
      unassignedScores,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedData));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    playerUpdatesChannel?.postMessage({ type: "players-updated" });
    queueSharedGameSave({ nextPlayerId, players: savedPlayerScores, unassignedScores });
  } catch {
    setStatus("Browser storage is unavailable; this session's scores will not persist.");
  }
}

// Read the current slider value for a detected cue.
function getPoints(cueId) {
  return gameSettings[cueId] ?? 0;
}

// Create a zero-point score and empty action list for a newly numbered player.
function ensurePlayerScore(id) {
  if (!playerScores.has(id)) {
    playerScores.set(id, { id, points: 0, actions: {}, inGameElapsedSeconds: 0 });
  }
  return playerScores.get(id);
}

function formatPlayerDuration(seconds) {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

// Render each player's number, point total, and count of each detected action.
function updateScoreboard() {
  scoreList.replaceChildren();
  const standings = [
    ...[...playerScores.values()].map((score) => ({ ...score, kind: "player" })),
    ...unassignedScores.map((points, index) => ({ points, index, kind: "unassigned" })),
  ].sort((first, second) =>
    second.points - first.points || (first.id ?? Infinity) - (second.id ?? Infinity),
  );

  if (standings.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    empty.textContent = "No points yet. Start the camera to begin.";
    scoreList.append(empty);
    return;
  }

  for (const [rank, scoreEntry] of standings.entries()) {
    const item = document.createElement("li");
    const track = scoreEntry.kind === "player" ? poseTracks.get(scoreEntry.id) : undefined;
    const elapsedSeconds = track?.inGameElapsedSeconds ?? scoreEntry.inGameElapsedSeconds;
    const remainingSeconds = track
      ? Math.max(0, Math.ceil((track.timerEndsAt - performance.now()) / 1000))
      : Number.isFinite(scoreEntry.timerEndsAtEpochMs)
        ? Math.max(0, Math.ceil((scoreEntry.timerEndsAtEpochMs - Date.now()) / 1000))
        : undefined;
    const actions = scoreEntry.kind === "player"
      ? Object.entries(scoreEntry.actions)
        .filter(([cueId, count]) => cueById.has(cueId) && count > 0)
        .map(([cueId, count]) => `${cueById.get(cueId).label} (${count})`)
        .join(", ") || "None"
      : "Unavailable (player number cleared)";
    item.textContent = scoreEntry.kind === "player"
      ? `Player (${scoreEntry.id}), In game: ${formatPlayerDuration(elapsedSeconds)}, Countdown: ${remainingSeconds === undefined ? "--:--" : formatPlayerDuration(remainingSeconds)}, Seconds: ${scoreEntry.points}, List of actions: ${actions}`
      : `Unassigned total (${scoreEntry.index + 1}), Seconds: ${scoreEntry.points}, List of actions: ${actions}`;
    scoreList.append(item);
  }
}

function renderQuests() {
  if (!questList) return;
  questList.replaceChildren();

  const cards = [];
  if (quests.global) {
    cards.push({ type: "For everyone", quest: quests.global });
  }
  for (const assignment of Array.isArray(quests.players) ? quests.players : []) {
    if (!assignment?.quest) continue;
    cards.push({ type: `Player ${assignment.playerId}`, quest: assignment.quest });
  }

  if (cards.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Waiting for player quests…";
    questList.append(empty);
    return;
  }

  for (const card of cards) {
    const item = document.createElement("article");
    item.className = "quest-card";
    const type = document.createElement("strong");
    type.textContent = card.type;
    const title = document.createElement("h3");
    title.textContent = card.quest.title;
    const description = document.createElement("p");
    description.textContent = card.quest.description;
    const remainingSeconds = Number.isFinite(card.quest.expiresAt)
      ? Math.max(0, Math.ceil((card.quest.expiresAt - Date.now()) / 1000))
      : null;
    if (remainingSeconds !== null) {
      const hold = document.createElement("output");
      hold.className = "quest-hold-countdown";
      hold.textContent = `Hold time: ${remainingSeconds}s`;
      item.append(type, title, description, hold);
    } else {
      item.append(type, title, description);
    }
    questList.append(item);
  }
}

function reconcileQuests(force = false) {
  const playerIds = [...playerScores.keys()].filter((id) => Number.isInteger(id));
  const validAssignments = Array.isArray(quests.players)
    ? quests.players.filter((assignment) =>
      Number.isInteger(assignment.playerId) &&
      playerIds.includes(assignment.playerId) &&
      assignment.quest,
    )
    : [];
  const needsPlayers = validAssignments.length !== Math.min(2, playerIds.length);

  if (force || !quests.global || needsPlayers) {
    const next = createQuestAssignments(playerIds, gameSettings.questHoldSeconds);
    if (!force && quests.global) next.global = quests.global;
    quests = { ...next, players: next.players };
    writeSharedGameState({ quests }).catch((error) => {
      console.error("Supabase quest assignment save failed:", error);
    });
  }
  renderQuests();
}

function checkZeroTimers(now) {
  if (!zeroTimeAlert) return;
  const expiredIds = [...poseTracks.values()]
    .filter((track) => track.timerEndsAt - now <= 0)
    .map((track) => track.id);

  for (const id of alertedZeroTimerIds) {
    if (!expiredIds.includes(id)) alertedZeroTimerIds.delete(id);
  }

  if (expiredIds.length === 0) {
    zeroTimeAlert.hidden = true;
    zeroTimeAlert.textContent = "";
    return;
  }

  const newExpired = expiredIds.find((id) => !alertedZeroTimerIds.has(id));
  if (newExpired !== undefined) {
    alertedZeroTimerIds.add(newExpired);
    zeroTimeAlert.textContent = `Player ${newExpired} has reached zero seconds. This player should leave the room.`;
    zeroTimeAlert.hidden = false;
  }
}

function syncPlayerTimers(now, forceReset = false) {
  const durationMs = gameSettings.playerTimerSeconds * 1000;
  for (const track of poseTracks.values()) {
    if (forceReset || track.timerDurationMs !== durationMs) {
      track.timerDurationMs = durationMs;
      track.timerEndsAt = now + durationMs + track.timerAdjustmentSeconds * 1000;
    }
  }
}

// Find the lowest-cost one-to-one column for every detection using the Hungarian method.
function assignMinimumCostPairs(costMatrix) {
  const rowCount = costMatrix.length;
  if (rowCount === 0) return [];

  const columnCount = costMatrix[0].length;
  const rowPotentials = new Array(rowCount + 1).fill(0);
  const columnPotentials = new Array(columnCount + 1).fill(0);
  const columnOwners = new Array(columnCount + 1).fill(0);
  const previousColumns = new Array(columnCount + 1).fill(0);

  for (let row = 1; row <= rowCount; row += 1) {
    columnOwners[0] = row;
    let currentColumn = 0;
    const minimumCosts = new Array(columnCount + 1).fill(Infinity);
    const usedColumns = new Array(columnCount + 1).fill(false);

    do {
      usedColumns[currentColumn] = true;
      const currentRow = columnOwners[currentColumn];
      let nextColumn = 0;
      let costDelta = Infinity;

      for (let column = 1; column <= columnCount; column += 1) {
        if (usedColumns[column]) continue;
        const reducedCost = costMatrix[currentRow - 1][column - 1]
          - rowPotentials[currentRow]
          - columnPotentials[column];
        if (reducedCost < minimumCosts[column]) {
          minimumCosts[column] = reducedCost;
          previousColumns[column] = currentColumn;
        }
        if (minimumCosts[column] < costDelta) {
          costDelta = minimumCosts[column];
          nextColumn = column;
        }
      }

      for (let column = 0; column <= columnCount; column += 1) {
        if (usedColumns[column]) {
          rowPotentials[columnOwners[column]] += costDelta;
          columnPotentials[column] -= costDelta;
        } else {
          minimumCosts[column] -= costDelta;
        }
      }
      currentColumn = nextColumn;
    } while (columnOwners[currentColumn] !== 0);

    do {
      const previousColumn = previousColumns[currentColumn];
      columnOwners[currentColumn] = columnOwners[previousColumn];
      currentColumn = previousColumn;
    } while (currentColumn !== 0);
  }

  const assignments = new Array(rowCount).fill(-1);
  for (let column = 1; column <= columnCount; column += 1) {
    const row = columnOwners[column];
    if (row !== 0) assignments[row - 1] = column - 1;
  }
  return assignments;
}

// Track people by torso landmarks so player IDs survive face detection changes.
function matchPoses(poseLandmarks, now) {
  for (const [id, track] of poseTracks) {
    if (now - track.lastSeen >= TRACK_TIMEOUT_MS) poseTracks.delete(id);
  }

  const detections = poseLandmarks.map((pose) => {
    const torso = [11, 12, 23, 24].map((index) => pose[index])
      .filter((point) => point && (point.visibility ?? 1) >= 0.35);
    if (torso.length < 2) return undefined;
    const anchors = Object.fromEntries([0, 11, 12, 23, 24].flatMap((pointIndex) => {
      const point = pose[pointIndex];
      return point && (point.visibility ?? 1) >= 0.4
        ? [[pointIndex, { x: point.x, y: point.y }]]
        : [];
    }));
    const centerX = torso.reduce((total, point) => total + point.x, 0) / torso.length;
    const centerY = torso.reduce((total, point) => total + point.y, 0) / torso.length;
    const width = Math.max(...torso.map(({ x }) => x)) - Math.min(...torso.map(({ x }) => x));
    const height = Math.max(...torso.map(({ y }) => y)) - Math.min(...torso.map(({ y }) => y));
    return { centerX, centerY, width, height, anchors };
  });
  const tracks = [...poseTracks.values()];
  const unmatchedCost = 1.05;
  const invalidCost = 100;
  const costMatrix = detections.map((bounds) => {
    if (!bounds) return [...tracks.map(() => invalidCost), ...new Array(detections.length).fill(unmatchedCost)];
    const trackCosts = tracks.map((track) => {
      const elapsed = Math.min((now - track.lastSeen) / 1000, 0.75);
      const predictedX = track.centerX + track.velocityX * elapsed;
      const predictedY = track.centerY + track.velocityY * elapsed;
      const centerDistance = Math.hypot(bounds.centerX - predictedX, bounds.centerY - predictedY);
      const movement = Math.hypot(track.velocityX, track.velocityY) * elapsed;
      const centerLimit = Math.max(0.18, (bounds.width + track.width) * 1.1 + movement * 0.5);
      const anchorDistances = Object.entries(bounds.anchors).flatMap(([key, point]) => {
        const previous = track.anchors[key];
        if (!previous) return [];
        const anchorX = previous.x + previous.velocityX * elapsed;
        const anchorY = previous.y + previous.velocityY * elapsed;
        return [Math.hypot(point.x - anchorX, point.y - anchorY)];
      });
      const skeletonDistance = anchorDistances.length > 0
        ? anchorDistances.reduce((total, distance) => total + distance, 0) / anchorDistances.length
        : centerDistance;
      const skeletonLimit = Math.max(0.18, Math.hypot(bounds.width + track.width, bounds.height + track.height) * 0.75 + movement * 0.5);
      if (
        centerDistance > centerLimit ||
        (anchorDistances.length >= 2 && skeletonDistance > skeletonLimit)
      ) return invalidCost;

      const widthChange = Math.abs(Math.log((bounds.width + 0.03) / (track.width + 0.03)));
      const heightChange = Math.abs(Math.log((bounds.height + 0.03) / (track.height + 0.03)));
      const shapeChange = Math.min(1, (widthChange + heightChange) * 0.5);
      return centerDistance / centerLimit * 0.25
        + skeletonDistance / skeletonLimit * 0.6
        + shapeChange * 0.15;
    });
    return [...trackCosts, ...new Array(detections.length).fill(unmatchedCost)];
  });
  const assignments = assignMinimumCostPairs(costMatrix);

  return detections.map((bounds, index) => {
    if (!bounds) return undefined;
    const trackIndex = assignments[index];
    const track = trackIndex >= 0 && trackIndex < tracks.length ? tracks[trackIndex] : undefined;
    if (track) {
      const elapsed = Math.max((now - track.lastSeen) / 1000, INFERENCE_INTERVAL_MS / 1000);
      const trackingSmoothing = 0.45;
      const centerX = track.centerX + (bounds.centerX - track.centerX) * trackingSmoothing;
      const centerY = track.centerY + (bounds.centerY - track.centerY) * trackingSmoothing;
      const measuredVelocityX = (centerX - track.centerX) / elapsed;
      const measuredVelocityY = (centerY - track.centerY) / elapsed;
      track.velocityX = track.velocityX * 0.6 + Math.max(-1.5, Math.min(1.5, measuredVelocityX)) * 0.4;
      track.velocityY = track.velocityY * 0.6 + Math.max(-1.5, Math.min(1.5, measuredVelocityY)) * 0.4;
      const anchors = {};
      for (const [key, point] of Object.entries(bounds.anchors)) {
        const previous = track.anchors[key];
        const x = previous ? previous.x + (point.x - previous.x) * trackingSmoothing : point.x;
        const y = previous ? previous.y + (point.y - previous.y) * trackingSmoothing : point.y;
        const velocityX = previous ? (x - previous.x) / elapsed : 0;
        const velocityY = previous ? (y - previous.y) / elapsed : 0;
        anchors[key] = {
          x,
          y,
          velocityX: previous
            ? previous.velocityX * 0.6 + Math.max(-1.5, Math.min(1.5, velocityX)) * 0.4
            : 0,
          velocityY: previous
            ? previous.velocityY * 0.6 + Math.max(-1.5, Math.min(1.5, velocityY)) * 0.4
            : 0,
        };
      }
      Object.assign(track, bounds, {
        centerX,
        centerY,
        width: track.width + (bounds.width - track.width) * trackingSmoothing,
        height: track.height + (bounds.height - track.height) * trackingSmoothing,
        anchors,
        lastSeen: now,
      });
      return track;
    }

    const newPlayerId = nextPlayerId++;
    const savedScore = playerScores.get(newPlayerId);
    const timerAdjustmentSeconds = savedScore?.timerAdjustmentSeconds ?? 0;
    const savedRemainingMs = Number.isFinite(savedScore?.timerEndsAtEpochMs)
      ? Math.max(0, savedScore.timerEndsAtEpochMs - Date.now())
      : undefined;
    const newTrack = {
      id: newPlayerId,
      ...bounds,
      anchors: Object.fromEntries(Object.entries(bounds.anchors).map(([key, point]) => [key, {
        ...point,
        velocityX: 0,
        velocityY: 0,
      }])),
      velocityX: 0,
      velocityY: 0,
      lastSeen: now,
      cueStates: new Map(),
      lastAwardAt: new Map(),
      timerDurationMs: gameSettings.playerTimerSeconds * 1000,
      timerAdjustmentSeconds,
      timerEndsAt: now + (savedRemainingMs ?? Math.max(0, gameSettings.playerTimerSeconds + timerAdjustmentSeconds) * 1000),
      inGameElapsedSeconds: Number.isFinite(savedScore?.inGameElapsedSeconds)
        ? savedScore.inGameElapsedSeconds
        : 0,
      inGameElapsedUpdatedAtEpochMs: Date.now(),
    };
    poseTracks.set(newTrack.id, newTrack);
    const playerScore = ensurePlayerScore(newTrack.id);
    playerScore.inGameElapsedSeconds = newTrack.inGameElapsedSeconds;
    saveGame();
    return newTrack;
  });
}

function matchFacesToPlayers(faceLandmarks, poseLandmarks, tracks) {
  for (const track of tracks.filter(Boolean)) track.activeFaceBounds = undefined;
  const maxDistance = 0.3;
  const invalidCost = 100;
  const costMatrix = faceLandmarks.map((face) => {
    const bounds = getFaceBounds(face);
    const poseCosts = poseLandmarks.map((pose, index) => {
      const head = poseHead(pose);
      if (!head || !tracks[index]) return invalidCost;
      const horizontalGap = Math.max(bounds.left - head.x, 0, head.x - bounds.right);
      const verticalGap = Math.max(bounds.top - head.y, 0, head.y - bounds.bottom);
      const distance = Math.hypot(horizontalGap, verticalGap)
        + Math.hypot(bounds.centerX - head.x, bounds.centerY - head.y) * 0.1;
      return distance < maxDistance ? distance : invalidCost;
    });
    return [...poseCosts, ...new Array(faceLandmarks.length).fill(maxDistance)];
  });
  const assignments = assignMinimumCostPairs(costMatrix);
  return assignments.map((poseIndex, faceIndex) => {
    if (poseIndex >= 0 && poseIndex < tracks.length && costMatrix[faceIndex][poseIndex] < maxDistance) {
      const track = tracks[poseIndex];
      track.activeFaceBounds = getFaceBounds(faceLandmarks[faceIndex]);
      return track.id;
    }
    return undefined;
  });
}

function getPosePlayerFrames(poseLandmarks, playerTracks, now) {
  return poseLandmarks.map((pose, index) => {
    const track = playerTracks[index];
    if (!track) return undefined;

    let bounds;
    let covered;
    if (track.activeFaceBounds) {
      const faceBounds = track.activeFaceBounds;
      const padding = Math.max(faceBounds.width, faceBounds.height) * 0.05;
      bounds = {
        left: faceBounds.left - padding,
        top: faceBounds.top - padding,
        right: faceBounds.right + padding,
        bottom: faceBounds.bottom + padding,
      };
      covered = false;
    } else {
      const head = poseHead(pose);
      if (!head) return undefined;
      const leftShoulder = pose[11];
      const rightShoulder = pose[12];
      let width = track.width * 1.15;
      if (leftShoulder && rightShoulder) {
        width = Math.max(width, Math.abs(rightShoulder.x - leftShoulder.x) * 1.25);
      }
      width = Math.max(0.12, width);
      const height = width * 1.25;
      bounds = {
        left: Math.max(0, head.x - width / 2),
        top: Math.max(0, head.y - height * 0.55),
        right: Math.min(1, head.x + width / 2),
        bottom: Math.min(1, head.y + height * 0.45),
      };
      covered = true;
    }

    const smoothing = 0.4;
    if (track.displayFrameBounds) {
      bounds = Object.fromEntries(Object.entries(bounds).map(([edge, value]) => [
        edge,
        track.displayFrameBounds[edge] + (value - track.displayFrameBounds[edge]) * smoothing,
      ]));
    }
    track.displayFrameBounds = bounds;
    return {
      playerId: track.id,
      remainingMs: Math.max(0, track.timerEndsAt - now),
      covered,
      bounds,
    };
  }).filter(Boolean);
}

function closestMappedPlayerId(point, faceLandmarks, facePlayerIds, maxDistance) {
  if (!point) return undefined;
  let closestId;
  let closestDistance = maxDistance;
  for (const [index, face] of faceLandmarks.entries()) {
    const bounds = getFaceBounds(face);
    const distance = Math.hypot(point.x - bounds.centerX, point.y - bounds.centerY);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestId = facePlayerIds[index];
    }
  }
  return closestId;
}

// Estimate the head location from the pose model's face and eye landmarks.
function poseHead(pose) {
  const headPoints = pose.slice(0, 7).filter((point) => point && (point.visibility ?? 1) >= 0.4);
  if (headPoints.length === 0) return undefined;
  return {
    x: headPoints.reduce((total, point) => total + point.x, 0) / headPoints.length,
    y: headPoints.reduce((total, point) => total + point.y, 0) / headPoints.length,
  };
}

// Combine facial expressions, body poses, and hand gestures under a pose track.
function collectCueEvents(faceResult, handResult, poseResult, facePlayerIds, playerTracks) {
  const cuesByPlayer = new Map(playerTracks.filter(Boolean).map((track) => [track.id, new Set()]));
  const addCue = (id, cue) => cuesByPlayer.get(id)?.add(cue);

  for (const [index, playerId] of facePlayerIds.entries()) {
    if (playerId === undefined) continue;
    const blendshapes = faceResult.faceBlendshapes[index];
    if (blendshapes) {
      for (const cue of classifyFace(blendshapes)) addCue(playerId, cue);
    }
  }

  const poseOwners = poseResult.landmarks.map((pose, index) => {
    const track = playerTracks[index];
    if (!track) return undefined;
    for (const cue of classifyPose(pose)) addCue(track.id, cue);
    return { id: track.id, landmarks: pose };
  });

  for (const hand of handResult.landmarks) {
    let cue = classifyGesture(hand);
    if (!cue) continue;

    const wrist = hand[0];
    let owner;
    let ownerPose;
    let ownerPoseWristIndex;
    let nearestWristDistance = 0.28;
    for (const [poseIndex, pose] of poseResult.landmarks.entries()) {
      const poseOwner = poseOwners[poseIndex];
      if (!poseOwner) continue;
      for (const wristIndex of [15, 16]) {
        const poseWrist = pose[wristIndex];
        if (!poseWrist || (poseWrist.visibility ?? 1) < 0.35) continue;
        const distance = Math.hypot(wrist.x - poseWrist.x, wrist.y - poseWrist.y);
        if (distance < nearestWristDistance) {
          nearestWristDistance = distance;
          owner = poseOwner.id;
          ownerPose = pose;
          ownerPoseWristIndex = wristIndex;
        }
      }
    }

    if (cue === "fist" && ownerPose) {
      const shoulder = ownerPose[ownerPoseWristIndex === 15 ? 11 : 12];
      if (shoulder && (shoulder.visibility ?? 1) >= 0.35 && wrist.y < shoulder.y - 0.06) {
        cue = "raised-fist";
      }
    }

    owner ??= closestMappedPlayerId(wrist, faceResult.faceLandmarks, facePlayerIds, 0.32);
    if (owner !== undefined) addCue(owner, cue);
  }

  return cuesByPlayer;
}

// Require two detected frames to activate and two missing frames to end a cue.
function scoreCueEvents(cuesByPlayer, now) {
  let changed = false;
  for (const track of poseTracks.values()) {
    const detectedCues = cuesByPlayer.get(track.id) ?? new Set();
    const playerScore = ensurePlayerScore(track.id);
    const cueIds = new Set([...track.cueStates.keys(), ...detectedCues]);

    for (const cueId of cueIds) {
      const cue = cueById.get(cueId);
      if (!cue) continue;
      const state = track.cueStates.get(cueId) ?? {
        detectedFrames: 0,
        missingFrames: 0,
        active: false,
      };

      if (detectedCues.has(cueId)) {
        state.detectedFrames += 1;
        state.missingFrames = 0;
        if (!state.active && state.detectedFrames >= 2) {
          state.active = true;
          playerScore.actions[cueId] = (playerScore.actions[cueId] ?? 0) + 1;
          changed = true;

          const lastAwardAt = track.lastAwardAt.get(cueId) ?? -Infinity;
          if (cue.aggressive && now - lastAwardAt >= CUE_COOLDOWN_MS) {
            const penaltyPoints = Number.isFinite(gameSettings.posePenalties?.[cueId])
              ? Math.max(1, Math.min(10, gameSettings.posePenalties[cueId]))
              : Math.max(1, cue.defaultPoints ?? 1);
            playerScore.points = Math.max(0, playerScore.points - penaltyPoints);
            track.lastAwardAt.set(cueId, now);
            changed = true;
          } else if (cue.automatic && now - lastAwardAt >= CUE_COOLDOWN_MS) {
            const points = getPoints(cueId);
            playerScore.points += points;
            track.timerEndsAt -= points * 1000;
            track.lastAwardAt.set(cueId, now);
            changed = true;
          }
        }
      } else {
        state.detectedFrames = 0;
        state.missingFrames += 1;
        if (state.missingFrames >= 2) state.active = false;
      }

      track.cueStates.set(cueId, state);
    }
  }

  if (changed) saveGame();
}

// Run throttled model inference, update counts and scores, and redraw the overlay.
function detectFrame() {
  if (!cameraStream) return;
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    animationFrameId = requestAnimationFrame(detectFrame);
    return;
  }

  const now = performance.now();
  if (now - lastInferenceAt < INFERENCE_INTERVAL_MS) {
    animationFrameId = requestAnimationFrame(detectFrame);
    return;
  }
  lastInferenceAt = now;

  try {
    const faceResult = faceLandmarker.detectForVideo(video, now);
    const handResult = handLandmarker.detectForVideo(video, now);
    const poseResult = poseLandmarker.detectForVideo(video, now);
    syncPlayerTimers(now);
    checkZeroTimers(now);
    const playerTracks = matchPoses(poseResult.landmarks, now);
    const facePlayerIds = matchFacesToPlayers(
      faceResult.faceLandmarks,
      poseResult.landmarks,
      playerTracks,
    );
    const cuesByPlayer = collectCueEvents(
      faceResult,
      handResult,
      poseResult,
      facePlayerIds,
      playerTracks,
    );
    const playerFrames = getPosePlayerFrames(poseResult.landmarks, playerTracks, now);

    faceCount.value = String(faceResult.faceLandmarks.length);
    handCount.value = String(handResult.landmarks.length);
    poseCount.value = String(poseResult.landmarks.length);
    scoreCueEvents(cuesByPlayer, now);

    drawFaceMesh(faceResult, video, overlay, overlayContext, drawingUtils);
    drawPlayerFrames(playerFrames, video, overlay, overlayContext);
    drawPoses(poseResult, drawingUtils);
    drawHands(handResult, drawingUtils);
    updateScoreboard();
    checkZeroTimers(now);
  } catch (error) {
    stopCamera(`Tracking stopped: ${error.message}`);
    return;
  }

  animationFrameId = requestAnimationFrame(detectFrame);
}

// Wait for the browser to attach enough media data before starting playback.
async function waitForVideoReady() {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return;
  await new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error("The camera stream did not become ready."));
    }, 10000);
    function cleanup() {
      window.clearTimeout(timeoutId);
      video.removeEventListener("loadedmetadata", handleLoadedMetadata);
      video.removeEventListener("error", handleVideoError);
    }
    function handleLoadedMetadata() {
      cleanup();
      resolve();
    }
    function handleVideoError() {
      cleanup();
      reject(new Error("The camera video stream could not be played."));
    }
    video.addEventListener("loadedmetadata", handleLoadedMetadata, { once: true });
    video.addEventListener("error", handleVideoError, { once: true });
  });
}

async function requestCameraStream() {
  const preferredConstraints = {
    audio: false,
    video: {
      facingMode: { ideal: "user" },
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 24, max: 30 },
    },
  };

  try {
    return await navigator.mediaDevices.getUserMedia(preferredConstraints);
  } catch (error) {
    if (error.name === "OverconstrainedError" || error.name === "ConstraintNotSatisfiedError") {
      return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    }
    throw error;
  }
}

// Request camera permission, initialize all three models, and start the frame loop.
async function startCamera() {
  startButton.disabled = true;
  setStatus("Waiting for camera permission…");

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access needs HTTPS and a supported browser.");
    }

    cameraStream = await requestCameraStream();
    video.srcObject = cameraStream;
    await waitForVideoReady();
    await video.play();

    for (const track of cameraStream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        stopCamera("Camera disconnected. Reconnect it, then start the camera again.");
      }, { once: true });
    }

    if (!faceLandmarker || !handLandmarker || !poseLandmarker) {
      setStatus("Loading face, hand, and pose models…");
      const vision = await FilesetResolver.forVisionTasks(WASM_URL);
      [faceLandmarker, handLandmarker, poseLandmarker] = await Promise.all([
        faceLandmarker ?? createFaceLandmarker(vision, MAX_FACES),
        handLandmarker ?? createHandLandmarker(vision, MAX_HANDS),
        poseLandmarker ?? createPoseLandmarker(vision, MAX_POSES),
      ]);
    }

    stopButton.disabled = false;
    lastInferenceAt = 0;
    timerPersistenceIntervalId = window.setInterval(saveGame, 1000);
    setStatus("Camera live. Points and player numbers are saved on this device only.");
    animationFrameId = requestAnimationFrame(detectFrame);
  } catch (error) {
    let message;
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      message = "Camera permission was denied. Allow camera access in browser/site settings, then try again.";
    } else if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
      message = "No camera was found. Connect or enable a camera, then try again.";
    } else if (error.name === "NotReadableError" || error.name === "TrackStartError") {
      message = "The camera is busy or unavailable in another app. Close it there, then try again.";
    } else if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      message = "Camera access requires HTTPS. Open this page over HTTPS, then try again.";
    } else {
      message = `Could not start camera or models: ${error.message}`;
    }
    stopCamera(message);
  } finally {
    startButton.disabled = false;
  }
}

// Stop the camera, clear transient tracks, and leave saved scoreboard data intact.
function stopCamera(message = "Camera off. Scores stay saved on this device.") {
  if (animationFrameId !== undefined) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = undefined;
  }
  if (timerPersistenceIntervalId !== undefined) {
    window.clearInterval(timerPersistenceIntervalId);
    timerPersistenceIntervalId = undefined;
  }
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = undefined;
  video.srcObject = null;
  overlayContext.clearRect(0, 0, overlay.width, overlay.height);
  poseTracks.clear();
  faceCount.value = "0";
  handCount.value = "0";
  poseCount.value = "0";
  startButton.disabled = false;
  stopButton.disabled = true;
  setStatus(message);
  updateScoreboard();
}

// Delete stored game data and clear the session so the old scoreboard cannot reappear.
function deleteSavedData() {
  try {
    window.clearTimeout(sharedSaveTimeoutId);
    pendingSharedGameState = undefined;
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem(RULES_STORAGE_KEY);
    storageEnabled = false;
    stopCamera("Saved data deleted. Camera stopped.");
    playerScores.clear();
    unassignedScores = [];
    nextPlayerId = 1;
    poseTracks.clear();
    updateScoreboard();
    setStatus("Saved data deleted. Scores are cleared for this session.");
  } catch {
    setStatus("Could not delete saved data from browser storage.");
  }
}

window.addEventListener("storage", (event) => {
  try {
    if (event.key === RULES_STORAGE_KEY) {
      const updatedRules = event.newValue ? JSON.parse(event.newValue) : {};
      if (!updatedRules || typeof updatedRules !== "object") return;

      for (const cue of CUES) {
        const points = updatedRules[cue.id];
        gameSettings[cue.id] = Number.isFinite(points)
          ? Math.max(0, Math.min(10, points))
          : cue.defaultPoints;
      }

      gameSettings.playerTimerSeconds = Number.isFinite(updatedRules.playerTimerSeconds)
        ? Math.max(5, Math.min(3600, updatedRules.playerTimerSeconds))
        : DEFAULT_PLAYER_TIMER_SECONDS;
      gameSettings.questHoldSeconds = Number.isFinite(updatedRules.questHoldSeconds)
        ? Math.max(1, Math.min(60, updatedRules.questHoldSeconds))
        : DEFAULT_QUEST_HOLD_SECONDS;
      gameSettings.posePenalties = updatedRules.posePenalties && typeof updatedRules.posePenalties === "object"
        ? updatedRules.posePenalties
        : {};
      syncPlayerTimers(performance.now(), true);
      saveGame();
      return;
    }

    if (event.key !== STORAGE_KEY || !event.newValue) return;
    const updatedGame = JSON.parse(event.newValue);
    const updatedScores = Array.isArray(updatedGame.playerScores) ? updatedGame.playerScores : [];
    const updatedPlayerIds = new Set(updatedScores
      .filter((score) => Number.isInteger(score.id) && Number.isFinite(score.points))
      .map((score) => score.id));
    for (const id of playerScores.keys()) {
      if (updatedPlayerIds.has(id)) continue;
      playerScores.delete(id);
      poseTracks.delete(id);
    }

    for (const score of updatedScores) {
      if (!Number.isInteger(score.id) || !Number.isFinite(score.points)) continue;
      const previousScore = playerScores.get(score.id);
      const previousAdjustment = previousScore?.timerAdjustmentSeconds ?? 0;
      const timerAdjustmentSeconds = Number.isFinite(score.timerAdjustmentSeconds)
        ? score.timerAdjustmentSeconds
        : 0;
      const remoteElapsedSeconds = Number.isFinite(score.inGameElapsedSeconds)
        ? Math.max(0, score.inGameElapsedSeconds)
        : 0;
      const track = poseTracks.get(score.id);
      if (track && timerAdjustmentSeconds !== previousAdjustment) {
        track.timerAdjustmentSeconds = timerAdjustmentSeconds;
        track.timerEndsAt = Number.isFinite(score.timerEndsAtEpochMs)
          ? performance.now() + Math.max(0, score.timerEndsAtEpochMs - Date.now())
          : track.timerEndsAt + (timerAdjustmentSeconds - previousAdjustment) * 1000;
      }
      playerScores.set(score.id, {
        id: score.id,
        points: score.points,
        actions: score.actions && typeof score.actions === "object" && !Array.isArray(score.actions)
          ? score.actions
          : {},
        timerAdjustmentSeconds,
        timerAdjustmentUpdatedAt: adjustmentUpdatedAt || undefined,
        timerEndsAtEpochMs: Number.isFinite(score.timerEndsAtEpochMs)
          ? score.timerEndsAtEpochMs
          : undefined,
        timeLeftSeconds: Number.isFinite(score.timeLeftSeconds)
          ? Math.max(0, score.timeLeftSeconds)
          : undefined,
        hitPoseCount: Number.isInteger(score.hitPoseCount)
          ? Math.max(0, score.hitPoseCount)
          : undefined,
        inGameElapsedSeconds: track
          ? track.inGameElapsedSeconds
          : remoteElapsedSeconds,
      });
    }

    updateScoreboard();
  } catch {
    setStatus("Could not apply updated game data.");
  }
});

// Connect page actions and initialize the scoreboard without rewriting cleared settings.
startButton.addEventListener("click", startCamera);
stopButton.addEventListener("click", () => stopCamera());
deleteSavedDataButton.addEventListener("click", deleteSavedData);
window.addEventListener("pagehide", () => {
  stopCamera("Camera closed.");
  flushSharedGameSave();
});

function applySharedGame(row) {
  if (!row) return;
  let playerAdjustmentChanged = false;

  if (row.rules && typeof row.rules === "object") {
    for (const cue of CUES) {
      const points = row.rules[cue.id];
      gameSettings[cue.id] = Number.isFinite(points)
        ? Math.max(0, Math.min(10, points))
        : cue.defaultPoints;
    }
    const sharedTimerSeconds = Number.isFinite(row.rules.playerTimerSeconds)
      ? Math.max(5, Math.min(3600, row.rules.playerTimerSeconds))
      : DEFAULT_PLAYER_TIMER_SECONDS;
    const timerRevision = Number.isFinite(row.rules.playerTimerUpdatedAt)
      ? row.rules.playerTimerUpdatedAt
      : 0;
    gameSettings.questHoldSeconds = Number.isFinite(row.rules.questHoldSeconds)
      ? Math.max(1, Math.min(60, row.rules.questHoldSeconds))
      : DEFAULT_QUEST_HOLD_SECONDS;
    gameSettings.posePenalties = row.rules.posePenalties && typeof row.rules.posePenalties === "object"
      ? row.rules.posePenalties
      : {};
    if (timerRevision >= appliedPlayerTimerUpdatedAt) {
      appliedPlayerTimerUpdatedAt = timerRevision;
      if (gameSettings.playerTimerSeconds !== sharedTimerSeconds) {
        gameSettings.playerTimerSeconds = sharedTimerSeconds;
        syncPlayerTimers(performance.now(), true);
        saveGame();
      }
    }
  }

  if (Number.isInteger(row.nextPlayerId)) nextPlayerId = row.nextPlayerId;
  if (Array.isArray(row.players)) {
    const remoteIds = new Set(row.players
      .filter((score) => Number.isInteger(score.id) && Number.isFinite(score.points))
      .map((score) => score.id));
    for (const id of playerScores.keys()) {
      if (!remoteIds.has(id)) {
        playerScores.delete(id);
        poseTracks.delete(id);
      }
    }
    for (const score of row.players) {
      if (!Number.isInteger(score.id) || !Number.isFinite(score.points)) continue;
      const previousScore = playerScores.get(score.id);
      const adjustmentUpdatedAt = Number.isFinite(score.timerAdjustmentUpdatedAt)
        ? score.timerAdjustmentUpdatedAt
        : 0;
      if ((previousScore?.timerAdjustmentUpdatedAt ?? 0) > adjustmentUpdatedAt) {
        playerAdjustmentChanged = true;
        continue;
      }
      const previousAdjustment = previousScore?.timerAdjustmentSeconds ?? 0;
      const timerAdjustmentSeconds = Number.isFinite(score.timerAdjustmentSeconds)
        ? score.timerAdjustmentSeconds
        : 0;
      if (timerAdjustmentSeconds !== previousAdjustment) playerAdjustmentChanged = true;
      const remoteElapsedSeconds = Number.isFinite(score.inGameElapsedSeconds)
        ? Math.max(0, score.inGameElapsedSeconds)
        : 0;
      const track = poseTracks.get(score.id);
      if (track) {
        track.inGameElapsedSeconds = Math.max(
          Number.isFinite(track.inGameElapsedSeconds) ? track.inGameElapsedSeconds : 0,
          remoteElapsedSeconds,
        );
      }
      if (track && timerAdjustmentSeconds !== previousAdjustment) {
        track.timerAdjustmentSeconds = timerAdjustmentSeconds;
        track.timerEndsAt = Number.isFinite(score.timerEndsAtEpochMs)
          ? performance.now() + Math.max(0, score.timerEndsAtEpochMs - Date.now())
          : track.timerEndsAt + (timerAdjustmentSeconds - previousAdjustment) * 1000;
      }
      playerScores.set(score.id, {
        id: score.id,
        points: score.points,
        actions: score.actions && typeof score.actions === "object" && !Array.isArray(score.actions)
          ? score.actions
          : {},
        timerAdjustmentSeconds,
        timerAdjustmentUpdatedAt: adjustmentUpdatedAt || undefined,
        timerEndsAtEpochMs: Number.isFinite(score.timerEndsAtEpochMs)
          ? score.timerEndsAtEpochMs
          : undefined,
        timeLeftSeconds: Number.isFinite(score.timeLeftSeconds)
          ? Math.max(0, score.timeLeftSeconds)
          : undefined,
        hitPoseCount: Number.isInteger(score.hitPoseCount)
          ? Math.max(0, score.hitPoseCount)
          : undefined,
        inGameElapsedSeconds: track
          ? track.inGameElapsedSeconds
          : remoteElapsedSeconds,
      });
    }
  }
  if (Array.isArray(row.unassignedScores)) {
    unassignedScores = row.unassignedScores.filter(Number.isFinite);
  }
  if (row.quests && typeof row.quests === "object") {
    quests = {
      global: row.quests.global ?? null,
      players: Array.isArray(row.quests.players) ? row.quests.players : [],
    };
  }

  updateScoreboard();
  reconcileQuests(false);
}

function applySharedPlayers(players) {
  if (!Array.isArray(players)) return;

  const remoteIds = new Set(players.map((player) => player.player_id));
  for (const id of playerScores.keys()) {
    if (!remoteIds.has(id)) {
      playerScores.delete(id);
      poseTracks.delete(id);
    }
  }

  for (const player of players) {
    const existing = playerScores.get(player.player_id);
    const remoteElapsedSeconds = Number.isFinite(player.in_game_elapsed_seconds)
      ? Math.max(0, player.in_game_elapsed_seconds)
      : Number.isFinite(existing?.inGameElapsedSeconds)
        ? existing.inGameElapsedSeconds
        : 0;
    const track = poseTracks.get(player.player_id);
    if (track) {
      track.inGameElapsedSeconds = Math.max(
        Number.isFinite(track.inGameElapsedSeconds) ? track.inGameElapsedSeconds : 0,
        remoteElapsedSeconds,
      );
      track.timerAdjustmentSeconds = player.timer_adjustment_seconds;
      track.timerEndsAt = performance.now() + player.seconds_remaining * 1000;
    }
    playerScores.set(player.player_id, {
      id: player.player_id,
      points: player.seconds_score,
      timerAdjustmentSeconds: player.timer_adjustment_seconds,
      timerEndsAtEpochMs: Date.now() + player.seconds_remaining * 1000,
      inGameElapsedSeconds: track
        ? track.inGameElapsedSeconds
        : remoteElapsedSeconds,
      actions: player.actions && typeof player.actions === "object" && !Array.isArray(player.actions)
        ? player.actions
        : existing?.actions ?? {},
    });
  }
  updateScoreboard();
}

async function initializeSharedGame() {
  try {
    const sharedGame = await readSharedGameState();
    if (sharedGame) {
      if (sharedGame.players.length === 0 && Object.keys(sharedGame.rules).length === 0) {
        quests = createQuestAssignments([...playerScores.keys()], gameSettings.questHoldSeconds);
        await writeSharedGameState({
          nextPlayerId,
          players: [...playerScores.values()],
          unassignedScores,
          rules: gameSettings,
          quests,
        });
        renderQuests();
        setStatus(`Supabase initialized with ${playerScores.size} saved player(s).`);
      } else {
        applySharedGame(sharedGame);
        setStatus(`Camera ready. Supabase has ${sharedGame.players.length} player(s).`);
      }
    } else {
      quests = createQuestAssignments([...playerScores.keys()], gameSettings.questHoldSeconds);
      await writeSharedGameState({
        nextPlayerId,
        players: [...playerScores.values()],
        unassignedScores,
        rules: gameSettings,
        quests,
      });
      renderQuests();
      setStatus("Camera ready. Shared game initialized in Supabase.");
    }
  } catch (error) {
    console.error("Supabase game-state load failed:", error);
    setStatus("Using browser-local state; Supabase could not be reached.");
  }

  subscribeToSharedGameState(applySharedGame, (status, error) => {
    if (status === "SUBSCRIBED") {
      setStatus("Camera ready. Supabase live sync connected.");
      readSharedGameState().then(applySharedGame).catch((loadError) => {
        console.error("Supabase initial realtime refresh failed:", loadError);
      });
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      console.error("Supabase realtime connection failed:", error);
      setStatus("Supabase live sync disconnected; local camera tracking continues.");
    }
  });
}

updateScoreboard();
initializeSharedGame();
window.setInterval(() => {
  const now = Date.now();
  const globalExpired = Number.isFinite(quests.global?.expiresAt) && quests.global.expiresAt <= now;
  const playerExpired = Array.isArray(quests.players) && quests.players.some((assignment) =>
    Number.isFinite(assignment.quest?.expiresAt) && assignment.quest.expiresAt <= now,
  );
  if (globalExpired || playerExpired) reconcileQuests(true);
  else renderQuests();
}, 1000);
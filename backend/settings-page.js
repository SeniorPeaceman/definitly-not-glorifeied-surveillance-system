import {
  CUES,
  DEFAULT_PLAYER_TIMER_SECONDS,
  DEFAULT_QUEST_HOLD_SECONDS,
  LEGACY_STORAGE_KEY,
  PLAYER_UPDATES_CHANNEL,
  RULES_STORAGE_KEY,
  STORAGE_KEY,
} from "./game-settings.js";
import { QUEST_POOL, createQuestAssignments } from "./quests.js";
import {
  readSharedGameState,
  writeSharedGameState,
  subscribeToSharedGameState,
} from "./shared-game.js";

const settingsStatus = document.querySelector("#settings-status");
const supabaseStatus = document.querySelector("#supabase-status");
const refreshPlayersButton = document.querySelector("#refresh-players-button");
const playerList = document.querySelector("#player-list");
const questAdminList = document.querySelector("#quest-admin-list");
const rerollGlobalButton = document.querySelector("#reroll-global-quest");
const rerollPlayerButton = document.querySelector("#reroll-player-quests");
let visiblePlayers = [];
let settingsSaveTimeout;
const timerMinutesInput = document.querySelector("#player-timer-minutes");
const timerSecondsInput = document.querySelector("#player-timer-seconds");
const questHoldInput = document.querySelector("#quest-hold-seconds");
const questHoldOutput = document.querySelector("#quest-hold-seconds-value");
const addTimeInput = document.querySelector("#add-time-seconds");
const addTimeOutput = document.querySelector("#add-time-seconds-value");
const subtractTimeInput = document.querySelector("#subtract-time-seconds");
const subtractTimeOutput = document.querySelector("#subtract-time-seconds-value");
const playerUpdatesChannel = typeof BroadcastChannel === "function"
  ? new BroadcastChannel(PLAYER_UPDATES_CHANNEL)
  : undefined;
let quests = { global: null, players: [] };

function readStoredGame() {
  try {
    const storedValue = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    const storedGame = JSON.parse(storedValue ?? "null");
    return storedGame && typeof storedGame === "object" ? storedGame : {};
  } catch {
    return {};
  }
}

function readGlobalRules() {
  try {
    const storedRules = JSON.parse(localStorage.getItem(RULES_STORAGE_KEY) ?? "null");
    return storedRules && typeof storedRules === "object" ? storedRules : {};
  } catch {
    return {};
  }
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function getTimerSeconds() {
  const minutes = clamp(Number(timerMinutesInput.value) || 0, 0, 60);
  const seconds = clamp(Number(timerSecondsInput.value) || 0, 0, 59);
  return clamp(minutes * 60 + seconds, 5, 3600);
}

function formatTimer(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function updateTimerOutput() {
  document.querySelector("#player-timer-value").value = formatTimer(getTimerSeconds());
}

function normalizeTimerInputs() {
  const duration = getTimerSeconds();
  timerMinutesInput.value = String(Math.floor(duration / 60));
  timerSecondsInput.value = String(duration % 60);
  updateTimerOutput();
}

function saveSettings() {
  window.clearTimeout(settingsSaveTimeout);
  settingsSaveTimeout = window.setTimeout(saveSettingsNow, 180);
}

async function saveSettingsNow() {
  const currentRules = readGlobalRules();
  const settings = {
    ...currentRules,
    ...Object.fromEntries(CUES.map((cue) => {
      const input = document.querySelector(`#${cue.input}`);
      return [cue.id, input
        ? clamp(Number(input.value) || 0, 0, 10)
        : Number.isFinite(currentRules[cue.id])
          ? currentRules[cue.id]
          : cue.defaultPoints];
    })),
    playerTimerSeconds: getTimerSeconds(),
    playerTimerUpdatedAt: Date.now(),
    questHoldSeconds: clamp(Number(questHoldInput?.value) || DEFAULT_QUEST_HOLD_SECONDS, 1, 60),
    posePenalties: {
      "raised-fist": clamp(Number(document.querySelector("#penalty-raised-fist")?.value) || 3, 1, 10),
      "middle-finger": clamp(Number(document.querySelector("#penalty-middle-finger")?.value) || 5, 1, 10),
      "lowered-brows": clamp(Number(document.querySelector("#penalty-lowered-brows")?.value) || 1, 1, 10),
      "both-arms-raised": clamp(Number(document.querySelector("#penalty-both-arms-raised")?.value) || 2, 1, 10),
      "arms-spread": clamp(Number(document.querySelector("#penalty-arms-spread")?.value) || 2, 1, 10),
    },
  };

  try {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(settings));
    await writeSharedGameState({ rules: settings });
    settingsStatus.textContent = "Global rules saved.";
  } catch {
    settingsStatus.textContent = "Rules saved locally, but Supabase could not be reached.";
  }
}

function renderPlayers(players) {
  playerList.replaceChildren();

  if (!Array.isArray(players) || players.length === 0) {
    const emptyState = document.createElement("li");
    emptyState.textContent = "No players yet. Start the camera to add players.";
    playerList.append(emptyState);
    return;
  }

  for (const player of [...players].sort((first, second) => first.id - second.id)) {
    if (!Number.isInteger(player.id) || !Number.isFinite(player.points)) continue;
    const item = document.createElement("li");
    item.className = "player-entry";
    const details = document.createElement("div");
    details.className = "player-details";
    const title = document.createElement("strong");
    title.textContent = `Player ${player.id}`;
    const adjustment = Number.isFinite(player.timerAdjustmentSeconds)
      ? player.timerAdjustmentSeconds
      : 0;
    const remainingSeconds = Number.isFinite(player.timerEndsAtEpochMs)
      ? Math.max(0, Math.ceil((player.timerEndsAtEpochMs - Date.now()) / 1000))
      : Number.isFinite(player.timeLeftSeconds)
        ? Math.max(0, player.timeLeftSeconds)
        : undefined;
    const summary = document.createElement("span");
    const timerText = remainingSeconds === undefined ? "--:--" : formatTimer(remainingSeconds);
    const elapsedSeconds = Math.floor(Math.max(0, Number(player.inGameElapsedSeconds) || 0));
    const aggressiveActions = CUES
      .filter((cue) => cue.aggressive && Number(player.actions?.[cue.id]) > 0)
      .map((cue) => `${cue.label} (${player.actions[cue.id]})`)
      .join(", ") || "None";
    const hitPoseCount = Number.isInteger(player.hitPoseCount)
      ? player.hitPoseCount
      : Object.values(player.actions ?? {}).reduce(
        (total, count) => total + (Number.isInteger(count) && count > 0 ? count : 0),
        0,
      );
    summary.textContent = `In game: ${formatTimer(elapsedSeconds)} | Time left: ${timerText} | Hit poses: ${hitPoseCount} | Points: ${player.points} | Timer change: ${adjustment > 0 ? '+' : ''}${adjustment}s`;
    details.append(title, summary);

    const controls = document.createElement("div");
    controls.className = "player-adjustments";

    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.dataset.playerId = String(player.id);
    addButton.dataset.adjustment = "add";
    addButton.setAttribute("aria-label", `Add seconds to Player ${player.id}`);
    addButton.textContent = `Add +${addTimeInput?.value ?? 5}s`;

    const subtractButton = document.createElement("button");
    subtractButton.type = "button";
    subtractButton.dataset.playerId = String(player.id);
    subtractButton.dataset.adjustment = "subtract";
    subtractButton.setAttribute("aria-label", `Subtract seconds from Player ${player.id}`);
    subtractButton.textContent = `Subtract −${subtractTimeInput?.value ?? 5}s`;

    controls.append(addButton, subtractButton);

    item.append(details, controls);
    playerList.append(item);
  }
}

function renderQuestAssignments() {
  if (!questAdminList) return;
  questAdminList.replaceChildren();

  if (quests.global) {
    const globalCard = document.createElement("article");
    globalCard.className = "quest-card";
    const remaining = Number.isFinite(quests.global.expiresAt)
      ? Math.max(0, Math.ceil((quests.global.expiresAt - Date.now()) / 1000))
      : null;
    globalCard.innerHTML = `<strong>For everyone</strong><h3>${quests.global.title}</h3><p>${quests.global.description}</p>${remaining !== null ? `<output>Hold time: ${remaining}s</output>` : ""}`;
    questAdminList.append(globalCard);
  }

  for (const assignment of Array.isArray(quests.players) ? quests.players : []) {
    if (!assignment?.quest) continue;
    const card = document.createElement("article");
    card.className = "quest-card";
    const remaining = Number.isFinite(assignment.quest.expiresAt)
      ? Math.max(0, Math.ceil((assignment.quest.expiresAt - Date.now()) / 1000))
      : null;
    card.innerHTML = `<strong>Player ${assignment.playerId}</strong><h3>${assignment.quest.title}</h3><p>${assignment.quest.description}</p>${remaining !== null ? `<output>Hold time: ${remaining}s</output>` : ""}`;
    questAdminList.append(card);
  }
}

function randomQuest(excludingId) {
  const choices = QUEST_POOL.filter((quest) => quest.id !== excludingId);
  return choices[Math.floor(Math.random() * choices.length)] ?? QUEST_POOL[0] ?? null;
}

async function rerollGlobalQuest() {
  quests = { ...quests, global: randomQuest(quests.global?.id) };
  renderQuestAssignments();
  await writeSharedGameState({ quests });
  settingsStatus.textContent = "Global quest rerolled.";
}

async function rerollPlayerQuests() {
  const playerIds = visiblePlayers.map((player) => player.id);
  const next = createQuestAssignments(playerIds, Number(questHoldInput?.value) || DEFAULT_QUEST_HOLD_SECONDS);
  quests = { global: quests.global ?? next.global, players: next.players };
  renderQuestAssignments();
  await writeSharedGameState({ quests });
  settingsStatus.textContent = "Player quests rerolled.";
}

async function refreshPlayers() {
  let storedGame = readStoredGame();
  try {
    const sharedGame = await readSharedGameState();
    supabaseStatus.value = "Supabase connected.";
    if (sharedGame) {
      quests = sharedGame.quests && typeof sharedGame.quests === "object"
        ? {
            global: sharedGame.quests.global ?? null,
            players: Array.isArray(sharedGame.quests.players) ? sharedGame.quests.players : [],
          }
        : quests;
      renderQuestAssignments();
      storedGame = {
        nextPlayerId: sharedGame.nextPlayerId,
        playerScores: Array.isArray(sharedGame.players) ? sharedGame.players : [],
        unassignedScores: sharedGame.unassignedScores,
      };
      if (sharedGame.rules && typeof sharedGame.rules === "object") {
        for (const cue of CUES) {
          const points = sharedGame.rules[cue.id];
          const input = document.querySelector(`#${cue.input}`);
          if (!input) continue;
          input.value = String(Number.isFinite(points) ? clamp(points, 0, 10) : cue.defaultPoints);
          const output = document.querySelector(`#${cue.input}-value`);
          if (output) output.value = `+${input.value}`;
        }
        if (Number.isFinite(sharedGame.rules.playerTimerSeconds)) {
          timerMinutesInput.value = String(Math.floor(sharedGame.rules.playerTimerSeconds / 60));
          timerSecondsInput.value = String(sharedGame.rules.playerTimerSeconds % 60);
          updateTimerOutput();
        }
        if (Number.isFinite(sharedGame.rules.questHoldSeconds) && questHoldInput) {
          questHoldInput.value = String(clamp(sharedGame.rules.questHoldSeconds, 1, 60));
          questHoldOutput.value = `${questHoldInput.value} s`;
        }
        if (sharedGame.rules.posePenalties && typeof sharedGame.rules.posePenalties === "object") {
          for (const [cueId, inputId] of Object.entries({
            "raised-fist": "penalty-raised-fist",
            "middle-finger": "penalty-middle-finger",
            "lowered-brows": "penalty-lowered-brows",
            "both-arms-raised": "penalty-both-arms-raised",
            "arms-spread": "penalty-arms-spread",
          })) {
            const input = document.querySelector(`#${inputId}`);
            const penalty = sharedGame.rules.posePenalties[cueId];
            if (input && Number.isFinite(penalty)) {
              input.value = String(clamp(penalty, 1, 10));
              const output = document.querySelector(`#${inputId}-value`);
              if (output) output.value = `-${input.value} ${input.value === "1" ? "point" : "points"}`;
            }
          }
        }
      }
    }
  } catch (error) {
    console.error("Supabase player load failed:", error);
    settingsStatus.textContent = "Showing browser-local players; Supabase could not be reached.";
    supabaseStatus.value = `Supabase error: ${error.message}`;
  }
  const savedPlayers = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  if (!Array.isArray(savedPlayers)) {
    renderPlayers([]);
    return;
  }

  const now = Date.now();
  const activePlayers = savedPlayers.filter((player) => {
    if (Number.isFinite(player.timerEndsAtEpochMs)) return player.timerEndsAtEpochMs > now;
    if (Number.isFinite(player.timeLeftSeconds)) return player.timeLeftSeconds > 0;
    return true;
  });
  visiblePlayers = activePlayers;

  if (!quests.global || quests.players.length !== Math.min(2, activePlayers.length)) {
    const next = createQuestAssignments(activePlayers.map((player) => player.id), Number(questHoldInput?.value) || DEFAULT_QUEST_HOLD_SECONDS);
    quests = { ...next, global: quests.global ?? next.global };
    renderQuestAssignments();
    writeSharedGameState({ quests }).catch((error) => {
      console.error("Supabase quest initialization failed:", error);
    });
  }

  if (activePlayers.length !== savedPlayers.length) {
    storedGame.playerScores = activePlayers;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(storedGame));
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      settingsStatus.textContent = "Browser storage is unavailable; expired players could not be removed.";
    }
  }

  renderPlayers(activePlayers);
}

async function adjustPlayer(playerId, adjustment) {
  let players = [];
  try {
    const latest = await readSharedGameState();
    players = Array.isArray(latest?.players) ? latest.players : [];
  } catch (error) {
    const storedGame = readStoredGame();
    players = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  }

  const selected = players.find((player) => player.id === playerId);
  if (!selected) {
    settingsStatus.textContent = `Player ${playerId} is no longer active.`;
    await refreshPlayers();
    return;
  }

  const amount = adjustment === "add"
    ? clamp(Number(addTimeInput?.value) || 5, 1, 60)
    : -clamp(Number(subtractTimeInput?.value) || 5, 1, 60);
  const now = Date.now();
  const currentEnd = Number.isFinite(selected.timerEndsAtEpochMs)
    ? selected.timerEndsAtEpochMs
    : now + (Number.isFinite(selected.timeLeftSeconds)
      ? Math.max(0, selected.timeLeftSeconds)
      : getTimerSeconds()) * 1000;
  const nextEnd = Math.max(now, currentEnd + amount * 1000);

  selected.timerEndsAtEpochMs = nextEnd;
  selected.timeLeftSeconds = Math.max(0, Math.ceil((nextEnd - now) / 1000));
  selected.timerAdjustmentSeconds = (Number(selected.timerAdjustmentSeconds) || 0) + amount;
  selected.timerAdjustmentUpdatedAt = now;

  const storedGame = readStoredGame();
  storedGame.playerScores = players;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(storedGame));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    await writeSharedGameState({ players });
    settingsStatus.textContent = amount >= 0
      ? `Player ${playerId}: added ${amount}s.`
      : `Player ${playerId}: subtracted ${Math.abs(amount)}s.`;
    await refreshPlayers();
  } catch (error) {
    settingsStatus.textContent = `Could not save Player ${playerId}: ${error.message}`;
  }
}

const savedSettings = {
  ...(readStoredGame().settings ?? {}),
  ...readGlobalRules(),
};
const savedTimerSeconds = Number.isFinite(savedSettings.playerTimerSeconds)
  ? clamp(savedSettings.playerTimerSeconds, 5, 3600)
  : DEFAULT_PLAYER_TIMER_SECONDS;
timerMinutesInput.value = String(Math.floor(savedTimerSeconds / 60));
timerSecondsInput.value = String(savedTimerSeconds % 60);

for (const cue of CUES) {
  const input = document.querySelector(`#${cue.input}`);
  const output = document.querySelector(`#${cue.input}-value`);
  if (!input || !output) continue;
  const savedPoints = savedSettings[cue.id];
  input.value = String(Number.isFinite(savedPoints) ? clamp(savedPoints, 0, 10) : cue.defaultPoints);
  output.value = `+${input.value}`;
  input.addEventListener("input", () => {
    output.value = `+${input.value}`;
    saveSettings();
  });
}

for (const input of [timerMinutesInput, timerSecondsInput]) {
  input.addEventListener("input", updateTimerOutput);
  input.addEventListener("change", () => {
    normalizeTimerInputs();
    saveSettings();
  });
}

playerList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-player-id]");
  if (!button) return;
  adjustPlayer(Number(button.dataset.playerId), button.dataset.adjustment);
});

refreshPlayersButton.addEventListener("click", refreshPlayers);
rerollGlobalButton?.addEventListener("click", () => rerollGlobalQuest().catch((error) => {
  settingsStatus.textContent = `Could not reroll global quest: ${error.message}`;
}));
rerollPlayerButton?.addEventListener("click", () => rerollPlayerQuests().catch((error) => {
  settingsStatus.textContent = `Could not reroll player quests: ${error.message}`;
}));
playerUpdatesChannel?.addEventListener("message", refreshPlayers);
window.addEventListener("focus", refreshPlayers);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshPlayers();
});

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_KEY || event.key === LEGACY_STORAGE_KEY) refreshPlayers();
  if (event.key !== RULES_STORAGE_KEY) return;

  try {
    const updatedRules = event.newValue ? JSON.parse(event.newValue) : {};
    const updatedTimerSeconds = Number.isFinite(updatedRules.playerTimerSeconds)
      ? clamp(updatedRules.playerTimerSeconds, 5, 3600)
      : DEFAULT_PLAYER_TIMER_SECONDS;
    timerMinutesInput.value = String(Math.floor(updatedTimerSeconds / 60));
    timerSecondsInput.value = String(updatedTimerSeconds % 60);
    updateTimerOutput();

    for (const cue of CUES) {
      const points = updatedRules[cue.id];
      const input = document.querySelector(`#${cue.input}`);
      input.value = String(Number.isFinite(points) ? clamp(points, 0, 10) : cue.defaultPoints);
      document.querySelector(`#${cue.input}-value`).value = `+${input.value}`;
    }
  } catch {
    settingsStatus.textContent = "Could not load updated global rules.";
  }
});

updateTimerOutput();
refreshPlayers();
subscribeToSharedGameState(
  (row) => {
    if (!row) return;
    quests = row.quests && typeof row.quests === "object"
      ? {
          global: row.quests.global ?? null,
          players: Array.isArray(row.quests.players) ? row.quests.players : [],
        }
      : quests;
    renderQuestAssignments();
    refreshPlayers();
  },
  (status, error) => {
    supabaseStatus.value = status === "SUBSCRIBED"
      ? "Supabase connected and live."
      : `Supabase realtime: ${status}${error ? ` (${error.message})` : ""}`;
    if (status === "SUBSCRIBED") refreshPlayers();
  },
);
window.setInterval(() => {
  visiblePlayers = visiblePlayers.filter((player) => {
    if (Number.isFinite(player.timerEndsAtEpochMs)) return player.timerEndsAtEpochMs > Date.now();
    if (Number.isFinite(player.timeLeftSeconds)) return player.timeLeftSeconds > 0;
    return true;
  });
  renderPlayers(visiblePlayers);
}, 1000);
window.setInterval(renderQuestAssignments, 1000);

addTimeInput?.addEventListener("input", () => {
  addTimeOutput.value = `${addTimeInput.value} s`;
  for (const button of playerList.querySelectorAll('button[data-adjustment="add"]')) {
    button.textContent = `Add +${addTimeInput.value}s`;
  }
});

subtractTimeInput?.addEventListener("input", () => {
  subtractTimeOutput.value = `${subtractTimeInput.value} s`;
  for (const button of playerList.querySelectorAll('button[data-adjustment="subtract"]')) {
    button.textContent = `Subtract −${subtractTimeInput.value}s`;
  }
});

questHoldInput?.addEventListener("input", () => {
  questHoldOutput.value = `${questHoldInput.value} s`;
});
questHoldInput?.addEventListener("change", saveSettings);

const posePenaltyInputs = [
  ["raised-fist", "penalty-raised-fist"],
  ["middle-finger", "penalty-middle-finger"],
  ["lowered-brows", "penalty-lowered-brows"],
  ["both-arms-raised", "penalty-both-arms-raised"],
  ["arms-spread", "penalty-arms-spread"],
];

const initialRules = { ...readStoredGame().settings, ...readGlobalRules() };
if (questHoldInput) {
  questHoldInput.value = String(Number.isFinite(initialRules.questHoldSeconds)
    ? clamp(initialRules.questHoldSeconds, 1, 60)
    : DEFAULT_QUEST_HOLD_SECONDS);
  questHoldOutput.value = `${questHoldInput.value} s`;
}

for (const [cueId, inputId] of posePenaltyInputs) {
  const input = document.querySelector(`#${inputId}`);
  const output = document.querySelector(`#${inputId}-value`);
  if (!input || !output) continue;
  const savedPenalty = initialRules.posePenalties?.[cueId];
  input.value = String(Number.isFinite(savedPenalty) ? clamp(savedPenalty, 1, 10) : ({
    "raised-fist": 3,
    "middle-finger": 5,
    "lowered-brows": 1,
    "both-arms-raised": 2,
    "arms-spread": 2,
  }[cueId]));
  output.value = `-${input.value} ${input.value === "1" ? "point" : "points"}`;
  input.addEventListener("input", () => {
    output.value = `-${input.value} ${input.value === "1" ? "point" : "points"}`;
  });
  input.addEventListener("change", saveSettings);
}

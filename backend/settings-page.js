import {
  CUES,
  DEFAULT_PLAYER_TIMER_SECONDS,
  LEGACY_STORAGE_KEY,
  PLAYER_UPDATES_CHANNEL,
  RULES_STORAGE_KEY,
  STORAGE_KEY,
  QUEST_POOL,
  createQuestAssignments,
} from "./game-settings.js";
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
const manualSecondsInput = document.querySelector("#manual-seconds");
const manualSecondsOutput = document.querySelector("#manual-seconds-value");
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
  const settings = {
    ...readGlobalRules(),
    playerTimerSeconds: getTimerSeconds(),
    ...Object.fromEntries(CUES.map((cue) => [
      cue.id,
      Number(document.querySelector(`#${cue.input}`).value),
    ])),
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
      : undefined;
    const summary = document.createElement("span");
    const timerText = remainingSeconds === undefined ? "--:--" : formatTimer(remainingSeconds);
    summary.textContent = `Timer: ${timerText} | Seconds: ${player.points} | Timer change: ${adjustment > 0 ? "+" : ""}${adjustment}s`;
    details.append(title, summary);

    const controls = document.createElement("div");
    controls.className = "player-adjustments";
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.playerId = String(player.id);
    button.dataset.adjustment = "1";
    button.setAttribute("aria-label", `Add ${manualSecondsInput.value} seconds to Player ${player.id}`);
    button.textContent = `+${manualSecondsInput.value}s`;
    const subtractButton = document.createElement("button");
    subtractButton.type = "button";
    subtractButton.dataset.playerId = String(player.id);
    subtractButton.dataset.adjustment = "-1";
    subtractButton.setAttribute("aria-label", `Subtract ${manualSecondsInput.value} seconds from Player ${player.id}`);
    subtractButton.textContent = `-${manualSecondsInput.value}s`;
    controls.append(button, subtractButton);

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
    globalCard.innerHTML = `<strong>For everyone</strong><h3>${quests.global.title}</h3><p>${quests.global.description}</p>`;
    questAdminList.append(globalCard);
  }

  for (const assignment of Array.isArray(quests.players) ? quests.players : []) {
    if (!assignment?.quest) continue;
    const card = document.createElement("article");
    card.className = "quest-card";
    card.innerHTML = `<strong>Player ${assignment.playerId}</strong><h3>${assignment.quest.title}</h3><p>${assignment.quest.description}</p>`;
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
  const next = createQuestAssignments(playerIds);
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
          input.value = String(Number.isFinite(points) ? clamp(points, 0, 10) : cue.defaultPoints);
          document.querySelector(`#${cue.input}-value`).value = `+${input.value}s`;
        }
        if (Number.isFinite(sharedGame.rules.playerTimerSeconds)) {
          timerMinutesInput.value = String(Math.floor(sharedGame.rules.playerTimerSeconds / 60));
          timerSecondsInput.value = String(sharedGame.rules.playerTimerSeconds % 60);
          updateTimerOutput();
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
  const activePlayers = savedPlayers.filter((player) =>
    !Number.isFinite(player.timerEndsAtEpochMs) || player.timerEndsAtEpochMs > now,
  );
  visiblePlayers = activePlayers;

  if (!quests.global || quests.players.length !== Math.min(2, activePlayers.length)) {
    const next = createQuestAssignments(activePlayers.map((player) => player.id));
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

async function adjustPlayer(playerId, direction) {
  const storedGame = readStoredGame();
  let players = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  try {
    const latest = await readSharedGameState();
    if (Array.isArray(latest?.players)) players = latest.players;
  } catch {
    // Keep browser-local players if Supabase is temporarily unavailable.
  }
  if (!players.some((player) => player.id === playerId)) return;

  const amount = Number(manualSecondsInput.value) * direction;
  const now = Date.now();
  for (const player of players) {
    if (player.id !== playerId) continue;
    player.points = Math.max(0, (Number(player.points) || 0) + amount);
    player.timerAdjustmentSeconds = (Number(player.timerAdjustmentSeconds) || 0) + amount;
    player.timerAdjustmentUpdatedAt = Math.max(
      now,
      Number(player.timerAdjustmentUpdatedAt || 0) + 1,
    );
    const existingEnd = Number.isFinite(player.timerEndsAtEpochMs)
      ? Math.max(now, player.timerEndsAtEpochMs)
      : now + getTimerSeconds() * 1000;
    player.timerEndsAtEpochMs = Math.max(now, existingEnd + amount * 1000);
  }
  storedGame.playerScores = players;

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(storedGame));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    await writeSharedGameState({ players });
    settingsStatus.textContent = `Player ${playerId}: ${amount > 0 ? "added" : "subtracted"} ${Math.abs(amount)} seconds.`;
    refreshPlayers();
  } catch {
    settingsStatus.textContent = "Player adjustment could not be saved.";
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
  const savedPoints = savedSettings[cue.id];
  input.value = String(Number.isFinite(savedPoints) ? clamp(savedPoints, 0, 10) : cue.defaultPoints);
  output.value = `+${input.value}s`;
  input.addEventListener("input", () => {
    output.value = `+${input.value}s`;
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
  adjustPlayer(Number(button.dataset.playerId), Number(button.dataset.adjustment));
});

manualSecondsInput.addEventListener("input", () => {
  manualSecondsOutput.value = `${manualSecondsInput.value} s`;
  for (const button of playerList.querySelectorAll("button[data-player-id]")) {
    const direction = Number(button.dataset.adjustment);
    const signedAmount = direction * Number(manualSecondsInput.value);
    button.textContent = `${signedAmount > 0 ? "+" : ""}${signedAmount}s`;
    button.setAttribute(
      "aria-label",
      `${signedAmount > 0 ? "Add" : "Subtract"} ${Math.abs(signedAmount)} seconds ${signedAmount > 0 ? "to" : "from"} Player ${button.dataset.playerId}`,
    );
  }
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
      document.querySelector(`#${cue.input}-value`).value = `+${input.value}s`;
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
  visiblePlayers = visiblePlayers.filter((player) =>
    !Number.isFinite(player.timerEndsAtEpochMs) || player.timerEndsAtEpochMs > Date.now(),
  );
  renderPlayers(visiblePlayers);
}, 1000);

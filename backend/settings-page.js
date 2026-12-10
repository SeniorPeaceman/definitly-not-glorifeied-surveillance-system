import {
  CUES,
  DEFAULT_PLAYER_TIMER_SECONDS,
  LEGACY_STORAGE_KEY,
  PLAYER_UPDATES_CHANNEL,
  RULES_STORAGE_KEY,
  STORAGE_KEY,
} from "./game-settings.js";

const settingsStatus = document.querySelector("#settings-status");
const playerList = document.querySelector("#player-list");
const timerMinutesInput = document.querySelector("#player-timer-minutes");
const timerSecondsInput = document.querySelector("#player-timer-seconds");
const playerUpdatesChannel = typeof BroadcastChannel === "function"
  ? new BroadcastChannel(PLAYER_UPDATES_CHANNEL)
  : undefined;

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
    settingsStatus.textContent = "Global rules saved for this browser.";
  } catch {
    settingsStatus.textContent = "Browser storage is unavailable; settings will not persist.";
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
    summary.textContent = `Timer: ${timerText} | Points: ${player.points} | Adjustment: ${adjustment > 0 ? "+" : ""}${adjustment}s`;
    details.append(title, summary);

    const controls = document.createElement("div");
    controls.className = "player-adjustments";
    for (const change of [-1, 1]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.playerId = String(player.id);
      button.dataset.change = String(change);
      button.setAttribute(
        "aria-label",
        `${change > 0 ? "Add" : "Subtract"} 1 point and ${change > 0 ? "add" : "subtract"} 1 second for Player ${player.id}`,
      );
      button.textContent = change > 0 ? "+1 pt / +1 s" : "-1 pt / -1 s";
      controls.append(button);
    }

    item.append(details, controls);
    playerList.append(item);
  }
}

function refreshPlayers() {
  const storedGame = readStoredGame();
  const savedPlayers = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  if (!Array.isArray(savedPlayers)) {
    renderPlayers([]);
    return;
  }

  const now = Date.now();
  const activePlayers = savedPlayers.filter((player) =>
    !Number.isFinite(player.timerEndsAtEpochMs) || player.timerEndsAtEpochMs > now,
  );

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

function adjustPlayer(playerId, change) {
  const storedGame = readStoredGame();
  const players = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  const player = players.find((entry) => entry.id === playerId);
  if (!player) return;

  player.points = (Number(player.points) || 0) + change;
  player.timerAdjustmentSeconds = (Number(player.timerAdjustmentSeconds) || 0) + change;
  if (Number.isFinite(player.timerEndsAtEpochMs)) {
    player.timerEndsAtEpochMs = Math.max(Date.now(), player.timerEndsAtEpochMs + change * 1000);
  }
  storedGame.playerScores = players;

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(storedGame));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    settingsStatus.textContent = `Player ${playerId}: ${change > 0 ? "+1 point and +1 second" : "-1 point and -1 second"}.`;
    renderPlayers();
  } catch {
    settingsStatus.textContent = "Browser storage is unavailable; player changes will not persist.";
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
  const button = event.target.closest("button[data-player-id][data-change]");
  if (!button) return;
  adjustPlayer(Number(button.dataset.playerId), Number(button.dataset.change));
});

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
window.setInterval(refreshPlayers, 5000);

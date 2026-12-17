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
      "raised-fist": clamp(Number(document.querySelector("#penalty-raised-fist")?.value) || 5, 1, 60),
      "middle-finger": clamp(Number(document.querySelector("#penalty-middle-finger")?.value) || 5, 1, 60),
      "lowered-brows": clamp(Number(document.querySelector("#penalty-lowered-brows")?.value) || 5, 1, 60),
      "both-arms-raised": clamp(Number(document.querySelector("#penalty-both-arms-raised")?.value) || 5, 1, 60),
      "arms-spread": clamp(Number(document.querySelector("#penalty-arms-spread")?.value) || 5, 1, 60),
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
      : undefined;
    const summary = document.createElement("span");
    const timerText = remainingSeconds === undefined ? "--:--" : formatTimer(remainingSeconds);
    const elapsedSeconds = Math.floor(Math.max(0, Number(player.inGameElapsedSeconds) || 0));
    const aggressiveActions = CUES
      .filter((cue) => cue.aggressive && Number(player.actions?.[cue.id]) > 0)
      .map((cue) => `${cue.label} (${player.actions[cue.id]})`)
      .join(", ") || "None";
    summary.textContent = `In game: ${formatTimer(elapsedSeconds)} | Countdown: ${timerText} | Seconds: ${player.points} | Aggressive poses: ${aggressiveActions} | Timer change: ${adjustment > 0 ? "+" : ""}${adjustment}s`;
    details.append(title, summary);

    const controls = document.createElement("div");
    controls.className = "player-adjustments";
    const addSubtractWrapper = document.createElement("div");
    addSubtractWrapper.className = "add-subtract-wrapper";
    const addSlider = document.createElement("input");
    addSlider.type = "range";
    addSlider.min = "0";
    addSlider.max = "60";
    addSlider.value = String(Math.min(60, Math.max(0, adjustment)));
    addSlider.className = "time-adjust-slider";
    const subtractSlider = document.createElement("input");
    subtractSlider.type = "range";
    subtractSlider.min = "0";
    subtractSlider.max = "60";
    subtractSlider.value = String(Math.min(60, Math.max(0, -adjustment)));
    subtractSlider.className = "time-adjust-slider";
    addSubtractWrapper.append(addSlider, subtractSlider);

    const button = document.createElement("button");
    button.type = "button";
    button.dataset.playerId = String(player.id);
    button.setAttribute("aria-label", `Apply time transfer to Player ${player.id}`);
    button.textContent = `Give +${addTimeInput?.value ?? 5}s / take −${subtractTimeInput?.value ?? 5}s`;
    controls.append(button, addSubtractWrapper);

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
          if (output) output.value = `+${input.value}s`;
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
              input.value = String(clamp(penalty, 1, 60));
              document.querySelector(`#${inputId}-value`).value = `-${input.value} s`;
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
  const activePlayers = savedPlayers.filter((player) =>
    !Number.isFinite(player.timerEndsAtEpochMs) || player.timerEndsAtEpochMs > now,
  );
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

async function adjustPlayer(playerId) {
  const storedGame = readStoredGame();
  let players = storedGame.playerScores ?? storedGame.faceScores ?? storedGame.players ?? [];
  try {
    const latest = await readSharedGameState();
    if (Array.isArray(latest?.players)) players = latest.players;
  } catch {
    // Keep browser-local player values if Supabase is temporarily unavailable.
  }

  const selected = players.find((player) => player.id === playerId);
  if (!selected) return;

  const addSeconds = clamp(Number(addTimeInput?.value) || 5, 1, 60);
  const subtractSeconds = clamp(Number(subtractTimeInput?.value) || 5, 1, 60);
  const now = Date.now();

  for (const player of players) {
    const change = player.id === playerId ? addSeconds : -subtractSeconds;
    player.points = Math.max(0, (Number(player.points) || 0) + change);
    player.timerAdjustmentSeconds = (Number(player.timerAdjustmentSeconds) || 0) + change;
    player.timerAdjustmentUpdatedAt = Math.max(
      now,
      Number(player.timerAdjustmentUpdatedAt || 0) + 1,
    );
    const existingEnd = Number.isFinite(player.timerEndsAtEpochMs)
      ? Math.max(now, player.timerEndsAtEpochMs)
      : now + getTimerSeconds() * 1000;
    player.timerEndsAtEpochMs = Math.max(now, existingEnd + change * 1000);
  }

  storedGame.playerScores = players;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(storedGame));
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    await writeSharedGameState({ players });
    settingsStatus.textContent = `Player ${playerId} gained ${addSeconds}s; every other player lost ${subtractSeconds}s.`;
    await refreshPlayers();
  } catch {
    settingsStatus.textContent = "Player transfer could not be saved.";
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
  adjustPlayer(Number(button.dataset.playerId));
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
window.setInterval(renderQuestAssignments, 1000);

const addTimeInput = document.querySelector("#add-time-seconds");
const addTimeOutput = document.querySelector("#add-time-seconds-value");
const subtractTimeInput = document.querySelector("#subtract-time-seconds");
const subtractTimeOutput = document.querySelector("#subtract-time-seconds-value");

addTimeInput?.addEventListener("input", () => {
  addTimeOutput.value = `${addTimeInput.value} s`;
  for (const button of playerList.querySelectorAll("button[data-player-id]")) {
    button.textContent = `Give +${addTimeInput.value}s / take −${subtractTimeInput?.value ?? 5}s`;
  }
});

subtractTimeInput?.addEventListener("input", () => {
  subtractTimeOutput.value = `${subtractTimeInput.value} s`;
  for (const button of playerList.querySelectorAll("button[data-player-id]")) {
    button.textContent = `Give +${addTimeInput?.value ?? 5}s / take −${subtractTimeInput.value}s`;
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
  input.value = String(Number.isFinite(savedPenalty) ? clamp(savedPenalty, 1, 60) : 5);
  output.value = `-${input.value} s`;
  input.addEventListener("input", () => {
    output.value = `-${input.value} s`;
  });
  input.addEventListener("change", saveSettings);
}

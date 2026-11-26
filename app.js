/**
 * Contrôleur principal WebMental (Vanilla JS ES2024+ zéro-build).
 * Manipulation DOM exclusivement sécurisée (createElement / createElementNS / textContent / replaceChildren).
 */

import {
  JITAI_CONTEXTS,
  PROTOCOLS_BY_ID,
  DEFAULT_IF_THEN_PLANS,
  PETTLEP_TEMPLATES,
} from "./catalog.js";
import {
  computeMentalReadiness,
  selectJitaiProtocol,
  buildPettlepScript,
  validateIfThenPlan,
  computeTransferMetrics,
} from "./engine.js";
import {
  generateFallbackCoaching,
  enforceSymbolicConstraints,
  sanitizeText,
} from "./fallbackGenerator.js";
import {
  BET_MODES,
  BET_PLACEMENTS,
  STROOP_COLORS,
  generateBetTrial,
  scoreBetResponse,
  summarizeBetSession,
} from "./betEngine.js";
import { isWebBluetoothSupported, createHrMonitor } from "./bleHr.js";
import {
  fetchMentalContext,
  pushMentalSessionToIntervals,
  flushPendingMentalSessions,
} from "./intervalsClient.js";
import {
  generateMentalCoachingWithGemini,
  scoreGeminiModel,
} from "./geminiClient.js";
import {
  loadVault,
  saveVault,
  resetVault,
  DEFAULT_VAULT,
  copySafeProperties,
} from "./vault.js";
import { countOutbox } from "./outbox.js";
import { pushCustomExercisesToDrive } from "./driveSync.js";

const STATE_KEY = "WEBMENTAL_STATE_V1";
const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_LOCAL_IMPORT_BYTES = 262144;
const VALID_TABS = new Set(["cockpit", "forge", "bet", "debrief", "settings"]);

const STATE_LABELS = Object.freeze({
  optimal: { text: "Optimal", badge: "badge-success" },
  over_aroused: { text: "Sur-activation", badge: "badge-warning" },
  under_aroused: { text: "Sous-activation", badge: "badge-info" },
  cns_fatigued: { text: "Fatigue SNC", badge: "badge-danger" },
});

const CATEGORY_LABELS = Object.freeze({
  pain: "Douleur",
  pacing: "Allure",
  doubt: "Doute",
  technical: "Technique",
  environment: "Environnement",
  rival: "Adversaire",
});

const HEX_TO_INK = Object.freeze(
  Object.fromEntries(
    Object.values(STROOP_COLORS).map((c) => [c.hex.toUpperCase(), c.name])
  )
);

const DEFAULT_STATE = () => ({
  activeTab: "cockpit",
  arousal: 5,
  mentalFatigue: 5,
  contextId: "pre_comp",
  customGoal: "",
  wellness: {
    hrvToday: null,
    hrvHistory7d: [],
    sleepHours: null,
    sleepScore: null,
    ctl: null,
    atl: null,
    tsb: null,
    syncedAt: null,
  },
  todayActivities: [],
  currentCoaching: null,
  ifThenPlans: DEFAULT_IF_THEN_PLANS.map((p) => ({ ...p })),
  pettlepConfig: {
    sport: "ride",
    durationSec: 180,
    taskName: "Bloc seuil 10 min",
  },
  debriefHistory: [],
  betHistory: [],
  sessionHistory: [],
});

let state = loadState();
let deferredInstallPrompt = null;
let bleSnapshot = { connected: false, hr: null, rmssd: null };

// État du lecteur de protocole chronométré
const player = {
  protocol: null,
  running: false,
  stepIndex: 0,
  stepElapsedSec: 0,
  totalElapsedSec: 0,
  lastTickMs: 0,
  timerId: null,
  lastSpokenKey: "",
};

// État de la boucle BET haute précision
const betRuntime = {
  active: false,
  mode: "stroop",
  placement: "post_workout",
  durationSec: 300,
  preRpe: 4,
  postRpe: 6,
  seed: 1,
  startedAtPerf: 0,
  endAtPerf: 0,
  trialIndex: 0,
  currentTrial: null,
  trialShownAtPerf: 0,
  awaitingResponse: false,
  trials: [],
  trialTimeoutId: null,
  interTrialId: null,
  clockIntervalId: null,
};

const el = {};

function $(id) {
  return document.getElementById(id);
}

function loadState() {
  const base = DEFAULT_STATE();
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return base;
    }

    const validPlans = Array.isArray(parsed.ifThenPlans)
      ? parsed.ifThenPlans
          .map((p) => validateIfThenPlan(p))
          .filter((r) => r.valid)
          .map((r) => r.plan)
      : [];

    return {
      ...base,
      activeTab:
        typeof parsed.activeTab === "string" && VALID_TABS.has(parsed.activeTab)
          ? parsed.activeTab
          : base.activeTab,
      arousal: clampNum(parsed.arousal, 1, 10, base.arousal),
      mentalFatigue: clampNum(parsed.mentalFatigue, 1, 10, base.mentalFatigue),
      contextId: Object.hasOwn(JITAI_CONTEXTS, parsed.contextId)
        ? parsed.contextId
        : base.contextId,
      customGoal: sanitizeText(parsed.customGoal ?? "", 120),
      wellness:
        parsed.wellness && typeof parsed.wellness === "object" && !Array.isArray(parsed.wellness)
          ? { ...base.wellness, ...copySafeProperties(parsed.wellness) }
          : base.wellness,
      todayActivities: Array.isArray(parsed.todayActivities)
        ? parsed.todayActivities.slice(0, 20)
        : [],
      currentCoaching:
        parsed.currentCoaching &&
        typeof parsed.currentCoaching === "object" &&
        !Array.isArray(parsed.currentCoaching)
          ? enforceSymbolicConstraints(copySafeProperties(parsed.currentCoaching))
          : null,
      ifThenPlans: validPlans.length > 0 ? validPlans : base.ifThenPlans,
      pettlepConfig:
        parsed.pettlepConfig &&
        typeof parsed.pettlepConfig === "object" &&
        !Array.isArray(parsed.pettlepConfig)
          ? { ...base.pettlepConfig, ...copySafeProperties(parsed.pettlepConfig) }
          : base.pettlepConfig,
      debriefHistory: Array.isArray(parsed.debriefHistory)
        ? parsed.debriefHistory.slice(-100)
        : [],
      betHistory: Array.isArray(parsed.betHistory)
        ? parsed.betHistory.slice(-100)
        : [],
      sessionHistory: Array.isArray(parsed.sessionHistory)
        ? parsed.sessionHistory.slice(-100)
        : [],
    };
  } catch {
    return base;
  }
}

function persistState() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    showToast("Stockage local plein : impossible de sauvegarder l'état.", "warning");
  }
  updateStorageSummary();
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function formatMmSs(totalSec) {
  const safe = Math.max(0, Math.ceil(totalSec));
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function createEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) {
    node.textContent = String(text);
  }
  return node;
}

function showToast(message, tone = "info") {
  const region = $("toast-region");
  if (!region) return;
  const toast = createEl("div", `toast toast-${tone}`, sanitizeText(message, 200));
  region.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

// --- Moniteur BLE HR ---
const hrMonitor = createHrMonitor({
  onMeasurement: (snapshot) => {
    bleSnapshot = snapshot;
    renderTopbarStatus();
    renderBetTelemetry();
  },
  onDisconnect: () => {
    bleSnapshot = { connected: false, hr: null, rmssd: null };
    renderTopbarStatus();
    renderBetTelemetry();
    showToast("Capteur BLE HR déconnecté.", "warning");
  },
});

// --- Initialisation ---
document.addEventListener("DOMContentLoaded", () => {
  cacheElements();
  populateJitaiContexts();
  bindEvents();
  registerServiceWorker();
  renderAll();
  refreshOutboxCount();
});

function cacheElements() {
  el.networkBadge = $("network-badge");
  el.outboxBtn = $("outbox-flush-btn");
  el.intervalsBadge = $("intervals-badge");
  el.bleHrBtn = $("ble-hr-btn");
  el.installBtn = $("install-btn");

  el.tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
  el.tabPanels = {
    cockpit: $("panel-cockpit"),
    forge: $("panel-forge"),
    bet: $("panel-bet"),
    debrief: $("panel-debrief"),
    settings: $("panel-settings"),
  };

  // Cockpit
  el.syncIntervalsBtn = $("sync-intervals-btn");
  el.readinessScore = $("readiness-score-value");
  el.readinessStateBadge = $("readiness-state-badge");
  el.metricHrv = $("metric-hrv-today");
  el.metricSleep = $("metric-sleep");
  el.metricTsb = $("metric-tsb");
  el.metricTodayActs = $("metric-today-activities");
  el.todayActsList = $("today-activities-list");
  el.inputArousal = $("input-arousal");
  el.labelArousal = $("label-arousal");
  el.inputFatigue = $("input-mental-fatigue");
  el.labelFatigue = $("label-mental-fatigue");
  el.selectContext = $("select-jitai-context");
  el.contextDesc = $("context-short-desc");
  el.inputGoal = $("input-custom-goal");
  el.btnGenDet = $("btn-generate-deterministic");
  el.btnGenGem = $("btn-generate-gemini");

  // Coaching + lecteur
  el.protocolTitle = $("coaching-protocol-title");
  el.sourceMeta = $("coaching-source-meta");
  el.toggleSpeech = $("toggle-speech-audio");
  el.warningsBox = $("coaching-warnings");
  el.rationaleBox = $("coaching-rationale");
  el.playerStepLabel = $("player-step-label");
  el.playerRemaining = $("player-remaining-time");
  el.breathOrb = $("breath-orb");
  el.breathPhase = $("breath-phase-text");
  el.breathPattern = $("breath-pattern-text");
  el.playerCue = $("player-step-cue");
  el.playerProgress = $("player-progress");
  el.playerStart = $("player-start-btn");
  el.playerPause = $("player-pause-btn");
  el.playerReset = $("player-reset-btn");
  el.playerComplete = $("player-complete-btn");
  el.coachingSelfTalkList = $("coaching-selftalk-list");
  el.coachingIfThenList = $("coaching-ifthen-list");

  // Forge
  el.filterIfThen = $("filter-ifthen-category");
  el.ifThenList = $("ifthen-list");
  el.ifThenAddForm = $("ifthen-add-form");
  el.ifThenError = $("ifthen-form-error");
  el.selfTalkInstList = $("selftalk-instructional-list");
  el.selfTalkMotivList = $("selftalk-motivational-list");
  el.pettlepForm = $("pettlep-form");
  el.pettlepSport = $("pettlep-sport");
  el.pettlepDuration = $("pettlep-duration");
  el.pettlepTask = $("pettlep-task");
  el.pettlepOutput = $("pettlep-output");

  // BET
  el.betCnsWarning = $("bet-cns-warning");
  el.betMode = $("bet-mode");
  el.betDuration = $("bet-duration");
  el.betPlacement = $("bet-placement");
  el.betPreRpe = $("bet-pre-rpe");
  el.betPostRpe = $("bet-post-rpe");
  el.betStartBtn = $("bet-start-btn");
  el.betStopBtn = $("bet-stop-btn");
  el.betTimerDisplay = $("bet-timer-display");
  el.betLiveTrials = $("bet-live-trials");
  el.betLiveAccuracy = $("bet-live-accuracy");
  el.betLiveMedianRt = $("bet-live-median-rt");
  el.betLiveRmssd = $("bet-live-rmssd");
  el.betSummaryBox = $("bet-summary-box");
  el.betSummaryList = $("bet-summary-list");
  el.betTaskTag = $("bet-task-tag");
  el.betStimulusWord = $("bet-stimulus-word");
  el.betFeedbackLine = $("bet-feedback-line");
  el.betStroopControls = $("bet-stroop-controls");
  el.betGoNoGoControls = $("bet-gonogo-controls");
  el.betGoBtn = $("bet-go-btn");
  el.betActionButtons = Array.from(document.querySelectorAll("[data-bet-action]"));

  // Débrief
  el.debriefForm = $("debrief-form");
  el.debriefRpePhys = $("debrief-rpe-physical");
  el.debriefRpeMental = $("debrief-rpe-mental");
  el.debriefMac = $("debrief-mac-posture");
  el.debriefPlanned = $("debrief-ifthen-planned");
  el.debriefExecuted = $("debrief-ifthen-executed");
  el.debriefNote = $("debrief-note");
  el.exportIntervalsBtn = $("export-intervals-btn");
  el.exportDriveBtn = $("export-drive-btn");
  el.transferRatio = $("transfer-ratio");
  el.transferIfThen = $("transfer-ifthen-rate");
  el.transferMac = $("transfer-mac-rate");
  el.transferStroopCost = $("transfer-stroop-cost");
  el.transferFatigueSlope = $("transfer-fatigue-slope");
  el.transferSamples = $("transfer-samples");
  el.transferChart = $("transfer-chart-container");
  el.historyList = $("history-list");

  // Réglages
  el.vaultForm = $("vault-form");
  el.vaultIntervalsId = $("vault-intervals-id");
  el.vaultIntervalsKey = $("vault-intervals-key");
  el.vaultGeminiKey = $("vault-gemini-key");
  el.vaultLlmModel = $("vault-llm-model");
  el.llmModelScore = $("llm-model-score");
  el.vaultDriveUrl = $("vault-drive-url");
  el.vaultDriveSecret = $("vault-drive-secret");
  el.vaultResetBtn = $("vault-reset-btn");
  el.stateExportBtn = $("state-export-btn");
  el.stateImportInput = $("state-import-input");
  el.stateStorageSummary = $("state-storage-summary");
}

function populateJitaiContexts() {
  el.selectContext.replaceChildren();
  for (const ctx of Object.values(JITAI_CONTEXTS)) {
    const opt = createEl("option", "", `${ctx.label} (${Math.round(ctx.defaultDurationSec / 60)} min)`);
    opt.value = ctx.id;
    el.selectContext.appendChild(opt);
  }
}

function bindEvents() {
  window.addEventListener("online", () => {
    renderTopbarStatus();
    autoFlushOutboxIfOnline();
  });
  window.addEventListener("offline", renderTopbarStatus);

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    el.installBtn.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    el.installBtn.hidden = true;
    showToast("WebMental installé sur l'appareil.", "success");
  });

  el.installBtn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    el.installBtn.hidden = true;
  });

  el.tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.tab);
    });
  });

  el.bleHrBtn.addEventListener("click", handleToggleBle);
  el.outboxBtn.addEventListener("click", handleManualFlushOutbox);

  // Cockpit
  el.syncIntervalsBtn.addEventListener("click", handleSyncIntervals);
  el.inputArousal.addEventListener("input", () => {
    state.arousal = Number(el.inputArousal.value);
    el.labelArousal.textContent = String(state.arousal);
    persistState();
    renderReadiness();
  });
  el.inputFatigue.addEventListener("input", () => {
    state.mentalFatigue = Number(el.inputFatigue.value);
    el.labelFatigue.textContent = String(state.mentalFatigue);
    persistState();
    renderReadiness();
  });
  el.selectContext.addEventListener("change", () => {
    state.contextId = el.selectContext.value;
    persistState();
    renderContextDescription();
  });
  el.inputGoal.addEventListener("input", () => {
    state.customGoal = sanitizeText(el.inputGoal.value, 120);
    persistState();
  });

  el.btnGenDet.addEventListener("click", () => handleGenerateCoaching(false));
  el.btnGenGem.addEventListener("click", () => handleGenerateCoaching(true));

  // Lecteur protocole
  el.playerStart.addEventListener("click", startPlayer);
  el.playerPause.addEventListener("click", pausePlayer);
  el.playerReset.addEventListener("click", resetPlayer);
  el.playerComplete.addEventListener("click", completePlayerSession);
  el.toggleSpeech.addEventListener("change", () => {
    if (!el.toggleSpeech.checked && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  });

  // Forge
  el.filterIfThen.addEventListener("change", renderIfThenList);
  el.ifThenAddForm.addEventListener("submit", handleAddIfThenPlan);
  el.pettlepForm.addEventListener("submit", handleBuildPettlep);

  // BET
  el.betMode.addEventListener("change", () => {
    if (!betRuntime.active) {
      updateBetControlsVisibility(el.betMode.value === "gonogo" ? "gonogo" : "stroop");
    }
  });
  el.betDuration.addEventListener("change", () => {
    if (!betRuntime.active) {
      el.betTimerDisplay.textContent = formatMmSs(Number(el.betDuration.value) * 60);
    }
  });
  el.betStartBtn.addEventListener("click", startBetSession);
  el.betStopBtn.addEventListener("click", () => stopBetSession(true));
  el.betActionButtons.forEach((btn) => {
    btn.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handleBetUserAction(btn.dataset.betAction);
    });
    btn.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        handleBetUserAction(btn.dataset.betAction);
      }
    });
  });

  // Débrief
  el.debriefForm.addEventListener("submit", handleSaveDebrief);
  el.exportIntervalsBtn.addEventListener("click", handleExportToIntervals);
  el.exportDriveBtn.addEventListener("click", handleExportToDrive);

  // Réglages
  el.vaultLlmModel.addEventListener("input", renderModelScoreBadge);
  el.vaultForm.addEventListener("submit", handleSaveVault);
  el.vaultResetBtn.addEventListener("click", handleResetVault);
  el.stateExportBtn.addEventListener("click", handleExportLocalJson);
  el.stateImportInput.addEventListener("change", handleImportLocalJson);
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Silencieux si contexte local restreint
    });
  }
}

function switchTab(tabId) {
  if (!Object.hasOwn(el.tabPanels, tabId)) return;
  state.activeTab = tabId;
  persistState();
  el.tabButtons.forEach((btn) => {
    const selected = btn.dataset.tab === tabId;
    btn.setAttribute("aria-selected", selected ? "true" : "false");
  });
  Object.entries(el.tabPanels).forEach(([key, panel]) => {
    panel.hidden = key !== tabId;
  });
}

function getCurrentReadiness() {
  return computeMentalReadiness({
    hrvToday: bleSnapshot.rmssd ?? state.wellness.hrvToday,
    hrvHistory7d: state.wellness.hrvHistory7d,
    sleepHours: state.wellness.sleepHours,
    sleepScore: state.wellness.sleepScore,
    tsb: state.wellness.tsb,
    subjectiveArousal: state.arousal,
    mentalFatigue: state.mentalFatigue,
  });
}

function renderAll() {
  switchTab(state.activeTab);
  renderTopbarStatus();
  renderCockpitInputs();
  renderReadiness();
  renderContextDescription();
  renderCoaching();
  renderForge();
  renderBetInitial();
  renderDebriefAndTransfer();
  renderVaultSettings();
  updateStorageSummary();
}

function renderTopbarStatus() {
  const online = navigator.onLine !== false;
  el.networkBadge.textContent = online ? "Réseau : En ligne" : "Réseau : Hors-ligne";
  el.networkBadge.className = `badge ${online ? "badge-success" : "badge-warning"}`;

  if (state.wellness.syncedAt) {
    const t = new Date(state.wellness.syncedAt);
    const hhmm = Number.isNaN(t.getTime())
      ? "OK"
      : `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
    el.intervalsBadge.textContent = `Intervals : ${hhmm}`;
    el.intervalsBadge.className = "badge badge-info";
  } else {
    el.intervalsBadge.textContent = "Intervals : —";
    el.intervalsBadge.className = "badge badge-neutral";
  }

  if (!isWebBluetoothSupported()) {
    el.bleHrBtn.textContent = "BLE HR : N/D";
    el.bleHrBtn.disabled = true;
  } else if (bleSnapshot.connected) {
    const hrTxt = bleSnapshot.hr !== null ? `${bleSnapshot.hr} bpm` : "connecté";
    const rmssdTxt = bleSnapshot.rmssd !== null ? ` · ${Math.round(bleSnapshot.rmssd)} ms` : "";
    el.bleHrBtn.textContent = `BLE HR : ${hrTxt}${rmssdTxt}`;
    el.bleHrBtn.className = "btn btn-chip btn-success";
  } else {
    el.bleHrBtn.textContent = "BLE HR : —";
    el.bleHrBtn.className = "btn btn-chip";
  }
}

async function refreshOutboxCount() {
  try {
    const count = await countOutbox();
    el.outboxBtn.textContent = `Outbox : ${count}`;
    el.outboxBtn.className = `btn btn-chip ${count > 0 ? "badge-warning" : ""}`;
  } catch {
    el.outboxBtn.textContent = "Outbox : —";
  }
}

async function handleToggleBle() {
  try {
    if (bleSnapshot.connected) {
      await hrMonitor.disconnect();
      bleSnapshot = { connected: false, hr: null, rmssd: null };
      renderTopbarStatus();
      renderBetTelemetry();
      return;
    }
    const snap = await hrMonitor.connect();
    bleSnapshot = snap;
    renderTopbarStatus();
    renderBetTelemetry();
    showToast("Ceinture cardiaque BLE connectée.", "success");
  } catch (err) {
    showToast(err?.message || "Connexion BLE annulée.", "warning");
  }
}

async function handleManualFlushOutbox() {
  try {
    const vault = loadVault();
    const res = await flushPendingMentalSessions({
      athleteId: vault.INTERVALS_ATHLETE_ID,
      apiKey: vault.INTERVALS_API_KEY,
    });
    await refreshOutboxCount();
    showToast(
      `Outbox : ${res.sentCount} envoyé(s), ${res.remainingCount} restant(s).`,
      res.failedCount > 0 ? "warning" : "success"
    );
  } catch (err) {
    showToast(err?.message || "Impossible de vider l'outbox.", "warning");
  }
}

async function autoFlushOutboxIfOnline() {
  const vault = loadVault();
  if (!vault.INTERVALS_API_KEY || navigator.onLine === false) return;
  try {
    const pending = await countOutbox();
    if (pending > 0) {
      await handleManualFlushOutbox();
    }
  } catch {
    // Ignoré en arrière-plan
  }
}

function renderCockpitInputs() {
  el.inputArousal.value = String(state.arousal);
  el.labelArousal.textContent = String(state.arousal);
  el.inputFatigue.value = String(state.mentalFatigue);
  el.labelFatigue.textContent = String(state.mentalFatigue);
  el.selectContext.value = state.contextId;
  el.inputGoal.value = state.customGoal;
}

function renderContextDescription() {
  const ctx = JITAI_CONTEXTS[state.contextId] ?? JITAI_CONTEXTS.pre_comp;
  el.contextDesc.textContent = ctx.shortDesc;
}

function renderReadiness() {
  const readiness = getCurrentReadiness();
  el.readinessScore.textContent = `${readiness.score}/100`;

  const info = STATE_LABELS[readiness.state] ?? STATE_LABELS.optimal;
  el.readinessStateBadge.textContent = info.text;
  el.readinessStateBadge.className = `badge ${info.badge}`;

  const hrvVal = bleSnapshot.rmssd ?? state.wellness.hrvToday;
  el.metricHrv.textContent = hrvVal !== null ? `${Math.round(hrvVal)} ms` : "—";
  const sleepH = state.wellness.sleepHours !== null ? `${state.wellness.sleepHours} h` : "—";
  const sleepS = state.wellness.sleepScore !== null ? ` (${state.wellness.sleepScore}%)` : "";
  el.metricSleep.textContent = `${sleepH}${sleepS}`;
  el.metricTsb.textContent = state.wellness.tsb !== null ? `${state.wellness.tsb}` : "—";
  el.metricTodayActs.textContent = String(state.todayActivities.length);

  el.todayActsList.replaceChildren();
  if (state.todayActivities.length === 0) {
    el.todayActsList.appendChild(createEl("span", "badge badge-neutral", "Aucune séance Intervals.icu aujourd'hui"));
  } else {
    state.todayActivities.forEach((act) => {
      const min = act.durationSec ? `${Math.round(act.durationSec / 60)} min` : "";
      const txt = `${act.name || act.type} ${min ? `(${min})` : ""}`.trim();
      el.todayActsList.appendChild(
        createEl("span", `badge ${act.intense ? "badge-warning" : "badge-info"}`, txt)
      );
    });
  }

  // Alerte garde-fou CNS dans l'onglet BET
  const isFatigued = readiness.state === "cns_fatigued" || state.mentalFatigue >= 8;
  el.betCnsWarning.hidden = !isFatigued;
}

async function handleSyncIntervals() {
  const vault = loadVault();
  if (!vault.INTERVALS_API_KEY) {
    showToast("Renseignez INTERVALS_API_KEY dans Réglages.", "warning");
    switchTab("settings");
    return;
  }
  el.syncIntervalsBtn.disabled = true;
  el.syncIntervalsBtn.textContent = "Synchro...";
  try {
    const ctx = await fetchMentalContext({
      athleteId: vault.INTERVALS_ATHLETE_ID,
      apiKey: vault.INTERVALS_API_KEY,
    });
    state.wellness = {
      ...ctx.wellness,
      syncedAt: new Date().toISOString(),
    };
    state.todayActivities = ctx.todayActivities;
    persistState();
    renderTopbarStatus();
    renderReadiness();
    showToast("Données Intervals.icu synchronisées.", "success");
  } catch (err) {
    showToast(err?.message || "Échec synchro Intervals.icu.", "danger");
  } finally {
    el.syncIntervalsBtn.disabled = false;
    el.syncIntervalsBtn.textContent = "Synchro Intervals 1-clic";
  }
}

async function handleGenerateCoaching(useGemini) {
  const readiness = getCurrentReadiness();
  if (useGemini) {
    el.btnGenGem.disabled = true;
    el.btnGenGem.textContent = "Génération Gemini...";
  } else {
    el.btnGenDet.disabled = true;
  }

  try {
    let session;
    if (useGemini) {
      const vault = loadVault();
      session = await generateMentalCoachingWithGemini({
        contextId: state.contextId,
        readiness,
        todayActivities: state.todayActivities,
        customGoal: state.customGoal,
        apiKey: vault.GEMINI_API_KEY,
        modelId: vault.LLM_MODEL,
      });
    } else {
      session = generateFallbackCoaching({
        contextId: state.contextId,
        readiness,
        todayActivities: state.todayActivities,
        customGoal: state.customGoal,
      });
    }

    state.currentCoaching = session;
    persistState();
    renderCoaching();
    showToast(
      session.source === "deterministic-fallback"
        ? "Protocole déterministe prêt."
        : "Protocole Gemini validé et prêt.",
      "success"
    );
  } catch (err) {
    showToast(err?.message || "Erreur lors de la génération du coaching.", "danger");
  } finally {
    el.btnGenGem.disabled = false;
    el.btnGenGem.textContent = "Générer (Gemini)";
    el.btnGenDet.disabled = false;
  }
}

function renderCoaching() {
  const session = state.currentCoaching;
  const readiness = getCurrentReadiness();
  const selection = selectJitaiProtocol({
    contextId: state.contextId,
    readiness,
    todayActivities: state.todayActivities,
  });

  const protocol =
    (session?.protocolId && PROTOCOLS_BY_ID[session.protocolId]) || selection.protocol;

  loadProtocolIntoPlayer(protocol);

  el.protocolTitle.textContent = protocol.title;
  const sourceLabel = session
    ? `Source : ${session.source} · Cadre : ${protocol.framework} · ${Math.round(protocol.durationSec / 60)} min`
    : `Pré-sélection JITAI · Cadre : ${protocol.framework} · ${Math.round(protocol.durationSec / 60)} min`;
  el.sourceMeta.textContent = sourceLabel;

  el.warningsBox.replaceChildren();
  selection.warnings.forEach((w) => {
    el.warningsBox.appendChild(createEl("div", "alert-item", w));
  });

  el.rationaleBox.textContent = session?.rationale || selection.rationale;

  el.coachingSelfTalkList.replaceChildren();
  if (session?.selfTalkCues) {
    el.coachingSelfTalkList.appendChild(
      createEl("li", "", `Instructionnel : ${session.selfTalkCues.instructional}`)
    );
    el.coachingSelfTalkList.appendChild(
      createEl("li", "", `Motivationnel : ${session.selfTalkCues.motivational}`)
    );
  } else {
    el.coachingSelfTalkList.appendChild(
      createEl("li", "", "Générez une session pour obtenir vos repères verbaux calibrés.")
    );
  }

  el.coachingIfThenList.replaceChildren();
  const plans = session?.ifThenPlans ?? state.ifThenPlans.slice(0, 2);
  plans.forEach((p) => {
    el.coachingIfThenList.appendChild(
      createEl("li", "", `[${p.cueWord}] ${p.ifTrigger} → ${p.thenAction}`)
    );
  });
}

// --- Lecteur de protocole chronométré ---
function loadProtocolIntoPlayer(protocol) {
  pausePlayer();
  player.protocol = protocol;
  player.stepIndex = 0;
  player.stepElapsedSec = 0;
  player.totalElapsedSec = 0;
  player.lastSpokenKey = "";
  updatePlayerUi();
}

function startPlayer() {
  if (!player.protocol || player.running) return;
  player.running = true;
  player.lastTickMs = performance.now();
  el.playerStart.disabled = true;
  el.playerPause.disabled = false;
  speakCurrentStepCue();
  player.timerId = setInterval(tickPlayer, 100);
}

function pausePlayer() {
  player.running = false;
  if (player.timerId !== null) {
    clearInterval(player.timerId);
    player.timerId = null;
  }
  el.playerStart.disabled = false;
  el.playerPause.disabled = true;
}

function resetPlayer() {
  pausePlayer();
  player.stepIndex = 0;
  player.stepElapsedSec = 0;
  player.totalElapsedSec = 0;
  player.lastSpokenKey = "";
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  updatePlayerUi();
}

function tickPlayer() {
  if (!player.running || !player.protocol) return;
  const now = performance.now();
  const dt = (now - player.lastTickMs) / 1000;
  player.lastTickMs = now;

  player.stepElapsedSec += dt;
  player.totalElapsedSec += dt;

  const steps = player.protocol.steps || [];
  const currentStep = steps[player.stepIndex];
  if (currentStep && player.stepElapsedSec >= currentStep.durationSec) {
    player.stepElapsedSec -= currentStep.durationSec;
    player.stepIndex += 1;
    if (player.stepIndex >= steps.length) {
      completePlayerSession();
      return;
    }
    speakCurrentStepCue();
  }

  updatePlayerUi();
}

function updatePlayerUi() {
  if (!player.protocol) return;
  const steps = player.protocol.steps || [];
  const totalSec = player.protocol.durationSec || 60;
  const step = steps[player.stepIndex];

  if (!step) {
    el.playerStepLabel.textContent = "Protocole terminé";
    el.playerRemaining.textContent = "00:00";
    el.playerCue.textContent = "Séance complétée. Passez au Débrief ou à l'effort.";
    el.playerProgress.value = 100;
    el.breathOrb.setAttribute("data-phase", "idle");
    el.breathPhase.textContent = "Terminé";
    el.breathPattern.textContent = "—";
    return;
  }

  el.playerStepLabel.textContent = `${player.stepIndex + 1}/${steps.length} · ${step.label}`;
  el.playerCue.textContent = step.cue;
  const remainingTotal = Math.max(0, totalSec - player.totalElapsedSec);
  el.playerRemaining.textContent = formatMmSs(remainingTotal);
  el.playerProgress.value = Math.min(100, Math.round((player.totalElapsedSec / totalSec) * 100));

  const bp = step.breathingPattern || { inhale: 4, hold: 0, exhale: 6 };
  const cycleSec = Math.max(1, (bp.inhale || 0) + (bp.hold || 0) + (bp.exhale || 0));
  const pos = player.stepElapsedSec % cycleSec;

  let phase = "idle";
  let phaseLabel = "Calme";
  if (player.running) {
    if (pos < (bp.inhale || 0)) {
      phase = "inhale";
      phaseLabel = "Inspire";
    } else if (pos < (bp.inhale || 0) + (bp.hold || 0)) {
      phase = "hold";
      phaseLabel = "Bloque";
    } else {
      phase = "exhale";
      phaseLabel = "Expire";
    }
  } else {
    phaseLabel = "Prêt";
  }

  el.breathOrb.setAttribute("data-phase", phase);
  el.breathPhase.textContent = phaseLabel;
  el.breathPattern.textContent = `${bp.inhale}s · ${bp.hold}s · ${bp.exhale}s`;
}

function speakCurrentStepCue() {
  if (!el.toggleSpeech.checked || !("speechSynthesis" in window)) return;
  const step = player.protocol?.steps?.[player.stepIndex];
  if (!step) return;
  const key = `${player.protocol.id}:${player.stepIndex}`;
  if (player.lastSpokenKey === key) return;
  player.lastSpokenKey = key;

  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(`${step.label}. ${step.cue}`);
    utter.lang = "fr-FR";
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  } catch {
    // Web Speech non disponible
  }
}

function completePlayerSession() {
  pausePlayer();
  if (!player.protocol) return;
  player.stepIndex = player.protocol.steps.length;
  player.totalElapsedSec = player.protocol.durationSec;
  updatePlayerUi();

  state.sessionHistory.push({
    id: `wm_${Date.now()}`,
    timestamp: new Date().toISOString(),
    protocolId: player.protocol.id,
    title: player.protocol.title,
    contextId: state.contextId,
    durationSec: Math.max(60, Math.round(player.protocol.durationSec)),
    rpe: Math.max(1, Math.min(10, Math.round(state.mentalFatigue))),
  });
  state.sessionHistory = state.sessionHistory.slice(-100);
  persistState();
  showToast(`Protocole « ${player.protocol.title} » enregistré.`, "success");
}

// --- Forge Terrain ---
function renderForge() {
  renderIfThenList();
  renderSelfTalkCards();
  el.pettlepSport.value = state.pettlepConfig.sport || "ride";
  el.pettlepDuration.value = String(state.pettlepConfig.durationSec || 180);
  el.pettlepTask.value = state.pettlepConfig.taskName || "Bloc seuil 10 min";
  renderPettlepScript();
}

function renderIfThenList() {
  const filter = el.filterIfThen.value || "all";
  const filtered =
    filter === "all"
      ? state.ifThenPlans
      : state.ifThenPlans.filter((p) => p.triggerCategory === filter);

  el.ifThenList.replaceChildren();
  if (filtered.length === 0) {
    el.ifThenList.appendChild(
      createEl("p", "helper-text", "Aucun plan Si-Alors dans cette catégorie.")
    );
    return;
  }

  filtered.forEach((plan) => {
    const card = createEl("div", "plan-card");

    const top = createEl("div", "plan-card-top");
    top.appendChild(
      createEl(
        "span",
        "badge badge-info",
        `${CATEGORY_LABELS[plan.triggerCategory] || plan.triggerCategory} · ${plan.cueWord}`
      )
    );
    top.appendChild(
      createEl(
        "span",
        "badge badge-neutral",
        plan.selfTalkType === "motivational" ? "Motivationnel" : "Instructionnel"
      )
    );

    const pTrigger = createEl("strong", "", plan.ifTrigger);
    const pAction = createEl("p", "helper-text", plan.thenAction);

    const actions = createEl("div", "plan-card-actions");
    const execBtn = createEl(
      "button",
      "btn btn-sm btn-success",
      `+1 Exécuté (${plan.executedCount || 0})`
    );
    execBtn.type = "button";
    execBtn.addEventListener("click", () => {
      plan.executedCount = (plan.executedCount || 0) + 1;
      persistState();
      renderIfThenList();
    });

    const delBtn = createEl("button", "btn btn-sm btn-ghost", "Supprimer");
    delBtn.type = "button";
    delBtn.addEventListener("click", () => {
      state.ifThenPlans = state.ifThenPlans.filter((item) => item.id !== plan.id);
      persistState();
      renderIfThenList();
      renderSelfTalkCards();
    });

    actions.append(execBtn, delBtn);
    card.append(top, pTrigger, pAction, actions);
    el.ifThenList.appendChild(card);
  });
}

function handleAddIfThenPlan(event) {
  event.preventDefault();
  el.ifThenError.hidden = true;

  const candidate = {
    id: `if_then_custom_${Date.now()}`,
    triggerCategory: $("new-ifthen-category").value,
    selfTalkType: $("new-ifthen-selftalk").value,
    ifTrigger: $("new-ifthen-trigger").value,
    thenAction: $("new-ifthen-action").value,
    cueWord: $("new-ifthen-cue").value,
    executedCount: 0,
  };

  const check = validateIfThenPlan(candidate);
  if (!check.valid) {
    el.ifThenError.textContent = check.errors.join(" ");
    el.ifThenError.hidden = false;
    return;
  }

  state.ifThenPlans.unshift(check.plan);
  persistState();
  el.ifThenAddForm.reset();
  renderIfThenList();
  renderSelfTalkCards();
  showToast("Plan Si-Alors ajouté.", "success");
}

function renderSelfTalkCards() {
  el.selfTalkInstList.replaceChildren();
  el.selfTalkMotivList.replaceChildren();

  const instPlans = state.ifThenPlans.filter((p) => p.selfTalkType === "instructional");
  const motivPlans = state.ifThenPlans.filter((p) => p.selfTalkType === "motivational");

  if (instPlans.length === 0) {
    el.selfTalkInstList.appendChild(createEl("li", "", "Aucun repère instructionnel."));
  } else {
    instPlans.forEach((p) => {
      el.selfTalkInstList.appendChild(
        createEl("li", "", `${p.cueWord} — ${p.thenAction}`)
      );
    });
  }

  if (motivPlans.length === 0) {
    el.selfTalkMotivList.appendChild(createEl("li", "", "Aucun repère motivationnel."));
  } else {
    motivPlans.forEach((p) => {
      el.selfTalkMotivList.appendChild(
        createEl("li", "", `${p.cueWord} — ${p.thenAction}`)
      );
    });
  }
}

function handleBuildPettlep(event) {
  event.preventDefault();
  state.pettlepConfig = {
    sport: el.pettlepSport.value,
    durationSec: clampNum(el.pettlepDuration.value, 30, 1200, 180),
    taskName: sanitizeText(el.pettlepTask.value, 120) || "Séance clé",
  };
  persistState();
  renderPettlepScript();
  showToast("Script PETTLEP généré.", "success");
}

function renderPettlepScript() {
  const readiness = getCurrentReadiness();
  const script = buildPettlepScript({
    sport: state.pettlepConfig.sport,
    taskName: state.pettlepConfig.taskName,
    durationSec: state.pettlepConfig.durationSec,
    arousalState: readiness.state,
  });

  const pillars = [
    ["physical", script.physical],
    ["environment", script.environment],
    ["task", script.task],
    ["timing", script.timing],
    ["learning", script.learning],
    ["emotion", script.emotion],
    ["perspective", script.perspective],
  ];

  el.pettlepOutput.replaceChildren();
  pillars.forEach(([key, text]) => {
    const box = createEl("div", "subcard");
    box.appendChild(createEl("strong", "", PETTLEP_TEMPLATES[key].dimension));
    box.appendChild(createEl("p", "helper-text", text));
    el.pettlepOutput.appendChild(box);
  });

  const phasesBox = createEl("div", "subcard");
  phasesBox.appendChild(createEl("strong", "", "Phasage temps réel (1:1)"));
  const ul = createEl("ul", "clean-list");
  script.realTimePhases.forEach((ph) => {
    ul.appendChild(createEl("li", "", `${ph.phase} (${ph.durationSec}s) : ${ph.focus}`));
  });
  phasesBox.appendChild(ul);
  el.pettlepOutput.appendChild(phasesBox);
}

// --- BET (Brain Endurance Training) ---
function renderBetInitial() {
  el.betTimerDisplay.textContent = formatMmSs(Number(el.betDuration.value) * 60);
  updateBetControlsVisibility(el.betMode.value === "gonogo" ? "gonogo" : "stroop");
  renderBetTelemetry();
}

function updateBetControlsVisibility(taskType) {
  const isGoNoGo = taskType === "gonogo";
  el.betStroopControls.hidden = isGoNoGo;
  el.betGoNoGoControls.hidden = !isGoNoGo;
}

function setBetButtonsEnabled(enabled) {
  el.betActionButtons.forEach((btn) => {
    btn.disabled = !enabled;
  });
}

function startBetSession() {
  if (betRuntime.active) return;

  const mode = BET_MODES.includes(el.betMode.value) ? el.betMode.value : "stroop";
  const placement = BET_PLACEMENTS.includes(el.betPlacement.value)
    ? el.betPlacement.value
    : "post_workout";
  const durationMin = clampNum(el.betDuration.value, 1, 30, 5);

  betRuntime.active = true;
  betRuntime.mode = mode;
  betRuntime.placement = placement;
  betRuntime.durationSec = durationMin * 60;
  betRuntime.preRpe = clampNum(el.betPreRpe.value, 1, 10, 4);
  betRuntime.postRpe = clampNum(el.betPostRpe.value, 1, 10, 6);
  betRuntime.seed = Date.now() >>> 0;
  betRuntime.startedAtPerf = performance.now();
  betRuntime.endAtPerf = betRuntime.startedAtPerf + betRuntime.durationSec * 1000;
  betRuntime.trialIndex = 0;
  betRuntime.trials = [];
  betRuntime.currentTrial = null;
  betRuntime.awaitingResponse = false;

  el.betSummaryBox.hidden = true;
  el.betStartBtn.disabled = true;
  el.betStopBtn.disabled = false;
  el.betMode.disabled = true;
  el.betDuration.disabled = true;

  renderBetTelemetry();
  betRuntime.clockIntervalId = setInterval(updateBetClock, 200);
  launchNextBetTrial();
}

function updateBetClock() {
  if (!betRuntime.active) return;
  const remainingMs = Math.max(0, betRuntime.endAtPerf - performance.now());
  el.betTimerDisplay.textContent = formatMmSs(remainingMs / 1000);
  if (remainingMs <= 0) {
    stopBetSession(false);
  }
}

function launchNextBetTrial() {
  if (!betRuntime.active) return;
  if (performance.now() >= betRuntime.endAtPerf) {
    stopBetSession(false);
    return;
  }

  const trial = generateBetTrial({
    mode: betRuntime.mode,
    trialIndex: betRuntime.trialIndex,
    seed: betRuntime.seed,
  });
  betRuntime.trialIndex += 1;
  betRuntime.currentTrial = trial;
  betRuntime.awaitingResponse = true;

  updateBetControlsVisibility(trial.taskType);
  setBetButtonsEnabled(true);

  el.betTaskTag.textContent =
    trial.taskType === "gonogo"
      ? `Go / No-Go · Essai #${trial.index + 1}`
      : `Stroop (touchez la couleur de l'encre) · Essai #${trial.index + 1}`;
  el.betStimulusWord.textContent = trial.stimulusText;
  const inkName = HEX_TO_INK[String(trial.displayColor).toUpperCase()] || "NEUTRAL";
  el.betStimulusWord.setAttribute("data-ink", inkName);
  el.betFeedbackLine.textContent =
    trial.taskType === "gonogo"
      ? "Touchez GO uniquement sur VERT. Ne touchez rien sur STOP."
      : "Sélectionnez la couleur de l'encre, pas le mot lu.";

  betRuntime.trialShownAtPerf = performance.now();

  clearTimeout(betRuntime.trialTimeoutId);
  betRuntime.trialTimeoutId = setTimeout(() => {
    if (!betRuntime.active || !betRuntime.awaitingResponse) return;
    finalizeBetTrial(null, null);
  }, trial.timeoutMs);
}

function handleBetUserAction(userAction) {
  if (!betRuntime.active || !betRuntime.awaitingResponse || !betRuntime.currentTrial) {
    return;
  }
  const rtMs = Math.round((performance.now() - betRuntime.trialShownAtPerf) * 10) / 10;
  finalizeBetTrial(userAction, rtMs);
}

function finalizeBetTrial(userAction, rtMs) {
  clearTimeout(betRuntime.trialTimeoutId);
  betRuntime.awaitingResponse = false;
  setBetButtonsEnabled(false);

  const scored = scoreBetResponse({
    trial: betRuntime.currentTrial,
    userAction,
    reactionTimeMs: rtMs,
  });
  betRuntime.trials.push(scored);

  if (scored.isAnticipation) {
    el.betFeedbackLine.textContent = "Anticipation (<120 ms) : attendez le stimulus.";
  } else if (scored.correct) {
    el.betFeedbackLine.textContent =
      scored.reactionTimeMs !== null
        ? `Correct · ${Math.round(scored.reactionTimeMs)} ms`
        : "Inhibition correcte (No-Go).";
  } else if (scored.isCommissionError) {
    el.betFeedbackLine.textContent = "Erreur de commission (impulsivité / interférence).";
  } else {
    el.betFeedbackLine.textContent = "Omission (délai dépassé).";
  }

  renderBetTelemetry();

  el.betStimulusWord.textContent = "+";
  el.betStimulusWord.setAttribute("data-ink", "NEUTRAL");

  clearTimeout(betRuntime.interTrialId);
  betRuntime.interTrialId = setTimeout(() => {
    if (betRuntime.active) {
      launchNextBetTrial();
    }
  }, 260);
}

function renderBetTelemetry() {
  const trials = betRuntime.trials;
  el.betLiveTrials.textContent = String(trials.length);

  if (trials.length === 0) {
    el.betLiveAccuracy.textContent = "—";
    el.betLiveMedianRt.textContent = "—";
  } else {
    const correct = trials.filter((t) => t.correct).length;
    const acc = Math.round((correct / trials.length) * 100);
    const validRts = trials
      .filter((t) => t.correct && typeof t.reactionTimeMs === "number" && !t.isAnticipation)
      .map((t) => t.reactionTimeMs)
      .sort((a, b) => a - b);
    const med =
      validRts.length > 0 ? `${Math.round(validRts[Math.floor(validRts.length / 2)])} ms` : "—";
    el.betLiveAccuracy.textContent = `${acc}%`;
    el.betLiveMedianRt.textContent = med;
  }

  el.betLiveRmssd.textContent =
    bleSnapshot.connected && bleSnapshot.rmssd !== null
      ? `${Math.round(bleSnapshot.rmssd)} ms`
      : "—";
}

function stopBetSession(manualStop) {
  if (!betRuntime.active) return;
  betRuntime.active = false;
  betRuntime.awaitingResponse = false;

  clearTimeout(betRuntime.trialTimeoutId);
  clearTimeout(betRuntime.interTrialId);
  clearInterval(betRuntime.clockIntervalId);

  setBetButtonsEnabled(false);
  el.betStartBtn.disabled = false;
  el.betStopBtn.disabled = true;
  el.betMode.disabled = false;
  el.betDuration.disabled = false;

  const actualDurationSec = manualStop
    ? Math.max(10, Math.round((performance.now() - betRuntime.startedAtPerf) / 1000))
    : betRuntime.durationSec;

  const postRpe = clampNum(el.betPostRpe.value, 1, 10, betRuntime.preRpe);
  const summary = summarizeBetSession({
    trials: betRuntime.trials,
    mode: betRuntime.mode,
    placement: betRuntime.placement,
    durationSec: actualDurationSec,
    preRpe: betRuntime.preRpe,
    postRpe,
    rmssdDuring: bleSnapshot.connected ? bleSnapshot.rmssd : null,
  });

  const record = {
    id: `bet_${Date.now()}`,
    timestamp: new Date().toISOString(),
    ...summary,
    stroopCostMs: summary.incongruentCostMs,
  };

  if (record.totalTrials > 0) {
    state.betHistory.push(record);
    state.betHistory = state.betHistory.slice(-100);
    persistState();
    renderDebriefAndTransfer();
  }

  el.betTaskTag.textContent = "Séance clôturée";
  el.betStimulusWord.textContent = "FIN";
  el.betStimulusWord.setAttribute("data-ink", "NEUTRAL");
  el.betTimerDisplay.textContent = formatMmSs(Number(el.betDuration.value) * 60);

  el.betSummaryList.replaceChildren(
    createEl("li", "", `Essais : ${summary.totalTrials} · Précision : ${summary.accuracyPct}%`),
    createEl(
      "li",
      "",
      `Latence médiane : ${summary.medianRtMs ?? "—"} ms (IQR : ${summary.iqrRtMs ?? "—"} ms)`
    ),
    createEl(
      "li",
      "",
      `Coût Stroop : ${summary.incongruentCostMs ?? "—"} ms · Pente fatigue : ${summary.fatigueSlopeMs ?? "—"} ms`
    ),
    createEl(
      "li",
      "",
      `Charge mentale : ${summary.mentalLoadAu} AU · Delta RPE : ${summary.rpeDelta ?? "—"}`
    )
  );
  el.betSummaryBox.hidden = false;
  showToast("Bilan BET calculé et sauvegardé.", "success");
}

// --- Débrief & Transfert ---
function handleSaveDebrief(event) {
  event.preventDefault();
  const physicalRpe = clampNum(el.debriefRpePhys.value, 1, 10, 6);
  const mentalRpe = clampNum(el.debriefRpeMental.value, 1, 10, 5);
  const macPosture = el.debriefMac.value === "struggle" ? "struggle" : "acceptance";
  const planned = clampNum(el.debriefPlanned.value, 0, 20, 0);
  const executed = clampNum(el.debriefExecuted.value, 0, planned || 20, 0);
  const note = sanitizeText(el.debriefNote.value, 200);

  const entry = {
    id: `debrief_${Date.now()}`,
    timestamp: new Date().toISOString(),
    physicalRpe,
    mentalRpe,
    mentalPhysicalRatio: Math.round((mentalRpe / physicalRpe) * 100) / 100,
    macAccepted: macPosture === "acceptance",
    macPosture,
    ifThenPlannedCount: planned,
    ifThenExecutedCount: executed,
    note,
  };

  state.debriefHistory.push(entry);
  state.debriefHistory = state.debriefHistory.slice(-100);
  persistState();
  el.debriefNote.value = "";
  renderDebriefAndTransfer();
  showToast("Débrief terrain enregistré.", "success");
}

function renderDebriefAndTransfer() {
  const metrics = computeTransferMetrics(state.debriefHistory, state.betHistory);
  el.transferRatio.textContent =
    metrics.sampleCount.debriefs > 0 ? String(metrics.avgMentalPhysicalRatio) : "—";
  el.transferIfThen.textContent =
    metrics.sampleCount.debriefs > 0
      ? `${Math.round(metrics.ifThenExecutionRate * 100)}%`
      : "—";
  el.transferMac.textContent =
    metrics.sampleCount.debriefs > 0
      ? `${Math.round(metrics.macAcceptanceRate * 100)}%`
      : "—";
  el.transferStroopCost.textContent =
    metrics.sampleCount.betSessions > 0 ? `${metrics.avgStroopCostMs} ms` : "—";
  el.transferFatigueSlope.textContent =
    metrics.sampleCount.betSessions > 0 ? `${metrics.avgFatigueSlopeMs} ms` : "—";
  el.transferSamples.textContent = `${metrics.sampleCount.debriefs} déb. / ${metrics.sampleCount.betSessions} BET`;

  renderTransferSvgChart();
  renderHistoryList();
}

function renderTransferSvgChart() {
  el.transferChart.replaceChildren();
  const pointsSource = state.debriefHistory.slice(-12);

  if (pointsSource.length === 0) {
    el.transferChart.appendChild(
      createEl("p", "helper-text", "Enregistrez au moins 1 débrief pour afficher la courbe Ratio Mental/Physique.")
    );
    return;
  }

  const width = 480;
  const height = 180;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "transfer-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Évolution du ratio RPE mental sur physique");

  const maxY = 2.5;
  [0.5, 1.0, 1.5, 2.0].forEach((val) => {
    const y = padT + plotH - (val / maxY) * plotH;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", String(padL));
    line.setAttribute("x2", String(width - padR));
    line.setAttribute("y1", String(y));
    line.setAttribute("y2", String(y));
    line.setAttribute("class", "svg-grid-line");
    svg.appendChild(line);

    const lbl = document.createElementNS(SVG_NS, "text");
    lbl.setAttribute("x", "4");
    lbl.setAttribute("y", String(y + 4));
    lbl.setAttribute("class", "svg-axis-label");
    lbl.textContent = val.toFixed(1);
    svg.appendChild(lbl);
  });

  const coords = pointsSource.map((d, idx) => {
    const x =
      pointsSource.length === 1
        ? padL + plotW / 2
        : padL + (idx / (pointsSource.length - 1)) * plotW;
    const clampedRatio = Math.min(maxY, Math.max(0, Number(d.mentalPhysicalRatio) || 0));
    const y = padT + plotH - (clampedRatio / maxY) * plotH;
    return { x, y, ratio: clampedRatio };
  });

  if (coords.length >= 2) {
    const poly = document.createElementNS(SVG_NS, "polyline");
    poly.setAttribute(
      "points",
      coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ")
    );
    poly.setAttribute("class", "svg-series-line");
    svg.appendChild(poly);
  }

  coords.forEach((c) => {
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", c.x.toFixed(1));
    dot.setAttribute("cy", c.y.toFixed(1));
    dot.setAttribute("r", "4");
    dot.setAttribute("class", "svg-series-dot");
    svg.appendChild(dot);
  });

  const caption = document.createElementNS(SVG_NS, "text");
  caption.setAttribute("x", String(padL));
  caption.setAttribute("y", String(height - 6));
  caption.setAttribute("class", "svg-axis-label");
  caption.textContent = `Ratio Mental/Physique (${pointsSource.length} dernières séances)`;
  svg.appendChild(caption);

  el.transferChart.appendChild(svg);
}

function renderHistoryList() {
  el.historyList.replaceChildren();
  const combined = [
    ...state.debriefHistory.map((d) => ({ kind: "debrief", ts: d.timestamp, data: d })),
    ...state.betHistory.map((b) => ({ kind: "bet", ts: b.timestamp, data: b })),
  ]
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .slice(0, 12);

  if (combined.length === 0) {
    el.historyList.appendChild(createEl("p", "helper-text", "Aucun historique enregistré."));
    return;
  }

  combined.forEach((item) => {
    const dateLabel = new Date(item.ts).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short",
    });
    const row = createEl("div", "subcard");
    if (item.kind === "debrief") {
      const d = item.data;
      row.appendChild(
        createEl(
          "strong",
          "",
          `Débrief (${dateLabel}) · RPE Phys ${d.physicalRpe}/10 · Mental ${d.mentalRpe}/10`
        )
      );
      row.appendChild(
        createEl(
          "p",
          "helper-text",
          `MAC : ${d.macPosture} · Si-Alors : ${d.ifThenExecutedCount}/${d.ifThenPlannedCount}${d.note ? ` · ${d.note}` : ""}`
        )
      );
    } else {
      const b = item.data;
      row.appendChild(
        createEl(
          "strong",
          "",
          `BET ${b.mode.toUpperCase()} (${dateLabel}) · ${b.accuracyPct}% · ${b.medianRtMs ?? "—"} ms`
        )
      );
      row.appendChild(
        createEl(
          "p",
          "helper-text",
          `Charge : ${b.mentalLoadAu} AU · Coût Stroop : ${b.incongruentCostMs ?? "—"} ms · Pente : ${b.fatigueSlopeMs ?? "—"} ms`
        )
      );
    }
    el.historyList.appendChild(row);
  });
}

async function handleExportToIntervals() {
  const vault = loadVault();
  const lastDebrief = state.debriefHistory[state.debriefHistory.length - 1];
  const lastBet = state.betHistory[state.betHistory.length - 1];
  const lastProtocol = state.sessionHistory[state.sessionHistory.length - 1];

  const payload = {
    start_date_local: new Date().toISOString().slice(0, 19),
    durationSec:
      lastBet?.durationSec ||
      lastProtocol?.durationSec ||
      300,
    MentalProtocol: lastProtocol?.protocolId || state.contextId,
    rpe: lastDebrief?.mentalRpe || state.mentalFatigue,
    MentalLoad:
      lastBet?.mentalLoadAu ||
      Math.round(((lastProtocol?.durationSec || 300) / 60) * (lastDebrief?.mentalRpe || 5) * 0.4),
    cues: state.ifThenPlans.slice(0, 3).map((p) => p.cueWord),
    notes: lastDebrief?.note || `MAC=${lastDebrief?.macPosture || "acceptance"}`,
  };

  try {
    const res = await pushMentalSessionToIntervals(payload, {
      athleteId: vault.INTERVALS_ATHLETE_ID,
      apiKey: vault.INTERVALS_API_KEY,
    });
    await refreshOutboxCount();
    if (res.ok) {
      showToast("Séance mentale envoyée vers Intervals.icu.", "success");
    } else if (res.queued) {
      showToast(res.reason || "Séance mise en file d'attente Outbox.", "warning");
    }
  } catch (err) {
    showToast(err?.message || "Erreur lors de l'envoi Intervals.icu.", "danger");
  }
}

async function handleExportToDrive() {
  const vault = loadVault();
  if (!vault.DRIVE_WEBHOOK_URL) {
    showToast("Configurez DRIVE_WEBHOOK_URL dans Réglages.", "warning");
    switchTab("settings");
    return;
  }

  const exportPayload = [
    ...state.ifThenPlans.map((p) => ({ kind: "if_then_plan", ...p })),
    ...state.debriefHistory.map((d) => ({ kind: "debrief", ...d })),
    ...state.betHistory.map((b) => ({ kind: "bet_session", ...b })),
  ];

  if (exportPayload.length === 0) {
    showToast("Aucune donnée à exporter sur Google Drive.", "warning");
    return;
  }

  try {
    const res = await pushCustomExercisesToDrive({
      webhookUrl: vault.DRIVE_WEBHOOK_URL,
      secret: vault.DRIVE_WEBHOOK_SECRET,
      exercisesJson: exportPayload,
      app: "webmental",
      filenamePrefix: "webmental-backup",
    });
    showToast(`Sauvegarde Drive OK (${res.fileName}).`, "success");
  } catch (err) {
    showToast(err?.message || "Erreur d'export Google Drive.", "danger");
  }
}

// --- Réglages & Coffre-fort ---
function renderVaultSettings() {
  const vault = loadVault();
  el.vaultIntervalsId.value = vault.INTERVALS_ATHLETE_ID || "0";
  el.vaultIntervalsKey.value = vault.INTERVALS_API_KEY || "";
  el.vaultGeminiKey.value = vault.GEMINI_API_KEY || "";
  el.vaultLlmModel.value = vault.LLM_MODEL || DEFAULT_VAULT.LLM_MODEL;
  el.vaultDriveUrl.value = vault.DRIVE_WEBHOOK_URL || "";
  el.vaultDriveSecret.value = vault.DRIVE_WEBHOOK_SECRET || "";
  renderModelScoreBadge();
}

function renderModelScoreBadge() {
  const model = el.vaultLlmModel.value.trim();
  const score = scoreGeminiModel(model);
  if (score < 0) {
    el.llmModelScore.textContent = "Modèle invalide";
    el.llmModelScore.className = "badge badge-danger";
  } else {
    el.llmModelScore.textContent = `Score : ${score}`;
    el.llmModelScore.className = "badge badge-success";
  }
}

function handleSaveVault(event) {
  event.preventDefault();
  saveVault({
    INTERVALS_ATHLETE_ID: el.vaultIntervalsId.value.trim() || "0",
    INTERVALS_API_KEY: el.vaultIntervalsKey.value.trim(),
    GEMINI_API_KEY: el.vaultGeminiKey.value.trim(),
    LLM_MODEL: el.vaultLlmModel.value.trim() || DEFAULT_VAULT.LLM_MODEL,
    DRIVE_WEBHOOK_URL: el.vaultDriveUrl.value.trim(),
    DRIVE_WEBHOOK_SECRET: el.vaultDriveSecret.value.trim(),
  });
  showToast("Coffre-fort GLOBAL_ATHLETE_VAULT_V1 sauvegardé.", "success");
}

function handleResetVault() {
  resetVault();
  renderVaultSettings();
  showToast("Coffre-fort réinitialisé.", "warning");
}

function handleExportLocalJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `webmental-state-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function handleImportLocalJson(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > MAX_LOCAL_IMPORT_BYTES) {
      throw new Error("Fichier JSON trop volumineux (max 256 Ko).");
    }
    const text = await file.text();
    if (text.length > MAX_LOCAL_IMPORT_BYTES) {
      throw new Error("Contenu JSON trop volumineux (max 256 Ko).");
    }
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Format JSON invalide.");
    }
    localStorage.setItem(STATE_KEY, JSON.stringify(parsed));
    state = loadState();
    persistState();
    renderAll();
    showToast("État local importé avec succès.", "success");
  } catch (err) {
    showToast(err?.message || "Impossible d'importer le fichier JSON.", "danger");
  } finally {
    el.stateImportInput.value = "";
  }
}

function updateStorageSummary() {
  if (!el.stateStorageSummary) return;
  el.stateStorageSummary.textContent = `Plans Si-Alors : ${state.ifThenPlans.length} · Débriefs : ${state.debriefHistory.length} · Sessions BET : ${state.betHistory.length} · Protocoles : ${state.sessionHistory.length}`;
}

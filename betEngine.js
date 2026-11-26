/**
 * Moteur Brain Endurance Training (BET) — tâches d'inhibition cognitive
 * (Stroop et Go/No-Go), distinct du test PVT matinal.
 * Compatible Navigateur (ES2024+) et Node.js ESM sans étape de build.
 */

/** Modes cognitifs pris en charge par le moteur BET. */
export const BET_MODES = Object.freeze(["stroop", "gonogo", "mixed"]);

/** Moments de placement d'une séance BET autour de l'entraînement. */
export const BET_PLACEMENTS = Object.freeze(["pre_workout", "inter_set", "post_workout"]);

/**
 * Palette de 4 couleurs Stroop avec codes hexadécimaux accessibles
 * (contraste élevé sur fond sombre et distinction chromatique nette).
 */
export const STROOP_COLORS = Object.freeze({
  ROUGE: Object.freeze({ name: "ROUGE", label: "Rouge", hex: "#F87171" }),
  BLEU: Object.freeze({ name: "BLEU", label: "Bleu", hex: "#60A5FA" }),
  VERT: Object.freeze({ name: "VERT", label: "Vert", hex: "#34D399" }),
  JAUNE: Object.freeze({ name: "JAUNE", label: "Jaune", hex: "#FACC15" }),
});

const STROOP_COLOR_NAMES = Object.freeze(Object.keys(STROOP_COLORS));
const MIXED_BLOCK_SIZE = 5;
const ANTICIPATION_THRESHOLD_MS = 120;

const PLACEMENT_MULTIPLIERS = Object.freeze({
  pre_workout: 1.0,
  inter_set: 1.15,
  post_workout: 1.25,
});

const MODE_MULTIPLIERS = Object.freeze({
  stroop: 1.1,
  gonogo: 1.0,
  mixed: 1.2,
});

/**
 * Générateur pseudo-aléatoire déterministe (Mulberry32).
 * @param {number} seed
 * @returns {() => number} Nombre dans [0, 1[
 */
function createSeededPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Derive une graine entière stable pour un essai donné.
 * @param {number} seed
 * @param {number} trialIndex
 * @returns {number}
 */
function deriveTrialSeed(seed, trialIndex) {
  const base = Number.isFinite(seed) ? Math.trunc(seed) : Date.now();
  const idx = Number.isFinite(trialIndex) ? Math.trunc(trialIndex) : 0;
  return (base ^ Math.imul(idx + 1, 0x9e3779b1)) >>> 0;
}

/**
 * Calcule la médiane d'un tableau de nombres déjà trié par ordre croissant.
 * @param {number[]} sortedValues
 * @returns {number | null}
 */
function medianSorted(sortedValues) {
  const n = sortedValues.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1
    ? sortedValues[mid]
    : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

/**
 * Calcule un quantile linéaire (type 7) sur un tableau déjà trié.
 * @param {number[]} sortedValues
 * @param {number} q - Probabilité dans [0, 1]
 * @returns {number | null}
 */
function quantileSorted(sortedValues, q) {
  const n = sortedValues.length;
  if (n === 0) return null;
  if (n === 1) return sortedValues[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * frac;
}

/**
 * Génère un essai Stroop (~75 % incongruents, ~25 % congruents).
 * @param {number} trialIndex
 * @param {() => number} rand
 */
function buildStroopTrial(trialIndex, rand) {
  const inkIndex = Math.floor(rand() * STROOP_COLOR_NAMES.length);
  const inkName = STROOP_COLOR_NAMES[inkIndex];
  const isIncongruent = rand() < 0.75;

  let textName = inkName;
  if (isIncongruent) {
    // Sélection uniforme parmi les 3 autres couleurs pour garantir texte != encre
    const offset = 1 + Math.floor(rand() * (STROOP_COLOR_NAMES.length - 1));
    textName = STROOP_COLOR_NAMES[(inkIndex + offset) % STROOP_COLOR_NAMES.length];
  }

  return {
    index: trialIndex,
    taskType: "stroop",
    stimulusText: textName,
    displayColor: STROOP_COLORS[inkName].hex,
    expectedAction: inkName,
    isIncongruent,
    isNoGo: false,
    timeoutMs: 2000,
  };
}

/**
 * Génère un essai Go/No-Go (~80 % cibles Go, ~20 % leurres No-Go).
 * @param {number} trialIndex
 * @param {() => number} rand
 */
function buildGoNoGoTrial(trialIndex, rand) {
  const isNoGo = rand() >= 0.8;
  return {
    index: trialIndex,
    taskType: "gonogo",
    stimulusText: isNoGo ? "STOP" : "GO",
    displayColor: isNoGo ? STROOP_COLORS.ROUGE.hex : STROOP_COLORS.VERT.hex,
    expectedAction: isNoGo ? "NOGO" : "GO",
    isIncongruent: false,
    isNoGo,
    timeoutMs: 1200,
  };
}

/**
 * Génère un essai cognitif BET déterministe pour une graine et un index donnés.
 * @param {object} [options]
 * @param {"stroop" | "gonogo" | "mixed"} [options.mode="stroop"]
 * @param {number} [options.trialIndex=0]
 * @param {number} [options.seed=Date.now()]
 * @returns {{
 *   index: number,
 *   taskType: "stroop" | "gonogo",
 *   stimulusText: string,
 *   displayColor: string,
 *   expectedAction: string,
 *   isIncongruent: boolean,
 *   isNoGo: boolean,
 *   timeoutMs: number
 * }}
 */
export function generateBetTrial({
  mode = "stroop",
  trialIndex = 0,
  seed = Date.now(),
} = {}) {
  if (!BET_MODES.includes(mode)) {
    throw new RangeError(`Mode BET invalide : "${mode}". Attendu : ${BET_MODES.join(", ")}.`);
  }
  if (!Number.isInteger(trialIndex) || trialIndex < 0) {
    throw new RangeError(`trialIndex invalide : ${trialIndex}. Attendu : entier >= 0.`);
  }

  const rand = createSeededPrng(deriveTrialSeed(seed, trialIndex));

  if (mode === "stroop") {
    return buildStroopTrial(trialIndex, rand);
  }
  if (mode === "gonogo") {
    return buildGoNoGoTrial(trialIndex, rand);
  }

  // Mode mixte : alterne par blocs de 5 essais Stroop puis 5 essais Go/No-Go
  const isStroopBlock = Math.floor(trialIndex / MIXED_BLOCK_SIZE) % 2 === 0;
  return isStroopBlock
    ? buildStroopTrial(trialIndex, rand)
    : buildGoNoGoTrial(trialIndex, rand);
}

/**
 * Évalue la réponse utilisateur sur un essai BET (exactitude, omissions, commissions, anticipation).
 * @param {object} params
 * @param {ReturnType<typeof generateBetTrial>} params.trial
 * @param {string | null | undefined} params.userAction
 * @param {number | null | undefined} params.reactionTimeMs
 */
export function scoreBetResponse({ trial, userAction, reactionTimeMs }) {
  if (!trial || typeof trial !== "object") {
    throw new TypeError("L'objet trial est requis pour scorer une réponse BET.");
  }

  const hasAction = userAction !== null && userAction !== undefined;
  const isAnticipation =
    typeof reactionTimeMs === "number" &&
    Number.isFinite(reactionTimeMs) &&
    reactionTimeMs < ANTICIPATION_THRESHOLD_MS &&
    hasAction;

  let correct = false;
  let isOmissionError = false;
  let isCommissionError = false;

  if (trial.taskType === "gonogo") {
    if (trial.isNoGo) {
      if (userAction === "GO") {
        correct = false;
        isCommissionError = true;
      } else if (!hasAction || userAction === "NOGO") {
        correct = true;
      } else {
        correct = false;
        isCommissionError = true;
      }
    } else if (!hasAction) {
      correct = false;
      isOmissionError = true;
    } else if (userAction === "GO") {
      correct = true;
    } else {
      correct = false;
      isCommissionError = true;
    }
  } else {
    // Logique Stroop standard
    isOmissionError = !hasAction;
    correct = userAction === trial.expectedAction;
    isCommissionError = !isOmissionError && !correct;
  }

  return {
    ...trial,
    userAction: hasAction ? userAction : null,
    reactionTimeMs:
      typeof reactionTimeMs === "number" && Number.isFinite(reactionTimeMs)
        ? reactionTimeMs
        : null,
    correct,
    isCommissionError,
    isOmissionError,
    isAnticipation,
  };
}

/**
 * Calcule les métriques agrégées et la charge mentale (AU) d'une séance BET.
 * @param {object} [options]
 * @param {Array<ReturnType<typeof scoreBetResponse>>} [options.trials=[]]
 * @param {"stroop" | "gonogo" | "mixed"} [options.mode="stroop"]
 * @param {"pre_workout" | "inter_set" | "post_workout"} [options.placement="post_workout"]
 * @param {number} [options.durationSec=300]
 * @param {number | null} [options.preRpe=null]
 * @param {number | null} [options.postRpe=null]
 * @param {number | null} [options.rmssdDuring=null]
 */
export function summarizeBetSession({
  trials = [],
  mode = "stroop",
  placement = "post_workout",
  durationSec = 300,
  preRpe = null,
  postRpe = null,
  rmssdDuring = null,
} = {}) {
  const safeTrials = Array.isArray(trials) ? trials : [];
  const totalTrials = safeTrials.length;

  let correctCount = 0;
  let commissionCount = 0;
  let omissionCount = 0;
  let anticipationCount = 0;

  for (const t of safeTrials) {
    if (t?.correct) correctCount += 1;
    if (t?.isCommissionError) commissionCount += 1;
    if (t?.isOmissionError) omissionCount += 1;
    if (t?.isAnticipation) anticipationCount += 1;
  }

  const accuracyPct =
    totalTrials > 0 ? Math.round((correctCount / totalTrials) * 1000) / 10 : 0;
  const commissionErrorRate =
    totalTrials > 0 ? Math.round((commissionCount / totalTrials) * 10000) / 10000 : 0;
  const omissionErrorRate =
    totalTrials > 0 ? Math.round((omissionCount / totalTrials) * 10000) / 10000 : 0;

  // RT valides (réponses non anticipées avec RT numérique >= 0)
  const validRtTrials = safeTrials.filter(
    (t) =>
      typeof t?.reactionTimeMs === "number" &&
      Number.isFinite(t.reactionTimeMs) &&
      t.reactionTimeMs >= 0 &&
      !t.isAnticipation
  );

  // Priorité aux réponses correctes pour la médiane et l'IQR psychométriques
  const rtPool = validRtTrials.some((t) => t.correct)
    ? validRtTrials.filter((t) => t.correct)
    : validRtTrials;

  const sortedRts = rtPool.map((t) => t.reactionTimeMs).sort((a, b) => a - b);
  const medianRtMs = medianSorted(sortedRts);

  let iqrRtMs = null;
  if (sortedRts.length >= 2) {
    const q1 = quantileSorted(sortedRts, 0.25);
    const q3 = quantileSorted(sortedRts, 0.75);
    iqrRtMs = Math.round((q3 - q1) * 10) / 10;
  } else if (sortedRts.length === 1) {
    iqrRtMs = 0;
  }

  // Coût d'interférence Stroop (médiane incongruents - médiane congruents)
  const stroopIncongruentRts = rtPool
    .filter((t) => t.taskType === "stroop" && t.isIncongruent)
    .map((t) => t.reactionTimeMs)
    .sort((a, b) => a - b);
  const stroopCongruentRts = rtPool
    .filter((t) => t.taskType === "stroop" && !t.isIncongruent)
    .map((t) => t.reactionTimeMs)
    .sort((a, b) => a - b);

  let incongruentCostMs = null;
  if (stroopIncongruentRts.length > 0 && stroopCongruentRts.length > 0) {
    incongruentCostMs =
      Math.round(
        (medianSorted(stroopIncongruentRts) - medianSorted(stroopCongruentRts)) * 10
      ) / 10;
  }

  // Pente de fatigue cognitive : médiane dernier tiers - médiane premier tiers
  let fatigueSlopeMs = null;
  if (rtPool.length >= 3) {
    const thirdSize = Math.max(1, Math.floor(rtPool.length / 3));
    const firstThird = rtPool
      .slice(0, thirdSize)
      .map((t) => t.reactionTimeMs)
      .sort((a, b) => a - b);
    const lastThird = rtPool
      .slice(-thirdSize)
      .map((t) => t.reactionTimeMs)
      .sort((a, b) => a - b);
    fatigueSlopeMs =
      Math.round((medianSorted(lastThird) - medianSorted(firstThird)) * 10) / 10;
  }

  const rpeDelta =
    typeof preRpe === "number" &&
    Number.isFinite(preRpe) &&
    typeof postRpe === "number" &&
    Number.isFinite(postRpe)
      ? Math.round((postRpe - preRpe) * 10) / 10
      : null;

  const safeDurationSec =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : 0;
  const placementFactor = PLACEMENT_MULTIPLIERS[placement] ?? 1.0;
  const modeFactor = MODE_MULTIPLIERS[mode] ?? 1.0;
  const accuracyFactor = accuracyPct / 100;

  // Charge mentale en Arbitrary Units (AU) : 10 AU/min de référence modulées par précision, mode et placement
  const mentalLoadAu =
    totalTrials > 0 && safeDurationSec > 0
      ? Math.round(
          (safeDurationSec / 60) * 10 * accuracyFactor * placementFactor * modeFactor * 10
        ) / 10
      : 0;

  return {
    mode,
    placement,
    durationSec: safeDurationSec,
    totalTrials,
    correctCount,
    accuracyPct,
    commissionErrorRate,
    omissionErrorRate,
    anticipationCount,
    medianRtMs: medianRtMs !== null ? Math.round(medianRtMs * 10) / 10 : null,
    iqrRtMs,
    incongruentCostMs,
    fatigueSlopeMs,
    preRpe,
    postRpe,
    rpeDelta,
    rmssdDuring,
    mentalLoadAu,
  };
}

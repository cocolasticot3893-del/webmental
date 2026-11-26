/**
 * Moteur symbolique et biométrique JITAI pour la préparation mentale.
 * Aucun appel réseau, calcul 100 % déterministe — compatible Navigateur & Node.js ESM.
 */

import {
  JITAI_CONTEXTS,
  PROTOCOLS,
  PROTOCOLS_BY_ID,
  PETTLEP_TEMPLATES,
} from "./catalog.js";

const VALID_TRIGGER_CATEGORIES = new Set([
  "pain",
  "pacing",
  "doubt",
  "technical",
  "environment",
  "rival",
]);

const VALID_SELF_TALK_TYPES = new Set(["instructional", "motivational"]);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const roundTo = (value, decimals = 2) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const cleanInlineText = (value, maxLen = 280) => {
  if (typeof value !== "string") return "";
  let out = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
  let prev;
  do {
    prev = out;
    out = out.replace(/<[^>]*>?/g, " ");
  } while (prev !== out);
  return out
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
};

/**
 * Calcule le score de disponibilité mentale (0..100) et l'état d'activation.
 * Utilise le z-score ln(rMSSD) sur 7 jours, le TSB, le sommeil, l'éveil subjectif et la fatigue mentale.
 */
export function computeMentalReadiness({
  hrvToday,
  hrvHistory7d = [],
  sleepHours,
  sleepScore,
  tsb,
  subjectiveArousal = 5,
  mentalFatigue = 5,
} = {}) {
  const arousal = Number.isFinite(Number(subjectiveArousal))
    ? clamp(Number(subjectiveArousal), 1, 10)
    : 5;
  const fatigue = Number.isFinite(Number(mentalFatigue))
    ? clamp(Number(mentalFatigue), 1, 10)
    : 5;

  // Z-score sur ln(rMSSD) pour respecter la distribution log-normale de la VFC
  let hrvZScore = 0;
  const validHistory = Array.isArray(hrvHistory7d)
    ? hrvHistory7d.map(Number).filter((v) => Number.isFinite(v) && v > 0)
    : [];
  const todayVal = Number(hrvToday);

  if (Number.isFinite(todayVal) && todayVal > 0 && validHistory.length >= 2) {
    const logs = validHistory.map((v) => Math.log(v));
    const meanLog = logs.reduce((acc, v) => acc + v, 0) / logs.length;
    const variance =
      logs.reduce((acc, v) => acc + (v - meanLog) ** 2, 0) / logs.length;
    const stdLog = Math.max(Math.sqrt(variance), 0.05);
    hrvZScore = clamp((Math.log(todayVal) - meanLog) / stdLog, -3, 3);
  }

  // Normalisation du sommeil (0..1)
  const hasSleepScore = Number.isFinite(Number(sleepScore));
  const hasSleepHours = Number.isFinite(Number(sleepHours));
  let sleepScoreNorm = 0.65;
  if (hasSleepScore && hasSleepHours) {
    const scorePart = clamp(Number(sleepScore) / 100, 0, 1);
    const hoursPart = clamp((Number(sleepHours) - 4) / 5, 0, 1);
    sleepScoreNorm = 0.7 * scorePart + 0.3 * hoursPart;
  } else if (hasSleepScore) {
    sleepScoreNorm = clamp(Number(sleepScore) / 100, 0, 1);
  } else if (hasSleepHours) {
    sleepScoreNorm = clamp((Number(sleepHours) - 4) / 5, 0, 1);
  }

  // Normalisation du TSB (Training Stress Balance : -30 -> 0, +20 -> 1)
  const tsbNorm = Number.isFinite(Number(tsb))
    ? clamp((Number(tsb) + 30) / 50, 0, 1)
    : 0.6;

  // Composantes du score composite 0..100
  const hrvComponent = clamp(0.5 + hrvZScore * 0.2, 0, 1);
  const fatigueComponent = (10 - fatigue) / 9;
  const arousalComponent = 1 - Math.abs(arousal - 5.5) / 5.5;

  const rawScore =
    (0.25 * hrvComponent +
      0.25 * sleepScoreNorm +
      0.15 * tsbNorm +
      0.25 * fatigueComponent +
      0.1 * arousalComponent) *
    100;

  const score = Math.round(clamp(rawScore, 0, 100));

  let state = "optimal";
  if (
    fatigue >= 8 ||
    hrvZScore <= -1.5 ||
    score < 42 ||
    (tsbNorm < 0.25 && sleepScoreNorm < 0.45)
  ) {
    state = "cns_fatigued";
  } else if (arousal >= 7.5) {
    state = "over_aroused";
  } else if (arousal <= 3.5) {
    state = "under_aroused";
  }

  return {
    score,
    state,
    parts: {
      hrvZScore: roundTo(hrvZScore, 2),
      sleepScoreNorm: roundTo(sleepScoreNorm, 2),
      tsbNorm: roundTo(tsbNorm, 2),
      subjectiveArousal: roundTo(arousal, 1),
      mentalFatigue: roundTo(fatigue, 1),
    },
  };
}

/**
 * Sélectionne le protocole JITAI adapté et le mode d'entraînement cognitif (BET).
 * Applique le garde-fou strict en cas de fatigue du SNC.
 */
export function selectJitaiProtocol({
  contextId = "pre_comp",
  readiness,
  todayActivities = [],
  durationMaxMin = 15,
} = {}) {
  const warnings = [];
  const maxMin =
    Number.isFinite(Number(durationMaxMin)) && Number(durationMaxMin) > 0
      ? Number(durationMaxMin)
      : 15;
  const maxSec = maxMin * 60;

  const mentalFatigue = readiness?.parts?.mentalFatigue ?? 5;
  const isCnsFatigued =
    readiness?.state === "cns_fatigued" || mentalFatigue >= 8;

  // Garde-fou critique : interdiction du BET intensif si le SNC est fatigué
  if (isCnsFatigued) {
    warnings.push(
      "Fatigue du système nerveux central détectée : entraînement cognitif (BET) interdit, priorité absolue à la récupération parasympathique."
    );

    let fallbackProtocol;
    if (maxSec >= 1200) {
      fallbackProtocol = PROTOCOLS_BY_ID.cns_decomp_nsdr_20m;
    } else if (maxSec >= 600) {
      fallbackProtocol = PROTOCOLS_BY_ID.cns_decomp_nsdr_10m;
    } else {
      fallbackProtocol = PROTOCOLS_BY_ID.in_crisis_mac_reset_90s;
      warnings.push(
        "Fenêtre temporelle < 10 min : protocole MAC court sélectionné à la place du NSDR complet."
      );
    }

    return {
      protocol: fallbackProtocol,
      rationale:
        "Garde-fou CNS activé (fatigue mentale >= 8 ou état cns_fatigued) : bascule forcée vers une décompression nerveuse sans surcharge cognitive.",
      recommendedBetMode: "none",
      warnings,
    };
  }

  const safeContextId = Object.hasOwn(JITAI_CONTEXTS, contextId)
    ? contextId
    : "pre_comp";

  const candidates = PROTOCOLS.filter((p) => p.context === safeContextId);
  const withinDuration = candidates.filter((p) => p.durationSec <= maxSec);
  const pool =
    withinDuration.length > 0
      ? withinDuration
      : [...candidates].sort((a, b) => a.durationSec - b.durationSec);

  const state = readiness?.state ?? "optimal";
  const targetPriority =
    state === "over_aroused"
      ? { downregulate: 0, stabilize: 1, upregulate: 2 }
      : state === "under_aroused"
      ? { upregulate: 0, stabilize: 1, downregulate: 2 }
      : { stabilize: 0, upregulate: 1, downregulate: 2 };

  const sortedPool = [...pool].sort((a, b) => {
    const prioDiff =
      (targetPriority[a.arousalTarget] ?? 3) -
      (targetPriority[b.arousalTarget] ?? 3);
    if (prioDiff !== 0) return prioDiff;
    return b.durationSec - a.durationSec;
  });

  const protocol = sortedPool[0] ?? PROTOCOLS_BY_ID.pre_comp_pettlep_3m;

  // Évaluation de la charge physique du jour
  const activities = Array.isArray(todayActivities) ? todayActivities : [];
  const totalDayLoad = activities.reduce((sum, act) => {
    const load = Number(act?.icu_training_load ?? act?.tss ?? act?.load ?? 0);
    return sum + (Number.isFinite(load) ? load : 0);
  }, 0);

  if (totalDayLoad >= 150) {
    warnings.push(
      `Charge physique cumulée élevée aujourd'hui (${Math.round(
        totalDayLoad
      )} TSS/Load) : privilégie un mode BET léger ou nul.`
    );
  }

  let recommendedBetMode = "none";
  if (safeContextId === "in_crisis" || safeContextId === "cns_decomp") {
    recommendedBetMode = "none";
  } else if (totalDayLoad >= 180) {
    recommendedBetMode = "none";
  } else if (safeContextId === "focus_lock") {
    recommendedBetMode = "stroop";
  } else if (safeContextId === "post_fail") {
    recommendedBetMode = totalDayLoad >= 120 ? "none" : "gonogo";
  } else if (safeContextId === "pre_comp") {
    if (state === "over_aroused") recommendedBetMode = "gonogo";
    else if (state === "under_aroused") recommendedBetMode = "stroop";
    else recommendedBetMode = "mixed";
  }

  const rationale = `Contexte « ${JITAI_CONTEXTS[safeContextId].label} » et état « ${state} » (score ${
    readiness?.score ?? "N/A"
  }/100) : protocole ${protocol.framework} sélectionné sur ${Math.round(
    protocol.durationSec / 60
  )} min${protocol.durationSec < 60 ? ` (${protocol.durationSec}s)` : ""}.`;

  return {
    protocol,
    rationale,
    recommendedBetMode,
    warnings,
  };
}

/**
 * Construit un script PETTLEP complet sur les 7 piliers avec phasage temps réel.
 */
export function buildPettlepScript({
  sport = "ride",
  taskName = "Séance clé",
  durationSec = 180,
  arousalState = "optimal",
  customFields = {},
} = {}) {
  const safeSport = ["ride", "run", "swim"].includes(sport) ? sport : "default";
  const safeArousal = ["optimal", "over_aroused", "under_aroused", "cns_fatigued"].includes(
    arousalState
  )
    ? arousalState
    : "optimal";
  const cleanTask = cleanInlineText(taskName, 120) || "Séance clé";
  const totalSec = Math.max(30, Math.round(Number(durationSec) || 180));
  const overrides =
    customFields && typeof customFields === "object" ? customFields : {};

  const pickField = (pillarKey, defaultText) => {
    const custom = cleanInlineText(overrides[pillarKey], 280);
    return custom || defaultText;
  };

  const physical = pickField(
    "physical",
    PETTLEP_TEMPLATES.physical.bySport[safeSport]
  );
  const environment = pickField(
    "environment",
    PETTLEP_TEMPLATES.environment.bySport[safeSport]
  );
  const task = pickField(
    "task",
    `${cleanTask} — ${PETTLEP_TEMPLATES.task.bySport[safeSport]}`
  );
  const timing = pickField("timing", PETTLEP_TEMPLATES.timing.bySport[safeSport]);
  const learning = pickField(
    "learning",
    PETTLEP_TEMPLATES.learning.bySport[safeSport]
  );
  const emotion = pickField(
    "emotion",
    PETTLEP_TEMPLATES.emotion.byArousal[safeArousal]
  );
  const perspective = pickField(
    "perspective",
    PETTLEP_TEMPLATES.perspective.bySport[safeSport]
  );

  // Découpage chronométré exact totalisant totalSec
  const weights = [0.2, 0.3, 0.35, 0.15];
  const durations = weights.slice(0, 3).map((w) => Math.max(5, Math.round(totalSec * w)));
  const remaining = totalSec - durations.reduce((a, b) => a + b, 0);
  durations.push(Math.max(1, remaining));

  const realTimePhases = [
    {
      phase: "1. Ancrage somatique & décor",
      durationSec: durations[0],
      focus: `${physical} ${environment}`,
    },
    {
      phase: "2. Mise en cadence temps réel (1:1)",
      durationSec: durations[1],
      focus: `${timing} ${perspective}`,
    },
    {
      phase: "3. Exécution technique sous contrainte",
      durationSec: durations[2],
      focus: `${task} ${learning}`,
    },
    {
      phase: "4. Régulation émotionnelle & déclenchement",
      durationSec: durations[3],
      focus: emotion,
    },
  ];

  return {
    sport: safeSport,
    taskName: cleanTask,
    durationSec: totalSec,
    arousalState: safeArousal,
    physical,
    environment,
    task,
    timing,
    learning,
    emotion,
    perspective,
    realTimePhases,
  };
}

/**
 * Valide et nettoie un plan d'implémentation d'intention « Si-Alors ».
 */
export function validateIfThenPlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { valid: false, errors: ["Le plan doit être un objet valide."] };
  }

  const id = cleanInlineText(plan.id, 64);
  if (!id) errors.push("Champ 'id' requis.");

  const triggerCategory = cleanInlineText(plan.triggerCategory, 32);
  if (!VALID_TRIGGER_CATEGORIES.has(triggerCategory)) {
    errors.push(
      `Catégorie '${triggerCategory || "(vide)"}' invalide (attendu : pain, pacing, doubt, technical, environment, rival).`
    );
  }

  const ifTrigger = cleanInlineText(plan.ifTrigger, 220);
  if (ifTrigger.length < 5) {
    errors.push("Champ 'ifTrigger' trop court ou manquant.");
  }

  const thenAction = cleanInlineText(plan.thenAction, 220);
  if (thenAction.length < 5) {
    errors.push("Champ 'thenAction' trop court ou manquant.");
  }

  const selfTalkType = cleanInlineText(plan.selfTalkType, 32);
  if (!VALID_SELF_TALK_TYPES.has(selfTalkType)) {
    errors.push(
      `Type de self-talk '${selfTalkType || "(vide)"}' invalide (attendu : instructional ou motivational).`
    );
  }

  const cueWord = cleanInlineText(plan.cueWord, 40);
  if (!cueWord) {
    errors.push("Champ 'cueWord' requis.");
  }

  const rawCount = plan.executedCount ?? 0;
  const parsedCount = Number(rawCount);
  if (!Number.isFinite(parsedCount) || parsedCount < 0) {
    errors.push("Champ 'executedCount' doit être un entier positif ou nul.");
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    plan: {
      id,
      triggerCategory,
      ifTrigger,
      thenAction,
      selfTalkType,
      cueWord,
      executedCount: Math.floor(parsedCount),
    },
  };
}

/**
 * Calcule les métriques de transfert terrain à partir des débriefings et sessions BET.
 */
export function computeTransferMetrics(debriefHistory = [], betHistory = []) {
  const debriefs = Array.isArray(debriefHistory)
    ? debriefHistory.filter((d) => d && typeof d === "object")
    : [];
  const bets = Array.isArray(betHistory)
    ? betHistory.filter((b) => b && typeof b === "object")
    : [];

  // Ratio Mental / Physique
  const ratios = debriefs
    .map((d) => {
      if (Number.isFinite(Number(d.mentalPhysicalRatio))) {
        return Number(d.mentalPhysicalRatio);
      }
      const mental = Number(d.mentalLoad ?? d.mentalRpe);
      const physical = Number(d.physicalLoad ?? d.physicalRpe);
      if (Number.isFinite(mental) && Number.isFinite(physical) && physical > 0) {
        return mental / physical;
      }
      return null;
    })
    .filter((v) => v !== null);

  // Taux d'exécution des plans Si-Alors
  const ifThenRates = debriefs
    .map((d) => {
      if (typeof d.ifThenExecuted === "boolean") return d.ifThenExecuted ? 1 : 0;
      if (Number.isFinite(Number(d.ifThenExecutionRate))) {
        return clamp(Number(d.ifThenExecutionRate), 0, 1);
      }
      const exec = Number(d.ifThenExecutedCount);
      const planned = Number(d.ifThenPlannedCount);
      if (Number.isFinite(exec) && Number.isFinite(planned) && planned > 0) {
        return clamp(exec / planned, 0, 1);
      }
      return null;
    })
    .filter((v) => v !== null);

  // Taux d'acceptation MAC
  const macRates = debriefs
    .map((d) => {
      if (typeof d.macAccepted === "boolean") return d.macAccepted ? 1 : 0;
      if (Number.isFinite(Number(d.macAcceptanceRate))) {
        return clamp(Number(d.macAcceptanceRate), 0, 1);
      }
      if (Number.isFinite(Number(d.macAcceptanceScore))) {
        const s = Number(d.macAcceptanceScore);
        return clamp(s > 1 ? s / 10 : s, 0, 1);
      }
      return null;
    })
    .filter((v) => v !== null);

  // Coût Stroop et pente de fatigue cognitive (BET)
  const stroopCosts = bets
    .map((b) => Number(b.stroopCostMs))
    .filter((v) => Number.isFinite(v));

  const fatigueSlopes = bets
    .map((b) => Number(b.fatigueSlopeMs))
    .filter((v) => Number.isFinite(v));

  const mean = (arr) =>
    arr.length > 0 ? arr.reduce((sum, x) => sum + x, 0) / arr.length : 0;

  return {
    avgMentalPhysicalRatio: roundTo(mean(ratios), 2),
    ifThenExecutionRate: roundTo(mean(ifThenRates), 2),
    macAcceptanceRate: roundTo(mean(macRates), 2),
    avgStroopCostMs: roundTo(mean(stroopCosts), 1),
    avgFatigueSlopeMs: roundTo(mean(fatigueSlopes), 1),
    sampleCount: {
      debriefs: debriefs.length,
      betSessions: bets.length,
      total: debriefs.length + bets.length,
    },
  };
}

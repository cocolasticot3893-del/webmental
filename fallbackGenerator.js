/**
 * Générateur déterministe de repli (offline / sans IA) et couche de contraintes symboliques
 * garantissant qu'aucune sortie LLM hallucinée ou non nettoyée n'atteint l'interface.
 */

import {
  DEFAULT_IF_THEN_PLANS,
  JITAI_CONTEXTS,
  PROTOCOLS_BY_ID,
} from "./catalog.js";
import {
  buildPettlepScript,
  selectJitaiProtocol,
  validateIfThenPlan,
} from "./engine.js";

const PETTLEP_REQUIRED_KEYS = [
  "physical",
  "environment",
  "task",
  "timing",
  "learning",
  "emotion",
  "perspective",
];

const CONTEXT_TRIGGER_PRIORITY = {
  pre_comp: ["pacing", "technical", "doubt"],
  in_crisis: ["pain", "doubt", "technical"],
  post_fail: ["doubt", "technical", "pacing"],
  cns_decomp: ["doubt", "pain", "environment"],
  focus_lock: ["technical", "rival", "pacing"],
};

const SELF_TALK_BY_CONTEXT = {
  pre_comp: {
    instructional: "Cadence stable, épaules basses, respiration fluide.",
    motivational: "Prêt à exécuter le plan avec calme et précision.",
  },
  in_crisis: {
    instructional: "Relâche la mâchoire, expire long, fixe les 10 prochains mouvements.",
    motivational: "L'inconfort passe, mon rythme reste sous contrôle.",
  },
  post_fail: {
    instructional: "Isole le fait technique, ajuste la règle Si-Alors, passe au bloc suivant.",
    motivational: "Chaque donnée brute me rend plus lucide sur la prochaine tentative.",
  },
  cns_decomp: {
    instructional: "Relâche chaque zone musculaire à l'expiration, zéro tension inutile.",
    motivational: "Récupérer profondément aujourd'hui construit la fraîcheur de demain.",
  },
  focus_lock: {
    instructional: "Regard fixe sur la cible unique, déclenche dès la fin d'expiration.",
    motivational: "Un seul point d'ancrage, exécution nette et sans hésitation.",
  },
};

/**
 * Nettoie une chaîne en supprimant les caractères de contrôle et balises HTML basiques,
 * puis tronque à `maxLen` caractères.
 */
export function sanitizeText(text, maxLen = 280) {
  if (typeof text !== "string") return "";
  const limit = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0
    ? Math.floor(Number(maxLen))
    : 280;

  let out = text.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
  let prev;
  do {
    prev = out;
    out = out
      .replace(/<script[\s\S]*?>[\s\S]*?<\/script\s*>/gi, " ")
      .replace(/<style[\s\S]*?>[\s\S]*?<\/style\s*>/gi, " ")
      .replace(/<[^>]*>?/g, " ");
  } while (prev !== out);

  return out
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

/**
 * Détecte le sport dominant depuis les activités du jour si disponible.
 */
function inferSportFromActivities(todayActivities) {
  if (!Array.isArray(todayActivities) || todayActivities.length === 0) {
    return "ride";
  }
  const firstType = String(todayActivities[0]?.type ?? "").toLowerCase();
  if (firstType.includes("run") || firstType.includes("trail")) return "run";
  if (firstType.includes("swim")) return "swim";
  if (firstType.includes("ride") || firstType.includes("cycl")) return "ride";
  return "ride";
}

/**
 * Génère une session de coaching mentale 100 % déterministe sans appel LLM.
 */
export function generateFallbackCoaching({
  contextId = "pre_comp",
  readiness,
  todayActivities = [],
  customGoal = "",
} = {}) {
  const safeContextId = Object.hasOwn(JITAI_CONTEXTS, contextId)
    ? contextId
    : "pre_comp";

  const selection = selectJitaiProtocol({
    contextId: safeContextId,
    readiness,
    todayActivities,
    durationMaxMin: Math.max(2, Math.round(JITAI_CONTEXTS[safeContextId].defaultDurationSec / 60)),
  });

  const protocol = selection.protocol;
  const cleanGoal = sanitizeText(customGoal, 120);
  const sport = inferSportFromActivities(todayActivities);

  const pettlepScript = buildPettlepScript({
    sport,
    taskName: cleanGoal || protocol.title,
    durationSec: Math.min(protocol.durationSec, 300),
    arousalState: readiness?.state ?? "optimal",
  });

  // Sélection déterministe de 1 à 3 plans Si-Alors validés selon le contexte effectif
  const effectiveContext = protocol.context;
  const preferredCategories =
    CONTEXT_TRIGGER_PRIORITY[effectiveContext] ?? CONTEXT_TRIGGER_PRIORITY.pre_comp;

  const selectedPlans = preferredCategories
    .map((category) =>
      DEFAULT_IF_THEN_PLANS.find((p) => p.triggerCategory === category)
    )
    .filter(Boolean)
    .map((plan) => validateIfThenPlan(plan))
    .filter((res) => res.valid)
    .map((res) => res.plan)
    .slice(0, 3);

  const ifThenPlans =
    selectedPlans.length > 0
      ? selectedPlans
      : [validateIfThenPlan(DEFAULT_IF_THEN_PLANS[0]).plan];

  const cuesSource =
    SELF_TALK_BY_CONTEXT[effectiveContext] ?? SELF_TALK_BY_CONTEXT.pre_comp;

  const selfTalkCues = {
    instructional: sanitizeText(cuesSource.instructional, 160),
    motivational: sanitizeText(cuesSource.motivational, 160),
  };

  const warningsSuffix =
    selection.warnings.length > 0
      ? ` Alertes : ${selection.warnings.join(" ")}`
      : "";

  return {
    protocolId: protocol.id,
    pettlepScript,
    ifThenPlans,
    selfTalkCues,
    rationale: sanitizeText(`${selection.rationale}${warningsSuffix}`, 280),
    source: "deterministic-fallback",
  };
}

/**
 * Vérifie et assainit une sortie JSON produite par un LLM en appliquant des contraintes symboliques strictes.
 * Retourne `fallbackSession` à la moindre anomalie structurelle ou sémantique.
 */
export function enforceSymbolicConstraints(llmOutput, fallbackSession) {
  const safeFallback =
    fallbackSession && typeof fallbackSession === "object"
      ? fallbackSession
      : generateFallbackCoaching();

  if (!llmOutput || typeof llmOutput !== "object" || Array.isArray(llmOutput)) {
    return safeFallback;
  }

  // 1. Validation du protocolId dans le catalogue officiel
  const protocolId = sanitizeText(llmOutput.protocolId, 80);
  if (!protocolId || !Object.hasOwn(PROTOCOLS_BY_ID, protocolId)) {
    return safeFallback;
  }

  // 2. Validation des 7 piliers PETTLEP non vides
  const rawPettlep = llmOutput.pettlepScript;
  if (!rawPettlep || typeof rawPettlep !== "object" || Array.isArray(rawPettlep)) {
    return safeFallback;
  }

  const sanitizedPettlep = {};
  for (const key of PETTLEP_REQUIRED_KEYS) {
    const cleaned = sanitizeText(rawPettlep[key], 280);
    if (!cleaned) {
      return safeFallback;
    }
    sanitizedPettlep[key] = cleaned;
  }

  // Préserve ou assainit les métadonnées PETTLEP complémentaires si présentes
  const rebuiltPettlep = buildPettlepScript({
    sport: rawPettlep.sport,
    taskName: sanitizeText(rawPettlep.taskName, 120) || PROTOCOLS_BY_ID[protocolId].title,
    durationSec: Number(rawPettlep.durationSec) || PROTOCOLS_BY_ID[protocolId].durationSec,
    arousalState: rawPettlep.arousalState,
    customFields: sanitizedPettlep,
  });

  // 3. Validation stricte de 1 à 3 plans Si-Alors
  if (
    !Array.isArray(llmOutput.ifThenPlans) ||
    llmOutput.ifThenPlans.length < 1 ||
    llmOutput.ifThenPlans.length > 3
  ) {
    return safeFallback;
  }

  const validatedPlans = [];
  for (const candidate of llmOutput.ifThenPlans) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      return safeFallback;
    }
    const sanitizedCandidate = {
      ...candidate,
      id: sanitizeText(candidate.id, 64),
      ifTrigger: sanitizeText(candidate.ifTrigger, 220),
      thenAction: sanitizeText(candidate.thenAction, 220),
      cueWord: sanitizeText(candidate.cueWord, 40),
    };
    const check = validateIfThenPlan(sanitizedCandidate);
    if (!check.valid) {
      return safeFallback;
    }
    validatedPlans.push(check.plan);
  }

  // 4. Validation et nettoyage des repères de self-talk
  const rawCues = llmOutput.selfTalkCues;
  if (!rawCues || typeof rawCues !== "object" || Array.isArray(rawCues)) {
    return safeFallback;
  }

  const instructional = sanitizeText(rawCues.instructional, 180);
  const motivational = sanitizeText(rawCues.motivational, 180);
  if (!instructional || !motivational) {
    return safeFallback;
  }

  const rationale =
    sanitizeText(llmOutput.rationale, 280) || safeFallback.rationale;

  return {
    protocolId,
    pettlepScript: rebuiltPettlep,
    ifThenPlans: validatedPlans,
    selfTalkCues: {
      instructional,
      motivational,
    },
    rationale,
    source: "llm-validated",
  };
}

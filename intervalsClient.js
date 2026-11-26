/**
 * Client HTTP Intervals.icu pour WebMental (ES2024+ natif zéro-build).
 * Compatible Navigateur et Node.js ESM (`node --test`).
 *
 * - Authentification Basic depuis `{ athleteId, apiKey }` ou `./vault.js` (clé jamais exposée/loggée).
 * - Backoff exponentiel avec jitter sur HTTP 429, 5xx et erreurs réseau transitoires.
 * - Lecture du contexte 7 jours (wellness HRV, sommeil, CTL/ATL/TSB + activités du jour).
 * - Publication idempotente de séance mentale (`external_id` déterministe + `MentalLoad`/`MentalProtocol`)
 *   avec mise en file automatique dans `./outbox.js` en cas d'échec ou hors-ligne.
 */

import { enqueueOutbox, flushOutbox } from "./outbox.js";
import { loadVault } from "./vault.js";

export const INTERVALS_BASE_URL = "https://intervals.icu/api/v1";

/**
 * Champs personnalisés WebMental sur Intervals.icu.
 */
export const CUSTOM_MENTAL_FIELDS = Object.freeze([
  Object.freeze({
    code: "MentalLoad",
    name: "Mental Load",
    type: "numeric",
    units: "AU",
    aggregate: "SUM",
  }),
  Object.freeze({
    code: "MentalProtocol",
    name: "Mental Protocol",
    type: "text",
    units: "",
    aggregate: "LAST",
  }),
]);

const STRENGTH_ACTIVITY_TYPES = new Set([
  "weighttraining",
  "strength",
  "crossfit",
  "functionalstrength",
]);

const RIDE_ACTIVITY_TYPES = new Set([
  "ride",
  "virtualride",
  "mountainbikeride",
  "gravelride",
  "ebikeride",
  "cycling",
]);

const ALLOWED_NORMALIZED_TYPES = new Set([
  "strength",
  "ride",
  "run",
  "swim",
  "walk",
  "other",
]);

const DATE_YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Encode une chaîne UTF-8 en Base64 (compatible Navigateur et Node.js).
 * @param {string} str
 * @returns {string}
 */
function encodeBase64(str) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8").toString("base64");
  }
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Défense anti-prompt injection et XSS : supprime balises HTML et caractères de contrôle.
 * @param {unknown} value
 * @param {number} [maxLen=180]
 * @returns {string}
 */
export function sanitizeText(value, maxLen = 180) {
  if (value === null || value === undefined) return "";
  const cleaned = String(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (maxLen > 0 && cleaned.length > maxLen) {
    return cleaned.slice(0, maxLen).trimEnd();
  }
  return cleaned;
}

/**
 * Expurge toute clé API ou jeton Basic d'un message d'erreur avant propagation.
 * @param {unknown} err
 * @param {string} [secretToRedact=""]
 * @returns {string}
 */
function sanitizeErrorMessage(err, secretToRedact = "") {
  let msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "Erreur réseau ou API Intervals.icu.";
  if (typeof secretToRedact === "string" && secretToRedact.trim().length > 0) {
    msg = msg.split(secretToRedact.trim()).join("[SECRET_MASQUÉ]");
  }
  msg = msg.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, "Basic [MASQUÉ]");
  return sanitizeText(msg, 240) || "Erreur Intervals.icu.";
}

/**
 * Résout l'identifiant athlète et la clé API depuis les options explicites ou `loadVault()`.
 * @param {{ athleteId?: string | number, apiKey?: string }} [creds]
 * @returns {{ athleteId: string, apiKey: string }}
 */
function resolveCredentials(creds = {}) {
  let vault = {};
  if (creds.apiKey === undefined || creds.athleteId === undefined) {
    try {
      vault = loadVault() ?? {};
    } catch {
      vault = {};
    }
  }

  const rawId =
    creds.athleteId !== undefined && creds.athleteId !== null
      ? creds.athleteId
      : vault.INTERVALS_ATHLETE_ID;
  const rawKey =
    creds.apiKey !== undefined && creds.apiKey !== null
      ? creds.apiKey
      : vault.INTERVALS_API_KEY;

  const athleteId = String(rawId ?? "0").trim() || "0";
  const apiKey = typeof rawKey === "string" ? rawKey.trim() : "";
  return { athleteId, apiKey };
}

/**
 * Construit l'en-tête `Authorization: Basic ...` sans jamais inclure la clé dans les erreurs.
 * @param {string} apiKey
 * @returns {string}
 */
function buildBasicAuthHeader(apiKey) {
  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!cleanKey || /[\r\n\u0000-\u001F\u007F]/.test(cleanKey)) {
    throw new Error("Clé API Intervals.icu manquante ou invalide dans le coffre-fort.");
  }
  return `Basic ${encodeBase64(`API_KEY:${cleanKey}`)}`;
}

/**
 * Valide et normalise l'identifiant athlète (`0` ou `i?<chiffres>`).
 * @param {string | number} athleteId
 * @returns {string}
 */
function normalizeAthleteId(athleteId) {
  const raw =
    athleteId === undefined || athleteId === null
      ? "0"
      : String(athleteId).trim();
  const clean = raw === "" ? "0" : raw;
  if (!/^(0|i?\d+)$/.test(clean)) {
    throw new Error(
      'Identifiant athlète Intervals.icu invalide (attendu "0" ou "i?<chiffres>").'
    );
  }
  return encodeURIComponent(clean);
}

/**
 * Formate une date locale en `YYYY-MM-DD`.
 * @param {Date} dateObj
 * @returns {string}
 */
function formatLocalYmd(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Formate une date locale en `YYYY-MM-DDTHH:mm:ss` (format local Intervals.icu).
 * @param {Date} dateObj
 * @returns {string}
 */
function formatLocalIsoDateTime(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  const ymd = formatLocalYmd(d);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${ymd}T${hh}:${mm}:${ss}`;
}

/**
 * Valide/résout une date `YYYY-MM-DD` et retourne un objet Date local à midi (anti-décalage DST).
 * @param {string} [dateStr]
 * @returns {{ dateStr: string, dateObj: Date }}
 */
function resolveTargetDate(dateStr) {
  if (dateStr === undefined || dateStr === null || dateStr === "") {
    const now = new Date();
    const ymd = formatLocalYmd(now);
    const [y, m, d] = ymd.split("-").map(Number);
    return { dateStr: ymd, dateObj: new Date(y, m - 1, d, 12, 0, 0) };
  }

  const clean = String(dateStr).trim().slice(0, 10);
  if (!DATE_YMD_PATTERN.test(clean)) {
    throw new Error("Format de date invalide (attendu YYYY-MM-DD).");
  }
  const [y, m, d] = clean.split("-").map(Number);
  const candidate = new Date(y, m - 1, d, 12, 0, 0);
  if (
    Number.isNaN(candidate.getTime()) ||
    candidate.getFullYear() !== y ||
    candidate.getMonth() !== m - 1 ||
    candidate.getDate() !== d
  ) {
    throw new Error("Date calendaire invalide.");
  }
  return { dateStr: clean, dateObj: candidate };
}

/**
 * Décale une date locale de `deltaDays` jours.
 * @param {Date} dateObj
 * @param {number} deltaDays
 * @returns {Date}
 */
function addDays(dateObj, deltaDays) {
  const copy = new Date(dateObj.getTime());
  copy.setDate(copy.getDate() + deltaDays);
  return copy;
}

/**
 * Borne un nombre fini ou retourne `fallback`.
 * @param {unknown} val
 * @param {number} min
 * @param {number} max
 * @param {number | null} [fallback=null]
 * @returns {number | null}
 */
function clampFinite(val, min, max, fallback = null) {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Extrait un délai `Retry-After` en millisecondes (borné à 30 s).
 * @param {string | null} retryAfterHeader
 * @returns {number | null}
 */
function parseRetryAfterMs(retryAfterHeader) {
  if (!retryAfterHeader) return null;
  const trimmed = retryAfterHeader.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30000);
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, Math.min(targetMs - Date.now(), 30000));
  }
  return null;
}

/**
 * Pause asynchrone annulable via `AbortSignal`.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error("Requête annulée."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason || new Error("Requête annulée."));
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Exécute un appel `fetch` JSON avec backoff exponentiel et jitter
 * sur HTTP 429, HTTP 5xx et erreurs réseau transitoires.
 * @param {string} url
 * @param {RequestInit & {
 *   fetchImpl?: typeof globalThis.fetch,
 *   timeoutMs?: number,
 *   baseDelayMs?: number,
 *   jitterMaxMs?: number,
 *   sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   randomFn?: () => number,
 *   secretToRedact?: string
 * }} [options={}]
 * @param {number} [maxRetries=2]
 * @returns {Promise<any>}
 */
export async function fetchJsonWithBackoff(url, options = {}, maxRetries = 2) {
  const {
    fetchImpl = globalThis.fetch,
    timeoutMs = 10000,
    baseDelayMs = 250,
    jitterMaxMs,
    sleepFn = defaultSleep,
    randomFn = Math.random,
    secretToRedact = "",
    ...fetchOptions
  } = options ?? {};

  if (typeof fetchImpl !== "function") {
    throw new Error("Client fetch indisponible.");
  }

  const effectiveRetries =
    Number.isInteger(Number(maxRetries)) && Number(maxRetries) >= 0
      ? Math.min(5, Number(maxRetries))
      : 2;
  const effectiveTimeoutMs =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : 10000;
  const effectiveBaseDelay =
    Number.isFinite(Number(baseDelayMs)) && Number(baseDelayMs) >= 0
      ? Number(baseDelayMs)
      : 250;
  const effectiveJitterMax =
    jitterMaxMs !== undefined &&
    Number.isFinite(Number(jitterMaxMs)) &&
    Number(jitterMaxMs) >= 0
      ? Number(jitterMaxMs)
      : Math.min(150, Math.round(effectiveBaseDelay * 0.5));

  let attempt = 0;

  while (true) {
    const controller = new AbortController();
    const parentSignal = fetchOptions.signal;
    const onParentAbort = () => controller.abort(parentSignal?.reason);

    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort(parentSignal.reason);
      } else {
        parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      controller.abort(
        new Error(`Timeout Intervals.icu dépassé (${effectiveTimeoutMs} ms).`)
      );
    }, effectiveTimeoutMs);

    try {
      let response;
      let text = "";
      try {
        response = await fetchImpl(url, {
          ...fetchOptions,
          signal: controller.signal,
        });

        if (response.ok) {
          if (response.status === 204) return null;
          text = await response.text();
        } else {
          const isRateLimit = response.status === 429;
          const isServerErr = response.status >= 500 && response.status < 600;
          if (!(isRateLimit || isServerErr) || attempt >= effectiveRetries) {
            let errorSnippet = "";
            try {
              errorSnippet = sanitizeErrorMessage(
                await response.text(),
                secretToRedact
              ).slice(0, 140);
            } catch {
              errorSnippet = "";
            }
            throw new Error(
              `Erreur HTTP ${response.status} Intervals.icu${errorSnippet ? ` : ${errorSnippet}` : ""}`
            );
          }
        }
      } finally {
        clearTimeout(timer);
        if (parentSignal) {
          parentSignal.removeEventListener("abort", onParentAbort);
        }
      }

      if (response.ok) {
        if (!text || text.trim().length === 0) return null;
        try {
          return JSON.parse(text);
        } catch (err) {
          throw new Error(
            `Réponse JSON invalide depuis Intervals.icu : ${sanitizeErrorMessage(err, secretToRedact)}`
          );
        }
      }

      const isRateLimit = response.status === 429;
      const retryAfter = isRateLimit
        ? parseRetryAfterMs(response.headers?.get?.("Retry-After") ?? null)
        : null;
      const expDelay = effectiveBaseDelay * Math.pow(2, attempt);
      const jitter = Math.floor(randomFn() * (effectiveJitterMax + 1));
      const delayMs =
        retryAfter !== null ? retryAfter + jitter : expDelay + jitter;
      attempt += 1;
      await sleepFn(delayMs, parentSignal);
    } catch (err) {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }

      const isAbort =
        err?.name === "AbortError" ||
        Boolean(parentSignal?.aborted) ||
        controller.signal.aborted;
      const isFormattedHttpError =
        err instanceof Error && err.message.startsWith("Erreur HTTP ");
      const isInvalidJsonError =
        err instanceof Error &&
        err.message.startsWith("Réponse JSON invalide");

      if (
        isAbort ||
        isFormattedHttpError ||
        isInvalidJsonError ||
        attempt >= effectiveRetries
      ) {
        throw new Error(sanitizeErrorMessage(err, secretToRedact));
      }

      const expDelay = effectiveBaseDelay * Math.pow(2, attempt);
      const jitter = Math.floor(randomFn() * (effectiveJitterMax + 1));
      attempt += 1;
      await sleepFn(expDelay + jitter, parentSignal);
    }
  }
}

/**
 * Normalise une activité Intervals.icu du jour pour le moteur décisionnel mental.
 * @param {Record<string, any>} act
 * @returns {Record<string, any> | null}
 */
export function normalizeTodayActivity(act) {
  if (!act || typeof act !== "object") return null;

  const rawType = String(act.type ?? "").trim();
  const lowerType = rawType.toLowerCase();

  let normalizedType = "other";
  if (STRENGTH_ACTIVITY_TYPES.has(lowerType)) {
    normalizedType = "strength";
  } else if (RIDE_ACTIVITY_TYPES.has(lowerType)) {
    normalizedType = "ride";
  } else if (lowerType === "virtualrun" || lowerType === "trailrun") {
    normalizedType = "run";
  } else if (ALLOWED_NORMALIZED_TYPES.has(lowerType)) {
    normalizedType = lowerType;
  }

  const startRaw = act.start_date_local ?? act.start_date ?? null;
  const rawDurationSec =
    clampFinite(act.elapsed_time, 1, 86400, null) ??
    clampFinite(act.moving_time, 1, 86400, null);
  const durationSec = rawDurationSec ?? 0;

  let endTime = act.endTime ?? act.end_date_local ?? null;
  if (!endTime && typeof startRaw === "string" && startRaw.trim()) {
    const startMs = Date.parse(startRaw);
    if (Number.isFinite(startMs)) {
      const effectiveDurationSec = rawDurationSec ?? 3600;
      endTime = new Date(startMs + effectiveDurationSec * 1000).toISOString();
    }
  }

  const rawIcuIntensity = clampFinite(act.icu_intensity, 0, 300, null);
  const rawIf = clampFinite(act.if, 0, 3, null);
  const intensityFactor =
    rawIf ?? (rawIcuIntensity !== null ? Math.round(rawIcuIntensity) / 100 : null);
  const tss = clampFinite(act.icu_training_load ?? act.tss, 0, 2000, null);
  const rpe = clampFinite(act.icu_rpe ?? act.rpe, 1, 10, null);

  const rawIntensity =
    typeof act.intensity === "string" ? act.intensity.trim().toLowerCase() : "";
  const name = sanitizeText(act.name ?? rawType, 120);

  const isHigh =
    rawIntensity === "high" ||
    rawIntensity === "intense" ||
    rawIntensity === "hiit" ||
    (intensityFactor !== null && intensityFactor >= 0.85) ||
    (rpe !== null && rpe >= 7) ||
    (tss !== null && tss >= 80) ||
    /\b(hiit|vo2|seuil|threshold|pma|sprint|race|comp[eé]tition)\b/i.test(name);

  let intensity = "moderate";
  if (isHigh) {
    intensity = "high";
  } else if (
    rawIntensity === "low" ||
    (intensityFactor !== null && intensityFactor < 0.65) ||
    (rpe !== null && rpe <= 4) ||
    (tss !== null && tss > 0 && tss < 35)
  ) {
    intensity = "low";
  }

  return {
    id: sanitizeText(act.id ?? "", 80),
    type: normalizedType,
    rawType: sanitizeText(rawType, 40),
    name,
    startTime: typeof startRaw === "string" ? sanitizeText(startRaw, 40) : null,
    endTime,
    durationSec,
    intensity,
    if: intensityFactor,
    tss,
    rpe,
    intense: isHigh,
  };
}

/**
 * Récupère le contexte physiologique des 7 derniers jours (wellness + activités du jour).
 * @param {object} [options={}]
 * @param {string | number} [options.athleteId]
 * @param {string} [options.apiKey]
 * @param {string} [options.dateStr]
 * @param {typeof globalThis.fetch} [options.fetchImpl=globalThis.fetch]
 * @param {number} [options.maxRetries=2]
 * @param {number} [options.baseDelayMs=250]
 * @param {number} [options.jitterMaxMs]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{
 *   dateStr: string,
 *   wellness: {
 *     hrvToday: number | null,
 *     hrvHistory7d: number[],
 *     sleepHours: number | null,
 *     sleepScore: number | null,
 *     ctl: number | null,
 *     atl: number | null,
 *     tsb: number | null
 *   },
 *   todayActivities: Array<Record<string, any>>
 * }>}
 */
export async function fetchMentalContext({
  athleteId,
  apiKey,
  dateStr,
  fetchImpl = globalThis.fetch,
  maxRetries = 2,
  baseDelayMs = 250,
  jitterMaxMs,
  signal,
} = {}) {
  const creds = resolveCredentials({ athleteId, apiKey });
  const aid = normalizeAthleteId(creds.athleteId);
  const authHeader = buildBasicAuthHeader(creds.apiKey);

  const { dateStr: targetDateStr, dateObj } = resolveTargetDate(dateStr);
  const oldestStr = formatLocalYmd(addDays(dateObj, -6));

  const requestOpts = {
    method: "GET",
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
    fetchImpl,
    baseDelayMs,
    jitterMaxMs,
    signal,
    secretToRedact: creds.apiKey,
  };

  const [wellnessRaw, activitiesRaw] = await Promise.all([
    fetchJsonWithBackoff(
      `${INTERVALS_BASE_URL}/athlete/${aid}/wellness?oldest=${oldestStr}&newest=${targetDateStr}`,
      requestOpts,
      maxRetries
    ),
    fetchJsonWithBackoff(
      `${INTERVALS_BASE_URL}/athlete/${aid}/activities?oldest=${targetDateStr}&newest=${targetDateStr}`,
      requestOpts,
      maxRetries
    ),
  ]);

  const wellnessList = (Array.isArray(wellnessRaw) ? wellnessRaw : [])
    .filter((w) => w && typeof w === "object")
    .sort((a, b) => String(a.id ?? "").localeCompare(String(b.id ?? "")));

  const latestWellness =
    wellnessList.find((w) => w.id === targetDateStr) ??
    (wellnessList.length > 0 ? wellnessList[wellnessList.length - 1] : null);

  const hrvHistory7d = wellnessList
    .map((w) => clampFinite(w.hrv, 0, 500, null))
    .filter((v) => v !== null && v > 0)
    .slice(-7);

  const rawHrvToday = clampFinite(latestWellness?.hrv, 0, 500, null);
  const hrvToday =
    rawHrvToday !== null && rawHrvToday > 0
      ? rawHrvToday
      : hrvHistory7d.length > 0
        ? hrvHistory7d[hrvHistory7d.length - 1]
        : null;

  const sleepSecs = clampFinite(
    latestWellness?.sleepSecs ?? latestWellness?.sleep_secs,
    0,
    86400,
    null
  );
  const explicitSleepHours = clampFinite(
    latestWellness?.sleepHours ?? latestWellness?.sleep_hours,
    0,
    24,
    null
  );
  const sleepHours =
    sleepSecs !== null
      ? Math.round((sleepSecs / 3600) * 100) / 100
      : explicitSleepHours;

  const sleepScore = clampFinite(
    latestWellness?.sleepScore ?? latestWellness?.sleep_score,
    0,
    100,
    null
  );

  const ctl = clampFinite(latestWellness?.ctl, 0, 500, null);
  const atl = clampFinite(latestWellness?.atl, 0, 500, null);
  const rawTsb = clampFinite(latestWellness?.tsb, -200, 200, null);
  const tsb =
    rawTsb ??
    (ctl !== null && atl !== null
      ? clampFinite(Math.round((ctl - atl) * 10) / 10, -200, 200, null)
      : null);

  const activities = Array.isArray(activitiesRaw) ? activitiesRaw : [];
  const todayActivities = activities
    .filter((act) => {
      if (!act || typeof act !== "object") return false;
      const actDate = String(act.start_date_local ?? act.start_date ?? "").slice(
        0,
        10
      );
      return actDate === "" || actDate === targetDateStr;
    })
    .map(normalizeTodayActivity)
    .filter(Boolean);

  return {
    dateStr: targetDateStr,
    wellness: {
      hrvToday,
      hrvHistory7d,
      sleepHours,
      sleepScore,
      ctl,
      atl,
      tsb,
    },
    todayActivities,
  };
}

/**
 * Normalise une chaîne pour obtenir un slug ASCII sûr dans l'`external_id`.
 * @param {unknown} value
 * @param {string} [fallback="session"]
 * @returns {string}
 */
function slugifySegment(value, fallback = "session") {
  const raw = typeof value === "string" ? value : String(value ?? "");
  const ascii = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return ascii || fallback;
}

/**
 * Sérialise de manière canonique (clés triées) une valeur JSON pour hachage déterministe.
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => k !== "external_id" && value[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(",")}}`;
}

/**
 * Calcule un hash hexadécimal FNV-1a 32-bit déterministe (8 caractères).
 * @param {string} input
 * @returns {string}
 */
function fnv1aHex(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Génère un `external_id` idempotent au format `webmental-YYYY-MM-DD-<type>-<hash>`.
 * @param {Record<string, any>} [sessionPayload={}]
 * @returns {string}
 */
export function buildDeterministicExternalId(sessionPayload = {}) {
  const payload =
    sessionPayload && typeof sessionPayload === "object" ? sessionPayload : {};

  const rawDateCandidate =
    payload.dateStr ??
    payload.date ??
    payload.start_date_local ??
    payload.startDateLocal ??
    payload.timestamp ??
    "";
  let dateYmd = "";
  if (typeof rawDateCandidate === "string" && DATE_YMD_PATTERN.test(rawDateCandidate.trim().slice(0, 10))) {
    dateYmd = rawDateCandidate.trim().slice(0, 10);
  } else if (rawDateCandidate instanceof Date && !Number.isNaN(rawDateCandidate.getTime())) {
    dateYmd = formatLocalYmd(rawDateCandidate);
  } else {
    dateYmd = formatLocalYmd(new Date());
  }

  const rawType =
    payload.contextId ??
    payload.protocolId ??
    payload.MentalProtocol ??
    payload.mentalProtocol ??
    payload.sessionType ??
    payload.type ??
    "session";
  const safeType = slugifySegment(rawType, "session");

  const canonical = canonicalJson({
    dateYmd,
    type: safeType,
    title: payload.title ?? payload.name ?? "",
    protocol: payload.protocolId ?? payload.MentalProtocol ?? payload.mentalProtocol ?? "",
    contextId: payload.contextId ?? "",
    durationSec: payload.durationSec ?? payload.elapsed_time ?? payload.elapsedSec ?? null,
    mentalLoad: payload.mentalLoad ?? payload.MentalLoad ?? null,
    rpe: payload.rpe ?? payload.icu_rpe ?? null,
    cues: payload.cues ?? payload.steps ?? payload.items ?? null,
    notes: payload.notes ?? payload.description ?? "",
  });

  const hash = fnv1aHex(canonical);
  return `webmental-${dateYmd}-${safeType}-${hash}`;
}

/**
 * Construit le payload Intervals.icu d'une séance de préparation mentale.
 * @param {Record<string, any>} [sessionPayload={}]
 * @returns {Record<string, any>}
 */
export function buildMentalActivityPayload(sessionPayload = {}) {
  const src =
    sessionPayload && typeof sessionPayload === "object" ? sessionPayload : {};

  let safeDate = new Date();
  const rawTs = src.start_date_local ?? src.startDateLocal ?? src.timestamp;
  if (rawTs instanceof Date && !Number.isNaN(rawTs.getTime())) {
    safeDate = rawTs;
  } else if (typeof rawTs === "string" && rawTs.trim()) {
    const parsed = new Date(rawTs.trim());
    if (!Number.isNaN(parsed.getTime())) {
      safeDate = parsed;
    }
  } else if (typeof src.dateStr === "string" && DATE_YMD_PATTERN.test(src.dateStr.trim())) {
    const [y, m, d] = src.dateStr.trim().split("-").map(Number);
    safeDate = new Date(y, m - 1, d, 9, 0, 0);
  }

  const durationSec = Math.max(
    60,
    Math.round(
      Number(
        src.elapsed_time ??
          src.elapsedSec ??
          src.durationSec ??
          (Number.isFinite(Number(src.durationMin)) ? Number(src.durationMin) * 60 : 600)
      ) || 600
    )
  );

  const mentalProtocol =
    sanitizeText(
      src.MentalProtocol ??
        src.mentalProtocol ??
        src.protocolId ??
        src.contextId ??
        "pre_comp",
      64
    ) || "pre_comp";

  const rpe = clampFinite(src.rpe ?? src.icu_rpe, 1, 10, 3);
  const mentalLoad =
    clampFinite(src.MentalLoad ?? src.mentalLoad ?? src.icu_training_load, 0, 500, null) ??
    Math.round((durationSec / 60) * rpe * 0.4);

  const externalId =
    sanitizeText(src.external_id, 96) || buildDeterministicExternalId(src);

  const activityType =
    src.type === "Note" || src.intervalsType === "Note" ? "Note" : "Workout";

  const name =
    sanitizeText(src.name ?? src.title ?? `WebMental — ${mentalProtocol}`, 120) ||
    "WebMental — Préparation mentale";

  const cues = Array.isArray(src.cues)
    ? src.cues.map((c) => sanitizeText(c, 120)).filter(Boolean)
    : [];
  const notes = sanitizeText(src.notes ?? src.rationale ?? "", 240);

  const descLines = [
    `WebMental (${mentalProtocol})`,
    cues.length > 0 ? `Axes : ${cues.slice(0, 5).join(" · ")}` : "",
    `MentalLoad : ${mentalLoad} AU · RPE : ${rpe}/10`,
    notes ? `Notes : ${notes}` : "",
  ].filter(Boolean);

  return {
    external_id: externalId,
    name,
    type: activityType,
    start_date_local:
      typeof src.start_date_local === "string" && src.start_date_local.trim()
        ? sanitizeText(src.start_date_local, 32)
        : formatLocalIsoDateTime(safeDate),
    elapsed_time: durationSec,
    moving_time: durationSec,
    icu_rpe: rpe,
    icu_training_load: mentalLoad,
    description: sanitizeText(src.description, 500) || descLines.join("\n"),
    MentalLoad: mentalLoad,
    MentalProtocol: mentalProtocol,
  };
}

/**
 * Envoie un payload mental déjà construit vers Intervals.icu (sans passer par l'outbox).
 * @param {object} params
 * @returns {Promise<any>}
 */
async function sendMentalPayloadToIntervals({
  athleteId,
  apiKey,
  payload,
  fetchImpl = globalThis.fetch,
  maxRetries = 2,
  baseDelayMs = 250,
  jitterMaxMs,
}) {
  const aid = normalizeAthleteId(athleteId);
  const authHeader = buildBasicAuthHeader(apiKey);

  const reqBase = {
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    fetchImpl,
    baseDelayMs,
    jitterMaxMs,
    secretToRedact: apiKey,
  };

  const created = await fetchJsonWithBackoff(
    `${INTERVALS_BASE_URL}/athlete/${aid}/activities/manual`,
    {
      ...reqBase,
      method: "POST",
      body: JSON.stringify(payload),
    },
    maxRetries
  );

  if (
    created?.id !== undefined &&
    created?.id !== null &&
    String(created.id).trim() !== ""
  ) {
    try {
      await fetchJsonWithBackoff(
        `${INTERVALS_BASE_URL}/activity/${encodeURIComponent(String(created.id))}`,
        {
          ...reqBase,
          method: "PUT",
          body: JSON.stringify({
            icu_training_load: payload.icu_training_load,
            MentalLoad: payload.MentalLoad,
            MentalProtocol: payload.MentalProtocol,
          }),
        },
        maxRetries
      );
    } catch {
      // Ne pas masquer une création déjà réussie si le PUT des champs custom échoue
    }
  }

  return created;
}

/**
 * Publie une séance mentale vers Intervals.icu avec `external_id` idempotent.
 * En cas d'échec réseau/HTTP ou hors-ligne et si `enqueueOnFailure` est vrai,
 * met en file via `enqueueOutbox(...)` et retourne `{ queued: true, externalId }`.
 *
 * @param {Record<string, any>} sessionPayload
 * @param {object} [options={}]
 * @param {string | number} [options.athleteId]
 * @param {string} [options.apiKey]
 * @param {typeof globalThis.fetch} [options.fetchImpl=globalThis.fetch]
 * @param {boolean} [options.enqueueOnFailure=true]
 * @param {number} [options.maxRetries=2]
 * @param {number} [options.baseDelayMs=250]
 * @param {number} [options.jitterMaxMs]
 * @param {{ enqueueOutbox: Function }} [options.outboxImpl]
 * @returns {Promise<{ ok: boolean, queued: boolean, externalId: string, activity?: any, payload: Record<string, any>, reason?: string }>}
 */
export async function pushMentalSessionToIntervals(
  sessionPayload,
  {
    athleteId,
    apiKey,
    fetchImpl = globalThis.fetch,
    enqueueOnFailure = true,
    maxRetries = 2,
    baseDelayMs = 250,
    jitterMaxMs,
    outboxImpl = { enqueueOutbox },
  } = {}
) {
  const payload = buildMentalActivityPayload(sessionPayload);
  const externalId = payload.external_id;
  const creds = resolveCredentials({ athleteId, apiKey });

  const isOffline =
    typeof globalThis?.navigator !== "undefined" &&
    globalThis.navigator?.onLine === false;

  if (!creds.apiKey || isOffline) {
    const reason = isOffline
      ? "Mode hors-ligne : séance mentale mise en file d'attente."
      : "Clé API Intervals.icu absente : séance mentale mise en file d'attente.";
    if (!enqueueOnFailure) {
      throw new Error(reason);
    }
    await outboxImpl.enqueueOutbox(payload);
    return {
      ok: false,
      queued: true,
      externalId,
      payload,
      reason,
    };
  }

  try {
    const created = await sendMentalPayloadToIntervals({
      athleteId: creds.athleteId,
      apiKey: creds.apiKey,
      payload,
      fetchImpl,
      maxRetries,
      baseDelayMs,
      jitterMaxMs,
    });
    return {
      ok: true,
      queued: false,
      externalId,
      activity: created,
      payload,
    };
  } catch (err) {
    const safeReason = sanitizeErrorMessage(err, creds.apiKey);
    if (!enqueueOnFailure) {
      throw new Error(safeReason);
    }
    await outboxImpl.enqueueOutbox(payload);
    return {
      ok: false,
      queued: true,
      externalId,
      payload,
      reason: safeReason,
    };
  }
}

/**
 * Vide la file d'attente Outbox en renvoyant chaque séance mentale vers Intervals.icu.
 * @param {object} [options={}]
 */
export async function flushPendingMentalSessions({
  athleteId,
  apiKey,
  fetchImpl = globalThis.fetch,
  outboxImpl = { flushOutbox },
  maxRetries = 2,
  baseDelayMs = 250,
  jitterMaxMs,
} = {}) {
  const creds = resolveCredentials({ athleteId, apiKey });
  if (!creds.apiKey) {
    throw new Error("Clé API Intervals.icu manquante dans le coffre-fort.");
  }

  return outboxImpl.flushOutbox(async (payload) =>
    sendMentalPayloadToIntervals({
      athleteId: creds.athleteId,
      apiKey: creds.apiKey,
      payload,
      fetchImpl,
      maxRetries,
      baseDelayMs,
      jitterMaxMs,
    })
  );
}

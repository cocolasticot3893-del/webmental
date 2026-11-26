import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  fetchMentalContext,
  pushMentalSessionToIntervals,
  buildDeterministicExternalId,
} from "../intervalsClient.js";
import { createOutbox } from "../outbox.js";
import { generateMentalCoachingWithGemini } from "../geminiClient.js";

/** Construit un objet Response minimal compatible fetch pour les mocks. */
function makeMockResponse({ ok = true, status = 200, body = "", headers = {} } = {}) {
  const rawBody = typeof body === "string" ? body : JSON.stringify(body);
  const headerMap = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  return {
    ok,
    status,
    headers: {
      get: (name) => headerMap.get(String(name).toLowerCase()) ?? null,
    },
    text: async () => rawBody,
    json: async () => JSON.parse(rawBody),
  };
}

describe("Connecteurs externes (intervalsClient.js & geminiClient.js)", () => {
  describe("intervalsClient.js", () => {
    it("fetchMentalContext parse le wellness 7 jours et normalise les activités du jour", async () => {
      const calls = [];
      const fakeKey = "fictive-intervals-key-001";
      const expectedAuth = `Basic ${Buffer.from(`API_KEY:${fakeKey}`).toString("base64")}`;

      const fetchMock = async (url, init) => {
        calls.push({ url, init });
        if (url.includes("/wellness?")) {
          return makeMockResponse({
            status: 200,
            body: [
              { id: "2026-11-26", hrv: 64, sleepSecs: 28800, sleepScore: 86, ctl: 72, atl: 64 },
              { id: "2026-11-20", hrv: 55 },
              { id: "2026-11-22", hrv: 58 },
              { id: "2026-11-24", hrv: 60 },
            ],
          });
        }
        if (url.includes("/activities?")) {
          return makeMockResponse({
            status: 200,
            body: [
              {
                id: "act-day-1",
                type: "VirtualRide",
                name: "Bloc Seuil VO2",
                start_date_local: "2026-11-26T08:00:00",
                elapsed_time: 3600,
                icu_training_load: 85,
                icu_rpe: 7,
                icu_intensity: 88,
              },
              {
                id: "act-other-day",
                type: "Run",
                name: "Footing veille",
                start_date_local: "2026-11-25T17:00:00",
                elapsed_time: 2400,
                icu_training_load: 40,
              },
            ],
          });
        }
        throw new Error(`URL inattendue : ${url}`);
      };

      const ctx = await fetchMentalContext({
        athleteId: "i12345",
        apiKey: fakeKey,
        dateStr: "2026-11-26",
        fetchImpl: fetchMock,
      });

      assert.equal(calls.length, 2);
      assert.ok(calls[0].url.includes("oldest=2026-11-20&newest=2026-11-26"));
      assert.equal(calls[0].init.headers.Authorization, expectedAuth);

      assert.equal(ctx.dateStr, "2026-11-26");
      assert.equal(ctx.wellness.hrvToday, 64);
      assert.deepEqual(ctx.wellness.hrvHistory7d, [55, 58, 60, 64]);
      assert.equal(ctx.wellness.sleepHours, 8);
      assert.equal(ctx.wellness.sleepScore, 86);
      assert.equal(ctx.wellness.ctl, 72);
      assert.equal(ctx.wellness.atl, 64);
      assert.equal(ctx.wellness.tsb, 8);

      assert.equal(ctx.todayActivities.length, 1);
      assert.equal(ctx.todayActivities[0].id, "act-day-1");
      assert.equal(ctx.todayActivities[0].type, "ride");
      assert.equal(ctx.todayActivities[0].tss, 85);
      assert.equal(ctx.todayActivities[0].intense, true);
    });

    it("n'expose jamais la clé API ni le jeton Basic lors d'erreurs HTTP 401 ou 500", async () => {
      const secretApiKey = "SECRET-FICTIF-API-KEY-987654";
      const basicToken = Buffer.from(`API_KEY:${secretApiKey}`).toString("base64");

      for (const status of [401, 500]) {
        const leakingFetch = async () =>
          makeMockResponse({
            ok: false,
            status,
            body: `Unauthorized: key=${secretApiKey} header=Basic ${basicToken}`,
          });

        await assert.rejects(
          () =>
            fetchMentalContext({
              athleteId: "i999",
              apiKey: secretApiKey,
              dateStr: "2026-11-26",
              fetchImpl: leakingFetch,
              maxRetries: status === 500 ? 1 : 0,
              baseDelayMs: 1,
              jitterMaxMs: 0,
            }),
          (err) => {
            assert.ok(err instanceof Error);
            assert.ok(
              !err.message.includes(secretApiKey),
              `La clé API a fuité dans l'erreur HTTP ${status}`
            );
            assert.ok(
              !err.message.includes(basicToken),
              `Le jeton Basic a fuité dans l'erreur HTTP ${status}`
            );
            return true;
          }
        );
      }
    });

    it("pushMentalSessionToIntervals réussit en ligne et bascule vers l'outbox en cas d'échec ou hors-ligne", async () => {
      const sessionSample = {
        dateStr: "2026-11-26",
        contextId: "pre_comp",
        protocolId: "pre_comp_pettlep_3m",
        title: "Préparation CLM",
        durationSec: 180,
        mentalLoad: 14,
        rpe: 4,
        cues: ["Épaules basses", "Respiration fluide"],
      };

      // 1. Succès réseau (POST + PUT)
      const endpoints = [];
      const successFetch = async (url, init) => {
        endpoints.push({ method: init.method, url, body: JSON.parse(init.body) });
        if (init.method === "POST") {
          return makeMockResponse({ status: 200, body: { id: "icu_act_42" } });
        }
        return makeMockResponse({ status: 200, body: { id: "icu_act_42" } });
      };

      const onlineRes = await pushMentalSessionToIntervals(sessionSample, {
        athleteId: "i12345",
        apiKey: "fake-key-ok",
        fetchImpl: successFetch,
      });

      assert.equal(onlineRes.ok, true);
      assert.equal(onlineRes.queued, false);
      assert.equal(onlineRes.activity.id, "icu_act_42");
      assert.equal(onlineRes.payload.MentalLoad, 14);
      assert.equal(onlineRes.payload.MentalProtocol, "pre_comp_pettlep_3m");
      assert.equal(endpoints[0].method, "POST");
      assert.equal(endpoints[1].method, "PUT");

      // 2. Échec HTTP 500 -> bascule automatique dans une outbox isolée (queued: true)
      const isolatedOutbox = createOutbox({
        dbName: "webmental_test_outbox",
        fallbackStorageKey: "WEBM_TEST_OUTBOX_V1",
      });
      const secretKey = "super-secret-push-key";
      const failingFetch = async () =>
        makeMockResponse({
          ok: false,
          status: 500,
          body: `Erreur serveur interne avec ${secretKey}`,
        });

      const queuedOnFailure = await pushMentalSessionToIntervals(sessionSample, {
        athleteId: "i12345",
        apiKey: secretKey,
        fetchImpl: failingFetch,
        maxRetries: 1,
        baseDelayMs: 1,
        jitterMaxMs: 0,
        outboxImpl: isolatedOutbox,
      });

      assert.equal(queuedOnFailure.ok, false);
      assert.equal(queuedOnFailure.queued, true);
      assert.equal(queuedOnFailure.externalId, onlineRes.externalId);
      assert.ok(!queuedOnFailure.reason.includes(secretKey));
      assert.equal(await isolatedOutbox.countOutbox(), 1);
      const pending = await isolatedOutbox.listOutbox();
      assert.equal(pending[0].external_id, queuedOnFailure.externalId);

      // 3. Rejet réseau transitoire (hors-ligne) -> mise en file automatique
      const offlineErrorFetch = async () => {
        throw new TypeError("Failed to fetch");
      };
      const queuedOnNetworkErr = await pushMentalSessionToIntervals(
        { ...sessionSample, title: "Séance réseau coupé" },
        {
          athleteId: "i12345",
          apiKey: secretKey,
          fetchImpl: offlineErrorFetch,
          maxRetries: 0,
          baseDelayMs: 1,
          jitterMaxMs: 0,
          outboxImpl: isolatedOutbox,
        }
      );
      assert.equal(queuedOnNetworkErr.ok, false);
      assert.equal(queuedOnNetworkErr.queued, true);
      assert.equal(await isolatedOutbox.countOutbox(), 2);

      // 4. Absence de clé -> mise en file immédiate
      const queuedOffline = await pushMentalSessionToIntervals(
        { ...sessionSample, title: "Séance hors-ligne" },
        {
          athleteId: "i12345",
          apiKey: "",
          outboxImpl: isolatedOutbox,
        }
      );
      assert.equal(queuedOffline.ok, false);
      assert.equal(queuedOffline.queued, true);
      assert.equal(await isolatedOutbox.countOutbox(), 3);
    });

    it("buildDeterministicExternalId est déterministe et invariant à l'ordre des clés", () => {
      const id1 = buildDeterministicExternalId({
        dateStr: "2026-11-26",
        contextId: "pre_comp",
        protocolId: "pre_comp_pettlep_3m",
        title: "Test Idempotence",
        durationSec: 180,
        mentalLoad: 12,
      });

      const id2 = buildDeterministicExternalId({
        mentalLoad: 12,
        durationSec: 180,
        title: "Test Idempotence",
        protocolId: "pre_comp_pettlep_3m",
        contextId: "pre_comp",
        dateStr: "2026-11-26",
      });

      const idModified = buildDeterministicExternalId({
        dateStr: "2026-11-26",
        contextId: "pre_comp",
        protocolId: "pre_comp_pettlep_3m",
        title: "Test Idempotence",
        durationSec: 180,
        mentalLoad: 15,
      });

      assert.equal(id1, id2);
      assert.match(id1, /^webmental-2026-11-26-pre_comp-[0-9a-f]{8}$/);
      assert.notEqual(id1, idModified);
    });
  });

  describe("geminiClient.js", () => {
    const baseContext = {
      contextId: "pre_comp",
      readiness: { score: 82, state: "optimal", parts: { mentalFatigue: 3 } },
      todayActivities: [{ type: "ride", intensity: "moderate", durationSec: 3600 }],
      customGoal: "Tenir la cadence cible sur les 10 premières minutes",
      apiKey: "fake-gemini-key-test",
    };

    const validLlmPayload = {
      protocolId: "pre_comp_pettlep_3m",
      pettlepScript: {
        sport: "ride",
        taskName: "Départ rapide contrôlé",
        durationSec: 180,
        arousalState: "optimal",
        physical: "Mains posées avec souplesse sur les cocottes, trapèzes relâchés.",
        environment: "Ligne de départ matinale, air frais, revêtement sec.",
        task: "Maintenir un pédalage rond à 92 rpm dès le premier virage.",
        timing: "Déroulement strictement en temps réel 1:1 sans accélération mentale.",
        learning: "Intégration de la fluidité travaillée sur les derniers départs.",
        emotion: "Calme alerte et détermination tranquille.",
        perspective: "Vue interne à la première personne, regard projeté à 20 mètres.",
      },
      ifThenPlans: [
        {
          id: "if_then_gemini_01",
          triggerCategory: "pacing",
          ifTrigger: "SI je dépasse la zone cible dans les 3 premières minutes",
          thenAction: "ALORS j'allonge l'expiration et je stabilise la cadence à 90 rpm",
          selfTalkType: "instructional",
          cueWord: "CADENCE",
        },
      ],
      selfTalkCues: {
        instructional: "Épaules basses, cadence fluide à 92 rpm.",
        motivational: "Je pilote mon effort avec lucidité du début à la fin.",
      },
      rationale: "Script PETTLEP personnalisé pour un départ optimal sans sur-activation.",
    };

    it("retourne le coaching validé lors d'une réponse Gemini JSON conforme (en ignorant les blocs thought)", async () => {
      let capturedUrl = "";
      let capturedHeaders = {};

      const fetchMock = async (url, init) => {
        capturedUrl = url;
        capturedHeaders = init.headers;
        return makeMockResponse({
          status: 200,
          body: {
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: "Réflexion interne ignorée" },
                    { text: JSON.stringify(validLlmPayload) },
                  ],
                },
              },
            ],
          },
        });
      };

      const session = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: fetchMock,
      });

      assert.ok(!capturedUrl.includes(baseContext.apiKey), "La clé API ne doit pas figurer dans l'URL");
      assert.equal(capturedHeaders["x-goog-api-key"], baseContext.apiKey);
      assert.equal(session.source, "llm-validated");
      assert.equal(session.protocolId, "pre_comp_pettlep_3m");
      assert.equal(
        session.pettlepScript.physical,
        validLlmPayload.pettlepScript.physical
      );
      assert.equal(session.ifThenPlans.length, 1);
      assert.equal(session.selfTalkCues.instructional, validLlmPayload.selfTalkCues.instructional);
    });

    it("bascule sans exception sur fallbackSession (source: 'deterministic-fallback') en cas d'erreur HTTP, timeout, JSON invalide, protocolId inconnu ou injection HTML", async () => {
      // 1. Erreur HTTP 503
      const httpErrRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: async () =>
          makeMockResponse({ ok: false, status: 503, body: "Service indisponible" }),
      });
      assert.equal(httpErrRes.source, "deterministic-fallback");
      assert.equal(httpErrRes.protocolId, "pre_comp_pettlep_3m");

      // 2. Timeout réel (AbortController -> AbortError)
      const timeoutFetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => {
              const abortErr = new Error("Délai dépassé");
              abortErr.name = "AbortError";
              reject(abortErr);
            },
            { once: true }
          );
        });

      const timeoutRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        timeoutMs: 50,
        fetchImpl: timeoutFetch,
      });
      assert.equal(timeoutRes.source, "deterministic-fallback");

      // 3. JSON invalide
      const badJsonRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: async () =>
          makeMockResponse({
            status: 200,
            body: {
              candidates: [{ content: { parts: [{ text: "{json: invalide..." }] } }],
            },
          }),
      });
      assert.equal(badJsonRes.source, "deterministic-fallback");

      // 4. protocolId inexistant / halluciné par le LLM
      const unknownProtocolPayload = {
        ...validLlmPayload,
        protocolId: "protocole_hallucine_999",
      };
      const unknownProtoRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: async () =>
          makeMockResponse({
            status: 200,
            body: {
              candidates: [
                { content: { parts: [{ text: JSON.stringify(unknownProtocolPayload) }] } },
              ],
            },
          }),
      });
      assert.equal(unknownProtoRes.source, "deterministic-fallback");
      assert.equal(unknownProtoRes.protocolId, "pre_comp_pettlep_3m");

      // 5a. Injection HTML pure vidant un champ obligatoire -> repli complet sur fallbackSession
      const pureScriptInjection = {
        ...validLlmPayload,
        pettlepScript: {
          ...validLlmPayload.pettlepScript,
          physical: "<script>alert('xss')</script>",
        },
      };
      const scriptFallbackRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: async () =>
          makeMockResponse({
            status: 200,
            body: {
              candidates: [
                { content: { parts: [{ text: JSON.stringify(pureScriptInjection) }] } },
              ],
            },
          }),
      });
      assert.equal(scriptFallbackRes.source, "deterministic-fallback");
      assert.ok(!JSON.stringify(scriptFallbackRes).includes("<script"));

      // 5b. Injection HTML embarquée dans une chaîne valide -> balises HTML neutralisées
      const mixedHtmlInjection = {
        ...validLlmPayload,
        rationale: "Consigne <b>sûre</b> <img src=x onerror=alert(1)> validée.",
      };
      const sanitizedRes = await generateMentalCoachingWithGemini({
        ...baseContext,
        fetchImpl: async () =>
          makeMockResponse({
            status: 200,
            body: {
              candidates: [
                { content: { parts: [{ text: JSON.stringify(mixedHtmlInjection) }] } },
              ],
            },
          }),
      });
      assert.ok(!sanitizedRes.rationale.includes("<img"));
      assert.ok(!sanitizedRes.rationale.includes("onerror"));
      assert.ok(!sanitizedRes.rationale.includes("<b>"));
    });
  });
});

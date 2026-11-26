import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  computeMentalReadiness,
  selectJitaiProtocol,
  buildPettlepScript,
  validateIfThenPlan,
  computeTransferMetrics,
} from "../engine.js";
import { PROTOCOLS_BY_ID } from "../catalog.js";

describe("Moteur symbolique et biométrique WebMental (engine.js)", () => {
  describe("computeMentalReadiness", () => {
    it("retourne l'état 'optimal' avec un z-score ln(rMSSD) positif et de bonnes métriques", () => {
      const readiness = computeMentalReadiness({
        hrvToday: 68,
        hrvHistory7d: [50, 52, 48, 51, 49, 50, 51],
        sleepHours: 8,
        sleepScore: 88,
        tsb: 8,
        subjectiveArousal: 5.5,
        mentalFatigue: 2,
      });

      assert.equal(readiness.state, "optimal");
      assert.ok(readiness.parts.hrvZScore > 0, "Le z-score ln(rMSSD) doit être positif");
      assert.ok(readiness.score >= 70 && readiness.score <= 100);
      assert.equal(Number.isInteger(readiness.score), true);
      assert.equal(readiness.parts.mentalFatigue, 2);
      assert.equal(readiness.parts.subjectiveArousal, 5.5);
    });

    it("détecte l'état 'cns_fatigued' lors d'une chute de VFC couplée à mentalFatigue >= 8", () => {
      const readiness = computeMentalReadiness({
        hrvToday: 26,
        hrvHistory7d: [60, 62, 58, 61, 59, 60, 63],
        sleepHours: 5.5,
        sleepScore: 55,
        tsb: -18,
        subjectiveArousal: 5,
        mentalFatigue: 8,
      });

      assert.equal(readiness.state, "cns_fatigued");
      assert.ok(readiness.parts.hrvZScore <= -1.5);
      assert.ok(readiness.score < 50);
    });

    it("force l'état 'cns_fatigued' dès que mentalFatigue >= 8 même avec VFC stable", () => {
      const readiness = computeMentalReadiness({
        hrvToday: 52,
        hrvHistory7d: [50, 51, 52, 50, 51, 52, 50],
        sleepHours: 8,
        sleepScore: 85,
        tsb: 5,
        subjectiveArousal: 5.5,
        mentalFatigue: 8,
      });

      assert.equal(readiness.state, "cns_fatigued");
    });

    it("détecte les états 'over_aroused' et 'under_aroused' selon l'éveil subjectif", () => {
      const base = {
        hrvToday: 52,
        hrvHistory7d: [50, 51, 52, 50, 51, 52, 50],
        sleepHours: 7.5,
        sleepScore: 82,
        tsb: 5,
        mentalFatigue: 3,
      };

      const over = computeMentalReadiness({ ...base, subjectiveArousal: 8.5 });
      const under = computeMentalReadiness({ ...base, subjectiveArousal: 2.5 });

      assert.equal(over.state, "over_aroused");
      assert.equal(under.state, "under_aroused");
    });

    it("gère proprement les valeurs manquantes ou aberrantes sans produire de NaN", () => {
      const readiness = computeMentalReadiness({
        hrvToday: NaN,
        hrvHistory7d: [-10, 0, NaN],
        sleepHours: undefined,
        sleepScore: null,
        tsb: NaN,
        subjectiveArousal: 99,
        mentalFatigue: -5,
      });

      assert.equal(Number.isFinite(readiness.score), true);
      assert.ok(readiness.score >= 0 && readiness.score <= 100);
      assert.equal(readiness.parts.hrvZScore, 0);
      assert.equal(readiness.parts.subjectiveArousal, 10);
      assert.equal(readiness.parts.mentalFatigue, 1);
    });
  });

  describe("selectJitaiProtocol", () => {
    it("sélectionne le protocole et le mode BET nominaux selon le contexte et l'éveil", () => {
      const optimal = { score: 84, state: "optimal", parts: { mentalFatigue: 3 } };
      const under = { score: 74, state: "under_aroused", parts: { mentalFatigue: 3 } };
      const over = { score: 70, state: "over_aroused", parts: { mentalFatigue: 4 } };

      const preCompOpt = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: optimal,
        durationMaxMin: 10,
      });
      assert.equal(preCompOpt.protocol.id, "pre_comp_pettlep_3m");
      assert.equal(preCompOpt.recommendedBetMode, "mixed");
      assert.equal(preCompOpt.warnings.length, 0);

      const preCompUnder = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: under,
        durationMaxMin: 10,
      });
      assert.equal(preCompUnder.protocol.id, "pre_comp_activation_2m");
      assert.equal(preCompUnder.recommendedBetMode, "stroop");

      const preCompOver = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: over,
        durationMaxMin: 10,
      });
      assert.equal(preCompOver.recommendedBetMode, "gonogo");

      const focusLock = selectJitaiProtocol({
        contextId: "focus_lock",
        readiness: optimal,
        durationMaxMin: 5,
      });
      assert.equal(focusLock.protocol.id, "focus_lock_quiet_eye_2m");
      assert.equal(focusLock.recommendedBetMode, "stroop");

      const postFail = selectJitaiProtocol({
        contextId: "post_fail",
        readiness: optimal,
        durationMaxMin: 10,
      });
      assert.equal(postFail.protocol.id, "post_fail_debrief_4m");
      assert.equal(postFail.recommendedBetMode, "gonogo");

      const inCrisis = selectJitaiProtocol({
        contextId: "in_crisis",
        readiness: optimal,
        durationMaxMin: 5,
      });
      assert.equal(inCrisis.protocol.id, "in_crisis_mac_reset_90s");
      assert.equal(inCrisis.recommendedBetMode, "none");

      const cnsDecomp = selectJitaiProtocol({
        contextId: "cns_decomp",
        readiness: optimal,
        durationMaxMin: 15,
      });
      assert.equal(cnsDecomp.protocol.id, "cns_decomp_nsdr_10m");
      assert.equal(cnsDecomp.recommendedBetMode, "none");
    });

    it("active le garde-fou CNS : bascule vers cns_decomp, interdit le BET et émet des alertes si state === 'cns_fatigued'", () => {
      const cnsFatigued = { score: 35, state: "cns_fatigued", parts: { mentalFatigue: 7 } };

      const res15m = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: cnsFatigued,
        durationMaxMin: 15,
      });
      assert.equal(res15m.recommendedBetMode, "none");
      assert.equal(res15m.protocol.context, "cns_decomp");
      assert.equal(res15m.protocol.id, PROTOCOLS_BY_ID.cns_decomp_nsdr_10m.id);
      assert.ok(res15m.warnings.length > 0);

      const res20m = selectJitaiProtocol({
        contextId: "focus_lock",
        readiness: cnsFatigued,
        durationMaxMin: 20,
      });
      assert.equal(res20m.recommendedBetMode, "none");
      assert.equal(res20m.protocol.context, "cns_decomp");
      assert.equal(res20m.protocol.id, PROTOCOLS_BY_ID.cns_decomp_nsdr_20m.id);
      assert.ok(res20m.warnings.length > 0);
    });

    it("active le garde-fou CNS dès que mentalFatigue >= 8 et bascule sur in_crisis si fenêtre < 10 min", () => {
      const disguisedFatigue = {
        score: 72,
        state: "optimal",
        parts: { mentalFatigue: 8 },
      };

      const resShort = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: disguisedFatigue,
        durationMaxMin: 5,
      });

      assert.equal(resShort.recommendedBetMode, "none");
      assert.equal(resShort.protocol.context, "in_crisis");
      assert.equal(resShort.protocol.id, PROTOCOLS_BY_ID.in_crisis_mac_reset_90s.id);
      assert.ok(resShort.warnings.length >= 2);
    });

    it("désactive le BET et avertit lorsque la charge physique du jour atteint >= 180 TSS", () => {
      const optimal = { score: 80, state: "optimal", parts: { mentalFatigue: 4 } };
      const res = selectJitaiProtocol({
        contextId: "pre_comp",
        readiness: optimal,
        todayActivities: [{ icu_training_load: 110 }, { tss: 75 }],
        durationMaxMin: 10,
      });

      assert.equal(res.recommendedBetMode, "none");
      assert.ok(res.warnings.length > 0);
    });
  });

  describe("buildPettlepScript", () => {
    it("contient les 7 piliers PETTLEP non vides et une somme de phases égale à durationSec", () => {
      const requiredPillars = [
        "physical",
        "environment",
        "task",
        "timing",
        "learning",
        "emotion",
        "perspective",
      ];

      for (const durationSec of [30, 90, 180, 240, 333]) {
        const script = buildPettlepScript({
          sport: "ride",
          taskName: "Contre-la-montre 20 km",
          durationSec,
          arousalState: "over_aroused",
        });

        for (const pillar of requiredPillars) {
          assert.equal(typeof script[pillar], "string");
          assert.ok(script[pillar].trim().length > 0, `Pilier '${pillar}' vide`);
        }

        assert.equal(script.durationSec, durationSec);
        assert.equal(script.realTimePhases.length, 4);
        const phaseSum = script.realTimePhases.reduce(
          (sum, phase) => sum + phase.durationSec,
          0
        );
        assert.equal(
          phaseSum,
          script.durationSec,
          `La somme des phases (${phaseSum}) doit égaler durationSec (${script.durationSec})`
        );
      }
    });

    it("nettoie les balises HTML des champs personnalisés et applique le fallback sport", () => {
      const script = buildPettlepScript({
        sport: "triathlon_inconnu",
        taskName: "<b>Bloc seuil</b>",
        durationSec: 120,
        customFields: {
          physical: "<script>alert(1)</script>Posture gainée",
        },
      });

      assert.equal(script.sport, "default");
      assert.equal(script.taskName, "Bloc seuil");
      assert.ok(!script.physical.includes("<script>"));
      assert.ok(script.physical.includes("Posture gainée"));
    });
  });

  describe("validateIfThenPlan", () => {
    it("accepte et normalise un plan Si-Alors valide", () => {
      const result = validateIfThenPlan({
        id: "plan_seuil_01",
        triggerCategory: "pacing",
        ifTrigger: "SI ma puissance dépasse 105 % FTP en bosse",
        thenAction: "ALORS je relâche les trapèzes et j'expire sur 5 secondes",
        selfTalkType: "instructional",
        cueWord: "CADENCE",
        executedCount: 2.9,
      });

      assert.equal(result.valid, true);
      assert.equal(result.plan.id, "plan_seuil_01");
      assert.equal(result.plan.selfTalkType, "instructional");
      assert.equal(result.plan.executedCount, 2);
    });

    it("rejette un objet vide, un type non-objet ou un selfTalkType invalide", () => {
      const emptyCheck = validateIfThenPlan({});
      assert.equal(emptyCheck.valid, false);
      assert.ok(emptyCheck.errors.length >= 5);

      const nullCheck = validateIfThenPlan(null);
      assert.equal(nullCheck.valid, false);

      const invalidSelfTalk = validateIfThenPlan({
        id: "plan_test",
        triggerCategory: "pain",
        ifTrigger: "SI les jambes brûlent fort",
        thenAction: "ALORS je garde un coup de pédale rond",
        selfTalkType: "agressif",
        cueWord: "ROND",
      });
      assert.equal(invalidSelfTalk.valid, false);
      assert.ok(
        invalidSelfTalk.errors.some((e) => e.includes("selfTalkType") || e.includes("self-talk"))
      );
    });
  });

  describe("computeTransferMetrics", () => {
    it("calcule fidèlement le ratio mental/physique, les taux Si-Alors et MAC ainsi que les métriques BET", () => {
      const debriefs = [
        {
          mentalLoad: 6,
          physicalLoad: 8,
          ifThenExecuted: true,
          macAccepted: true,
        },
        {
          mentalPhysicalRatio: 0.5,
          ifThenExecutedCount: 1,
          ifThenPlannedCount: 2,
          macAcceptanceScore: 8, // 8/10 -> 0.8
        },
      ];
      const bets = [
        { stroopCostMs: 85, fatigueSlopeMs: 22 },
        { stroopCostMs: 65, fatigueSlopeMs: 12 },
      ];

      const metrics = computeTransferMetrics(debriefs, bets);

      // Moyenne de (6/8 = 0.75) et 0.5 => 0.625 -> arrondi 0.63
      assert.equal(metrics.avgMentalPhysicalRatio, 0.63);
      // Moyenne de 1 et 0.5 => 0.75
      assert.equal(metrics.ifThenExecutionRate, 0.75);
      // Moyenne de 1 et 0.8 => 0.9
      assert.equal(metrics.macAcceptanceRate, 0.9);
      assert.equal(metrics.avgStroopCostMs, 75);
      assert.equal(metrics.avgFatigueSlopeMs, 17);
      assert.deepEqual(metrics.sampleCount, {
        debriefs: 2,
        betSessions: 2,
        total: 4,
      });
    });

    it("retourne des valeurs nulles/à zéro sans erreur sur des historiques vides", () => {
      const metrics = computeTransferMetrics([], []);
      assert.equal(metrics.avgMentalPhysicalRatio, 0);
      assert.equal(metrics.ifThenExecutionRate, 0);
      assert.equal(metrics.macAcceptanceRate, 0);
      assert.equal(metrics.avgStroopCostMs, 0);
      assert.equal(metrics.avgFatigueSlopeMs, 0);
      assert.equal(metrics.sampleCount.total, 0);
    });
  });
});

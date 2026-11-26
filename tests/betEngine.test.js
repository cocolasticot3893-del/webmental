import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  BET_MODES,
  BET_PLACEMENTS,
  STROOP_COLORS,
  generateBetTrial,
  scoreBetResponse,
  summarizeBetSession,
} from "../betEngine.js";
import {
  parseHeartRateMeasurement,
  computeRollingRmssd,
} from "../bleHr.js";

describe("Moteur Brain Endurance Training (betEngine.js) et ceinture BLE (bleHr.js)", () => {
  describe("generateBetTrial", () => {
    it("génère des essais Stroop cohérents (~75 % incongruents) et déterministes pour une graine fixe", () => {
      assert.deepEqual(BET_MODES, ["stroop", "gonogo", "mixed"]);
      assert.deepEqual(BET_PLACEMENTS, ["pre_workout", "inter_set", "post_workout"]);

      const total = 400;
      let incongruentCount = 0;

      for (let i = 0; i < total; i += 1) {
        const trial = generateBetTrial({ mode: "stroop", trialIndex: i, seed: 4242 });
        const replay = generateBetTrial({ mode: "stroop", trialIndex: i, seed: 4242 });

        assert.deepEqual(trial, replay, "Le générateur doit être strictement déterministe");
        assert.equal(trial.taskType, "stroop");
        assert.equal(trial.isNoGo, false);
        assert.equal(trial.timeoutMs, 2000);
        assert.equal(trial.displayColor, STROOP_COLORS[trial.expectedAction].hex);

        if (trial.isIncongruent) {
          incongruentCount += 1;
          assert.notEqual(trial.stimulusText, trial.expectedAction);
        } else {
          assert.equal(trial.stimulusText, trial.expectedAction);
        }
      }

      const ratio = incongruentCount / total;
      assert.ok(
        ratio >= 0.65 && ratio <= 0.85,
        `Proportion d'essais Stroop incongruents attendue ~0.75, obtenue : ${ratio}`
      );
    });

    it("génère des essais Go/No-Go cohérents (~80 % Go / ~20 % No-Go) et déterministes", () => {
      const total = 400;
      let noGoCount = 0;

      for (let i = 0; i < total; i += 1) {
        const trial = generateBetTrial({ mode: "gonogo", trialIndex: i, seed: 1337 });
        const replay = generateBetTrial({ mode: "gonogo", trialIndex: i, seed: 1337 });

        assert.deepEqual(trial, replay);
        assert.equal(trial.taskType, "gonogo");
        assert.equal(trial.timeoutMs, 1200);

        if (trial.isNoGo) {
          noGoCount += 1;
          assert.equal(trial.stimulusText, "STOP");
          assert.equal(trial.expectedAction, "NOGO");
        } else {
          assert.equal(trial.stimulusText, "GO");
          assert.equal(trial.expectedAction, "GO");
        }
      }

      const noGoRatio = noGoCount / total;
      assert.ok(
        noGoRatio >= 0.12 && noGoRatio <= 0.28,
        `Proportion de leurres No-Go attendue ~0.20, obtenue : ${noGoRatio}`
      );
    });

    it("alterne en mode 'mixed' par blocs de 5 essais Stroop puis 5 essais Go/No-Go", () => {
      for (let i = 0; i < 20; i += 1) {
        const trial = generateBetTrial({ mode: "mixed", trialIndex: i, seed: 99 });
        const expectedTask = Math.floor(i / 5) % 2 === 0 ? "stroop" : "gonogo";
        assert.equal(trial.taskType, expectedTask);
      }
    });

    it("lève une RangeError si le mode ou trialIndex est invalide", () => {
      assert.throws(() => generateBetTrial({ mode: "pvt" }), RangeError);
      assert.throws(() => generateBetTrial({ mode: "stroop", trialIndex: -1 }), RangeError);
    });
  });

  describe("scoreBetResponse", () => {
    it("évalue correctement réussite, erreur de commission, omission et anticipation (< 120 ms) sur Stroop", () => {
      const stroopTrial = {
        index: 0,
        taskType: "stroop",
        stimulusText: "ROUGE",
        displayColor: STROOP_COLORS.BLEU.hex,
        expectedAction: "BLEU",
        isIncongruent: true,
        isNoGo: false,
        timeoutMs: 2000,
      };

      const ok = scoreBetResponse({
        trial: stroopTrial,
        userAction: "BLEU",
        reactionTimeMs: 480,
      });
      assert.equal(ok.correct, true);
      assert.equal(ok.isCommissionError, false);
      assert.equal(ok.isOmissionError, false);
      assert.equal(ok.isAnticipation, false);

      const commission = scoreBetResponse({
        trial: stroopTrial,
        userAction: "ROUGE",
        reactionTimeMs: 390,
      });
      assert.equal(commission.correct, false);
      assert.equal(commission.isCommissionError, true);
      assert.equal(commission.isOmissionError, false);

      const omission = scoreBetResponse({
        trial: stroopTrial,
        userAction: null,
        reactionTimeMs: null,
      });
      assert.equal(omission.correct, false);
      assert.equal(omission.isOmissionError, true);
      assert.equal(omission.isCommissionError, false);

      const anticipation = scoreBetResponse({
        trial: stroopTrial,
        userAction: "BLEU",
        reactionTimeMs: 119,
      });
      assert.equal(anticipation.isAnticipation, true);

      const nonAnticipation = scoreBetResponse({
        trial: stroopTrial,
        userAction: "BLEU",
        reactionTimeMs: 120,
      });
      assert.equal(nonAnticipation.isAnticipation, false);
    });

    it("évalue correctement Go (omission/réussite) et No-Go (commission sur GO, inhibition réussie sur abstention)", () => {
      const goTrial = {
        index: 0,
        taskType: "gonogo",
        stimulusText: "GO",
        displayColor: STROOP_COLORS.VERT.hex,
        expectedAction: "GO",
        isIncongruent: false,
        isNoGo: false,
        timeoutMs: 1200,
      };
      const noGoTrial = {
        index: 1,
        taskType: "gonogo",
        stimulusText: "STOP",
        displayColor: STROOP_COLORS.ROUGE.hex,
        expectedAction: "NOGO",
        isIncongruent: false,
        isNoGo: true,
        timeoutMs: 1200,
      };

      const goHit = scoreBetResponse({ trial: goTrial, userAction: "GO", reactionTimeMs: 310 });
      assert.equal(goHit.correct, true);

      const goMiss = scoreBetResponse({ trial: goTrial, userAction: null, reactionTimeMs: null });
      assert.equal(goMiss.correct, false);
      assert.equal(goMiss.isOmissionError, true);

      const noGoCommission = scoreBetResponse({ trial: noGoTrial, userAction: "GO", reactionTimeMs: 280 });
      assert.equal(noGoCommission.correct, false);
      assert.equal(noGoCommission.isCommissionError, true);
      assert.equal(noGoCommission.isOmissionError, false);

      const noGoInhibited = scoreBetResponse({ trial: noGoTrial, userAction: null, reactionTimeMs: null });
      assert.equal(noGoInhibited.correct, true);
      assert.equal(noGoInhibited.isCommissionError, false);
      assert.equal(noGoInhibited.isOmissionError, false);
    });
  });

  describe("summarizeBetSession", () => {
    it("calcule exactement medianRtMs, iqrRtMs, incongruentCostMs, fatigueSlopeMs, rpeDelta et mentalLoadAu", () => {
      const mkStroop = (index, isIncongruent) => ({
        index,
        taskType: "stroop",
        stimulusText: isIncongruent ? "ROUGE" : "BLEU",
        displayColor: STROOP_COLORS.BLEU.hex,
        expectedAction: "BLEU",
        isIncongruent,
        isNoGo: false,
        timeoutMs: 2000,
      });

      const trials = [
        scoreBetResponse({ trial: mkStroop(0, false), userAction: "BLEU", reactionTimeMs: 400 }),
        scoreBetResponse({ trial: mkStroop(1, false), userAction: "BLEU", reactionTimeMs: 420 }),
        scoreBetResponse({ trial: mkStroop(2, false), userAction: "BLEU", reactionTimeMs: 440 }),
        scoreBetResponse({ trial: mkStroop(3, true), userAction: "BLEU", reactionTimeMs: 500 }),
        scoreBetResponse({ trial: mkStroop(4, true), userAction: "BLEU", reactionTimeMs: 540 }),
        scoreBetResponse({ trial: mkStroop(5, true), userAction: "BLEU", reactionTimeMs: 580 }),
        // Anticipation (< 120 ms) + commission : exclue des statistiques RT
        scoreBetResponse({ trial: mkStroop(6, true), userAction: "ROUGE", reactionTimeMs: 95 }),
        // Omission sur timeout
        scoreBetResponse({ trial: mkStroop(7, false), userAction: null, reactionTimeMs: null }),
      ];

      const summary = summarizeBetSession({
        trials,
        mode: "stroop",
        placement: "post_workout",
        durationSec: 300,
        preRpe: 4,
        postRpe: 7,
        rmssdDuring: 42.5,
      });

      assert.equal(summary.totalTrials, 8);
      assert.equal(summary.correctCount, 6);
      assert.equal(summary.accuracyPct, 75);
      assert.equal(summary.commissionErrorRate, 0.125);
      assert.equal(summary.omissionErrorRate, 0.125);
      assert.equal(summary.anticipationCount, 1);
      // RT valides : [400, 420, 440, 500, 540, 580] -> médiane = 470, Q1 = 425, Q3 = 530, IQR = 105
      assert.equal(summary.medianRtMs, 470);
      assert.equal(summary.iqrRtMs, 105);
      // Incongruents [500, 540, 580] (med 540) - Congruents [400, 420, 440] (med 420) = 120
      assert.equal(summary.incongruentCostMs, 120);
      // Dernier tiers [540, 580] (med 560) - Premier tiers [400, 420] (med 410) = 150
      assert.equal(summary.fatigueSlopeMs, 150);
      assert.equal(summary.rpeDelta, 3);
      assert.equal(summary.rmssdDuring, 42.5);
      // (300/60) * 10 * 0.75 * 1.25 (post_workout) * 1.1 (stroop) = 51.5625 -> 51.6
      assert.equal(summary.mentalLoadAu, 51.6);
    });

    it("retourne des métriques nulles sur une séance vide", () => {
      const empty = summarizeBetSession({ trials: [] });
      assert.equal(empty.totalTrials, 0);
      assert.equal(empty.medianRtMs, null);
      assert.equal(empty.iqrRtMs, null);
      assert.equal(empty.incongruentCostMs, null);
      assert.equal(empty.fatigueSlopeMs, null);
      assert.equal(empty.rpeDelta, null);
      assert.equal(empty.mentalLoadAu, 0);
    });
  });

  describe("bleHr.js — parseHeartRateMeasurement & computeRollingRmssd", () => {
    it("décode les trames GATT 0x2A37 en uint8, uint16, avec Energy Expended (0x08) et intervalles RR filtrés [300, 2000] ms", () => {
      // 1. Trame HR uint8 simple
      const uint8Frame = new Uint8Array([0x00, 68]);
      assert.deepEqual(parseHeartRateMeasurement(uint8Frame), {
        hr: 68,
        rrIntervalsMs: [],
      });

      // 2. Trame HR uint16 (little-endian : 0x012C = 300 bpm)
      const uint16Buf = new ArrayBuffer(3);
      const uint16View = new DataView(uint16Buf);
      uint16View.setUint8(0, 0x01);
      uint16View.setUint16(1, 300, true);
      assert.deepEqual(parseHeartRateMeasurement(uint16Buf), {
        hr: 300,
        rrIntervalsMs: [],
      });

      // 3. Trame HR uint8 + Energy Expended (0x08) + RR-Intervals (0x10) => flags 0x18
      // Inclut un RR trop bas (< 300 ms) et un RR trop haut (> 2000 ms) à filtrer
      const fullBuf = new ArrayBuffer(12);
      const fullView = new DataView(fullBuf);
      fullView.setUint8(0, 0x18); // bit 3 (EE) + bit 4 (RR)
      fullView.setUint8(1, 142); // HR = 142 bpm
      fullView.setUint16(2, 666, true); // Energy Expended ignoré (2 octets)
      fullView.setUint16(4, 1024, true); // 1024 / 1024 s = 1000 ms (valide)
      fullView.setUint16(6, 200, true); // ~195 ms (< 300 ms -> rejeté)
      fullView.setUint16(8, 819, true); // 819 / 1024 s = 800 ms (valide)
      fullView.setUint16(10, 2500, true); // ~2441 ms (> 2000 ms -> rejeté)

      assert.deepEqual(parseHeartRateMeasurement(fullView), {
        hr: 142,
        rrIntervalsMs: [1000, 800],
      });
    });

    it("retourne null si moins de 10 intervalles RR valides et rejette les sauts ectopiques > 25 %", () => {
      // 9 intervalles valides seulement => null
      const tooShort = computeRollingRmssd([800, 810, 805, 815, 800, 810, 805, 815, 800]);
      assert.equal(tooShort.rmssd, null);
      assert.equal(tooShort.lnRmssd, null);
      assert.equal(tooShort.coherenceScore, null);
      assert.equal(tooShort.validCount, 9);

      // Séquence synthétique avec artefacts hors bornes (250, 2200) et saut ectopique > 25 % (1100 après 820 = +34,1 %)
      // Les 11 intervalles valides restants alternent exactement 800 et 820 ms -> diff = +-20 ms -> RMSSD = 20.00
      const syntheticRr = [
        800, 820, 250, 1100, 800, 820, 2200, 800, 820, 800, 820, 800, 820, 800,
      ];
      const metrics = computeRollingRmssd(syntheticRr);

      assert.equal(metrics.validCount, 11);
      assert.equal(metrics.rmssd, 20);
      assert.equal(metrics.lnRmssd, Math.round(Math.log(20) * 1000) / 1000);
      assert.ok(metrics.coherenceScore >= 0 && metrics.coherenceScore <= 100);
    });
  });
});

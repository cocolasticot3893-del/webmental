/**
 * Catalogue scientifique des contextes JITAI, protocoles mentaux,
 * plans « Si-Alors » (Implémentation d'Intentions) et gabarits PETTLEP.
 * Zéro dépendance externe — compatible Navigateur ES2024+ et Node.js ESM.
 */

const freezeDeep = (obj) => {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    freezeDeep(obj[key]);
  }
  return obj;
};

/**
 * Contextes d'intervention juste-à-temps (JITAI) pour la régulation mentale.
 */
export const JITAI_CONTEXTS = freezeDeep({
  pre_comp: {
    id: "pre_comp",
    label: "Pré-séance / Compétition",
    shortDesc: "Calibrage de l'activation, imagerie PETTLEP et préparation des plans Si-Alors avant l'effort.",
    defaultDurationSec: 180,
  },
  in_crisis: {
    id: "in_crisis",
    label: "Crise / Douleur / Doute",
    shortDesc: "Défusion cognitive MAC et réinitialisation respiratoire rapide sous charge ou douleur aiguë.",
    defaultDurationSec: 90,
  },
  post_fail: {
    id: "post_fail",
    label: "Débriefing / Post-échec",
    shortDesc: "Acceptation sans jugement, extraction de données objectives et recalibrage de l'apprentissage.",
    defaultDurationSec: 240,
  },
  cns_decomp: {
    id: "cns_decomp",
    label: "Décompression CNS / NSDR",
    shortDesc: "Récupération profonde du système nerveux central via balayage corporel et respiration lente.",
    defaultDurationSec: 600,
  },
  focus_lock: {
    id: "focus_lock",
    label: "Verrouillage attentionnel / Quiet Eye",
    shortDesc: "Fixation visuelle stable (Quiet Eye) et discours interne instructionnel avant action clé.",
    defaultDurationSec: 120,
  },
});

/**
 * Protocoles scientifiques validés (MAC, PETTLEP, IF_THEN, QUIET_EYE, NSDR, SELF_TALK).
 */
export const PROTOCOLS = freezeDeep([
  {
    id: "pre_comp_pettlep_3m",
    title: "Amorçage PETTLEP & Modulation Vagal",
    context: "pre_comp",
    framework: "PETTLEP",
    durationSec: 180,
    arousalTarget: "stabilize",
    description:
      "Imagerie multisensorielle en temps réel couplée à une cohérence respiratoire pour aligner l'état interne sur les exigences mécaniques du départ.",
    steps: [
      {
        label: "Ancrage physiologique & posture",
        durationSec: 45,
        cue: "Adopte la posture exacte de départ, relâche les trapèzes et ressens les appuis.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 5 },
      },
      {
        label: "Simulation sensorielle temps réel",
        durationSec: 90,
        cue: "Visualise à vitesse 1:1 les 90 premières secondes : cadence, souffle, regard périphérique.",
        breathingPattern: { inhale: 4, hold: 1, exhale: 5 },
      },
      {
        label: "Verrouillage du mot-clé d'exécution",
        durationSec: 45,
        cue: "Associe l'expiration finale à ton mot-clé technique unique pour déclencher l'automatisme.",
        breathingPattern: { inhale: 3, hold: 1, exhale: 4 },
      },
    ],
  },
  {
    id: "pre_comp_activation_2m",
    title: "Activation Sympathique Contrôlée",
    context: "pre_comp",
    framework: "SELF_TALK",
    durationSec: 120,
    arousalTarget: "upregulate",
    description:
      "Protocole court d'élévation du tonus sympathique et d'auto-discours motivationnel lorsque la vigilance ou l'éveil initial est insuffisant.",
    steps: [
      {
        label: "Ventilation tonique dynamique",
        durationSec: 45,
        cue: "Inspire activement par le nez en ouvrant la cage thoracique, expire avec tonicité.",
        breathingPattern: { inhale: 3, hold: 1, exhale: 2 },
      },
      {
        label: "Amorçage moteur & discours interne",
        durationSec: 45,
        cue: "Répète un repère motivationnel court sur chaque contraction isométrique légère des jambes.",
        breathingPattern: { inhale: 2, hold: 0, exhale: 2 },
      },
      {
        label: "Transition vers la tâche",
        durationSec: 30,
        cue: "Fixe ton premier point de repère visuel et lance l'engagement sans hésitation.",
        breathingPattern: { inhale: 3, hold: 0, exhale: 3 },
      },
    ],
  },
  {
    id: "in_crisis_mac_reset_90s",
    title: "Défusion MAC & Reset 3 Cycles",
    context: "in_crisis",
    framework: "MAC",
    durationSec: 90,
    arousalTarget: "downregulate",
    description:
      "Protocole d'urgence basé sur l'approche Mindfulness-Acceptance-Commitment (MAC) pour observer la douleur ou le doute sans lutte, puis recentrer sur l'action.",
    steps: [
      {
        label: "Étiquetage cognitif (Défusion)",
        durationSec: 30,
        cue: "Nomme mentalement : « Je remarque la pensée de rupture / la sensation de brûlure » sans la combattre.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 6 },
      },
      {
        label: "Reset physiologique 3 cycles",
        durationSec: 30,
        cue: "Effectue 3 cycles à expiration longue (double soupir physiologique sur le premier cycle) pour freiner le cortisol.",
        breathingPattern: { inhale: 3, hold: 0, exhale: 7 },
      },
      {
        label: "Réengagement comportemental immédiat",
        durationSec: 30,
        cue: "Ramène 100 % de l'attention sur un seul repère mécanique externe pendant les 20 prochaines secondes.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 4 },
      },
    ],
  },
  {
    id: "post_fail_debrief_4m",
    title: "Débriefing Factuel & Recalibrage Si-Alors",
    context: "post_fail",
    framework: "IF_THEN",
    durationSec: 240,
    arousalTarget: "stabilize",
    description:
      "Séparation entre l'identité et l'écart de performance, suivie d'une conversion de l'erreur en règle d'implémentation Si-Alors exploitable.",
    steps: [
      {
        label: "Décompression post-effort",
        durationSec: 60,
        cue: "Ralentis l'expiration pour sortir de la réactivité émotionnelle avant toute analyse.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 6 },
      },
      {
        label: "Acceptation & audit factuel",
        durationSec: 90,
        cue: "Décris l'événement comme une télémétrie brute (puissance, allure, déclencheur), sans jugement de valeur.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 5 },
      },
      {
        label: "Encodage du prochain plan Si-Alors",
        durationSec: 90,
        cue: "Formule la règle corrective exacte : « SI [déclencheur précis], ALORS [action motrice immédiate] ».",
        breathingPattern: { inhale: 4, hold: 0, exhale: 4 },
      },
    ],
  },
  {
    id: "cns_decomp_nsdr_10m",
    title: "NSDR Express — Récupération Autonome 10 min",
    context: "cns_decomp",
    framework: "NSDR",
    durationSec: 600,
    arousalTarget: "downregulate",
    description:
      "Non-Sleep Deep Rest (NSDR) court pour restaurer le tonus parasympathique après charge cognitive ou entraînement intense.",
    steps: [
      {
        label: "Décélération respiratoire (Soupirs)",
        durationSec: 120,
        cue: "Double inspiration nasale suivie d'une longue expiration buccale passive pendant 6 cycles, puis souffle naturel.",
        breathingPattern: { inhale: 4, hold: 1, exhale: 8 },
      },
      {
        label: "Balayage somatique descendant",
        durationSec: 300,
        cue: "Relâche successivement mâchoire, nuque, épaules, diaphragme, hanches et mollets sans effort volontaire.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 7 },
      },
      {
        label: "Silence attentionnel & retour progressif",
        durationSec: 180,
        cue: "Laisse l'attention flotter sur la pesanteur corporelle avant de bouger lentement les extrémités.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 6 },
      },
    ],
  },
  {
    id: "cns_decomp_nsdr_20m",
    title: "NSDR Profond — Restauration CNS 20 min",
    context: "cns_decomp",
    framework: "NSDR",
    durationSec: 1200,
    arousalTarget: "downregulate",
    description:
      "Protocole NSDR complet de 20 minutes indiqué en cas de fatigue nerveuse marquée, de chute de VFC ou de surcharge cognitive prolongée.",
    steps: [
      {
        label: "Induction parasympathique",
        durationSec: 240,
        cue: "Allongé au calme, allonge progressivement l'expiration jusqu'à un ratio 1:2 sans forcer le volume.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 8 },
      },
      {
        label: "Rotation de conscience corporelle",
        durationSec: 480,
        cue: "Parcours lent point par point (visage, mains, tronc, membres inférieurs) avec relâchement complet.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 7 },
      },
      {
        label: "Repos non-dirigé (État thêta)",
        durationSec: 360,
        cue: "Observe la respiration abdominale spontanée sans chercher à contrôler les pensées.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 6 },
      },
      {
        label: "Réactivation douce",
        durationSec: 120,
        cue: "Reprends contact avec la pièce par l'ouïe puis mobilise doucement poignets et chevilles.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 5 },
      },
    ],
  },
  {
    id: "focus_lock_quiet_eye_2m",
    title: "Verrouillage Quiet Eye & Self-Talk Instructionnel",
    context: "focus_lock",
    framework: "QUIET_EYE",
    durationSec: 120,
    arousalTarget: "stabilize",
    description:
      "Stabilisation du regard sur une cible unique (>= 1000 ms avant l'action) associée à un auto-discours instructionnel minimaliste pour éliminer le bruit exécutif.",
    steps: [
      {
        label: "Réduction du champ attentionnel",
        durationSec: 30,
        cue: "Élimine les distracteurs périphériques et choisis une cible visuelle fixe et précise.",
        breathingPattern: { inhale: 4, hold: 0, exhale: 5 },
      },
      {
        label: "Fixation Quiet Eye & repère verbal",
        durationSec: 60,
        cue: "Maintiens une fixation oculaire immobile 2 à 3 secondes en prononçant le cue instructionnel court.",
        breathingPattern: { inhale: 4, hold: 1, exhale: 5 },
      },
      {
        label: "Déclenchement fluide",
        durationSec: 30,
        cue: "Initie le mouvement dès la fin de l'expiration sans réévaluer la décision.",
        breathingPattern: { inhale: 3, hold: 0, exhale: 4 },
      },
    ],
  },
]);

/**
 * Indexation directe des protocoles par identifiant.
 */
export const PROTOCOLS_BY_ID = Object.freeze(
  Object.fromEntries(PROTOCOLS.map((protocol) => [protocol.id, protocol]))
);

/**
 * 6 plans « Si-Alors » pré-calibrés couvrant les 6 catégories de déclencheurs critiques.
 */
export const DEFAULT_IF_THEN_PLANS = freezeDeep([
  {
    id: "if_then_pain_01",
    triggerCategory: "pain",
    ifTrigger: "SI la brûlure musculaire au seuil me pousse à relâcher la cadence",
    thenAction: "ALORS j'étiquette la sensation comme un signal neutre et je verrouille 10 coups de pédale fluides",
    selfTalkType: "instructional",
    cueWord: "FLUIDE",
    executedCount: 0,
  },
  {
    id: "if_then_pacing_02",
    triggerCategory: "pacing",
    ifTrigger: "SI ma puissance ou mon allure dépasse la zone cible de plus de 8 % dans le premier tiers",
    thenAction: "ALORS je relâche les épaules, j'allonge une expiration et je reviens immédiatement au plafond prévu",
    selfTalkType: "instructional",
    cueWord: "PLAFOND",
    executedCount: 0,
  },
  {
    id: "if_then_doubt_03",
    triggerCategory: "doubt",
    ifTrigger: "SI la pensée « je ne vais pas tenir jusqu'au bout » apparaît",
    thenAction: "ALORS je réduis l'horizon temporel aux 60 prochaines secondes et j'applique mon rythme respiratoire",
    selfTalkType: "motivational",
    cueWord: "ICI-MAINTENANT",
    executedCount: 0,
  },
  {
    id: "if_then_technical_04",
    triggerCategory: "technical",
    ifTrigger: "SI ma gestuelle se crispe (épaules hautes, prise trop serrée ou foulée tassée)",
    thenAction: "ALORS je relâche la mâchoire à l'expiration et je rétablis l'extension complète du geste",
    selfTalkType: "instructional",
    cueWord: "RELÂCHE",
    executedCount: 0,
  },
  {
    id: "if_then_environment_05",
    triggerCategory: "environment",
    ifTrigger: "SI le vent de face, la pluie ou le dénivelé cassent mon rythme habituel",
    thenAction: "ALORS j'accepte la contrainte externe et je pilote uniquement à l'effort interne et la cadence",
    selfTalkType: "instructional",
    cueWord: "CADENCE",
    executedCount: 0,
  },
  {
    id: "if_then_rival_06",
    triggerCategory: "rival",
    ifTrigger: "SI un concurrent accélère brutalement hors de mon plan d'allure",
    thenAction: "ALORS je fixe ma propre roue ou ligne de trajectoire et je maintiens ma stratégie énergétique",
    selfTalkType: "motivational",
    cueWord: "MA-COURSE",
    executedCount: 0,
  },
]);

/**
 * Gabarits PETTLEP sur les 7 dimensions validées scientifiquement.
 */
export const PETTLEP_TEMPLATES = freezeDeep({
  physical: {
    dimension: "Physique (Physical)",
    prompt: "Posture, tenue, niveau d'activation cardiaque et sensations proprioceptives exactes.",
    bySport: {
      ride: "Mains sur les cocottes ou prolongateurs, bassin ancré sur la selle, épaules basses et respiration costale ample.",
      run: "Buste légèrement incliné depuis les chevilles, bras à 90°, attaque médio-pied réactive et mâchoire décontractée.",
      swim: "Alignement tête-bassin horizontal, appui précoce de l'avant-bras dans l'eau et expiration continue immergée.",
      default: "Posture de compétition active, tonicité du tronc équilibrée et relâchement des muscles antagonistes.",
    },
  },
  environment: {
    dimension: "Environnement (Environment)",
    prompt: "Repères visuels, sonores, météorologiques et surface réels de la séance ou course.",
    bySport: {
      ride: "Asphalte, flux d'air sur le visage, bruit de transmission régulier et repères de virage ou bornes kilométriques.",
      run: "Grain de la piste ou du sentier sous la semelle, vent relatif, rythme des foulées et repères visuels à 15 mètres.",
      swim: "Ligne d'eau bleue au fond du bassin, fraîcheur de l'eau, bulles de l'expiration et signal sonore du mur.",
      default: "Température ambiante, lumière réelle du parcours, sons environnants et points de repère spatiaux concrets.",
    },
  },
  task: {
    dimension: "Tâche (Task)",
    prompt: "Exigence motrice et cognitive précise de la séquence travaillée.",
    bySport: {
      ride: "Maintenir une application de couple régulière sur 360° en gardant le haut du corps immobile sous contrainte.",
      run: "Conserver une fréquence de pas stable et un temps de contact bref malgré l'accumulation d'effort.",
      swim: "Enchaîner prise d'appui haute, poussée complète jusqu'à la cuisse et retour aérien relâché.",
      default: "Exécuter le geste technique cible avec précision économique tout en respectant la consigne d'intensité.",
    },
  },
  timing: {
    dimension: "Temporalité (Timing)",
    prompt: "Imagerie exécutée en temps réel (ratio 1:1) calée sur la cadence réelle.",
    bySport: {
      ride: "Déroulement à cadence réelle (85–95 rpm), transitions d'allure progressives sans accélération artificielle.",
      run: "Imagerie synchronisée à 170–185 pas/min, fidèle au tempo exact de l'allure cible.",
      swim: "Synchronisation sur la fréquence de bras réelle et le temps exact de virage culbute.",
      default: "Simulation strictement à vitesse réelle (1:1), sans avance rapide ni ralenti déformant le rythme.",
    },
  },
  learning: {
    dimension: "Apprentissage (Learning)",
    prompt: "Ajustement dynamique du script selon le niveau de maîtrise technique actuel.",
    bySport: {
      ride: "Intégration des corrections récentes : passage fluide des vitesses avant la bosse et anticipation des relances.",
      run: "Correction ciblée du point faible identifié (stabilité du bassin ou relâchement des épaules en fin de bloc).",
      swim: "Renforcement du repère technique prioritaire travaillé lors des dernières séances éducatives.",
      default: "Mise à jour du script en intégrant les retours techniques du dernier bloc d'entraînement.",
    },
  },
  emotion: {
    dimension: "Émotion (Emotion)",
    prompt: "Tonalité émotionnelle utile : calme alerte, détermination maîtrisée, acceptation de l'inconfort.",
    byArousal: {
      optimal: "Calme alerte et confiance tranquille : l'inconfort est accueilli comme un indicateur normal d'efficacité.",
      over_aroused: "Apaisement volontaire : la pression pré-départ est canalisée vers une précision chirurgicale, sans précipitation.",
      under_aroused: "Engagement tonique : énergie mobilisée avec détermination vers le premier objectif intermédiaire.",
      cns_fatigued: "Bienveillance lucide et économie maximale : aucun gaspillage émotionnel, priorité à l'efficacité sobre.",
    },
  },
  perspective: {
    dimension: "Perspective (Perspective)",
    prompt: "Point de vue interne (1re personne) privilégié pour les automatismes, externe pour la posture.",
    bySport: {
      ride: "Perspective interne à 1re personne depuis le poste de pilotage, regard projeté 20 m devant la roue.",
      run: "Perspective interne à 1re personne avec perception périphérique fluide et sensation d'alignement vertical.",
      swim: "Perspective interne sous l'eau avec brève vérification mentale externe de l'allongement du bras.",
      default: "Perspective interne à 1re personne centrée sur les sensations motrices et la trajectoire.",
    },
  },
});

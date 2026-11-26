import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  VAULT_KEY,
  copySafeProperties,
  createVault,
  importVaultJson,
  loadVault,
  saveVault,
} from "../vault.js";
import {
  enforceSymbolicConstraints,
  generateFallbackCoaching,
} from "../fallbackGenerator.js";
import { PROTOCOLS } from "../catalog.js";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TESTS_DIR, "..");

/**
 * Lit un fichier texte UTF-8 relatif à la racine de WebMental.
 * @param {string} relativePath
 * @returns {string}
 */
function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(ROOT_DIR, relativePath), "utf8");
}

/**
 * Installe temporairement un mock de `globalThis.localStorage` pour tester `vault.js` sous Node.js.
 * @returns {{ store: Map<string, string>, restore: () => void }}
 */
function installMockLocalStorage() {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );
  const store = new Map();

  const mockStorage = {
    getItem(key) {
      const k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    get length() {
      return store.size;
    },
  };

  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });

  return {
    store,
    restore() {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        delete globalThis.localStorage;
      }
    },
  };
}

test("CSP dans index.html : directives strictes présentes et aucune directive unsafe", () => {
  const html = readProjectFile("index.html");
  const metaMatches = html.match(/<meta\b[^>]*>/gi) ?? [];
  const cspTag = metaMatches.find((tag) =>
    /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(tag)
  );

  assert.ok(cspTag, "Balise meta Content-Security-Policy introuvable dans index.html");

  const contentMatch = cspTag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  assert.ok(contentMatch, "Attribut content absent de la balise CSP");

  const cspRaw = contentMatch[1] ?? contentMatch[2];
  const directives = new Map();
  for (const part of cspRaw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...values] = trimmed.split(/\s+/);
    directives.set(name.toLowerCase(), values);
  }

  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("script-src"), ["'self'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("frame-src"), ["'none'"]);
  assert.deepEqual(directives.get("worker-src"), ["'self'"]);

  assert.equal(
    /'unsafe-inline'/i.test(cspRaw),
    false,
    "La CSP ne doit pas autoriser 'unsafe-inline'"
  );
  assert.equal(
    /'unsafe-eval'/i.test(cspRaw),
    false,
    "La CSP ne doit pas autoriser 'unsafe-eval'"
  );

  // Vérification complémentaire : aucun script inline exécutable ni gestionnaire d'événement inline
  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(
    (m) => !/\bsrc\s*=/i.test(m[1])
  );
  assert.equal(
    inlineScripts.length,
    0,
    "index.html ne doit contenir aucune balise <script> inline sans attribut src"
  );
  assert.equal(
    /<[^>]*\son[a-z]+\s*=/i.test(html),
    false,
    "index.html ne doit contenir aucun attribut événementiel inline (on*=)"
  );
});

test("Défense XSS statique : aucun sink DOM ou exécution dynamique dangereuse", () => {
  const targetFiles = [
    "app.js",
    "index.html",
    "engine.js",
    "fallbackGenerator.js",
    "geminiClient.js",
    "intervalsClient.js",
    "betEngine.js",
    "bleHr.js",
  ];

  const forbiddenPatterns = [
    { label: "innerHTML", regex: /\binnerHTML\b/ },
    { label: "insertAdjacentHTML", regex: /\binsertAdjacentHTML\b/ },
    { label: "outerHTML", regex: /\bouterHTML\b/ },
    { label: "document.write", regex: /\bdocument\.write(?:ln)?\b/ },
    { label: "eval(", regex: /\beval\s*\(/ },
    { label: "new Function(", regex: /\bnew\s+Function\s*\(/ },
  ];

  for (const filename of targetFiles) {
    const content = readProjectFile(filename);
    for (const { label, regex } of forbiddenPatterns) {
      assert.equal(
        regex.test(content),
        false,
        `Motif interdit "${label}" détecté dans ${filename}`
      );
    }
  }
});

test("Protection pollution de prototype dans vault.js (copySafeProperties, loadVault, saveVault)", () => {
  const rawPoison = JSON.parse(
    '{"__proto__":{"pollutedByProto":true},"constructor":{"prototype":{"pollutedByCtor":true}},"prototype":{"pollutedByPrototype":true},"INTERVALS_ATHLETE_ID":"i777","thirdPartyTag":"keep"}'
  );

  const safeCopy = copySafeProperties(rawPoison);
  assert.equal(Object.hasOwn(safeCopy, "__proto__"), false);
  assert.equal(Object.hasOwn(safeCopy, "constructor"), false);
  assert.equal(Object.hasOwn(safeCopy, "prototype"), false);
  assert.equal(safeCopy.INTERVALS_ATHLETE_ID, "i777");
  assert.equal(safeCopy.thirdPartyTag, "keep");
  assert.equal(({}).pollutedByProto, undefined);
  assert.equal(({}).pollutedByCtor, undefined);
  assert.equal(({}).pollutedByPrototype, undefined);

  const mock = installMockLocalStorage();
  try {
    const poisonedJson =
      '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"pwned":true}},"prototype":{"leak":1},"INTERVALS_ATHLETE_ID":"i512","extraKey":"ok"}';
    mock.store.set(VAULT_KEY, poisonedJson);

    const loaded = loadVault();
    assert.equal(Object.hasOwn(loaded, "__proto__"), false);
    assert.equal(Object.hasOwn(loaded, "constructor"), false);
    assert.equal(Object.hasOwn(loaded, "prototype"), false);
    assert.equal(loaded.INTERVALS_ATHLETE_ID, "i512");
    assert.equal(loaded.extraKey, "ok");
    assert.equal(({}).isAdmin, undefined);
    assert.equal(({}).pwned, undefined);
    assert.equal(({}).leak, undefined);

    const saved = saveVault(rawPoison);
    assert.equal(Object.hasOwn(saved, "__proto__"), false);
    assert.equal(Object.hasOwn(saved, "constructor"), false);
    assert.equal(Object.hasOwn(saved, "prototype"), false);

    const persistedRaw = mock.store.get(VAULT_KEY) ?? "";
    assert.equal(persistedRaw.includes('"__proto__"'), false);
    assert.equal(persistedRaw.includes('"constructor"'), false);
    assert.equal(persistedRaw.includes('"prototype"'), false);

    const imported = importVaultJson(poisonedJson);
    assert.equal(Object.hasOwn(imported, "__proto__"), false);
    assert.equal(Object.hasOwn(imported, "constructor"), false);
    assert.equal(Object.hasOwn(imported, "prototype"), false);

    const customVault = createVault({
      defaults: rawPoison,
      normalizers: rawPoison,
      resetDefaults: rawPoison,
    });
    const customLoaded = customVault.loadVault();
    assert.equal(Object.hasOwn(customLoaded, "__proto__"), false);
    assert.equal(Object.hasOwn(customLoaded, "constructor"), false);
    assert.equal(Object.hasOwn(customLoaded, "prototype"), false);
    assert.equal(({}).pollutedByProto, undefined);
    assert.equal(({}).pollutedByCtor, undefined);
  } finally {
    mock.restore();
  }
});

test("Cohérence Service Worker sw.js : PRECACHE_ASSETS existants et Network-Only sur API externes", async () => {
  const swSource = readProjectFile("sw.js");

  const arrayMatch = swSource.match(
    /const\s+PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/
  );
  assert.ok(arrayMatch, "Déclaration PRECACHE_ASSETS introuvable dans sw.js");

  const assets = [...arrayMatch[1].matchAll(/["']([^"']+)["']/g)].map(
    (m) => m[1]
  );
  assert.ok(assets.length > 1, "PRECACHE_ASSETS ne doit pas être vide");

  for (const asset of assets) {
    if (asset === "./") continue;
    const resolvedPath = path.resolve(ROOT_DIR, asset);
    assert.ok(
      resolvedPath.startsWith(ROOT_DIR + path.sep),
      `Chemin précaché hors du répertoire projet : ${asset}`
    );
    assert.equal(
      fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile(),
      true,
      `Ressource précachée introuvable sur le disque : ${asset}`
    );
  }

  const requiredNetworkOnlyHosts = [
    "intervals.icu",
    "generativelanguage.googleapis.com",
    "script.google.com",
  ];

  // Exécution isolée de sw.js pour valider le routage Network-Only en conditions réelles
  const listeners = new Map();
  const fetchedRequests = [];
  const swContext = {
    URL,
    Set,
    Promise,
    self: {
      location: {
        href: "https://webmental.local/sw.js",
        origin: "https://webmental.local",
      },
      addEventListener(eventName, handler) {
        listeners.set(eventName, handler);
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      async open() {
        assert.fail("caches.open ne doit pas être appelé pour un domaine Network-Only");
      },
      async match() {
        assert.fail("caches.match ne doit pas être appelé pour un domaine Network-Only");
      },
    },
    fetch(req) {
      fetchedRequests.push(req.url);
      return Promise.resolve({ ok: true, status: 200, url: req.url });
    },
  };

  vm.runInNewContext(swSource, swContext);
  const fetchHandler = listeners.get("fetch");
  assert.equal(typeof fetchHandler, "function", "Listener fetch absent dans sw.js");

  for (const host of requiredNetworkOnlyHosts) {
    assert.ok(
      swSource.includes(`"${host}"`) || swSource.includes(`'${host}'`),
      `Hôte Network-Only absent de sw.js : ${host}`
    );

    let respondedWithPromise = null;
    const targetUrl = `https://${host}/test-endpoint`;
    fetchHandler({
      request: { url: targetUrl, method: "GET" },
      respondWith(promise) {
        respondedWithPromise = promise;
      },
    });

    assert.ok(
      respondedWithPromise,
      `sw.js doit intercepter et passer en fetch direct l'hôte ${host}`
    );
    const res = await respondedWithPromise;
    assert.equal(res.url, targetUrl);
  }

  assert.equal(fetchedRequests.length, requiredNetworkOnlyHosts.length);
});

test("Sanitisation LLM dans fallbackGenerator.js : neutralisation <script>, contrôles et protocolId inconnus", () => {
  const fallbackSession = generateFallbackCoaching({
    contextId: "pre_comp",
    customGoal: "Bloc seuil 10 min",
  });
  const validProtocolId = PROTOCOLS[0].id;

  const baseValidLlmPayload = () => ({
    protocolId: validProtocolId,
    pettlepScript: {
      sport: "ride",
      taskName: "Départ chrono",
      durationSec: 180,
      arousalState: "optimal",
      physical: "Épaules basses et ancrage bassin.",
      environment: "Ligne de départ venteuse.",
      task: "Cadence fluide dès la rampe.",
      timing: "Exécution en temps réel 1:1.",
      learning: "Stabilité du coup de pédale.",
      emotion: "Calme focalisé et déterminé.",
      perspective: "Vue interne première personne.",
    },
    ifThenPlans: [
      {
        id: "llm-plan-1",
        triggerCategory: "pacing",
        ifTrigger: "Si je pars trop vite sur les 300 premiers mètres",
        thenAction: "Alors je reviens à ma cadence cible",
        selfTalkType: "instructional",
        cueWord: "Fluidité",
      },
    ],
    selfTalkCues: {
      instructional: "Cadence souple, regard loin.",
      motivational: "Je contrôle chaque bloc.",
    },
    rationale: "Stabilisation de l'éveil avant départ.",
  });

  // 1. protocolId inconnu ou malveillant -> repli déterministe garanti
  for (const badId of [
    "unknown_protocol_xyz",
    "",
    "__proto__",
    "constructor",
    "<script>alert(1)</script>",
    null,
  ]) {
    const payload = baseValidLlmPayload();
    payload.protocolId = badId;
    const res = enforceSymbolicConstraints(payload, fallbackSession);
    assert.equal(res, fallbackSession);
    assert.equal(res.source, "deterministic-fallback");
  }

  // Entrées structurellement invalides
  assert.equal(enforceSymbolicConstraints(null, fallbackSession), fallbackSession);
  assert.equal(enforceSymbolicConstraints([], fallbackSession), fallbackSession);

  // 2. Neutralisation des payloads <script> et caractères de contrôle
  const dirtyPayload = baseValidLlmPayload();
  dirtyPayload.pettlepScript.physical =
    "Épaules basses\u0000\u0007 <script>alert('xss')</script> ancrage\u001B stable\u007F\u009F.";
  dirtyPayload.pettlepScript.taskName =
    "Départ\u0008 <SCRIPT src='https://evil.example/a.js'></SCRIPT> propre";
  dirtyPayload.selfTalkCues.instructional =
    "Respire\u000B <script>fetch('https://evil.example')</script> puis cadence";
  dirtyPayload.selfTalkCues.motivational =
    "Solide\u001F <img src=x onerror=alert(1)> jusqu'au bout";
  dirtyPayload.rationale =
    "Raison\u0000 <script>document.cookie</script> valide";
  dirtyPayload.ifThenPlans[0].ifTrigger =
    "Si le doute monte\u0007 <script>evil()</script> dans la bosse";
  dirtyPayload.ifThenPlans[0].thenAction =
    "Alors je fixe\u001B ma respiration";

  const sanitized = enforceSymbolicConstraints(dirtyPayload, fallbackSession);
  assert.equal(sanitized.source, "llm-validated");
  assert.equal(sanitized.protocolId, validProtocolId);

  const fieldsToInspect = [
    sanitized.pettlepScript.physical,
    sanitized.pettlepScript.taskName,
    sanitized.selfTalkCues.instructional,
    sanitized.selfTalkCues.motivational,
    sanitized.rationale,
    sanitized.ifThenPlans[0].ifTrigger,
    sanitized.ifThenPlans[0].thenAction,
  ];

  for (const field of fieldsToInspect) {
    assert.equal(/<script|<\/script|<img/i.test(field), false, `Balise résiduelle dans : ${field}`);
    assert.equal(
      /[\u0000-\u001F\u007F-\u009F]/.test(field),
      false,
      `Caractère de contrôle résiduel dans : ${field}`
    );
  }

  assert.equal(sanitized.pettlepScript.physical.includes("alert('xss')"), false);
  assert.equal(sanitized.selfTalkCues.instructional.includes("fetch("), false);
  assert.equal(sanitized.rationale.includes("document.cookie"), false);

  // 3. Champ critique réduit au vide après neutralisation -> repli complet
  const onlyScriptPayload = baseValidLlmPayload();
  onlyScriptPayload.pettlepScript.physical = "<script>alert(1)</script>\u0000\u001F";
  assert.equal(
    enforceSymbolicConstraints(onlyScriptPayload, fallbackSession),
    fallbackSession
  );

  const onlyControlsCuePayload = baseValidLlmPayload();
  onlyControlsCuePayload.selfTalkCues.motivational = "\u0000\u0007\u001B\u007F\u009F";
  assert.equal(
    enforceSymbolicConstraints(onlyControlsCuePayload, fallbackSession),
    fallbackSession
  );
});

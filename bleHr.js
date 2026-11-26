/**
 * Client Web Bluetooth optionnel GATT 0x180D / 0x2A37 pour ceinture cardiaque
 * et estimation glissante du RMSSD en temps réel.
 * Compatible Navigateur (ES2024+) et Node.js ESM sans étape de build.
 */

export const HR_SERVICE_UUID = 0x180d;
export const HR_MEASUREMENT_CHAR_UUID = 0x2a37;

const RR_MIN_MS = 300;
const RR_MAX_MS = 2000;
const ECTOPIC_JUMP_RATIO = 0.25;
const MIN_VALID_RR_FOR_RMSSD = 10;
const DEFAULT_WINDOW_SIZE = 60;

/**
 * Vérifie la disponibilité de l'API Web Bluetooth dans l'environnement courant.
 * @param {Navigator | undefined} [navigatorRef=globalThis.navigator]
 * @returns {boolean}
 */
export function isWebBluetoothSupported(navigatorRef = globalThis.navigator) {
  return Boolean(
    navigatorRef &&
      navigatorRef.bluetooth &&
      typeof navigatorRef.bluetooth.requestDevice === "function"
  );
}

/**
 * Normalise un buffer binaire brut en DataView.
 * @param {DataView | ArrayBuffer | ArrayBufferView} rawValue
 * @returns {DataView}
 */
function toDataView(rawValue) {
  if (rawValue instanceof DataView) {
    return rawValue;
  }
  if (rawValue instanceof ArrayBuffer) {
    return new DataView(rawValue);
  }
  if (ArrayBuffer.isView(rawValue)) {
    return new DataView(rawValue.buffer, rawValue.byteOffset, rawValue.byteLength);
  }
  throw new TypeError(
    "rawValue doit être un DataView, un ArrayBuffer ou un ArrayBufferView."
  );
}

/**
 * Décode une trame GATT Heart Rate Measurement (0x2A37) selon la spécification Bluetooth SIG.
 * @param {DataView | ArrayBuffer | ArrayBufferView} rawValue
 * @returns {{ hr: number, rrIntervalsMs: number[] }}
 */
export function parseHeartRateMeasurement(rawValue) {
  const view = toDataView(rawValue);
  if (view.byteLength < 2) {
    throw new RangeError("Trame GATT 0x2A37 trop courte (minimum 2 octets).");
  }

  const flags = view.getUint8(0);
  const isUint16Hr = (flags & 0x01) !== 0;
  const hasEnergyExpended = (flags & 0x08) !== 0;
  const hasRrIntervals = (flags & 0x10) !== 0;

  let offset = 1;
  let hr;

  if (isUint16Hr) {
    if (offset + 2 > view.byteLength) {
      throw new RangeError("Trame GATT 0x2A37 tronquée pour HR uint16.");
    }
    hr = view.getUint16(offset, true);
    offset += 2;
  } else {
    hr = view.getUint8(offset);
    offset += 1;
  }

  if (hasEnergyExpended) {
    // Champ Energy Expended (uint16) non utilisé pour le RMSSD : on saute 2 octets
    offset += 2;
  }

  const rrIntervalsMs = [];
  if (hasRrIntervals) {
    while (offset + 2 <= view.byteLength) {
      const rawRr = view.getUint16(offset, true);
      offset += 2;
      const rrMs = Math.round((rawRr / 1024) * 1000);
      if (rrMs >= RR_MIN_MS && rrMs <= RR_MAX_MS) {
        rrIntervalsMs.push(rrMs);
      }
    }
  }

  return { hr, rrIntervalsMs };
}

/**
 * Calcule le RMSSD glissant après filtrage des artefacts ectopiques (> 25 % de saut).
 * @param {number[]} [rrBufferMs=[]]
 * @returns {{
 *   rmssd: number | null,
 *   lnRmssd: number | null,
 *   coherenceScore: number | null,
 *   validCount: number
 * }}
 */
export function computeRollingRmssd(rrBufferMs = []) {
  if (!Array.isArray(rrBufferMs) || rrBufferMs.length === 0) {
    return { rmssd: null, lnRmssd: null, coherenceScore: null, validCount: 0 };
  }

  const cleanRr = [];
  let prevValid = null;

  for (const rr of rrBufferMs) {
    if (
      typeof rr !== "number" ||
      !Number.isFinite(rr) ||
      rr < RR_MIN_MS ||
      rr > RR_MAX_MS
    ) {
      continue;
    }
    if (prevValid === null) {
      cleanRr.push(rr);
      prevValid = rr;
      continue;
    }
    const relativeJump = Math.abs(rr - prevValid) / prevValid;
    if (relativeJump <= ECTOPIC_JUMP_RATIO) {
      cleanRr.push(rr);
      prevValid = rr;
    }
  }

  const validCount = cleanRr.length;
  if (validCount < MIN_VALID_RR_FOR_RMSSD) {
    return { rmssd: null, lnRmssd: null, coherenceScore: null, validCount };
  }

  let sumSqDiff = 0;
  for (let i = 1; i < validCount; i += 1) {
    const diff = cleanRr[i] - cleanRr[i - 1];
    sumSqDiff += diff * diff;
  }

  const rmssd = Math.sqrt(sumSqDiff / (validCount - 1));
  const lnRmssd = rmssd > 0 ? Math.log(rmssd) : 0;

  // Score de cohérence/tonus vagal normalisé sur [0, 100] depuis ln(RMSSD) ∈ [1.5, 4.8]
  const rawCoherence = ((lnRmssd - 1.5) / (4.8 - 1.5)) * 100;
  const coherenceScore = Math.max(0, Math.min(100, Math.round(rawCoherence)));

  return {
    rmssd: Math.round(rmssd * 100) / 100,
    lnRmssd: Math.round(lnRmssd * 1000) / 1000,
    coherenceScore,
    validCount,
  };
}

/**
 * Crée un moniteur Web Bluetooth non bloquant pour ceinture cardiaque GATT 0x180D.
 * @param {object} [options]
 * @param {Navigator | undefined} [options.navigatorRef=globalThis.navigator]
 * @param {(snapshot: ReturnType<ReturnType<typeof createHrMonitor>["getSnapshot"]>) => void} [options.onMeasurement]
 * @param {() => void} [options.onDisconnect]
 */
export function createHrMonitor({
  navigatorRef = globalThis.navigator,
  onMeasurement,
  onDisconnect,
} = {}) {
  let device = null;
  let characteristic = null;
  let connected = false;
  let lastHr = null;
  let lastUpdatedAt = null;
  let rrWindow = [];

  function getSnapshot() {
    const metrics = computeRollingRmssd(rrWindow);
    return {
      connected,
      hr: lastHr,
      rrIntervalsMs: [...rrWindow],
      ...metrics,
      updatedAt: lastUpdatedAt,
    };
  }

  function handleCharacteristicChanged(event) {
    const rawValue = event?.target?.value;
    if (!rawValue) return;
    try {
      const { hr, rrIntervalsMs } = parseHeartRateMeasurement(rawValue);
      lastHr = hr;
      lastUpdatedAt = Date.now();
      if (rrIntervalsMs.length > 0) {
        rrWindow = rrWindow.concat(rrIntervalsMs).slice(-DEFAULT_WINDOW_SIZE);
      }
      if (typeof onMeasurement === "function") {
        onMeasurement(getSnapshot());
      }
    } catch {
      // Ignore les trames malformées pour ne pas interrompre le flux temps réel
    }
  }

  function handleDisconnected() {
    connected = false;
    characteristic = null;
    if (typeof onDisconnect === "function") {
      onDisconnect();
    }
  }

  async function connect() {
    if (!isWebBluetoothSupported(navigatorRef)) {
      throw new Error("Web Bluetooth non supporté dans cet environnement.");
    }

    const selectedDevice = await navigatorRef.bluetooth.requestDevice({
      filters: [{ services: [HR_SERVICE_UUID] }],
    });

    device = selectedDevice;
    if (typeof device.addEventListener === "function") {
      device.addEventListener("gattserverdisconnected", handleDisconnected);
    }

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(HR_SERVICE_UUID);
    const char = await service.getCharacteristic(HR_MEASUREMENT_CHAR_UUID);

    characteristic = char;
    if (typeof characteristic.addEventListener === "function") {
      characteristic.addEventListener(
        "characteristicvaluechanged",
        handleCharacteristicChanged
      );
    }
    if (typeof characteristic.startNotifications === "function") {
      await characteristic.startNotifications();
    }

    connected = true;
    return getSnapshot();
  }

  async function disconnect() {
    try {
      if (characteristic) {
        if (typeof characteristic.removeEventListener === "function") {
          characteristic.removeEventListener(
            "characteristicvaluechanged",
            handleCharacteristicChanged
          );
        }
        if (typeof characteristic.stopNotifications === "function") {
          await characteristic.stopNotifications().catch(() => {});
        }
      }
      if (device && typeof device.removeEventListener === "function") {
        device.removeEventListener("gattserverdisconnected", handleDisconnected);
      }
      if (device?.gatt?.connected && typeof device.gatt.disconnect === "function") {
        device.gatt.disconnect();
      }
    } finally {
      connected = false;
      characteristic = null;
      device = null;
    }
  }

  return {
    connect,
    disconnect,
    getSnapshot,
  };
}

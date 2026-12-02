import { doc, getDocFromServer } from "firebase/firestore";
import { db } from "../firebase";
import {
  buildVirtualUserProfiles,
  hydrateSingleUserSession,
  run200UserLoadBenchmark,
  type BenchmarkProgress,
  type LoadBenchmarkResult,
  type NetworkPressureMode,
  type RunBenchmarkOptions,
  type VirtualSessionProfile,
} from "./loadBenchmark";

export interface LiveStressState {
  isActive: boolean;
  networkMode: NetworkPressureMode;
  simulatedUsers: number;
  uiLagMs: number;
  avgUiLagMs: number;
  signalDelayRangeText: string;
  wavesCompleted: number;
  backgroundReadsSent: number;
  benchmarkRunning: boolean;
  benchmarkProgress: BenchmarkProgress | null;
  benchmarkResult: LoadBenchmarkResult | null;
  benchmarkError: string | null;
}

interface LiveDatasetRef {
  employees: any[];
  kiosks: any[];
  workingData: any[];
  accessRules: Record<string, Record<string, boolean>>;
}

type Listener = (state: LiveStressState) => void;

const listeners = new Set<Listener>();

let state: LiveStressState = {
  isActive: false,
  networkMode: "worst_case",
  simulatedUsers: 200,
  uiLagMs: 0,
  avgUiLagMs: 0,
  signalDelayRangeText: "1,2 – 3,8 detik",
  wavesCompleted: 0,
  backgroundReadsSent: 0,
  benchmarkRunning: false,
  benchmarkProgress: null,
  benchmarkResult: null,
  benchmarkError: null,
};

let datasetRef: LiveDatasetRef = {
  employees: [],
  kiosks: [],
  workingData: [],
  accessRules: {},
};

let virtualProfiles: VirtualSessionProfile[] = [];
let profileCursor = 0;

let rafId = 0;
let lastRafTs = 0;
let recentFrameDeltas: number[] = [];

let cpuWaveTimer: ReturnType<typeof setTimeout> | null = null;
let netWaveTimer: ReturnType<typeof setInterval> | null = null;
let uiPublishTimer: ReturnType<typeof setInterval> | null = null;

let benchmarkAbortController: AbortController | null = null;

function emitState() {
  const snapshot = { ...state };
  listeners.forEach((cb) => cb(snapshot));
}

export function getLiveStressState(): LiveStressState {
  return { ...state };
}

export function subscribeLiveStress(cb: Listener): () => void {
  listeners.add(cb);
  cb({ ...state });
  return () => {
    listeners.delete(cb);
  };
}

export function updateLiveStressDataset(data: LiveDatasetRef) {
  datasetRef = data;
  if (state.isActive) {
    const ruleIds = Object.keys(data.accessRules || {});
    virtualProfiles = buildVirtualUserProfiles(
      state.simulatedUsers,
      data.employees,
      ruleIds.length > 0 ? ruleIds : ["business_analyst"],
    );
  }
}

/**
 * Adds realistic weak-signal delay to user-triggered API or Firestore reloads
 * while Live Stress Mode is active so the operator feels actual slow-network weight.
 */
export async function waitIfLiveStressSignal(
  purpose: "api" | "firestore" = "api",
): Promise<number> {
  if (!state.isActive || state.networkMode !== "worst_case") return 0;

  const baseMin = purpose === "firestore" ? 1500 : 1100;
  const baseMax = purpose === "firestore" ? 3200 : 2600;
  let delayMs = baseMin + Math.random() * (baseMax - baseMin);
  // 20% chance of extra signal drop / retry pause
  if (Math.random() < 0.2) {
    delayMs += 900 + Math.random() * 1400;
  }

  await new Promise((resolve) => setTimeout(resolve, delayMs));
  return Math.round(delayMs);
}

function startRafMonitor() {
  if (rafId) cancelAnimationFrame(rafId);
  lastRafTs = performance.now();
  recentFrameDeltas = [];

  const tick = (now: number) => {
    if (!state.isActive) return;
    const delta = now - lastRafTs;
    lastRafTs = now;
    if (delta > 0 && delta < 10_000) {
      recentFrameDeltas.push(delta);
      if (recentFrameDeltas.length > 40) {
        recentFrameDeltas.shift();
      }
    }
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
}

function runSingleContentionBurst() {
  if (!state.isActive) return;

  const burstStart = performance.now();
  // Hydrate a rotating slice of the 200 concurrent user sessions
  const sliceSize = 32;
  if (virtualProfiles.length > 0) {
    for (let i = 0; i < sliceSize; i += 1) {
      const prof = virtualProfiles[profileCursor % virtualProfiles.length];
      profileCursor = (profileCursor + 1) % virtualProfiles.length;
      hydrateSingleUserSession(
        prof,
        datasetRef.employees,
        datasetRef.kiosks,
        datasetRef.workingData,
        datasetRef.accessRules,
      );
    }
  }

  // Calibrated CPU pressure (~75-115ms per burst, leaving generous event-loop idle time
  // so the user can freely click tabs, filters, inputs, and "Matikan Tekanan")
  const targetBusyMs = state.networkMode === "worst_case" ? 95 : 25;
  while (performance.now() - burstStart < targetBusyMs) {
    // Lightweight arithmetic spin to simulate concurrent client load
    Math.imul(0x9e3779b1, (profileCursor + 1) | 1);
  }

  state.wavesCompleted += 1;
}

function scheduleNextCpuWave() {
  if (!state.isActive) return;
  cpuWaveTimer = setTimeout(() => {
    if (!state.isActive) return;
    runSingleContentionBurst();
    scheduleNextCpuWave();
  }, 550);
}

export function startLiveStress(params: {
  dataset: LiveDatasetRef;
  networkMode?: NetworkPressureMode;
  simulatedUsers?: number;
}) {
  const {
    dataset,
    networkMode = "worst_case",
    simulatedUsers = 200,
  } = params;

  datasetRef = dataset;
  const ruleIds = Object.keys(dataset.accessRules || {});
  virtualProfiles = buildVirtualUserProfiles(
    simulatedUsers,
    dataset.employees,
    ruleIds.length > 0 ? ruleIds : ["business_analyst"],
  );
  profileCursor = 0;

  if (cpuWaveTimer) clearTimeout(cpuWaveTimer);
  if (netWaveTimer) clearInterval(netWaveTimer);
  if (uiPublishTimer) clearInterval(uiPublishTimer);

  state = {
    ...state,
    isActive: true,
    networkMode,
    simulatedUsers,
    uiLagMs: networkMode === "worst_case" ? 140 : 20,
    avgUiLagMs: networkMode === "worst_case" ? 110 : 18,
    signalDelayRangeText:
      networkMode === "worst_case" ? "1,2 – 3,8 detik" : "Normal (tanpa jeda)",
    wavesCompleted: 0,
    backgroundReadsSent: 0,
  };
  emitState();

  startRafMonitor();
  scheduleNextCpuWave();

  // Gentle background concurrent Firestore server check every 4.5s (quota-safe)
  netWaveTimer = setInterval(() => {
    if (!state.isActive) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const ruleId =
      virtualProfiles[profileCursor % Math.max(1, virtualProfiles.length)]
        ?.accessRuleDocId || "business_analyst";

    Promise.all([
      getDocFromServer(doc(db, "access_rules", ruleId)).catch(() => null),
      getDocFromServer(doc(db, "access_rules", ruleId)).catch(() => null),
    ]).then(() => {
      if (!state.isActive) return;
      state.backgroundReadsSent += 2;
      emitState();
    });
  }, 4500);

  // Publish rolling UI lag metrics every 500ms
  uiPublishTimer = setInterval(() => {
    if (!state.isActive) return;
    if (recentFrameDeltas.length > 0) {
      const maxDelta = Math.max(...recentFrameDeltas);
      const avgDelta =
        recentFrameDeltas.reduce((a, b) => a + b, 0) / recentFrameDeltas.length;
      state.uiLagMs = Math.round(maxDelta);
      state.avgUiLagMs = Math.round(avgDelta);
      emitState();
    }
  }, 500);
}

export function stopLiveStress() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (cpuWaveTimer) {
    clearTimeout(cpuWaveTimer);
    cpuWaveTimer = null;
  }
  if (netWaveTimer) {
    clearInterval(netWaveTimer);
    netWaveTimer = null;
  }
  if (uiPublishTimer) {
    clearInterval(uiPublishTimer);
    uiPublishTimer = null;
  }

  state = {
    ...state,
    isActive: false,
    uiLagMs: 0,
    avgUiLagMs: 0,
  };
  emitState();
}

export function abortBackgroundBenchmark() {
  if (benchmarkAbortController) {
    benchmarkAbortController.abort();
    benchmarkAbortController = null;
  }
}

export async function startBackgroundBenchmark(
  options: Omit<RunBenchmarkOptions, "onProgress" | "signal">,
): Promise<LoadBenchmarkResult | null> {
  if (state.benchmarkRunning) return null;

  const controller = new AbortController();
  benchmarkAbortController = controller;

  const targetUsers = options.userCount ?? 200;
  const targetMode = options.networkMode ?? "worst_case";

  state = {
    ...state,
    benchmarkRunning: true,
    benchmarkError: null,
    benchmarkProgress: {
      phase: "cleanup_pre",
      stepIndex: 0,
      totalSteps: options.includeCrudWriteTest !== false ? 7 : 3,
      message:
        targetMode === "worst_case"
          ? `Menyiapkan simulasi tekanan terburuk: ${targetUsers} pengguna masuk bersamaan dengan sinyal jelek...`
          : `Menyiapkan pengujian ${targetUsers} pengguna bersamaan...`,
      percent: 5,
    },
  };
  emitState();

  try {
    const res = await run200UserLoadBenchmark({
      ...options,
      networkMode: targetMode,
      onProgress: (p) => {
        state = {
          ...state,
          benchmarkProgress: p,
        };
        emitState();
      },
      signal: controller.signal,
    });

    state = {
      ...state,
      benchmarkRunning: false,
      benchmarkResult: res,
      benchmarkError: null,
    };
    emitState();
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state = {
      ...state,
      benchmarkRunning: false,
      benchmarkError: msg,
    };
    emitState();
    return null;
  } finally {
    benchmarkAbortController = null;
  }
}

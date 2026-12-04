import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAILS,
  isBootstrappedAdminEmail,
  signInWithGooglePopup,
  signOutFirebase,
  testConnection,
} from "../firebase";
import firebaseConfig from "../../firebase-applet-config.json";
import {
  checkHasRemoteUpdates,
  ensureUserBootstrap,
  fetchAllFirestoreData,
  fetchAllFromCacheOnly,
  getLastSyncTimestampMs,
  LAST_SYNC_STORAGE_KEY,
  migrateNormalizedDatasetToFirestore,
  saveBatchActivityToFirestore,
  saveWeekConfigFirestore,
} from "../services/firestoreDb";
import {
  buildDefaultWeekConfig,
  buildNormalizedCollections,
  computeCellEndingStock,
  FISCAL_MONTH_COLS,
  normalizeOpnameUpdatedBy,
  normalizeWeekConfigDoc,
  recalculateWeeksIdle,
  rollupMonthCellFromWeeks,
  sanitizeWeeksMap,
  toIsoDateStr,
  toStrictDivision,
  toValidDocId,
  type MonthlyOpnameCell,
  type NormalizedDataset,
  type WeekConfigFsDoc,
} from "../utils/firestoreNormalization";
import { customFetch } from "../utils/api";
import { waitIfLiveStressSignal } from "../utils/liveStress";
import { SCRIPT_URL, DEFAULT_ACCESS_RULES } from "../utils/constants";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { cleanForMatch, extractExpFromLot } from "../utils/formatters";
import {
  getOfflineActivityQueue,
  isLikelyNetworkError,
  markOfflineActivityRetry,
  OFFLINE_QUEUE_EVENT,
  removeOfflineActivityById,
  withTimeout,
} from "../utils/offlineQueue";

const ACTIVE_DB_LABEL = firebaseConfig.firestoreDatabaseId || firebaseConfig.projectId || "Firestore";

interface FirebaseContextValue {
  firebaseUser: User | null;
  isAuthReady: boolean;
  isAuthorizedFirebase: boolean;
  isFirestoreConnected: boolean | null;
  isOnline: boolean;
  authError: string | null;
  firestoreReadError: string | null;
  firestoreDataset: NormalizedDataset | null;
  firestoreAccessRules: Record<string, Record<string, boolean>> | null;
  hasFirestoreData: boolean;
  isLoadingFirestore: boolean;
  isMigrating: boolean;
  migrationStage: string | null;
  syncMode: "full" | "delta" | "cache" | null;
  lastSyncAt: number | null;
  needsRefresh: boolean;
  refreshReason: string | null;
  pendingOfflineCount: number;
  isSyncingOfflineQueue: boolean;
  offlineSyncBanner: string | null;
  clearOfflineSyncBanner: () => void;
  connectGoogle: () => Promise<User>;
  disconnectGoogle: () => Promise<void>;
  migrateDatasetToFirestore: (
    dataset: NormalizedDataset,
    accessRules: Record<string, Record<string, boolean>>,
  ) => Promise<{ totalDocs: number }>;
  syncFromSourceToFirestore: () => Promise<{ totalDocs: number }>;
  reloadFromFirestore: (options?: { forceFull?: boolean }) => Promise<NormalizedDataset | null>;
  removeLocalFirestoreDocs: (colName: keyof NormalizedDataset, docIds: string[]) => void;
  applyLocalActivityPatch: (params: {
    kioskName: string;
    checkerName: string;
    items: any[];
  }) => void;
  syncOfflineQueueNow: () => Promise<{ synced: number; failed: number }>;
  retryFirestoreSync: () => void;
  activeWeekConfig: WeekConfigFsDoc;
  saveWeekConfig: (config: WeekConfigFsDoc) => Promise<WeekConfigFsDoc>;
}

const EMPTY_DATASET: NormalizedDataset = {
  employees: [],
  partners: [],
  hybrids: [],
  lots: [],
  dr_shipments: [],
  opname_logs: [],
  week_configs: [],
};

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const isOnline = useOnlineStatus();
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [firestoreReadError, setFirestoreReadError] = useState<string | null>(null);
  const [firestoreDataset, setFirestoreDataset] = useState<NormalizedDataset | null>(null);
  const [firestoreAccessRules, setFirestoreAccessRules] = useState<Record<
    string,
    Record<string, boolean>
  > | null>(null);
  const [isLoadingFirestore, setIsLoadingFirestore] = useState(false);
  const [isFirestoreConnected, setIsFirestoreConnected] = useState<boolean | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);
  const [migrationStage, setMigrationStage] = useState<string | null>(null);
  const [syncMode, setSyncMode] = useState<"full" | "delta" | "cache" | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(() => getLastSyncTimestampMs());
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshReason, setRefreshReason] = useState<string | null>(null);
  const [pendingOfflineCount, setPendingOfflineCount] = useState<number>(
    () => getOfflineActivityQueue().length,
  );
  const [isSyncingOfflineQueue, setIsSyncingOfflineQueue] = useState(false);
  const [offlineSyncBanner, setOfflineSyncBanner] = useState<string | null>(null);
  const [listenerRetryTick, setListenerRetryTick] = useState(0);
  const firestoreDatasetRef = useRef<NormalizedDataset | null>(null);
  const syncingQueueRef = useRef(false);
  const wasOfflineRef = useRef(!isOnline);
  const lastRemoteProbeAtRef = useRef(0);

  useEffect(() => {
    firestoreDatasetRef.current = firestoreDataset;
  }, [firestoreDataset]);

  useEffect(() => {
    const updateCount = () => {
      setPendingOfflineCount(getOfflineActivityQueue().length);
    };
    updateCount();
    window.addEventListener(OFFLINE_QUEUE_EVENT, updateCount);
    window.addEventListener("storage", updateCount);
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_EVENT, updateCount);
      window.removeEventListener("storage", updateCount);
    };
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user && (!user.emailVerified || !isBootstrappedAdminEmail(user.email))) {
        setAuthError(
          `Akses admin ditolak untuk ${user.email || "akun ini"}. Login admin hanya untuk ${BOOTSTRAPPED_ADMIN_EMAILS.join(" / ")}.`,
        );
        setFirebaseUser(null);
        setIsAuthReady(true);
        signOutFirebase().catch(() => {});
        return;
      }

      if (user) {
        setAuthError(null);
      }
      setFirebaseUser(user);
      setIsAuthReady(true);
    });
    return () => unsub();
  }, []);

  const isAuthorizedFirebase = Boolean(
    firebaseUser &&
      firebaseUser.emailVerified &&
      isBootstrappedAdminEmail(firebaseUser.email),
  );

  const reloadFromFirestore = useCallback(
    async (options?: { forceFull?: boolean }): Promise<NormalizedDataset | null> => {
      const current = auth.currentUser;
      const verifiedAdmin =
        current && current.emailVerified && isBootstrappedAdminEmail(current.email)
          ? current
          : null;

      setIsLoadingFirestore(true);
      try {
        const connected = await testConnection();
        setIsFirestoreConnected(connected);

        if (!connected && !options?.forceFull) {
          const cached = await fetchAllFromCacheOnly(verifiedAdmin);
          if (cached) {
            setFirestoreReadError(null);
            setSyncMode("cache");
            setFirestoreDataset(cached.dataset);
            if (Object.keys(cached.accessRules).length > 0) {
              setFirestoreAccessRules(cached.accessRules);
            }
            return cached.dataset;
          }
          if (firestoreDatasetRef.current) {
            setSyncMode("cache");
            return firestoreDatasetRef.current;
          }
        }

        if (verifiedAdmin && connected) {
          await ensureUserBootstrap(verifiedAdmin);
        }

        await waitIfLiveStressSignal("firestore");
        const data = await fetchAllFirestoreData(verifiedAdmin, options);
        setFirestoreReadError(null);
        const resolvedMode = data.syncMode || "delta";
        setSyncMode(resolvedMode);
        setLastSyncAt(getLastSyncTimestampMs());
        if (resolvedMode === "delta" || resolvedMode === "full") {
          setNeedsRefresh(false);
          setRefreshReason(null);
        }
        setFirestoreDataset(data.dataset);
        if (Object.keys(data.accessRules).length > 0) {
          setFirestoreAccessRules(data.accessRules);
        }
        return data.dataset;
      } catch (err: any) {
        const errText = String(err?.message || err || "");
        const isPermDenied =
          errText.toLowerCase().includes("permission") ||
          errText.toLowerCase().includes("insufficient");

        if (!isPermDenied && !options?.forceFull) {
          const cached = await fetchAllFromCacheOnly(verifiedAdmin);
          if (cached) {
            setFirestoreReadError(null);
            setSyncMode("cache");
            setFirestoreDataset(cached.dataset);
            if (Object.keys(cached.accessRules).length > 0) {
              setFirestoreAccessRules(cached.accessRules);
            }
            return cached.dataset;
          }
          if (firestoreDatasetRef.current) {
            setSyncMode("cache");
            setFirestoreReadError(null);
            return firestoreDatasetRef.current;
          }
        }

        if (options?.forceFull && isLikelyNetworkError(err)) {
          throw err;
        }

        setFirestoreReadError(
          isPermDenied
            ? `Akses baca & edit belum aktif di Firestore Rules (${ACTIVE_DB_LABEL}). Publikasikan firestore.rules agar akses terbuka berjalan.`
            : `Gagal terhubung ke database Firebase (${ACTIVE_DB_LABEL}). Periksa koneksi internet Anda.`,
        );
        setFirestoreDataset((prev) => prev || EMPTY_DATASET);
        return firestoreDatasetRef.current || null;
      } finally {
        setIsLoadingFirestore(false);
      }
    },
    [],
  );

  const removeLocalFirestoreDocs = useCallback(
    (colName: keyof NormalizedDataset, docIds: string[]) => {
      const idSet = new Set(docIds.map((id) => String(id || "").trim()).filter(Boolean));
      if (idSet.size === 0) return;
      setFirestoreDataset((prev) => {
        if (!prev) return prev;
        const currentList = (prev[colName] || []) as any[];
        return {
          ...prev,
          [colName]: currentList.filter((item) => !idSet.has(String(item?.doc_id || ""))),
        };
      });
    },
    [],
  );

  const applyLocalActivityPatch = useCallback(
    (params: { kioskName: string; checkerName: string; items: any[] }) => {
      setFirestoreDataset((prev) => {
        const base = prev || EMPTY_DATASET;
        const nextHybrids = [...base.hybrids];
        const nextLots = [...base.lots];
        const nextLogs = [...base.opname_logs];

        const checker = base.employees.find(
          (e) =>
            cleanForMatch(e.full_name) === cleanForMatch(params.checkerName) ||
            cleanForMatch(e.username) === cleanForMatch(params.checkerName),
        );
        const cleanKiosk = cleanForMatch(params.kioskName);
        const rawKioskLower = String(params.kioskName || "").trim().toLowerCase();
        const explicitPartnerId = (params.items || [])
          .map((it) => (it?.partner_id ? String(it.partner_id) : ""))
          .find(Boolean);
        const partner =
          (explicitPartnerId
            ? base.partners.find((p) => p.doc_id === explicitPartnerId)
            : undefined) ||
          base.partners.find(
            (p) =>
              String(p.partner_name || "").trim().toLowerCase() === rawKioskLower &&
              (!checker || p.pic_employee_id === checker.doc_id),
          ) ||
          (checker
            ? base.partners.find(
                (p) =>
                  cleanForMatch(p.partner_name) === cleanKiosk &&
                  p.pic_employee_id === checker.doc_id,
              )
            : undefined) ||
          base.partners.find(
            (p) =>
              cleanForMatch(p.partner_name) === cleanKiosk &&
              cleanForMatch(p.pic_name) === cleanForMatch(params.checkerName),
          ) ||
          base.partners.find((p) => cleanForMatch(p.partner_name) === cleanKiosk);

        const hybridByClean = new Map(
          nextHybrids.map((h) => [cleanForMatch(h.hybrid_name), h]),
        );
        const lotIds = new Set(nextLots.map((l) => toValidDocId(l.doc_id)));
        const logIndexById = new Map(
          nextLogs.map((l, idx) => [toValidDocId(l.doc_id), idx]),
        );
        const logIndexByTuple = new Map<string, number>();
        nextLogs.forEach((l, idx) => {
          const tKey = `${l.partner_id ? toValidDocId(l.partner_id) : "NO_PRT"}__${toValidDocId(l.lot_no)}__${l.crop_year || "FY2026"}`;
          if (!logIndexByTuple.has(tKey)) {
            logIndexByTuple.set(tKey, idx);
          }
        });

        for (const item of params.items || []) {
          const lotNo = toValidDocId(String(item.lot || "").toUpperCase(), "");
          if (!lotNo) continue;

          const lotUpper = String(item.lot || "").trim().toUpperCase();
          const rawHybrid = String(item.hybrid || "").trim();
          const inferredHybrid =
            rawHybrid && rawHybrid.toLowerCase() !== "unknown"
              ? rawHybrid
              : lotUpper.startsWith("PL52B") || lotUpper.startsWith("PJ52B")
                ? "MADU 59"
                : "ADV808";
          const hybName = inferredHybrid.toUpperCase();
          const hybClean = cleanForMatch(hybName);
          let hyb = hybridByClean.get(hybClean);
          if (!hyb) {
            const hybId = `HYB-LOC-${Date.now().toString(36).toUpperCase()}`;
            hyb = {
              doc_id: hybId,
              hybrid_name: hybName,
              crop_type: toStrictDivision(item.crops),
              _localOnly: true,
            } as any;
            hybridByClean.set(hybClean, hyb);
            nextHybrids.push(hyb);
          }

          if (!lotIds.has(lotNo)) {
            lotIds.add(lotNo);
            nextLots.push({
              doc_id: lotNo,
              hybrid_id: hyb.doc_id,
              shipping_date: toIsoDateStr(item.drDate) || "",
              exp_date: toIsoDateStr(item.expired || extractExpFromLot(item.lot)) || "",
              initial_dr_kg: 0,
              _localOnly: true,
            } as any);
          }

          const prtPart = partner ? partner.doc_id : toValidDocId(params.kioskName, "NO_PRT");
          const chkPart = checker ? checker.doc_id : toValidDocId(params.checkerName, "NO_CHK");
          const explicitItemDocId = item?.doc_id ? toValidDocId(String(item.doc_id), "") : "";
          const preferredLogId = toValidDocId(`${prtPart}_${lotNo}_${chkPart}_FY2026`);
          const legacyLogId = toValidDocId(`${prtPart}_${lotNo}_FY2026`);
          const tupleKey = `${partner ? toValidDocId(partner.doc_id) : "NO_PRT"}__${lotNo}__FY2026`;
          const existingIdx =
            explicitItemDocId && logIndexById.has(explicitItemDocId)
              ? logIndexById.get(explicitItemDocId)!
              : logIndexById.has(preferredLogId)
                ? logIndexById.get(preferredLogId)!
                : logIndexById.has(legacyLogId)
                  ? logIndexById.get(legacyLogId)!
                  : logIndexByTuple.has(tupleKey)
                    ? logIndexByTuple.get(tupleKey)!
                    : -1;
          const existingLog = existingIdx >= 0 ? nextLogs[existingIdx] : undefined;
          const logId = existingLog ? existingLog.doc_id : preferredLogId;

          const monthPayload: Record<string, MonthlyOpnameCell | null> = {};
          let prevVal: number | null = null;
          FISCAL_MONTH_COLS.forEach(({ key }) => {
            const isEditedMonth = Boolean(item[`edited_${key}`]);
            const rawVal = Number(item[key]);
            const val = Number.isFinite(rawVal) ? rawVal : 0;
            const itemWeeks = sanitizeWeeksMap(item[`weeks_${key}`]);
            const prevCell = existingLog?.[key];
            const existingWeeks = sanitizeWeeksMap(prevCell?.weeks);
            const mergedWeeks = sanitizeWeeksMap({
              ...(existingWeeks || {}),
              ...(itemWeeks || {}),
            });
            const hasVal =
              item[key] !== undefined &&
              item[key] !== null &&
              String(item[key]).trim() !== "" &&
              (val > 0 || isEditedMonth || Boolean(itemWeeks));

            if (hasVal || prevCell || mergedWeeks) {
              const updSource =
                item[`upd_${key}`] !== undefined && String(item[`upd_${key}`]).trim() !== ""
                  ? item[`upd_${key}`]
                  : prevCell?.updated_by;

              const prevStockNum = prevVal ?? 0;

              if (mergedWeeks && (itemWeeks || (!isEditedMonth && existingWeeks))) {
                const syncedWeeks =
                  !itemWeeks && existingWeeks
                    ? recalculateWeeksIdle(mergedWeeks, prevStockNum) || mergedWeeks
                    : mergedWeeks;
                const rolled = rollupMonthCellFromWeeks(
                  syncedWeeks,
                  normalizeOpnameUpdatedBy(updSource),
                  prevStockNum,
                );
                if (rolled) {
                  monthPayload[key] = rolled;
                  prevVal = computeCellEndingStock(rolled, prevStockNum);
                  return;
                }
              }

              if (!isEditedMonth && !itemWeeks && prevCell) {
                const preservedIn = Math.max(0, Number(prevCell.in) || 0);
                const preservedPog = Math.max(0, Number(prevCell.pog) || 0);
                const preservedIdle =
                  preservedIn === 0 && preservedPog === 0 && prevVal === null
                    ? Number((Number(prevCell.idle) || 0).toFixed(4))
                    : Number((prevStockNum - preservedPog).toFixed(4));
                const preservedCell: MonthlyOpnameCell = {
                  in: preservedIn,
                  idle: preservedIdle,
                  pog: preservedPog,
                  updated_by: normalizeOpnameUpdatedBy(prevCell.updated_by || updSource),
                  ...(mergedWeeks ? { weeks: mergedWeeks } : {}),
                };
                monthPayload[key] = preservedCell;
                prevVal = computeCellEndingStock(preservedCell, prevStockNum);
                return;
              }

              const prevCellEnding = prevCell ? computeCellEndingStock(prevCell, prevStockNum) : 0;
              const qty = hasVal ? Math.max(0, val) : Math.max(0, prevCellEnding);
              const rawInVal = Number(item[`in_${key}`]);
              const hasItemIn = item[`in_${key}`] !== undefined && Number.isFinite(rawInVal);
              const inKg =
                (isEditedMonth || Boolean(item[`has_${key}`])) && hasItemIn
                  ? Math.max(0, rawInVal)
                  : prevVal === null
                    ? qty
                    : qty > prevVal
                      ? qty - prevVal
                      : 0;
              const rawPogVal = Number(item[`pog_${key}`]);
              const hasItemPog = item[`pog_${key}`] !== undefined && Number.isFinite(rawPogVal);
              const pogKg =
                (isEditedMonth || Boolean(item[`has_${key}`])) && hasItemPog
                  ? Math.max(0, rawPogVal)
                  : prevVal !== null && qty < prevVal
                    ? prevVal - qty
                    : 0;
              const idleKg = Number((prevStockNum - pogKg).toFixed(4));
              const nextCell: MonthlyOpnameCell = {
                in: inKg,
                idle: idleKg,
                pog: pogKg,
                updated_by: normalizeOpnameUpdatedBy(updSource),
                ...(mergedWeeks ? { weeks: mergedWeeks } : {}),
              };
              monthPayload[key] = nextCell;
              prevVal = computeCellEndingStock(nextCell, prevStockNum);
            } else {
              monthPayload[key] = null;
            }
          });

          const updatedLog: any = {
            doc_id: logId,
            _key: logId,
            partner_id: partner ? partner.doc_id : null,
            lot_no: lotNo,
            checker_id: checker ? checker.doc_id : existingLog?.checker_id || null,
            crop_year: "FY2026",
            apr: monthPayload.apr || null,
            mei: monthPayload.mei || null,
            jun: monthPayload.jun || null,
            jul: monthPayload.jul || null,
            ags: monthPayload.ags || null,
            sep: monthPayload.sep || null,
            okt: monthPayload.okt || null,
            nov: monthPayload.nov || null,
            des: monthPayload.des || null,
            jan: monthPayload.jan || null,
            feb: monthPayload.feb || null,
            mar: monthPayload.mar || null,
            ...(existingIdx < 0 || (existingLog as any)?._localOnly ? { _localOnly: true } : {}),
          };

          if (existingIdx >= 0) {
            nextLogs[existingIdx] = updatedLog;
          } else {
            logIndexById.set(toValidDocId(logId), nextLogs.length);
            logIndexByTuple.set(tupleKey, nextLogs.length);
            nextLogs.push(updatedLog);
          }
        }

        return {
          ...base,
          hybrids: nextHybrids,
          lots: nextLots,
          opname_logs: nextLogs,
        };
      });
    },
    [],
  );

  const syncOfflineQueueNow = useCallback(async (): Promise<{
    synced: number;
    failed: number;
  }> => {
    const queue = getOfflineActivityQueue();
    if (queue.length === 0) return { synced: 0, failed: 0 };
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return { synced: 0, failed: queue.length };
    }
    if (syncingQueueRef.current) {
      return { synced: 0, failed: 0 };
    }

    syncingQueueRef.current = true;
    setIsSyncingOfflineQueue(true);
    let synced = 0;
    let failed = 0;

    try {
      const current = auth.currentUser;
      const dataset = firestoreDatasetRef.current || EMPTY_DATASET;

      for (const entry of queue) {
        try {
          await withTimeout(
            saveBatchActivityToFirestore(current, {
              kioskName: entry.kioskName,
              checkerName: entry.checkerName,
              items: entry.items,
              currentDataset: dataset,
            }),
            15000,
            "Koneksi terlalu lambat saat mengirim antrean offline.",
          );
          removeOfflineActivityById(entry.id);
          synced++;
        } catch (err: any) {
          failed++;
          markOfflineActivityRetry(entry.id, err?.message || "Gagal kirim ke Firestore");
          if (isLikelyNetworkError(err)) {
            break;
          }
        }
      }

      if (synced > 0) {
        await reloadFromFirestore();
        setOfflineSyncBanner(
          `${synced} aktivitas offline berhasil dikirim ke Firestore saat sinyal kembali!`,
        );
      }
      return { synced, failed };
    } finally {
      syncingQueueRef.current = false;
      setIsSyncingOfflineQueue(false);
      setPendingOfflineCount(getOfflineActivityQueue().length);
    }
  }, [reloadFromFirestore]);

  const migrateDatasetToFirestore = useCallback(
    async (
      dataset: NormalizedDataset,
      accessRules: Record<string, Record<string, boolean>>,
    ) => {
      const current = auth.currentUser;
      setIsMigrating(true);
      setMigrationStage("Menyiapkan sinkronisasi ke Firestore...");
      try {
        const res = await migrateNormalizedDatasetToFirestore(
          current,
          dataset,
          accessRules,
          (msg) => setMigrationStage(msg),
        );
        await reloadFromFirestore({ forceFull: true });
        return res;
      } finally {
        setIsMigrating(false);
        setMigrationStage(null);
      }
    },
    [reloadFromFirestore],
  );

  const syncFromSourceToFirestore = useCallback(async (): Promise<{ totalDocs: number }> => {
    setIsMigrating(true);
    setMigrationStage("Menarik database dari Google Sheets...");
    try {
      const resp = await customFetch(`${SCRIPT_URL}?action=getInitialData&user=adityahead`);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} saat menarik database sumber.`);
      }
      const json = await resp.json();
      if (json?.status !== "success" || !json?.data) {
        throw new Error(json?.message || "Respon database sumber tidak valid.");
      }

      const src = json.data;
      const srcEmployees = Array.isArray(src.employees) ? src.employees : [];
      const srcChannels = Array.isArray(src.channels) ? src.channels : [];
      const srcWorking = Array.isArray(src.workingData) ? src.workingData : [];
      const srcDr = Array.isArray(src.drSalesData) ? src.drSalesData : [];
      if (
        srcEmployees.length === 0 &&
        srcChannels.length === 0 &&
        srcWorking.length === 0 &&
        srcDr.length === 0
      ) {
        throw new Error(
          "Database sumber (Google Sheets / lokal) kosong — sinkronisasi dibatalkan agar data Firestore tidak terhapus.",
        );
      }

      setMigrationStage("Menormalisasi struktur data untuk Firestore...");
      const normalized = buildNormalizedCollections({
        employees: srcEmployees,
        kiosks: srcChannels,
        workingRows: srcWorking,
        drSalesRows: srcDr,
      });

      const rules =
        src.accessRules && Object.keys(src.accessRules).length > 0
          ? src.accessRules
          : DEFAULT_ACCESS_RULES;

      const current = auth.currentUser;
      const res = await migrateNormalizedDatasetToFirestore(
        current,
        normalized,
        rules,
        (msg) => setMigrationStage(msg),
        { replaceStale: true },
      );
      await reloadFromFirestore({ forceFull: true });
      return res;
    } finally {
      setIsMigrating(false);
      setMigrationStage(null);
    }
  }, [reloadFromFirestore]);

  // Pure Delta Mode: Smart Cache + Delta Sync on startup (100% Firestore, no legacy /api overwrite)
  useEffect(() => {
    if (!isAuthReady) return;
    let cancelled = false;

    (async () => {
      try {
        const loaded = await reloadFromFirestore();
        if (cancelled || !loaded) return;
      } catch (err) {
        console.error("Failed to initialize Firestore data:", err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isAuthReady,
    isAuthorizedFirebase,
    firebaseUser,
    listenerRetryTick,
    reloadFromFirestore,
  ]);

  // Auto-flush queued offline submissions when internet returns
  useEffect(() => {
    if (!isAuthReady || !isOnline || !firestoreDataset) return;
    if (getOfflineActivityQueue().length === 0) return;

    const timer = setTimeout(() => {
      syncOfflineQueueNow().catch(() => {});
    }, 1200);
    return () => clearTimeout(timer);
  }, [isAuthReady, isOnline, firestoreDataset, syncOfflineQueueNow]);

  // Smart Refresh Reminder triggers (quota-safe: local checks + throttled 5m focus probe)
  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
      return;
    }

    if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      setNeedsRefresh(true);
      setRefreshReason(
        "Sinyal internet baru tersambung kembali — klik Refresh untuk mengambil data terbaru.",
      );
      return;
    }

    if (syncMode === "cache") {
      setNeedsRefresh(true);
      setRefreshReason(
        "Data masih berasal dari cache offline — sinyal tersedia, klik Refresh untuk sinkronkan.",
      );
    }
  }, [isOnline, syncMode]);

  useEffect(() => {
    if (!isAuthReady || !isOnline) return;

    const STALE_THRESHOLD_MS = 10 * 60 * 1000;
    const PROBE_COOLDOWN_MS = 5 * 60 * 1000;

    const evaluateStaleness = () => {
      if (!lastSyncAt) return;
      if (Date.now() - lastSyncAt >= STALE_THRESHOLD_MS) {
        setNeedsRefresh(true);
        setRefreshReason(
          "Sudah lebih dari 10 menit sejak sinkronisasi terakhir — klik Refresh untuk cek pembaruan.",
        );
      }
    };

    const probeRemoteIfVisible = async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (!lastSyncAt) return;
      const now = Date.now();
      if (now - lastSyncAt < 60 * 1000) return;
      if (now - lastRemoteProbeAtRef.current < PROBE_COOLDOWN_MS) return;

      lastRemoteProbeAtRef.current = now;
      const hasNew = await checkHasRemoteUpdates(lastSyncAt);
      if (hasNew) {
        setNeedsRefresh(true);
        setRefreshReason(
          "Ada pembaruan data baru dari pengguna lain — klik Refresh untuk memuat.",
        );
      }
    };

    evaluateStaleness();
    const interval = setInterval(evaluateStaleness, 60 * 1000);

    const onVisibilityOrFocus = () => {
      evaluateStaleness();
      probeRemoteIfVisible().catch(() => {});
    };

    const onStorageSync = (e: StorageEvent) => {
      if (e.key === LAST_SYNC_STORAGE_KEY && e.newValue) {
        const externalMs = Number(e.newValue);
        if (Number.isFinite(externalMs) && (!lastSyncAt || externalMs > lastSyncAt)) {
          setNeedsRefresh(true);
          setRefreshReason(
            "Ada sinkronisasi terbaru dari tab lain — klik Refresh untuk menyelaraskan tampilan.",
          );
        }
      }
    };

    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("storage", onStorageSync);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("storage", onStorageSync);
    };
  }, [isAuthReady, isOnline, lastSyncAt]);

  const retryFirestoreSync = useCallback(() => {
    setListenerRetryTick((t) => t + 1);
  }, []);

  const clearOfflineSyncBanner = useCallback(() => {
    setOfflineSyncBanner(null);
  }, []);

  const connectGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      const user = await signInWithGooglePopup();
      await ensureUserBootstrap(user);
      return user;
    } catch (err: any) {
      const msg =
        err?.message ||
        `Gagal autentikasi. Gunakan akun ${BOOTSTRAPPED_ADMIN_EMAILS.join(" / ")}.`;
      setAuthError(msg);
      throw err;
    }
  }, []);

  const disconnectGoogle = useCallback(async () => {
    await signOutFirebase();
    setFirebaseUser(null);
    setAuthError(null);
  }, []);

  const activeWeekConfig = useMemo<WeekConfigFsDoc>(() => {
    const configs = firestoreDataset?.week_configs || [];
    const matched = configs.find((c) => c.crop_year === "FY2026" || c.doc_id === "FY2026") || configs[0];
    return matched ? normalizeWeekConfigDoc(matched) : buildDefaultWeekConfig("FY2026");
  }, [firestoreDataset?.week_configs]);

  const saveWeekConfig = useCallback(async (config: WeekConfigFsDoc): Promise<WeekConfigFsDoc> => {
    const current = auth.currentUser;
    const saved = await saveWeekConfigFirestore(current, config);
    setFirestoreDataset((prev) => {
      const base = prev || EMPTY_DATASET;
      const prevConfigs = [...(base.week_configs || [])];
      const idx = prevConfigs.findIndex(
        (c) => c.doc_id === saved.doc_id || c.crop_year === saved.crop_year,
      );
      if (idx >= 0) prevConfigs[idx] = saved;
      else prevConfigs.push(saved);
      return {
        ...base,
        week_configs: prevConfigs,
      };
    });
    return saved;
  }, []);

  const hasFirestoreData = Boolean(
    firestoreDataset &&
      (firestoreDataset.employees.length > 0 ||
        firestoreDataset.partners.length > 0 ||
        firestoreDataset.opname_logs.length > 0 ||
        firestoreDataset.dr_shipments.length > 0),
  );

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        isAuthReady,
        isAuthorizedFirebase,
        isFirestoreConnected,
        isOnline,
        authError,
        firestoreReadError,
        firestoreDataset,
        firestoreAccessRules,
        hasFirestoreData,
        isLoadingFirestore,
        isMigrating,
        migrationStage,
        syncMode,
        lastSyncAt,
        needsRefresh,
        refreshReason,
        pendingOfflineCount,
        isSyncingOfflineQueue,
        offlineSyncBanner,
        clearOfflineSyncBanner,
        connectGoogle,
        disconnectGoogle,
        migrateDatasetToFirestore,
        syncFromSourceToFirestore,
        reloadFromFirestore,
        removeLocalFirestoreDocs,
        applyLocalActivityPatch,
        syncOfflineQueueNow,
        retryFirestoreSync,
        activeWeekConfig,
        saveWeekConfig,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
};

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error("useFirebase must be used inside FirebaseProvider");
  }
  return ctx;
}

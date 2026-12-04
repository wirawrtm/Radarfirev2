import React, { useState, useMemo, useCallback, useEffect } from "react";
import { cleanForMatch, extractExpFromLot, getValidCategory } from "../../utils/formatters";
import { checkIsBusinessAnalyst, normalizePosition } from "../../utils/hierarchy";
import { MONTH_KEYS } from "../../utils/constants";
import { PartnerEditModal } from "../modals/PartnerEditModal";
import { PartnerDeleteModal } from "../modals/PartnerDeleteModal";
import { EmployeeEditModal } from "../modals/EmployeeEditModal";
import { EmployeeDeleteModal } from "../modals/EmployeeDeleteModal";
import { StickyHorizontalScroll } from "../common/StickyHorizontalScroll";
import { useFirebase } from "../../contexts/FirebaseContext";
import {
  buildDefaultWeekConfig,
  buildNormalizedCollections,
  computeCellEndingStock,
  formatToDDMMYYYY,
  formatWeekRangeShort,
  getDefaultMonthWeekRanges,
  getFiscalPeriodForMonth,
  getWeekRangeDayCount,
  getWeekRangesForMonth,
  normalizeOpnameUpdatedBy,
  normalizeWeekConfigDoc,
  recalculateWeeksIdle,
  rollupMonthCellFromWeeks,
  sanitizeWeeksMap,
  toStrictDivision,
  WEEK_KEYS,
  type FiscalMonthKey,
  type OpnameUpdatedBy,
  type WeekConfigFsDoc,
  type WeekKey,
  type WeeklyOpnameCell,
} from "../../utils/firestoreNormalization";
import {
  bulkAddDrShipmentsFirestore,
  bulkAddEmployeesFirestore,
  bulkAddHybridsFirestore,
  bulkAddOpnameLogsFirestore,
  bulkAddPartnersFirestore,
  bulkDeleteCollectionDocsFirestore,
  bulkUpdateDrShipmentsFirestore,
  bulkUpdateEmployeesFirestore,
  bulkUpdateHybridsFirestore,
  bulkUpdateOpnameLogsFirestore,
  bulkUpdatePartnersFirestore,
  carryoverOpnameLogsMonthFirestore,
  saveUploadedDrToFirestore,
} from "../../services/firestoreDb";
import firestoreRulesText from "../../../firestore.rules?raw";
import firebaseConfig from "../../../firebase-applet-config.json";

export interface TempTabProps {
  consolidationSuccessMsg: string | null;
  isTempProceeded: boolean;
  setIsTempProceeded: React.Dispatch<React.SetStateAction<boolean>>;
  expandedTempRowId: string | null;
  setExpandedTempRowId: React.Dispatch<React.SetStateAction<string | null>>;
  selectedConsolidateMonth: number;
  setSelectedConsolidateMonth: React.Dispatch<React.SetStateAction<number>>;
  isConsolidatingDb: boolean;
  handleConsolidateDatabase: () => void;
  tempSearchQuery: string;
  setTempSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  rawWorkingData: any[];
  workingData: any[];
  drSalesData: any[];
  tempSortBy: string;
  setTempSortBy: React.Dispatch<React.SetStateAction<string>>;
  tempSortOrder: "asc" | "desc";
  setTempSortOrder: React.Dispatch<React.SetStateAction<"asc" | "desc">>;
  updatingRowMonthId: number | null;
  handleUpdateInputMonth: (rowNumber: number, newMonthIdx: number) => void;
  kiosks?: any[];
  employees?: any[];
  userData?: any;
  accessRules?: Record<string, any>;
  availableProvinces?: string[];
  allCategories?: string[];
  availableGroups?: string[];
  myActiveSubordinates?: any[];
  partnerEditModal?: { isOpen: boolean; item: any };
  setPartnerEditModal?: React.Dispatch<React.SetStateAction<{ isOpen: boolean; item: any }>>;
  partnerDeleteModal?: { isOpen: boolean; item: any };
  setPartnerDeleteModal?: React.Dispatch<React.SetStateAction<{ isOpen: boolean; item: any }>>;
  employeeEditModal?: { isOpen: boolean; item: any };
  setEmployeeEditModal?: React.Dispatch<React.SetStateAction<{ isOpen: boolean; item: any }>>;
  employeeDeleteModal?: { isOpen: boolean; item: any };
  setEmployeeDeleteModal?: React.Dispatch<React.SetStateAction<{ isOpen: boolean; item: any }>>;
  handleEditPartnerSave?: (id: any, newPic: any, additionalData?: any) => Promise<void>;
  handleDeletePartnerConfirm?: () => Promise<void>;
  handleEditEmployeeSave?: (originalName: string, updatedFields: any, isAdd?: boolean) => Promise<void>;
  handleDeleteEmployeeConfirm?: () => Promise<void>;
  isActionLoading?: boolean;
  onRefreshDatabase?: () => Promise<void>;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

type CollectionKey =
  | "opname_logs"
  | "dr_shipments"
  | "hybrids"
  | "partners"
  | "employees";

const padId = (prefix: string, num: number, len = 3) =>
  `${prefix}-${String(num).padStart(len, "0")}`;

const toIsoDateStr = (raw: any): string => {
  if (!raw || raw === "N/A" || raw === "-") return "";
  const str = String(raw).trim();
  if (!str) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);

  const monthMap: Record<string, string> = {
    jan: "01", feb: "02", mar: "03", apr: "04", may: "05", mei: "05",
    jun: "06", jul: "07", aug: "08", ags: "08", agu: "08", sep: "09",
    oct: "10", okt: "10", nov: "11", dec: "12", des: "12",
  };

  const parts = str.split(/[\s/\-.:]+/);
  if (parts.length >= 3) {
    const p0 = parts[0].padStart(2, "0");
    const p1 = parts[1].toLowerCase();
    let month = "01";
    if (/^\d+$/.test(p1)) {
      month = String(Math.min(12, Math.max(1, parseInt(p1, 10)))).padStart(2, "0");
    } else {
      const matched = Object.keys(monthMap).find((k) => p1.startsWith(k));
      if (matched) month = monthMap[matched];
    }
    let year = parts[2];
    if (year.length === 2) year = parseInt(year, 10) > 50 ? `19${year}` : `20${year}`;
    else if (year.length > 4) year = year.slice(0, 4);
    if (/^\d{4}$/.test(year) && /^\d{2}$/.test(p0)) return `${year}-${month}-${p0}`;
  }
  return str;
};

const CROP_YEAR_ORDER = [3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2];
const PERIOD_ISO = [
  "2027-01", "2027-02", "2027-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
];

type MonthlyOpnameCell = {
  in: number;
  idle: number;
  pog: number;
  updated_by: OpnameUpdatedBy;
  weeks?: Partial<Record<WeekKey, WeeklyOpnameCell>>;
};

const FISCAL_MONTH_COLS: Array<{
  key: "apr" | "mei" | "jun" | "jul" | "ags" | "sep" | "okt" | "nov" | "des" | "jan" | "feb" | "mar";
  label: string;
  mIdx: number;
  period: string;
}> = [
  { key: "apr", label: "apr (2026-04)", mIdx: 3, period: "2026-04" },
  { key: "mei", label: "mei (2026-05)", mIdx: 4, period: "2026-05" },
  { key: "jun", label: "jun (2026-06)", mIdx: 5, period: "2026-06" },
  { key: "jul", label: "jul (2026-07)", mIdx: 6, period: "2026-07" },
  { key: "ags", label: "ags (2026-08)", mIdx: 7, period: "2026-08" },
  { key: "sep", label: "sep (2026-09)", mIdx: 8, period: "2026-09" },
  { key: "okt", label: "okt (2026-10)", mIdx: 9, period: "2026-10" },
  { key: "nov", label: "nov (2026-11)", mIdx: 10, period: "2026-11" },
  { key: "des", label: "des (2026-12)", mIdx: 11, period: "2026-12" },
  { key: "jan", label: "jan (2027-01)", mIdx: 0, period: "2027-01" },
  { key: "feb", label: "feb (2027-02)", mIdx: 1, period: "2027-02" },
  { key: "mar", label: "mar (2027-03)", mIdx: 2, period: "2027-03" },
];

export const TempTab: React.FC<TempTabProps> = ({
  consolidationSuccessMsg,
  tempSearchQuery,
  setTempSearchQuery,
  rawWorkingData,
  workingData,
  drSalesData,
  kiosks = [],
  employees = [],
  userData,
  accessRules = {},
  availableProvinces = [],
  allCategories = ["Distributor", "R1", "R2"],
  availableGroups = ["Field Corn", "Fresh Corn", "Vegetables", "All"],
  myActiveSubordinates = [],
  partnerEditModal,
  setPartnerEditModal,
  partnerDeleteModal,
  setPartnerDeleteModal,
  employeeEditModal,
  setEmployeeEditModal,
  employeeDeleteModal,
  setEmployeeDeleteModal,
  handleEditPartnerSave,
  handleDeletePartnerConfirm,
  handleEditEmployeeSave,
  handleDeleteEmployeeConfirm,
  isActionLoading = false,
  isFullscreen = false,
  onToggleFullscreen,
}) => {
  const [activeCollection, setActiveCollection] = useState<CollectionKey>("opname_logs");
  const [viewMode, setViewMode] = useState<"table" | "json">("table");
  const isGlobalBa = useMemo(() => checkIsBusinessAnalyst(userData), [userData]);
  const [activeDivision, setActiveDivision] = useState<
    "All" | "Field Corn" | "Fresh Corn" | "Vegetables"
  >(() => {
    const raw = String(userData?.group || userData?.division || "").toLowerCase();
    if (raw.includes("fresh")) return "Fresh Corn";
    if (raw.includes("veg")) return "Vegetables";
    if (raw.includes("field")) return "Field Corn";
    return "All";
  });
  const [simulatedLoginEmpId, setSimulatedLoginEmpId] = useState<string>("ADMIN_DIV");
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [colUniqueFilters, setColUniqueFilters] = useState<Record<string, string[]>>({});
  const [headerModal, setHeaderModal] = useState<{
    colKey: CollectionKey;
    field: string;
    label: string;
  } | null>(null);
  const [activeIdTooltip, setActiveIdTooltip] = useState<{
    id: string;
    name: string;
    detail: string;
    targetCol?: CollectionKey;
    x: number;
    y: number;
    placeAbove?: boolean;
  } | null>(null);
  const [sortConfig, setSortConfig] = useState<{ field: string; dir: "asc" | "desc" }>({
    field: "partner_id",
    dir: "asc",
  });
  const [opnameMetricView, setOpnameMetricView] = useState<
    "combined" | "in" | "idle" | "pog" | "updated_by" | "weeks"
  >("combined");
  const [weekFocusMonth, setWeekFocusMonth] = useState<"all" | FiscalMonthKey>("all");
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const {
    firebaseUser,
    firestoreDataset,
    activeWeekConfig,
    isAuthorizedFirebase,
    hasFirestoreData,
    isLoadingFirestore,
    isMigrating,
    migrationStage,
    syncMode,
    isOnline,
    lastSyncAt,
    needsRefresh,
    refreshReason,
    pendingOfflineCount,
    isSyncingOfflineQueue,
    connectGoogle,
    disconnectGoogle,
    migrateDatasetToFirestore,
    syncFromSourceToFirestore,
    reloadFromFirestore,
    removeLocalFirestoreDocs,
    syncOfflineQueueNow,
    saveWeekConfig,
  } = useFirebase();

  const [uploadedDrRows, setUploadedDrRows] = useState<any[]>([]);
  const [drUploadStats, setDrUploadStats] = useState<{
    total: number;
    matchedExisting: number;
    autoCreatedPartner: number;
  } | null>(null);
  const [isUploadingDr, setIsUploadingDr] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showRulesPanel, setShowRulesPanel] = useState(false);
  const [copiedRules, setCopiedRules] = useState(false);

  const mergedDrSales = useMemo(
    () => [...(drSalesData || []), ...uploadedDrRows],
    [drSalesData, uploadedDrRows],
  );

  const showToast = useCallback((msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback((prev) => (prev === msg ? null : prev)), 4000);
  }, []);

  const handleCopyFirestoreRules = useCallback(async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(firestoreRulesText);
      } else {
        const ta = document.createElement("textarea");
        ta.value = firestoreRulesText;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedRules(true);
      showToast("Isi firestore.rules berhasil disalin ke clipboard.");
      setTimeout(() => setCopiedRules(false), 2500);
    } catch {
      setShowRulesPanel(true);
      showToast("Silakan pilih & salin teks firestore.rules dari panel di bawah.");
    }
  }, [showToast]);

  const handleDownloadFirestoreRules = useCallback(() => {
    const blob = new Blob([firestoreRulesText], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "firestore.rules";
    a.click();
    URL.revokeObjectURL(url);
    showToast("File firestore.rules berhasil diunduh.");
  }, [showToast]);

  const handleSelectCollection = (col: CollectionKey) => {
    setActiveCollection(col);
    setHeaderModal(null);
    setActiveIdTooltip(null);
    setSortConfig({ field: col === "opname_logs" ? "partner_id" : "doc_id", dir: "asc" });
  };

  const setColumnSearch = (colKey: CollectionKey, field: string, val: string) => {
    const key = `${colKey}.${field}`;
    setColFilters((prev) => ({ ...prev, [key]: val }));
  };

  const getColumnSearch = (colKey: CollectionKey, field: string): string =>
    colFilters[`${colKey}.${field}`] || "";

  const getColumnUniqueSelected = (colKey: CollectionKey, field: string): string[] | undefined =>
    colUniqueFilters[`${colKey}.${field}`];

  const toggleColumnUniqueValue = (colKey: CollectionKey, field: string, value: string, allOptions: string[]) => {
    const key = `${colKey}.${field}`;
    setColUniqueFilters((prev) => {
      const current = prev[key];
      // If undefined (all currently allowed), clicking unchecks `value` by selecting all others
      const nextSet = new Set(current === undefined ? allOptions : current);
      if (nextSet.has(value)) {
        nextSet.delete(value);
      } else {
        nextSet.add(value);
      }
      if (nextSet.size >= allOptions.length && allOptions.length > 0) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: Array.from(nextSet) };
    });
  };

  const setColumnUniqueAll = (colKey: CollectionKey, field: string) => {
    const key = `${colKey}.${field}`;
    setColUniqueFilters((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const clearColumnUniqueAll = (colKey: CollectionKey, field: string) => {
    const key = `${colKey}.${field}`;
    setColUniqueFilters((prev) => ({ ...prev, [key]: [] }));
  };

  const hasActiveColFilters = useMemo(
    () =>
      Object.entries(colFilters).some(
        ([k, v]) => k.startsWith(`${activeCollection}.`) && String(v || "").trim() !== "",
      ) ||
      Object.entries(colUniqueFilters).some(
        ([k, v]) => k.startsWith(`${activeCollection}.`) && Array.isArray(v),
      ),
    [colFilters, colUniqueFilters, activeCollection],
  );

  const clearActiveCollectionFilters = () => {
    setColFilters((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((k) => {
        if (k.startsWith(`${activeCollection}.`)) delete next[k];
      });
      return next;
    });
    setColUniqueFilters((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((k) => {
        if (k.startsWith(`${activeCollection}.`)) delete next[k];
      });
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setHeaderModal(null);
        setActiveIdTooltip(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const toStrictDivision = (raw: any): "Field Corn" | "Fresh Corn" | "Vegetables" => {
    const s = String(raw || "").toLowerCase();
    if (s.includes("fresh")) return "Fresh Corn";
    if (s.includes("veg")) return "Vegetables";
    return "Field Corn";
  };

  const sourceWorking = useMemo(
    () => (rawWorkingData && rawWorkingData.length > 0 ? rawWorkingData : workingData || []),
    [rawWorkingData, workingData],
  );

  // ============================================================================
  // REAL NORMALIZED COLLECTIONS (READY FOR FIREBASE FIRESTORE / RELATIONAL DB)
  // ============================================================================

  // 1. COLLECTION: employees (doc_id: EMP-xxx — Login Auth, 2 Divisi Sales, & Downline Hierarchy)
  const { employeesCol, empByClean, empById } = useMemo(() => {
    const readPwdMap = (): Record<string, string> => {
      try {
        return JSON.parse(localStorage.getItem("radar_emp_passwords") || "{}");
      } catch {
        return {};
      }
    };
    const pwdMap = readPwdMap();

    const getRoleLevel = (posRaw: string, rawLvl: any): number => {
      const p = String(posRaw || "").toLowerCase();
      if (p.includes("admin") || p.includes("country head") || p.includes("business analyst"))
        return 5;
      if (p.includes("commercial lead") || (p.includes("sales manager") && !p.includes("area")))
        return 4;
      if (p.includes("area sales manager")) return 3;
      if (p.includes("sales agronomist")) return 2;
      if (p.includes("business solution")) return 1;
      return Number(rawLvl) || 1;
    };

    let baseDocs: Array<{
      doc_id: string;
      username: string;
      password: string;
      full_name: string;
      position: string;
      role_level: number;
      upline_id: string | null;
      subordinate_ids: string[];
      access_scope_ids: string[];
      division_group: "Field Corn" | "Fresh Corn" | "Vegetables" | "All";
      province: string;
      area: string;
      status: "Aktif" | "Nonaktif";
      _raw: any;
    }>;

    if (firestoreDataset) {
      const rawById = new Map<string, any>();
      (employees || []).forEach((e) => {
        if (e.doc_id) rawById.set(String(e.doc_id), e);
      });

      baseDocs = (firestoreDataset.employees || []).map((e) => {
        const position = String(e.position || "Business Solution").trim();
        const role_level = getRoleLevel(position, e.role_level);
        const division_group: "Field Corn" | "Fresh Corn" | "Vegetables" | "All" =
          String(e.division_group || "").trim().toLowerCase() === "all"
            ? "All"
            : toStrictDivision(e.division_group || position);
        const uname = String(e.username || "").trim().toLowerCase();
        const resolvedPwd = pwdMap[e.doc_id] || pwdMap[uname] || e._password || "123";
        const matchedRaw = rawById.get(e.doc_id) || {
          doc_id: e.doc_id,
          name: e.full_name,
          user: uname,
          email: e.picEmail || uname.toUpperCase(),
          position,
          level: String(role_level),
          upline_id: e.upline_id,
          group: division_group,
          province: e.province,
          area: e.area,
          status: e.status,
          password: resolvedPwd,
        };
        return {
          doc_id: e.doc_id,
          username: uname,
          password: resolvedPwd,
          full_name: String(e.full_name || "").trim(),
          position,
          role_level,
          upline_id: e.upline_id || null,
          subordinate_ids: [],
          access_scope_ids: [],
          division_group,
          province: String(e.province || "-").trim(),
          area: String(e.area || e.province || "-").trim(),
          status: e.status === "Nonaktif" ? "Nonaktif" : "Aktif",
          _raw: matchedRaw,
        };
      });
    } else {
      const tempIdByClean = new Map<string, string>();
      (employees || []).forEach((e, idx) => {
        const docId = e.doc_id ? String(e.doc_id) : padId("EMP", idx + 1, 3);
        const cn = cleanForMatch(e.name || "");
        if (cn) tempIdByClean.set(cn, docId);
      });
      (employees || []).forEach((e, idx) => {
        const docId = e.doc_id ? String(e.doc_id) : padId("EMP", idx + 1, 3);
        const cu = cleanForMatch(e.user || "");
        if (cu && !tempIdByClean.has(cu)) tempIdByClean.set(cu, docId);
      });

      baseDocs = (employees || []).map((e, idx) => {
        const doc_id = e.doc_id ? String(e.doc_id) : padId("EMP", idx + 1, 3);
        const uplineClean = cleanForMatch(e.upline || "");
        const upline_id = e.upline_id
          ? String(e.upline_id)
          : uplineClean && tempIdByClean.has(uplineClean)
            ? tempIdByClean.get(uplineClean)!
            : null;
        const position = String(e.position || "Business Solution").trim();
        const role_level = getRoleLevel(position, e.level);
        const rawGroup = String(e.group || e.division_group || position).trim().toLowerCase();
        const division_group: "Field Corn" | "Fresh Corn" | "Vegetables" | "All" =
          rawGroup === "all" ? "All" : toStrictDivision(e.group || position);
        const uname = String(e.user || e.email || "").trim().toLowerCase();

        return {
          doc_id,
          username: uname,
          password: pwdMap[doc_id] || pwdMap[uname] || String(e.password || "123").trim(),
          full_name: String(e.name || "").trim(),
          position,
          role_level,
          upline_id,
          subordinate_ids: [] as string[],
          access_scope_ids: [] as string[],
          division_group,
          province: String(e.province || "-").trim(),
          area: String(e.area || e.province || "-").trim(),
          status: String(e.status || "").toLowerCase().includes("non") ? "Nonaktif" : "Aktif",
          _raw: e,
        };
      });
    }

    // Build Downline Tree (BFS) per Divisi (Field Corn / Vegetables)
    const childrenByUpline = new Map<string, string[]>();
    baseDocs.forEach((d) => {
      if (d.upline_id) {
        const list = childrenByUpline.get(d.upline_id) || [];
        list.push(d.doc_id);
        childrenByUpline.set(d.upline_id, list);
      }
    });

    const docs = baseDocs.map((d) => {
      if (d.role_level >= 5 && d.division_group === "All") {
        const divSubs = baseDocs
          .filter(
            (other) =>
              other.doc_id !== d.doc_id &&
              (d.division_group === "All" || other.division_group === d.division_group),
          )
          .map((other) => other.doc_id);
        return {
          ...d,
          subordinate_ids: divSubs,
          access_scope_ids: [d.doc_id, ...divSubs],
        };
      }

      const subs: string[] = [];
      const visited = new Set<string>([d.doc_id]);
      const queue = [...(childrenByUpline.get(d.doc_id) || [])];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (!visited.has(curr)) {
          visited.add(curr);
          const childDoc = baseDocs.find((x) => x.doc_id === curr);
          if (!childDoc || childDoc.division_group === d.division_group) {
            subs.push(curr);
          }
          const grandChildren = childrenByUpline.get(curr) || [];
          queue.push(...grandChildren);
        }
      }
      return {
        ...d,
        subordinate_ids: subs,
        access_scope_ids: [d.doc_id, ...subs],
      };
    });

    const lookup = new Map<string, (typeof docs)[0]>();
    const byId = new Map<string, (typeof docs)[0]>();
    docs.forEach((d) => {
      byId.set(d.doc_id, d);
      if (d.full_name) lookup.set(cleanForMatch(d.full_name), d);
    });
    docs.forEach((d) => {
      if (d.username) {
        const uk = cleanForMatch(d.username);
        if (uk && !lookup.has(uk)) lookup.set(uk, d);
      }
    });
    return { employeesCol: docs, empByClean: lookup, empById: byId };
  }, [firestoreDataset, employees]);

  // 2. COLLECTION: partners (doc_id: PRT-xxx)
  const { partnersCol, partnerByClean, partnerById } = useMemo(() => {
    if (firestoreDataset) {
      const kioskById = new Map<string, any>();
      (kiosks || []).forEach((k) => {
        if (k.doc_id) kioskById.set(String(k.doc_id), k);
      });

      const docs = (firestoreDataset.partners || []).map((p) => ({
        doc_id: p.doc_id,
        partner_name: p.partner_name,
        category: p.category,
        pic_employee_id: p.pic_employee_id || null,
        division_group: toStrictDivision(p.division_group),
        province: p.province || "-",
        area: p.area || "-",
        _raw:
          kioskById.get(p.doc_id) || {
            id: p.doc_id,
            doc_id: p.doc_id,
            name: p.partner_name,
            category: p.category,
            pic: p.pic_name || "",
            pic_employee_id: p.pic_employee_id,
            province: p.province,
            area: p.area,
            group: p.division_group,
          },
      }));
      const lookup = new Map<string, (typeof docs)[0]>();
      const byId = new Map<string, (typeof docs)[0]>();
      docs.forEach((d) => {
        byId.set(d.doc_id, d);
        lookup.set(cleanForMatch(d.partner_name), d);
      });
      return { partnersCol: docs, partnerByClean: lookup, partnerById: byId };
    }

    const seen = new Set<string>();
    const docs: Array<{
      doc_id: string;
      partner_name: string;
      category: string;
      pic_employee_id: string | null;
      division_group: string;
      province: string;
      area: string;
      _raw: any;
    }> = [];

    const registerPartner = (nameRaw: string, catRaw: any, picRaw: string, provRaw: string, areaRaw: string, groupRaw: string, rawObj: any) => {
      const name = String(nameRaw || "").trim();
      const ck = cleanForMatch(name);
      if (!ck || seen.has(ck)) return;
      seen.add(ck);

      const category = getValidCategory(catRaw, undefined, name);
      const emp = empByClean.get(cleanForMatch(picRaw));

      docs.push({
        doc_id: padId("PRT", docs.length + 1, 3),
        partner_name: name,
        category,
        pic_employee_id: emp ? emp.doc_id : null,
        division_group: emp ? emp.division_group : toStrictDivision(groupRaw),
        province: String(provRaw || emp?.province || "-").trim(),
        area: String(areaRaw || provRaw || emp?.area || "-").trim(),
        _raw: rawObj,
      });
    };

    (kiosks || []).forEach((k) => {
      registerPartner(k.name, k.category, k.pic, k.province, k.area, k.group, k);
    });
    sourceWorking.forEach((w) => {
      registerPartner(w.kiosk || w.channel || w.toko, w.category, w.user || w.pic, w.province, w.area, w.crops, w);
    });
    mergedDrSales.forEach((d) => {
      registerPartner(d.channel, "Distributor", d.pic || "", d.province || "", d.area || "", d.crops, d);
    });

    const lookup = new Map<string, (typeof docs)[0]>();
    const byId = new Map<string, (typeof docs)[0]>();
    docs.forEach((d) => {
      byId.set(d.doc_id, d);
      lookup.set(cleanForMatch(d.partner_name), d);
    });
    return { partnersCol: docs, partnerByClean: lookup, partnerById: byId };
  }, [firestoreDataset, kiosks, sourceWorking, mergedDrSales, empByClean]);

  // 3. COLLECTION: hybrids (doc_id: HYB-xxx — Hanya Field Corn atau Vegetables)
  const { hybridsCol, hybridByClean } = useMemo(() => {
    if (firestoreDataset) {
      const docs = (firestoreDataset.hybrids || []).map((h) => ({
        doc_id: h.doc_id,
        hybrid_name: h.hybrid_name,
        sku: h.sku || "",
        crop_type: toStrictDivision(h.crop_type),
      }));
      const lookup = new Map<string, (typeof docs)[0]>();
      docs.forEach((d) => lookup.set(cleanForMatch(d.hybrid_name), d));
      return { hybridsCol: docs, hybridByClean: lookup };
    }

    const map = new Map<string, { hybrid_name: string; sku: string; crop_type: "Field Corn" | "Fresh Corn" | "Vegetables" }>();

    mergedDrSales.forEach((d) => {
      const hName = String(d.hybrid || "").trim().toUpperCase();
      if (!hName) return;
      const ck = cleanForMatch(hName);
      if (!map.has(ck)) {
        map.set(ck, {
          hybrid_name: hName,
          sku: String(d.sku || "").trim(),
          crop_type: toStrictDivision(d.crops),
        });
      }
    });

    sourceWorking.forEach((w) => {
      const hName = String(w.hybrid || "").trim().toUpperCase();
      if (!hName) return;
      const ck = cleanForMatch(hName);
      if (!map.has(ck)) {
        map.set(ck, {
          hybrid_name: hName,
          sku: String(w.sku || "").trim(),
          crop_type: toStrictDivision(w.crops),
        });
      }
    });

    const sorted = Array.from(map.values()).sort((a, b) =>
      a.hybrid_name.localeCompare(b.hybrid_name),
    );

    const docs = sorted.map((h, i) => ({
      doc_id: padId("HYB", i + 1, 3),
      hybrid_name: h.hybrid_name,
      sku: h.sku,
      crop_type: h.crop_type,
    }));

    const lookup = new Map<string, (typeof docs)[0]>();
    docs.forEach((d) => lookup.set(cleanForMatch(d.hybrid_name), d));
    return { hybridsCol: docs, hybridByClean: lookup };
  }, [firestoreDataset, mergedDrSales, sourceWorking]);

  // 4. COLLECTION: lots (doc_id: lot_no) & 5. COLLECTION: dr_shipments (doc_id: DR-xxx)
  const { lotsCol, drShipmentsCol } = useMemo(() => {
    if (firestoreDataset) {
      return {
        lotsCol: (firestoreDataset.lots || []).map((l) => ({
          doc_id: l.doc_id,
          hybrid_id: l.hybrid_id || null,
          sku: l.sku || "",
          shipping_date: l.shipping_date || "",
          exp_date: l.exp_date || "",
          initial_dr_kg: Number(l.initial_dr_kg) || 0,
        })),
        drShipmentsCol: (firestoreDataset.dr_shipments || []).map((d) => ({
          doc_id: d.doc_id,
          shipping_date: d.shipping_date || "",
          partner_id: d.partner_id || null,
          lot_no: d.lot_no || "",
          sku: d.sku || "",
          exp_date: d.exp_date || "",
          shipped_qty_kg: Number(d.shipped_qty_kg) || 0,
        })),
      };
    }

    const lotMap = new Map<
      string,
      {
        doc_id: string;
        hybrid_id: string | null;
        sku: string;
        shipping_date: string;
        exp_date: string;
        initial_dr_kg: number;
      }
    >();

    const seenDr = new Set<string>();
    const drDocs: Array<{
      doc_id: string;
      shipping_date: string;
      partner_id: string | null;
      lot_no: string;
      sku: string;
      exp_date: string;
      shipped_qty_kg: number;
    }> = [];

    const stripCorpPrefix = (s: string) =>
      cleanForMatch(s).replace(/^(pt|cv|ud|toko|kios|udt|pd)+/, "");

    const findPartnerByName = (rawName: string) => {
      const ck = cleanForMatch(rawName);
      if (!ck) return undefined;
      const exact = partnerByClean.get(ck);
      if (exact) return exact;
      const stripped = stripCorpPrefix(rawName);
      if (!stripped) return undefined;
      for (const [, pDoc] of partnerByClean.entries()) {
        if (stripCorpPrefix(pDoc.partner_name) === stripped) return pDoc;
      }
      return undefined;
    };

    mergedDrSales.forEach((d) => {
      const lot_no = String(d.lot || "").trim().toUpperCase();
      const cl = cleanForMatch(lot_no);
      const shipping_date = toIsoDateStr(d.drDate);
      const custClean = cleanForMatch(d.channel || "");
      const partner = findPartnerByName(d.channel || "");
      const shipped_qty_kg = Number(d.qty) || 0;

      const dedupKey = `${cl}|${shipping_date}|${custClean}|${shipped_qty_kg}`;
      if (seenDr.has(dedupKey)) return;
      seenDr.add(dedupKey);

      const hyb = hybridByClean.get(cleanForMatch(d.hybrid || ""));
      const expRaw =
        !d.expired || d.expired === "N/A" || d.expired === "-"
          ? extractExpFromLot(lot_no)
          : d.expired;
      const exp_date = toIsoDateStr(expRaw);

      drDocs.push({
        doc_id: padId("DR", drDocs.length + 1, 4),
        shipping_date: shipping_date || "2026-01-01",
        partner_id: partner ? partner.doc_id : null,
        lot_no,
        sku: String(d.sku || "").trim(),
        exp_date: exp_date || "",
        shipped_qty_kg,
      });

      if (cl) {
        const existing = lotMap.get(cl);
        if (!existing) {
          lotMap.set(cl, {
            doc_id: lot_no,
            hybrid_id: hyb ? hyb.doc_id : null,
            sku: String(d.sku || hyb?.sku || "").trim(),
            shipping_date: shipping_date || "",
            exp_date: exp_date || "",
            initial_dr_kg: shipped_qty_kg,
          });
        } else {
          existing.initial_dr_kg += shipped_qty_kg;
          if (!existing.shipping_date && shipping_date) existing.shipping_date = shipping_date;
          if (!existing.exp_date && exp_date) existing.exp_date = exp_date;
          if (!existing.sku && d.sku) existing.sku = String(d.sku).trim();
        }
      }
    });

    sourceWorking.forEach((w) => {
      const lot_no = String(w.lot || "").trim().toUpperCase();
      const cl = cleanForMatch(lot_no);
      if (!cl) return;
      const hyb = hybridByClean.get(cleanForMatch(w.hybrid || ""));
      const shipping_date = toIsoDateStr(w.drDate);
      const exp_date = toIsoDateStr(w.expired || extractExpFromLot(lot_no));

      const existing = lotMap.get(cl);
      if (!existing) {
        lotMap.set(cl, {
          doc_id: lot_no,
          hybrid_id: hyb ? hyb.doc_id : null,
          sku: String(w.sku || hyb?.sku || "").trim(),
          shipping_date: shipping_date || "",
          exp_date: exp_date || "",
          initial_dr_kg: 0,
        });
      } else {
        if (!existing.hybrid_id && hyb) existing.hybrid_id = hyb.doc_id;
        if (!existing.shipping_date && shipping_date) existing.shipping_date = shipping_date;
        if (!existing.exp_date && exp_date) existing.exp_date = exp_date;
        if (!existing.sku && w.sku) existing.sku = String(w.sku).trim();
      }
    });

    return {
      lotsCol: Array.from(lotMap.values()),
      drShipmentsCol: drDocs,
    };
  }, [firestoreDataset, mergedDrSales, sourceWorking, partnerByClean, hybridByClean]);

  // 6. COLLECTION: opname_logs (Riwayat & Saldo Opname Bulanan April -> Maret)
  const opnameLogsCol = useMemo(() => {
    if (firestoreDataset) {
      return (firestoreDataset.opname_logs || []).map((l) => ({
        doc_id: l.doc_id,
        _key: l.doc_id,
        partner_id: l.partner_id || null,
        lot_no: l.lot_no || "",
        sku: l.sku || "",
        checker_id: l.checker_id || null,
        crop_year: l.crop_year || "FY2026",
        apr: l.apr || null,
        mei: l.mei || null,
        jun: l.jun || null,
        jul: l.jul || null,
        ags: l.ags || null,
        sep: l.sep || null,
        okt: l.okt || null,
        nov: l.nov || null,
        des: l.des || null,
        jan: l.jan || null,
        feb: l.feb || null,
        mar: l.mar || null,
      }));
    }

    const invMap = new Map<
      string,
      {
        doc_id: string;
        partner_id: string | null;
        lot_no: string;
        last_checker_id: string | null;
        first_period: string;
        initial_qty_kg: number;
        latest_period: string;
        stock_qty_kg: number;
        depleted_qty_kg: number;
        status: "ACTIVE" | "CARRY_OVER" | "DEPLETED";
        updated_at: string;
        _mVals: number[];
        _mHas: boolean[];
        _mUpd: string[];
        _mCheckerId: Array<string | null>;
        _mWeeks: Array<Partial<Record<WeekKey, WeeklyOpnameCell>> | undefined>;
      }
    >();

    sourceWorking.forEach((item) => {
      const partnerName = String(item.kiosk || item.channel || item.toko || "").trim();
      const partner = partnerByClean.get(cleanForMatch(partnerName));
      const lot_no = String(item.lot || "").trim().toUpperCase();
      const checkerName = String(item.user || item.pic || "").trim();
      const checker = empByClean.get(cleanForMatch(checkerName));
      const updated_at = toIsoDateStr(item.timestamp) || "2026-04-01";

      const mVals = Array(12).fill(0);
      const mHas = Array(12).fill(false);
      const mUpd = Array(12).fill("");
      const mChk = Array<string | null>(12).fill(checker ? checker.doc_id : null);
      const mWeeks = Array<Partial<Record<WeekKey, WeeklyOpnameCell>> | undefined>(12).fill(
        undefined,
      );

      CROP_YEAR_ORDER.forEach((mIdx) => {
        const mKey = MONTH_KEYS[mIdx];
        const v = item[mKey];
        const u = item[`upd_${mKey}`];
        const w = sanitizeWeeksMap(item[`weeks_${mKey}`]);
        const active =
          (v !== undefined && v !== null && String(v).trim() !== "" && Number(v) !== 0) ||
          (u !== undefined && u !== null && String(u).trim() !== "") ||
          Boolean(w);
        if (active) {
          mVals[mIdx] = Number(v) || 0;
          mHas[mIdx] = true;
          mUpd[mIdx] = String(u || "sales").trim().toLowerCase();
          mWeeks[mIdx] = w;
        }
      });

      const uqKey = `${partner ? partner.doc_id : cleanForMatch(partnerName)}_${cleanForMatch(lot_no)}`;
      const existing = invMap.get(uqKey);

      if (!existing) {
        invMap.set(uqKey, {
          doc_id: padId("INV", invMap.size + 1, 3),
          partner_id: partner ? partner.doc_id : null,
          lot_no,
          last_checker_id: checker ? checker.doc_id : null,
          first_period: "2026-04",
          initial_qty_kg: 0,
          latest_period: "2026-04",
          stock_qty_kg: Number(item.stock) || Number(item.qty) || 0,
          depleted_qty_kg: 0,
          status: "ACTIVE",
          updated_at,
          _mVals: mVals,
          _mHas: mHas,
          _mUpd: mUpd,
          _mCheckerId: mChk,
          _mWeeks: mWeeks,
        });
      } else {
        for (let m = 0; m < 12; m++) {
          if (mHas[m]) {
            if (
              !existing._mHas[m] ||
              (mUpd[m] !== "admin" && existing._mUpd[m] === "admin") ||
              (mVals[m] > 0 && existing._mVals[m] === 0) ||
              (mWeeks[m] && !existing._mWeeks[m])
            ) {
              existing._mVals[m] = mVals[m];
              existing._mHas[m] = true;
              existing._mUpd[m] = mUpd[m];
              existing._mCheckerId[m] = mChk[m];
              if (mWeeks[m]) existing._mWeeks[m] = mWeeks[m];
            }
          }
        }
      }
    });

    const logs: Array<{
      doc_id: string;
      _key: string;
      partner_id: string | null;
      lot_no: string;
      sku: string;
      checker_id: string | null;
      crop_year: string;
      apr: MonthlyOpnameCell | null;
      mei: MonthlyOpnameCell | null;
      jun: MonthlyOpnameCell | null;
      jul: MonthlyOpnameCell | null;
      ags: MonthlyOpnameCell | null;
      sep: MonthlyOpnameCell | null;
      okt: MonthlyOpnameCell | null;
      nov: MonthlyOpnameCell | null;
      des: MonthlyOpnameCell | null;
      jan: MonthlyOpnameCell | null;
      feb: MonthlyOpnameCell | null;
      mar: MonthlyOpnameCell | null;
    }> = [];

    Array.from(invMap.values()).forEach((inv) => {
      let prev: number | null = null;
      let firstIdx = -1;
      let lastIdx = -1;

      const monthCells: Record<string, MonthlyOpnameCell | null> = {
        apr: null, mei: null, jun: null, jul: null, ags: null, sep: null,
        okt: null, nov: null, des: null, jan: null, feb: null, mar: null,
      };

      FISCAL_MONTH_COLS.forEach(({ key, mIdx }) => {
        if (!inv._mHas[mIdx]) return;
        const qty = inv._mVals[mIdx] || 0;
        if (firstIdx === -1) firstIdx = mIdx;
        lastIdx = mIdx;
        const prevStockNum = prev ?? 0;

        if (inv._mWeeks[mIdx]) {
          const rolled = rollupMonthCellFromWeeks(
            inv._mWeeks[mIdx],
            normalizeOpnameUpdatedBy(inv._mUpd[mIdx]),
            prevStockNum,
          );
          if (rolled) {
            monthCells[key] = rolled;
            prev = computeCellEndingStock(rolled, prevStockNum);
            return;
          }
        }

        const inKg = prev === null ? qty : qty > prev ? qty - prev : 0;
        const pogKg = prev !== null && qty < prev ? prev - qty : 0;
        const idleKg = Number((prevStockNum - pogKg).toFixed(4));

        monthCells[key] = {
          in: inKg,
          idle: idleKg,
          pog: pogKg,
          updated_by: normalizeOpnameUpdatedBy(inv._mUpd[mIdx]),
          ...(inv._mWeeks[mIdx] ? { weeks: inv._mWeeks[mIdx] } : {}),
        };
        prev = qty;
      });

      if (firstIdx !== -1 && lastIdx !== -1) {
        inv.last_checker_id = inv._mCheckerId[lastIdx] || inv.last_checker_id;
      } else {
        monthCells.apr = {
          in: inv.stock_qty_kg,
          idle: 0,
          pog: 0,
          updated_by: "sales",
        };
      }

      const logDocId = `${inv.partner_id || "NO_PRT"}_${inv.lot_no}_FY2026`;
      logs.push({
        doc_id: logDocId,
        _key: logDocId,
        partner_id: inv.partner_id,
        lot_no: inv.lot_no,
        sku: "",
        checker_id: inv.last_checker_id,
        crop_year: "FY2026",
        apr: monthCells.apr,
        mei: monthCells.mei,
        jun: monthCells.jun,
        jul: monthCells.jul,
        ags: monthCells.ags,
        sep: monthCells.sep,
        okt: monthCells.okt,
        nov: monthCells.nov,
        des: monthCells.des,
        jan: monthCells.jan,
        feb: monthCells.feb,
        mar: monthCells.mar,
      });
    });

    return logs;
  }, [firestoreDataset, sourceWorking, partnerByClean, empByClean]);

  // Fast ID Lookup Maps for Click & Hover Tooltips (so table stays 100% pure DB structure)
  const { idTooltipMap, idInfoMap } = useMemo(() => {
    const map: Record<string, string> = {};
    const infoMap: Record<
      string,
      { id: string; name: string; detail: string; targetCol?: CollectionKey }
    > = {};
    const hybNameMap = new Map(hybridsCol.map((h) => [h.doc_id, h.hybrid_name]));
    const prtNameMap = new Map(partnersCol.map((p) => [p.doc_id, p.partner_name]));

    partnersCol.forEach((p) => {
      const detail = `${p.category} · ${p.division_group} · ${p.province} · ${p.area}`;
      map[p.doc_id] = `${p.partner_name} (${p.category} · ${p.province} · ${p.area})`;
      infoMap[p.doc_id] = { id: p.doc_id, name: p.partner_name, detail, targetCol: "partners" };
    });
    employeesCol.forEach((e) => {
      const detail = `${e.position} (Lv.${e.role_level}) · ${e.division_group} · ${e.province}`;
      map[e.doc_id] = `${e.full_name} (${e.position} · ${e.province})`;
      infoMap[e.doc_id] = { id: e.doc_id, name: e.full_name, detail, targetCol: "employees" };
    });
    hybridsCol.forEach((h) => {
      const detail = `${h.crop_type}${h.sku ? ` · SKU: ${h.sku}` : ""}`;
      map[h.doc_id] = `${h.hybrid_name} (${h.crop_type})`;
      infoMap[h.doc_id] = { id: h.doc_id, name: h.hybrid_name, detail, targetCol: "hybrids" };
    });
    lotsCol.forEach((l) => {
      const hybName = l.hybrid_id ? hybNameMap.get(l.hybrid_id) || l.hybrid_id : "-";
      const detail = `Hybrid: ${hybName} · Exp: ${l.exp_date || "-"} · DR Awal: ${l.initial_dr_kg} kg`;
      map[l.doc_id] = `Lot ${l.doc_id} · Hybrid: ${hybName} · Exp: ${l.exp_date}`;
      infoMap[l.doc_id] = {
        id: l.doc_id,
        name: hybName && hybName !== "-" ? `${l.doc_id} — ${hybName}` : l.doc_id,
        detail,
      };
    });
    mergedDrSales.forEach((d: any) => {
      const docId = d.doc_id ? String(d.doc_id) : "";
      if (!docId || infoMap[docId]) return;
      const pName = (d.partner_id && prtNameMap.get(d.partner_id)) || d.partner_name || d.channel || docId;
      const detail = `Lot: ${d.lot_no || d.lot || "-"} · Tgl: ${d.shipping_date || d.drDate || "-"}`;
      map[docId] = `${pName} (${detail})`;
      infoMap[docId] = { id: docId, name: pName, detail, targetCol: "dr_shipments" };
    });

    return { idTooltipMap: map, idInfoMap: infoMap };
  }, [partnersCol, employeesCol, hybridsCol, lotsCol, mergedDrSales]);

  useEffect(() => {
    if (!userData || userData.isPublic || isGlobalBa) {
      const divRaw = String(userData?.group || userData?.division || "").toLowerCase();
      if (userData?.isPublic) {
        setActiveDivision("All");
      } else if (divRaw.includes("fresh")) {
        setActiveDivision("Fresh Corn");
      } else if (divRaw.includes("veg")) {
        setActiveDivision("Vegetables");
      } else if (divRaw.includes("field")) {
        setActiveDivision("Field Corn");
      } else {
        setActiveDivision("All");
      }
      if (isGlobalBa) {
        setSimulatedLoginEmpId("ADMIN_DIV");
      }
      return;
    }

    const myDocId = userData.doc_id ? String(userData.doc_id) : "";
    const myNameClean = cleanForMatch(userData.name || "");
    const myUserClean = cleanForMatch(userData.user || userData.email || "");
    const myGroupClean = cleanForMatch(userData.group || userData.division || "");

    const matchedEmp =
      (myDocId ? empById.get(myDocId) : undefined) ||
      (myNameClean && myGroupClean && myGroupClean !== "all"
        ? employeesCol.find(
            (e) =>
              cleanForMatch(e.full_name) === myNameClean &&
              cleanForMatch(e.division_group) === myGroupClean,
          )
        : undefined) ||
      (myNameClean ? empByClean.get(myNameClean) : undefined) ||
      (myUserClean
        ? employeesCol.find((e) => cleanForMatch(e.username) === myUserClean)
        : undefined);

    if (matchedEmp) {
      if (
        matchedEmp.division_group === "Field Corn" ||
        matchedEmp.division_group === "Fresh Corn" ||
        matchedEmp.division_group === "Vegetables" ||
        matchedEmp.division_group === "All"
      ) {
        setActiveDivision(matchedEmp.division_group);
      }
      setSimulatedLoginEmpId(matchedEmp.doc_id);
    } else {
      const divRaw = String(userData.group || userData.division || "").toLowerCase();
      if (divRaw.includes("fresh")) setActiveDivision("Fresh Corn");
      else if (divRaw.includes("veg")) setActiveDivision("Vegetables");
      else if (divRaw.includes("field")) setActiveDivision("Field Corn");
      else setActiveDivision("All");
      setSimulatedLoginEmpId("ADMIN_DIV");
    }
  }, [userData, isGlobalBa, empById, empByClean, employeesCol]);

  // Active simulated login employee scope:
  // - Admin: melihat SEMUA data sesuai effectiveDivision (All, Field Corn, Fresh Corn, atau Vegetables)
  // - Sales (Lv.1 - Lv.4): melihat datanya sendiri + seluruh bawahannya (under)
  const activeLoginEmp = useMemo(
    () => (simulatedLoginEmpId !== "ADMIN_DIV" ? empById.get(simulatedLoginEmpId) || null : null),
    [simulatedLoginEmpId, empById],
  );

  const effectiveDivision: "All" | "Field Corn" | "Fresh Corn" | "Vegetables" =
    activeLoginEmp &&
    (activeLoginEmp.division_group === "Field Corn" ||
      activeLoginEmp.division_group === "Fresh Corn" ||
      activeLoginEmp.division_group === "Vegetables" ||
      activeLoginEmp.division_group === "All")
      ? activeLoginEmp.division_group
      : activeDivision;

  const defaultStrictDivision: "Field Corn" | "Fresh Corn" | "Vegetables" =
    effectiveDivision === "Vegetables"
      ? "Vegetables"
      : effectiveDivision === "Fresh Corn"
        ? "Fresh Corn"
        : "Field Corn";

  const allowedEmpSet = useMemo(() => {
    if (activeLoginEmp) {
      return new Set(activeLoginEmp.access_scope_ids);
    }
    if (effectiveDivision === "All") {
      return new Set(employeesCol.map((e) => e.doc_id));
    }
    return new Set(
      employeesCol
        .filter((e) => e.division_group === effectiveDivision || e.division_group === "All")
        .map((e) => e.doc_id),
    );
  }, [activeLoginEmp, employeesCol, effectiveDivision]);

  const getFieldUniqueTokens = useCallback(
    (doc: Record<string, any>, field: string): string[] => {
      const val = doc[field];
      if (Array.isArray(val)) {
        if (val.length === 0) return ["(Kosong)"];
        return val.map((v) => String(v));
      }
      if (val && typeof val === "object" && "idle" in val) {
        const c = val as MonthlyOpnameCell;
        const upd = normalizeOpnameUpdatedBy(c.updated_by);
        if (opnameMetricView === "in") return [String(c.in)];
        if (opnameMetricView === "idle") return [String(c.idle)];
        if (opnameMetricView === "pog") return [String(c.pog)];
        if (opnameMetricView === "updated_by") return [upd];
        if (opnameMetricView === "weeks") {
          const wTokens = WEEK_KEYS.filter((wk) => Boolean(c.weeks?.[wk])).map((wk) => {
            const wc = c.weeks![wk]!;
            return `${wk.toUpperCase()}: ${wc.in}/${wc.idle}/${wc.pog}`;
          });
          return wTokens.length > 0 ? wTokens : [`(Bulanan) ${c.in}/${c.idle}/${c.pog}`];
        }
        return [`In: ${c.in} · Idle: ${c.idle} · POG: ${c.pog} · ${upd}`];
      }
      if (val === null || val === undefined || String(val).trim() === "") {
        return ["(Kosong)"];
      }
      return [String(val)];
    },
    [opnameMetricView],
  );

  // Search filter across raw DB fields + Per-Header Column Search + Unique Checklist + Sorting
  const q = tempSearchQuery.trim().toLowerCase();
  const filterAndSortDocs = useCallback(
    <T extends Record<string, any>>(
      docs: T[],
      colKey: CollectionKey,
      excludeField?: string,
    ): T[] => {
      const filtered = docs.filter((doc) => {
        if (q) {
          const matchesGlobal = Object.entries(doc).some(([k, v]) => {
            if (k === "_raw" || k === "_key") return false;
            if (v && typeof v === "object" && "idle" in v) {
              const c = v as MonthlyOpnameCell;
              const upd = normalizeOpnameUpdatedBy(c.updated_by);
              const weeksText = c.weeks
                ? WEEK_KEYS.map((wk) => {
                    const wc = c.weeks?.[wk];
                    return wc ? `${wk} ${wc.in} ${wc.idle} ${wc.pog} ${wc.visit_date || ""}` : "";
                  }).join(" ")
                : "";
              return `${c.in} ${c.idle} ${c.pog} ${upd} ${weeksText}`.toLowerCase().includes(q);
            }
            const strVal = String(v ?? "").toLowerCase();
            const tooltipVal = (idTooltipMap[String(v)] || "").toLowerCase();
            return strVal.includes(q) || tooltipVal.includes(q);
          });
          if (!matchesGlobal) return false;
        }

        for (const [k, rawQuery] of Object.entries(colFilters)) {
          if (!k.startsWith(`${colKey}.`)) continue;
          const field = k.slice(colKey.length + 1);
          if (excludeField && field === excludeField) continue;
          const query = String(rawQuery || "").trim().toLowerCase();
          if (!query) continue;
          const val = doc[field];
          if (Array.isArray(val)) {
            const countStr = `${val.length} under`;
            const arrMatch =
              countStr.includes(query) ||
              val.some(
                (id) =>
                  String(id).toLowerCase().includes(query) ||
                  (idTooltipMap[String(id)] || "").toLowerCase().includes(query),
              );
            if (!arrMatch) return false;
          } else if (val && typeof val === "object" && "idle" in val) {
            const cell = val as MonthlyOpnameCell;
            const upd = normalizeOpnameUpdatedBy(cell.updated_by);
            const weeksSummary = cell.weeks
              ? WEEK_KEYS.filter((wk) => Boolean(cell.weeks?.[wk]))
                  .map((wk) => {
                    const wc = cell.weeks![wk]!;
                    return `${wk}:${wc.in}/${wc.idle}/${wc.pog}`;
                  })
                  .join(" ")
              : "";
            const cellStr =
              opnameMetricView === "in"
                ? `${cell.in}`
                : opnameMetricView === "idle"
                  ? `${cell.idle}`
                  : opnameMetricView === "pog"
                    ? `${cell.pog}`
                    : opnameMetricView === "updated_by"
                      ? upd
                      : opnameMetricView === "weeks"
                        ? weeksSummary || `${cell.in}/${cell.idle}/${cell.pog}`
                        : `in:${cell.in} idle:${cell.idle} pog:${cell.pog} ${cell.in}/${cell.idle}/${cell.pog} ${upd} ${weeksSummary}`;
            if (!cellStr.toLowerCase().includes(query)) return false;
          } else {
            const strVal = String(val ?? "-").toLowerCase();
            const tipVal = (idTooltipMap[String(val)] || "").toLowerCase();
            if (!strVal.includes(query) && !tipVal.includes(query)) return false;
          }
        }

        for (const [k, allowedList] of Object.entries(colUniqueFilters)) {
          if (!k.startsWith(`${colKey}.`)) continue;
          const field = k.slice(colKey.length + 1);
          if (excludeField && field === excludeField) continue;
          if (!Array.isArray(allowedList)) continue;
          if (allowedList.length === 0) return false;
          const allowedSet = new Set(allowedList);
          const tokens = getFieldUniqueTokens(doc, field);
          if (!tokens.some((tok) => allowedSet.has(tok))) return false;
        }

        return true;
      });

      if (excludeField || colKey !== activeCollection) return filtered;

      const { field, dir } = sortConfig;
      const mult = dir === "asc" ? 1 : -1;
      const isOpnameCell = (v: any): v is MonthlyOpnameCell =>
        Boolean(v && typeof v === "object" && "idle" in v);
      const getCellSortNum = (v: any): number | null => {
        if (!isOpnameCell(v)) return null;
        if (opnameMetricView === "in") return v.in;
        if (opnameMetricView === "idle") return v.idle;
        if (opnameMetricView === "pog") return v.pog;
        if (opnameMetricView === "updated_by") {
          return normalizeOpnameUpdatedBy(v.updated_by) === "admin" ? 1 : 2;
        }
        return v.idle * 10000 + v.pog * 100 + v.in;
      };

      return [...filtered].sort((a, b) => {
        const va = a[field];
        const vb = b[field];
        if (Array.isArray(va) && Array.isArray(vb)) {
          return (va.length - vb.length) * mult;
        }
        if (isOpnameCell(va) || isOpnameCell(vb)) {
          const na = getCellSortNum(va);
          const nb = getCellSortNum(vb);
          if (na === null && nb === null) return 0;
          if (na === null) return 1;
          if (nb === null) return -1;
          return (na - nb) * mult;
        }
        if (typeof va === "number" && typeof vb === "number") {
          return (va - vb) * mult;
        }
        const sa = String(va ?? "");
        const sb = String(vb ?? "");
        return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: "base" }) * mult;
      });
    },
    [
      q,
      colFilters,
      colUniqueFilters,
      activeCollection,
      sortConfig,
      idTooltipMap,
      opnameMetricView,
      getFieldUniqueTokens,
    ],
  );

  const hybridDivMap = useMemo(
    () => new Map(hybridsCol.map((h) => [h.doc_id, h.crop_type])),
    [hybridsCol],
  );

  const empDivMap = useMemo(
    () => new Map(employeesCol.map((e) => [e.doc_id, e.division_group])),
    [employeesCol],
  );

  const partnerDivMap = useMemo(() => {
    const map = new Map<string, "Field Corn" | "Fresh Corn" | "Vegetables">();
    partnersCol.forEach((p) => {
      if (
        p.division_group === "Field Corn" ||
        p.division_group === "Fresh Corn" ||
        p.division_group === "Vegetables"
      ) {
        map.set(p.doc_id, p.division_group);
      } else if (p.pic_employee_id) {
        const picDiv = empDivMap.get(p.pic_employee_id);
        if (
          picDiv === "Field Corn" ||
          picDiv === "Fresh Corn" ||
          picDiv === "Vegetables"
        ) {
          map.set(p.doc_id, picDiv);
        }
      }
    });
    return map;
  }, [partnersCol, empDivMap]);

  const scopedPartnersBase = useMemo(() => {
    const base = activeLoginEmp
      ? partnersCol.filter(
          (p) =>
            p.pic_employee_id &&
            allowedEmpSet.has(p.pic_employee_id),
        )
      : effectiveDivision === "All"
        ? partnersCol
        : partnersCol.filter(
            (p) => (partnerDivMap.get(p.doc_id) || p.division_group) === effectiveDivision,
          );
    return base.map((p) => ({
      ...p,
      pic_employee_name:
        (p.pic_employee_id ? empById.get(p.pic_employee_id)?.full_name : "") ||
        p._raw?.pic ||
        "",
    }));
  }, [partnersCol, partnerDivMap, activeLoginEmp, effectiveDivision, allowedEmpSet, empById]);

  const filteredPartners = useMemo(
    () => filterAndSortDocs(scopedPartnersBase, "partners"),
    [scopedPartnersBase, filterAndSortDocs],
  );

  const allowedPartnerSet = useMemo(
    () => new Set(scopedPartnersBase.map((p) => p.doc_id)),
    [scopedPartnersBase],
  );

  const lotById = useMemo(
    () => new Map(lotsCol.map((l) => [l.doc_id, l])),
    [lotsCol],
  );

  const scopedLogsBase = useMemo(() => {
    const base = opnameLogsCol.filter((l) => {
      if (activeLoginEmp) {
        return Boolean(
          (l.checker_id && allowedEmpSet.has(l.checker_id)) ||
            (l.partner_id && allowedPartnerSet.has(l.partner_id)),
        );
      }
      if (effectiveDivision === "All") {
        return true;
      }
      if (l.partner_id && partnerDivMap.has(l.partner_id)) {
        return partnerDivMap.get(l.partner_id) === effectiveDivision;
      }
      if (l.checker_id && empDivMap.has(l.checker_id)) {
        const cDiv = empDivMap.get(l.checker_id);
        if (
          cDiv === "Field Corn" ||
          cDiv === "Fresh Corn" ||
          cDiv === "Vegetables"
        ) {
          return cDiv === effectiveDivision;
        }
      }
      const lotObj = lotById.get(l.lot_no);
      const lotDiv = lotObj?.hybrid_id ? hybridDivMap.get(lotObj.hybrid_id) : undefined;
      if (
        lotDiv === "Field Corn" ||
        lotDiv === "Fresh Corn" ||
        lotDiv === "Vegetables"
      ) {
        return lotDiv === effectiveDivision;
      }
      return true;
    });
    return base.map((l) => ({
      ...l,
      partner_name: (l.partner_id ? partnerById.get(l.partner_id)?.partner_name : "") || "",
      checker_name: (l.checker_id ? empById.get(l.checker_id)?.full_name : "") || "",
    }));
  }, [
    opnameLogsCol,
    activeLoginEmp,
    allowedEmpSet,
    allowedPartnerSet,
    lotById,
    hybridDivMap,
    partnerDivMap,
    empDivMap,
    effectiveDivision,
    partnerById,
    empById,
  ]);

  const scopedDrBase = useMemo(() => {
    const base = drShipmentsCol.filter((d) => {
      if (activeLoginEmp) {
        return Boolean(d.partner_id && allowedPartnerSet.has(d.partner_id));
      }
      if (effectiveDivision === "All") {
        return true;
      }
      if (d.partner_id && partnerDivMap.has(d.partner_id)) {
        return partnerDivMap.get(d.partner_id) === effectiveDivision;
      }
      const lotObj = lotById.get(d.lot_no);
      const lotDiv = lotObj?.hybrid_id ? hybridDivMap.get(lotObj.hybrid_id) : undefined;
      if (
        lotDiv === "Field Corn" ||
        lotDiv === "Fresh Corn" ||
        lotDiv === "Vegetables"
      ) {
        return lotDiv === effectiveDivision;
      }
      return true;
    });
    return base.map((d) => ({
      ...d,
      partner_name: (d.partner_id ? partnerById.get(d.partner_id)?.partner_name : "") || "",
    }));
  }, [
    drShipmentsCol,
    activeLoginEmp,
    allowedPartnerSet,
    lotById,
    hybridDivMap,
    partnerDivMap,
    effectiveDivision,
    partnerById,
  ]);

  const allowedLotSet = useMemo(() => {
    const referencedLotIds = new Set<string>();
    scopedLogsBase.forEach((l) => {
      if (l.lot_no) referencedLotIds.add(l.lot_no);
    });
    scopedDrBase.forEach((d) => {
      if (d.lot_no) referencedLotIds.add(d.lot_no);
    });
    if (activeLoginEmp) {
      return referencedLotIds;
    }
    if (effectiveDivision === "All") {
      return new Set(lotsCol.map((l) => l.doc_id));
    }
    return new Set(
      lotsCol
        .filter(
          (l) =>
            referencedLotIds.has(l.doc_id) ||
            !l.hybrid_id ||
            !hybridDivMap.has(l.hybrid_id) ||
            hybridDivMap.get(l.hybrid_id) === effectiveDivision,
        )
        .map((l) => l.doc_id),
    );
  }, [activeLoginEmp, scopedLogsBase, scopedDrBase, lotsCol, hybridDivMap, effectiveDivision]);

  const scopedHybridsBase = useMemo(() => {
    if (!activeLoginEmp && effectiveDivision === "All") {
      return hybridsCol;
    }
    const referencedHybridIds = new Set(
      lotsCol
        .filter((l) => allowedLotSet.has(l.doc_id) && l.hybrid_id)
        .map((l) => String(l.hybrid_id)),
    );
    return hybridsCol.filter(
      (h) => h.crop_type === effectiveDivision || referencedHybridIds.has(h.doc_id),
    );
  }, [hybridsCol, lotsCol, allowedLotSet, activeLoginEmp, effectiveDivision]);

  const filteredHybrids = useMemo(
    () => filterAndSortDocs(scopedHybridsBase, "hybrids"),
    [scopedHybridsBase, filterAndSortDocs],
  );

  const filteredLogs = useMemo(
    () => filterAndSortDocs(scopedLogsBase, "opname_logs"),
    [scopedLogsBase, filterAndSortDocs],
  );

  const filteredDr = useMemo(
    () => filterAndSortDocs(scopedDrBase, "dr_shipments"),
    [scopedDrBase, filterAndSortDocs],
  );

  const scopedEmployeesBase = useMemo(
    () =>
      activeLoginEmp || effectiveDivision === "All"
        ? employeesCol.filter((e) => allowedEmpSet.has(e.doc_id))
        : employeesCol.filter(
            (e) =>
              (e.division_group === effectiveDivision || e.division_group === "All") &&
              allowedEmpSet.has(e.doc_id),
          ),
    [employeesCol, activeLoginEmp, effectiveDivision, allowedEmpSet],
  );

  const filteredEmployees = useMemo(
    () => filterAndSortDocs(scopedEmployeesBase, "employees"),
    [scopedEmployeesBase, filterAndSortDocs],
  );

  const activeTotalRows = useMemo(() => {
    if (activeCollection === "opname_logs") return filteredLogs.length;
    if (activeCollection === "dr_shipments") return filteredDr.length;
    if (activeCollection === "hybrids") return filteredHybrids.length;
    if (activeCollection === "partners") return filteredPartners.length;
    return filteredEmployees.length;
  }, [
    activeCollection,
    filteredLogs.length,
    filteredDr.length,
    filteredHybrids.length,
    filteredPartners.length,
    filteredEmployees.length,
  ]);

  const totalPages = Math.max(1, Math.ceil(activeTotalRows / pageSize));

  useEffect(() => {
    setCurrentPage(1);
  }, [
    activeCollection,
    effectiveDivision,
    simulatedLoginEmpId,
    tempSearchQuery,
    colFilters,
    colUniqueFilters,
    sortConfig,
    pageSize,
  ]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedLogs = useMemo(
    () => filteredLogs.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredLogs, currentPage, pageSize],
  );
  const paginatedDr = useMemo(
    () => filteredDr.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredDr, currentPage, pageSize],
  );
  const paginatedHybrids = useMemo(
    () => filteredHybrids.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredHybrids, currentPage, pageSize],
  );
  const paginatedPartners = useMemo(
    () => filteredPartners.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredPartners, currentPage, pageSize],
  );
  const paginatedEmployees = useMemo(
    () => filteredEmployees.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredEmployees, currentPage, pageSize],
  );

  const headerModalUniqueEntries = useMemo(() => {
    if (!headerModal) return [];
    const baseByCol: Record<CollectionKey, Record<string, any>[]> = {
      opname_logs: scopedLogsBase,
      dr_shipments: scopedDrBase,
      hybrids: scopedHybridsBase,
      partners: scopedPartnersBase,
      employees: scopedEmployeesBase,
    };
    const baseRows = baseByCol[headerModal.colKey] || [];
    const peerFilteredRows = filterAndSortDocs(baseRows, headerModal.colKey, headerModal.field);
    const counts = new Map<string, number>();
    peerFilteredRows.forEach((doc) => {
      const tokens = getFieldUniqueTokens(doc, headerModal.field);
      const seenInRow = new Set<string>();
      tokens.forEach((tok) => {
        if (seenInRow.has(tok)) return;
        seenInRow.add(tok);
        counts.set(tok, (counts.get(tok) || 0) + 1);
      });
    });
    return Array.from(counts.entries())
      .map(([value, count]) => {
        const info = idInfoMap[value];
        return {
          value,
          subLabel: info ? info.name : "",
          count,
        };
      })
      .sort((a, b) => {
        if (a.value === "(Kosong)") return 1;
        if (b.value === "(Kosong)") return -1;
        return a.value.localeCompare(b.value, undefined, { numeric: true, sensitivity: "base" });
      });
  }, [
    headerModal,
    scopedLogsBase,
    scopedDrBase,
    scopedHybridsBase,
    scopedPartnersBase,
    scopedEmployeesBase,
    filterAndSortDocs,
    getFieldUniqueTokens,
    idInfoMap,
  ]);

  // Active collection JSON representation for Firebase export / preview
  const firebaseCollectionsPayload = useMemo(() => {
    const toDocMap = <T extends Record<string, any>>(arr: T[], idKey = "doc_id") => {
      const out: Record<string, any> = {};
      arr.forEach((item, idx) => {
        const clone = { ...item };
        delete (clone as any)._raw;
        delete (clone as any)._key;
        const key = String(item[idKey] || `DOC-${idx + 1}`);
        out[key] = clone;
      });
      return out;
    };
    return {
      opname_logs: toDocMap(opnameLogsCol, "_key"),
      dr_shipments: toDocMap(drShipmentsCol),
      hybrids: toDocMap(hybridsCol),
      partners: toDocMap(partnersCol),
      employees: toDocMap(employeesCol),
    };
  }, [
    opnameLogsCol,
    drShipmentsCol,
    hybridsCol,
    partnersCol,
    employeesCol,
  ]);

  const handleExportFirebaseJson = () => {
    const jsonStr = JSON.stringify(firebaseCollectionsPayload, null, 2);
    const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `firebase_firestore_seed_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("File JSON koleksi Firebase berhasil diunduh.");
  };

  const handleUploadDrSpreadsheet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setIsUploadingDr(true);
    try {
      const XLSX = await import("xlsx");
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: "array", cellDates: true });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, { defval: "" });

      const stripPrefix = (s: string) =>
        cleanForMatch(s).replace(/^(pt|cv|ud|toko|kios|udt|pd)+/, "");

      const getVal = (row: Record<string, any>, keys: string[]) => {
        const entry = Object.entries(row).find(([k]) =>
          keys.some((target) => cleanForMatch(k).includes(cleanForMatch(target))),
        );
        return entry ? entry[1] : "";
      };

      const formatCellDate = (raw: any): string => {
        if (!raw) return "";
        if (raw instanceof Date && !isNaN(raw.getTime())) {
          return raw.toISOString().slice(0, 10);
        }
        return toIsoDateStr(raw);
      };

      let matchedExisting = 0;
      let autoCreatedPartner = 0;
      const parsed: any[] = [];

      rows.forEach((row) => {
        const partnerName = String(
          getVal(row, ["nama_partner", "partner_name", "partner", "channel", "kiosk", "toko", "customer"]),
        ).trim();
        const lotNo = String(getVal(row, ["lot_no", "lot", "batch"])).trim().toUpperCase();
        if (!partnerName && !lotNo) return;

        const qty = Number(getVal(row, ["shipped_qty_kg", "qty", "quantity", "kg", "volume"])) || 0;
        const drDate = formatCellDate(getVal(row, ["shipping_date", "dr_date", "drdate", "tanggal_kirim", "date"]));
        const expDate = formatCellDate(getVal(row, ["exp_date", "expired", "exp", "kadaluarsa"]));
        const hybrid = String(getVal(row, ["hybrid", "varietas", "material", "produk"]) || "ADV808").trim().toUpperCase();
        const sku = String(getVal(row, ["sku", "kode_sku", "item_code", "material_code"]) || "").trim().toUpperCase();
        const cropsRaw = String(getVal(row, ["crops", "crop", "division", "divisi"]) || defaultStrictDivision);

        const ck = cleanForMatch(partnerName);
        const stripped = stripPrefix(partnerName);
        let found = partnerByClean.get(ck);
        if (!found && stripped) {
          for (const [, pDoc] of partnerByClean.entries()) {
            if (stripPrefix(pDoc.partner_name) === stripped) {
              found = pDoc;
              break;
            }
          }
        }
        if (found) matchedExisting++;
        else autoCreatedPartner++;

        parsed.push({
          channel: found ? found.partner_name : partnerName,
          lot: lotNo,
          sku,
          qty,
          drDate: drDate || new Date().toISOString().slice(0, 10),
          expired: expDate || extractExpFromLot(lotNo) || "",
          hybrid,
          crops: toStrictDivision(cropsRaw),
        });
      });

      if (parsed.length === 0) {
        showToast("Tidak ada baris valid ditemukan di file. Pastikan ada kolom nama_partner & lot_no.");
        return;
      }

      const snapshot = buildNormalizedCollections({
        employees,
        kiosks,
        workingRows: sourceWorking,
        drSalesRows: drSalesData || [],
      });
      const res = await saveUploadedDrToFirestore(firebaseUser, parsed, snapshot);
      await reloadFromFirestore();
      setDrUploadStats({
        total: parsed.length,
        matchedExisting: matchedExisting,
        autoCreatedPartner: res.createdPartners,
      });
      showToast(
        `Berhasil upload ${res.uploadedCount} DR langsung ke Firestore (${matchedExisting} partner existing · ${res.createdPartners} partner baru).`,
      );
    } catch (err: any) {
      console.error("Failed to upload DR spreadsheet:", err);
      showToast(err?.message || "Gagal membaca/menyimpan file Excel/CSV DR.");
    } finally {
      setIsUploadingDr(false);
    }
  };

  const handleDownloadDrTemplate = async () => {
    const XLSX = await import("xlsx");
    const samplePartner =
      partnersCol.find((p) => effectiveDivision === "All" || p.division_group === effectiveDivision)?.partner_name ||
      "PT KHARISMA EKA PUTRA";
    const sample = [
      {
        shipping_date: "2026-05-12",
        nama_partner: samplePartner,
        lot_no: "NLE1B1099",
        sku: "5 KG",
        exp_date: "2027-05-12",
        shipped_qty_kg: 500,
        hybrid: defaultStrictDivision === "Vegetables" ? "LAVANTA" : "ADV808",
        crops: defaultStrictDivision,
      },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sample), "upload_dr");
    XLSX.writeFile(wb, "template_upload_dr_shipments.xlsx");
    showToast("Template upload DR (.xlsx) berhasil diunduh.");
  };

  const handleExportRelationalExcel = async () => {
    setIsExporting(true);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      const stripRaw = (arr: any[]) =>
        arr.map((item) => {
          const copy = { ...item };
          delete copy._raw;
          delete copy._key;
          return copy;
        });

      const flattenLogsForExcel = (arr: typeof opnameLogsCol) =>
        arr.map((l) => {
          const row: Record<string, any> = {
            partner_id: l.partner_id,
            lot_no: l.lot_no,
            sku: l.sku || "",
            checker_id: l.checker_id,
            crop_year: l.crop_year,
          };
          FISCAL_MONTH_COLS.forEach(({ key }) => {
            const cell = l[key];
            row[`${key}_in_kg`] = cell ? cell.in : null;
            row[`${key}_idle_kg`] = cell ? cell.idle : null;
            row[`${key}_pog_kg`] = cell ? cell.pog : null;
            row[`${key}_updated_by`] = cell ? normalizeOpnameUpdatedBy(cell.updated_by) : null;
          });
          return row;
        });

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flattenLogsForExcel(opnameLogsCol)), "opname_logs");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stripRaw(drShipmentsCol)), "dr_shipments");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stripRaw(hybridsCol)), "hybrids");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stripRaw(partnersCol)), "partners");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stripRaw(employeesCol)), "employees");

      XLSX.writeFile(wb, `firebase_db_collections_${new Date().toISOString().slice(0, 10)}.xlsx`);
      showToast("5 Koleksi Database berhasil diunduh (.xlsx).");
    } catch {
      showToast("Gagal mengekspor Excel.");
    } finally {
      setIsExporting(false);
    }
  };

  const collectionsMeta: Array<{ key: CollectionKey; count: number; pk: string; fks: string }> = [
    {
      key: "opname_logs",
      count: filteredLogs.length,
      pk: "partner_id + lot_no",
      fks: "partner_id → partners, checker_id → employees · Bulan: apr → mar {in, idle, pog, updated_by}",
    },
    {
      key: "dr_shipments",
      count: filteredDr.length,
      pk: "doc_id (DR-xxxx)",
      fks: "partner_id → partners",
    },
    {
      key: "hybrids",
      count: filteredHybrids.length,
      pk: "doc_id (HYB-xxx)",
      fks: "-",
    },
    {
      key: "partners",
      count: filteredPartners.length,
      pk: "doc_id (PRT-xxx)",
      fks: "pic_employee_id → employees",
    },
    {
      key: "employees",
      count: filteredEmployees.length,
      pk: "doc_id (EMP-xxx)",
      fks: "upline_id → employees",
    },
  ];

  const currentMeta = collectionsMeta.find((c) => c.key === activeCollection)!;

  const [inlineDrafts, setInlineDrafts] = useState<Record<CollectionKey, any[]>>({
    opname_logs: [],
    dr_shipments: [],
    hybrids: [],
    partners: [],
    employees: [],
  });
  const [isSavingBulkDrafts, setIsSavingBulkDrafts] = useState(false);
  const [bulkDraftError, setBulkDraftError] = useState<string | null>(null);

  const getEmployeeLevelFromPos = useCallback((pos: string): number => {
    const p = String(pos || "").toLowerCase();
    if (p.includes("business analyst") || p.includes("admin") || p.includes("country head")) return 5;
    if (p.includes("commercial lead") || (p.includes("sales manager") && !p.includes("area"))) return 4;
    if (p.includes("area sales manager")) return 3;
    if (p.includes("sales agronomist")) return 2;
    return 1;
  }, []);

  const lotLookupMap = useMemo(
    () => new Map(lotsCol.map((l) => [l.doc_id.toUpperCase(), l])),
    [lotsCol],
  );
  const hybridLookupMap = useMemo(
    () => new Map(hybridsCol.map((h) => [h.doc_id, h])),
    [hybridsCol],
  );

  // Referensi dari tabel lain untuk opname_logs
  const opnamePartnerOptions = useMemo(() => {
    const scopedIds = new Set(scopedPartnersBase.map((p) => p.doc_id));
    const sortFn = (a: (typeof partnersCol)[number], b: (typeof partnersCol)[number]) =>
      a.partner_name.localeCompare(b.partner_name, undefined, { sensitivity: "base" });
    const primary = [...scopedPartnersBase].sort(sortFn);
    const secondary = partnersCol.filter((p) => !scopedIds.has(p.doc_id)).sort(sortFn);
    const map = new Map(partnersCol.map((p) => [p.doc_id, p]));
    return { primary, secondary, map };
  }, [scopedPartnersBase, partnersCol]);

  const opnameLotOptions = useMemo(() => {
    const merged = new Map<
      string,
      { lot_no: string; hybrid_name: string; sku: string }
    >();
    lotsCol.forEach((l) => {
      const lotNo = String(l.doc_id || "").trim().toUpperCase();
      if (!lotNo) return;
      const hyb = l.hybrid_id ? hybridLookupMap.get(l.hybrid_id) : undefined;
      merged.set(lotNo, {
        lot_no: lotNo,
        hybrid_name: hyb?.hybrid_name || "",
        sku: String(l.sku || hyb?.sku || "").trim().toUpperCase(),
      });
    });
    drShipmentsCol.forEach((d) => {
      const lotNo = String(d.lot_no || "").trim().toUpperCase();
      if (!lotNo) return;
      const cur = merged.get(lotNo);
      const skuVal = String(d.sku || "").trim().toUpperCase();
      if (!cur) {
        merged.set(lotNo, { lot_no: lotNo, hybrid_name: "", sku: skuVal });
      } else if (!cur.sku && skuVal) {
        cur.sku = skuVal;
      }
    });
    opnameLogsCol.forEach((l) => {
      const lotNo = String(l.lot_no || "").trim().toUpperCase();
      if (!lotNo) return;
      const cur = merged.get(lotNo);
      const skuVal = String(l.sku || "").trim().toUpperCase();
      if (!cur) {
        merged.set(lotNo, { lot_no: lotNo, hybrid_name: "", sku: skuVal });
      } else if (!cur.sku && skuVal) {
        cur.sku = skuVal;
      }
    });
    const list = Array.from(merged.values()).sort((a, b) =>
      a.lot_no.localeCompare(b.lot_no, undefined, { numeric: true, sensitivity: "base" }),
    );
    const map = new Map(list.map((item) => [item.lot_no, item]));
    return { list, map };
  }, [lotsCol, drShipmentsCol, opnameLogsCol, hybridLookupMap]);

  const opnameSkuOptions = useMemo(() => {
    const skuSet = new Set<string>();
    hybridsCol.forEach((h) => {
      const s = String(h.sku || "").trim().toUpperCase();
      if (s) skuSet.add(s);
    });
    lotsCol.forEach((l) => {
      const s = String(l.sku || "").trim().toUpperCase();
      if (s) skuSet.add(s);
    });
    drShipmentsCol.forEach((d) => {
      const s = String(d.sku || "").trim().toUpperCase();
      if (s) skuSet.add(s);
    });
    opnameLogsCol.forEach((l) => {
      const s = String(l.sku || "").trim().toUpperCase();
      if (s) skuSet.add(s);
    });
    return Array.from(skuSet).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    );
  }, [hybridsCol, lotsCol, drShipmentsCol, opnameLogsCol]);

  const salesAgronomistOptions = useMemo(() => {
    const isSa = (e: (typeof employeesCol)[number]) => {
      const norm = normalizePosition(e.position);
      const clean = cleanForMatch(e.position);
      return norm === "Sales Agronomist" || clean.includes("salesagronomist");
    };
    const allSa = employeesCol
      .filter(isSa)
      .sort((a, b) => {
        const activeDiff =
          (a.status === "Nonaktif" ? 1 : 0) - (b.status === "Nonaktif" ? 1 : 0);
        if (activeDiff !== 0) return activeDiff;
        return a.full_name.localeCompare(b.full_name, undefined, { sensitivity: "base" });
      });
    const primary =
      effectiveDivision === "All"
        ? allSa
        : allSa.filter(
            (e) => e.division_group === effectiveDivision || e.division_group === "All",
          );
    const primaryIds = new Set(primary.map((e) => e.doc_id));
    const secondary = allSa.filter((e) => !primaryIds.has(e.doc_id));
    const saMap = new Map(allSa.map((e) => [e.doc_id, e]));
    return { all: allSa, primary, secondary, saMap };
  }, [employeesCol, effectiveDivision]);

  const opnameCropYearOptions = useMemo(() => {
    const years = new Set<string>(["FY2024", "FY2025", "FY2026", "FY2027", "FY2028"]);
    opnameLogsCol.forEach((l) => {
      const cy = String(l.crop_year || "").trim();
      if (cy) years.add(cy);
    });
    return Array.from(years).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    );
  }, [opnameLogsCol]);

  const resolvePartnerByName = useCallback(
    (rawName: string) => {
      const trimmed = String(rawName || "").trim();
      if (!trimmed) return undefined;
      const ck = cleanForMatch(trimmed);
      if (!ck) return undefined;
      const stripCorp = (s: string) =>
        cleanForMatch(s).replace(/^(pt|cv|ud|toko|kios|udt|pd)+/, "");
      const divMatches =
        effectiveDivision === "All"
          ? partnersCol
          : partnersCol.filter((p) => p.division_group === effectiveDivision);
      const pool = [...divMatches, ...partnersCol];
      const exact = pool.find((p) => cleanForMatch(p.partner_name) === ck);
      if (exact) return exact;
      const stripped = stripCorp(trimmed);
      if (stripped) {
        return pool.find((p) => stripCorp(p.partner_name) === stripped);
      }
      return undefined;
    },
    [partnersCol, effectiveDivision],
  );

  const resolveEmployeeByName = useCallback(
    (rawName: string) => {
      const trimmed = String(rawName || "").trim();
      if (!trimmed) return undefined;
      const ck = cleanForMatch(trimmed);
      if (!ck) return undefined;
      const divMatches =
        effectiveDivision === "All"
          ? employeesCol
          : employeesCol.filter(
              (e) => e.division_group === effectiveDivision || e.division_group === "All",
            );
      const pool = [...divMatches, ...employeesCol];
      return (
        pool.find((e) => cleanForMatch(e.full_name) === ck) ||
        pool.find((e) => cleanForMatch(e.username) === ck)
      );
    },
    [employeesCol, effectiveDivision],
  );

  const resolveCheckerByName = useCallback(
    (rawName: string) => {
      const trimmed = String(rawName || "").trim();
      if (!trimmed) return undefined;
      const ck = cleanForMatch(trimmed);
      if (!ck) return undefined;
      const pool = [...salesAgronomistOptions.primary, ...salesAgronomistOptions.secondary];
      const saMatch =
        pool.find((e) => e.doc_id.toUpperCase() === trimmed.toUpperCase()) ||
        pool.find((e) => cleanForMatch(e.full_name) === ck) ||
        pool.find((e) => cleanForMatch(e.username) === ck);
      return saMatch || resolveEmployeeByName(rawName);
    },
    [salesAgronomistOptions, resolveEmployeeByName],
  );

  const createEmptyDraftRow = useCallback(
    (colKey: CollectionKey) => {
      const _draftId = `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      if (colKey === "hybrids") {
        return { _draftId, hybrid_name: "", sku: "", crop_type: defaultStrictDivision };
      }
      if (colKey === "dr_shipments") {
        const todayDdMmYyyy = new Date().toLocaleDateString("en-GB").split("/").join("");
        return {
          _draftId,
          shipping_date: todayDdMmYyyy,
          partner_name: "",
          partner_id: "",
          lot_no: "",
          sku: "",
          exp_date: "",
          shipped_qty_kg: "0",
        };
      }
      if (colKey === "opname_logs") {
        const months: Record<string, { in: string; idle: string; pog: string; updated_by: OpnameUpdatedBy }> = {};
        FISCAL_MONTH_COLS.forEach(({ key }) => {
          months[key] = { in: "", idle: "", pog: "", updated_by: "sales" };
        });
        return {
          _draftId,
          partner_name: "",
          partner_id: "",
          lot_no: "",
          sku: "",
          checker_name: "",
          checker_id: "",
          crop_year: "FY2026",
          months,
        };
      }
      if (colKey === "partners") {
        return {
          _draftId,
          partner_name: "",
          category: "",
          pic_employee_name: "",
          pic_employee_id: "",
          division_group: defaultStrictDivision,
          province: availableProvinces[0] || "",
          area: "",
        };
      }
      const defaultUpline =
        employeesCol.find(
          (e) =>
            (effectiveDivision === "All" || e.division_group === effectiveDivision) &&
            e.role_level === 2,
        )?.doc_id || "";
      return {
        _draftId,
        username: "",
        password: "123",
        full_name: "",
        position: "Business Solution",
        role_level: 1,
        upline_id: defaultUpline,
        division_group: defaultStrictDivision,
        province: availableProvinces[0] || "",
        area: "",
      };
    },
    [employeesCol, effectiveDivision, defaultStrictDivision, availableProvinces],
  );

  const handleAddInlineRows = useCallback(
    (colKey: CollectionKey, count = 1) => {
      setBulkDraftError(null);
      setViewMode("table");
      setInlineDrafts((prev) => {
        const added = Array.from({ length: count }, () => createEmptyDraftRow(colKey));
        return { ...prev, [colKey]: [...prev[colKey], ...added] };
      });
    },
    [createEmptyDraftRow],
  );

  const handleUpdateInlineDraft = useCallback(
    (colKey: CollectionKey, draftId: string, patch: Record<string, any>) => {
      setInlineDrafts((prev) => ({
        ...prev,
        [colKey]: prev[colKey].map((row) => {
          if (row._draftId !== draftId) return row;
          const next = { ...row, ...patch };
          if ((colKey === "dr_shipments" || colKey === "opname_logs") && typeof patch.lot_no === "string") {
            const upperLot = patch.lot_no.toUpperCase();
            next.lot_no = upperLot;
            const matchedLot = lotsCol.find((l) => l.doc_id.toUpperCase() === upperLot.trim());
            const prevLotExp = extractExpFromLot(row.lot_no || "");
            if (
              colKey === "dr_shipments" &&
              (!row.exp_date ||
                row.exp_date === prevLotExp ||
                row.exp_date === formatToDDMMYYYY(prevLotExp))
            ) {
              const derived = matchedLot?.exp_date || extractExpFromLot(upperLot);
              if (derived && derived !== "N/A") {
                next.exp_date = formatToDDMMYYYY(derived);
              }
            }
            if (patch.sku === undefined && !row.sku) {
              const refSku = matchedLot?.sku || opnameLotOptions.map.get(upperLot.trim())?.sku;
              if (refSku) next.sku = refSku;
            }
          }
          if (colKey === "employees" && typeof patch.position === "string") {
            next.role_level = getEmployeeLevelFromPos(patch.position);
          }
          return next;
        }),
      }));
    },
    [lotsCol, opnameLotOptions.map, getEmployeeLevelFromPos],
  );

  const handleUpdateOpnameMonthCell = useCallback(
    (
      draftId: string,
      monthKey: string,
      metric: "in" | "idle" | "pog" | "updated_by",
      val: string,
    ) => {
      setInlineDrafts((prev) => ({
        ...prev,
        opname_logs: prev.opname_logs.map((row) => {
          if (row._draftId !== draftId) return row;
          const nextVal = metric === "updated_by" ? normalizeOpnameUpdatedBy(val) : val;
          return {
            ...row,
            months: {
              ...row.months,
              [monthKey]: {
                ...(row.months?.[monthKey] || { in: "", idle: "", pog: "", updated_by: "sales" }),
                [metric]: nextVal,
              },
            },
          };
        }),
      }));
    },
    [],
  );

  const handleDuplicateInlineDraft = useCallback((colKey: CollectionKey, row: any) => {
    const cloned = {
      ...JSON.parse(JSON.stringify(row)),
      _draftId: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    };
    setInlineDrafts((prev) => {
      const idx = prev[colKey].findIndex((r) => r._draftId === row._draftId);
      const nextArr = [...prev[colKey]];
      nextArr.splice(idx + 1, 0, cloned);
      return { ...prev, [colKey]: nextArr };
    });
  }, []);

  const handleRemoveInlineDraft = useCallback((colKey: CollectionKey, draftId: string) => {
    setInlineDrafts((prev) => ({
      ...prev,
      [colKey]: prev[colKey].filter((r) => r._draftId !== draftId),
    }));
  }, []);

  const handleClearInlineDrafts = useCallback((colKey: CollectionKey) => {
    setBulkDraftError(null);
    setInlineDrafts((prev) => ({ ...prev, [colKey]: [] }));
  }, []);

  const handleSaveAllInlineDrafts = useCallback(async () => {
    const drafts = inlineDrafts[activeCollection] || [];
    if (drafts.length === 0) return;

    setIsSavingBulkDrafts(true);
    setBulkDraftError(null);

    try {
      const fsHybrids = firestoreDataset?.hybrids || [];
      const fsLots = firestoreDataset?.lots || [];
      const fsDrShipments = firestoreDataset?.dr_shipments || [];
      const fsOpnameLogs = firestoreDataset?.opname_logs || [];
      const fsPartners = firestoreDataset?.partners || [];
      const fsEmployees = firestoreDataset?.employees || [];

      let savedCount = 0;

      if (activeCollection === "hybrids") {
        savedCount = await bulkAddHybridsFirestore(
          firebaseUser,
          drafts.map((d) => ({
            hybrid_name: d.hybrid_name,
            sku: d.sku || "",
            crop_type: d.crop_type,
          })),
          fsHybrids,
        );
      } else if (activeCollection === "dr_shipments") {
        savedCount = await bulkAddDrShipmentsFirestore(
          firebaseUser,
          drafts.map((d) => ({
            shipping_date: d.shipping_date,
            partner_name: d.partner_name || "",
            partner_id: d.partner_id || null,
            lot_no: d.lot_no,
            sku: d.sku || "",
            exp_date: d.exp_date,
            shipped_qty_kg: Number(d.shipped_qty_kg) || 0,
          })),
          fsLots,
          fsDrShipments,
          fsPartners,
        );
      } else if (activeCollection === "opname_logs") {
        savedCount = await bulkAddOpnameLogsFirestore(
          firebaseUser,
          drafts.map((d) => {
            const parsedMonths: Record<string, MonthlyOpnameCell | null> = {};
            FISCAL_MONTH_COLS.forEach(({ key }) => {
              const cell = d.months?.[key];
              if (
                cell &&
                (String(cell.in).trim() !== "" ||
                  String(cell.idle).trim() !== "" ||
                  String(cell.pog).trim() !== "")
              ) {
                parsedMonths[key] = {
                  in: Number(cell.in) || 0,
                  idle: Number(cell.idle) || 0,
                  pog: Number(cell.pog) || 0,
                  updated_by: normalizeOpnameUpdatedBy(cell.updated_by),
                };
              }
            });
            const resolvedPrtId =
              d.partner_id || resolvePartnerByName(d.partner_name || "")?.doc_id || null;
            const resolvedChkId =
              d.checker_id || resolveCheckerByName(d.checker_name || "")?.doc_id || null;
            return {
              partner_id: resolvedPrtId,
              lot_no: d.lot_no,
              sku: d.sku || "",
              checker_id: resolvedChkId,
              crop_year: d.crop_year || "FY2026",
              months: parsedMonths,
            };
          }),
          fsLots,
          fsOpnameLogs,
        );
      } else if (activeCollection === "partners") {
        savedCount = await bulkAddPartnersFirestore(
          firebaseUser,
          drafts.map((d) => {
            const resolvedPicId =
              d.pic_employee_id || resolveEmployeeByName(d.pic_employee_name || "")?.doc_id || null;
            return {
              partner_name: d.partner_name,
              category: d.category || "R1",
              pic_employee_id: resolvedPicId,
              pic_name: d.pic_employee_name || "",
              division_group: toStrictDivision(d.division_group || defaultStrictDivision),
              province: d.province || "-",
              area: d.area || d.province || "-",
            };
          }),
          fsPartners,
          fsEmployees,
        );
      } else if (activeCollection === "employees") {
        const creds = await bulkAddEmployeesFirestore(
          firebaseUser,
          drafts.map((d) => ({
            username: d.username,
            full_name: d.full_name,
            position: d.position || "Business Solution",
            role_level: Number(d.role_level) || 1,
            upline_id: d.upline_id || null,
            division_group: d.division_group || defaultStrictDivision,
            province: d.province || "-",
            area: d.area || d.province || "-",
            password: d.password || "123",
          })),
          fsEmployees,
        );
        savedCount = creds.length;
        try {
          const savedMap = JSON.parse(localStorage.getItem("radar_emp_passwords") || "{}");
          creds.forEach((c) => {
            if (c.password) {
              savedMap[c.doc_id] = c.password;
              if (c.username) savedMap[c.username] = c.password;
            }
          });
          localStorage.setItem("radar_emp_passwords", JSON.stringify(savedMap));
        } catch {
          // ignore localStorage quota
        }
      }

      await reloadFromFirestore();
      setInlineDrafts((prev) => ({ ...prev, [activeCollection]: [] }));
      showToast(`${savedCount} baris baru berhasil disimpan ke Firestore (${activeCollection}).`);
    } catch (err: any) {
      setBulkDraftError(err?.message || "Gagal menyimpan baris baru ke Firestore.");
    } finally {
      setIsSavingBulkDrafts(false);
    }
  }, [
    inlineDrafts,
    activeCollection,
    firestoreDataset,
    firebaseUser,
    defaultStrictDivision,
    resolvePartnerByName,
    resolveEmployeeByName,
    resolveCheckerByName,
    reloadFromFirestore,
    showToast,
  ]);

  const activeDrafts = inlineDrafts[activeCollection] || [];

  const [inlineEdits, setInlineEdits] = useState<Record<CollectionKey, Record<string, any>>>({
    opname_logs: {},
    dr_shipments: {},
    hybrids: {},
    partners: {},
    employees: {},
  });
  const [selectedRowIds, setSelectedRowIds] = useState<Record<CollectionKey, string[]>>({
    opname_logs: [],
    dr_shipments: [],
    hybrids: [],
    partners: [],
    employees: [],
  });
  const [isSavingEdits, setIsSavingEdits] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    colKey: CollectionKey;
    docIds: string[];
    labels: string[];
  } | null>(null);
  const [isDeletingRows, setIsDeletingRows] = useState(false);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteModalText, setPasteModalText] = useState("");

  const [weekConfigModalOpen, setWeekConfigModalOpen] = useState(false);
  const [weekConfigCropYear, setWeekConfigCropYear] = useState<string>("FY2026");
  const [weekConfigSelectedMonth, setWeekConfigSelectedMonth] = useState<FiscalMonthKey>(() => {
    const calIdx = new Date().getMonth();
    const matched = FISCAL_MONTH_COLS.find((m) => m.mIdx === calIdx);
    return matched ? matched.key : "apr";
  });
  const [weekConfigDraft, setWeekConfigDraft] = useState<WeekConfigFsDoc>(() =>
    buildDefaultWeekConfig("FY2026"),
  );
  const [isSavingWeekConfig, setIsSavingWeekConfig] = useState(false);
  const [weekConfigError, setWeekConfigError] = useState<string | null>(null);

  const handleOpenWeekConfigModal = useCallback(
    (cropYearOverride?: string) => {
      const targetCrop = cropYearOverride || activeWeekConfig?.crop_year || "FY2026";
      const existing =
        (firestoreDataset?.week_configs || []).find(
          (w) => w.doc_id === targetCrop || w.crop_year === targetCrop,
        ) || (activeWeekConfig?.crop_year === targetCrop ? activeWeekConfig : null);
      setWeekConfigCropYear(targetCrop);
      setWeekConfigDraft(
        existing ? normalizeWeekConfigDoc(existing, targetCrop) : buildDefaultWeekConfig(targetCrop),
      );
      setWeekConfigError(null);
      setWeekConfigModalOpen(true);
    },
    [activeWeekConfig, firestoreDataset],
  );

  const handleChangeWeekConfigCropYear = useCallback(
    (nextYear: string) => {
      const existing = (firestoreDataset?.week_configs || []).find(
        (w) => w.doc_id === nextYear || w.crop_year === nextYear,
      );
      setWeekConfigCropYear(nextYear);
      setWeekConfigDraft(
        existing ? normalizeWeekConfigDoc(existing, nextYear) : buildDefaultWeekConfig(nextYear),
      );
      setWeekConfigError(null);
    },
    [firestoreDataset],
  );

  const handleUpdateWeekRangeField = useCallback(
    (monthKey: FiscalMonthKey, weekKey: WeekKey, bound: "start" | "end", value: string) => {
      setWeekConfigError(null);
      setWeekConfigDraft((prev) => ({
        ...prev,
        months: {
          ...prev.months,
          [monthKey]: {
            ...prev.months[monthKey],
            [weekKey]: {
              ...prev.months[monthKey][weekKey],
              [bound]: value,
            },
          },
        },
      }));
    },
    [],
  );

  const handleResetWeekMonthDefault = useCallback(
    (monthKey: FiscalMonthKey) => {
      setWeekConfigError(null);
      const defMonth = getDefaultMonthWeekRanges(
        getFiscalPeriodForMonth(monthKey, weekConfigCropYear),
      );
      setWeekConfigDraft((prev) => ({
        ...prev,
        months: {
          ...prev.months,
          [monthKey]: defMonth,
        },
      }));
    },
    [weekConfigCropYear],
  );

  const handleResetWeekYearDefault = useCallback(() => {
    setWeekConfigError(null);
    setWeekConfigDraft(buildDefaultWeekConfig(weekConfigCropYear));
  }, [weekConfigCropYear]);

  const handleSaveWeekConfig = useCallback(async () => {
    for (const { key, label } of FISCAL_MONTH_COLS) {
      const mCfg = weekConfigDraft.months[key];
      for (const wk of WEEK_KEYS) {
        const r = mCfg[wk];
        if (!r?.start || !r?.end) {
          setWeekConfigError(
            `Tanggal mulai/selesai untuk ${label.toUpperCase()} (${wk.toUpperCase()}) tidak boleh kosong.`,
          );
          setWeekConfigSelectedMonth(key);
          return;
        }
        if (r.end < r.start) {
          setWeekConfigError(
            `Tanggal selesai tidak boleh lebih awal dari tanggal mulai pada ${label.toUpperCase()} (${wk.toUpperCase()}).`,
          );
          setWeekConfigSelectedMonth(key);
          return;
        }
      }
    }
    setIsSavingWeekConfig(true);
    setWeekConfigError(null);
    try {
      await saveWeekConfig(weekConfigDraft);
      setWeekConfigModalOpen(false);
      showToast(
        `Pengaturan rentang 4 minggu (${weekConfigDraft.crop_year}) berhasil disimpan ke Firestore.`,
      );
    } catch (err: any) {
      setWeekConfigError(err?.message || "Gagal menyimpan pengaturan rentang minggu ke Firestore.");
    } finally {
      setIsSavingWeekConfig(false);
    }
  }, [weekConfigDraft, saveWeekConfig, showToast]);

  const defaultCarryoverMonths = useMemo<{
    source: FiscalMonthKey;
    target: FiscalMonthKey;
  }>(() => {
    const currCalIdx = new Date().getMonth();
    const currFiscalPos = FISCAL_MONTH_COLS.findIndex((m) => m.mIdx === currCalIdx);
    const targetIdx = currFiscalPos > 0 ? currFiscalPos : 1;
    const sourceIdx = Math.max(0, targetIdx - 1);
    return {
      source: FISCAL_MONTH_COLS[sourceIdx].key,
      target: FISCAL_MONTH_COLS[targetIdx].key,
    };
  }, []);
  const [carryoverModalOpen, setCarryoverModalOpen] = useState(false);
  const [carryoverSourceMonth, setCarryoverSourceMonth] = useState<FiscalMonthKey>(
    defaultCarryoverMonths.source,
  );
  const [carryoverTargetMonth, setCarryoverTargetMonth] = useState<FiscalMonthKey>(
    defaultCarryoverMonths.target,
  );
  const [carryoverScope, setCarryoverScope] = useState<"scoped" | "filtered">("scoped");
  const [isCarryingOver, setIsCarryingOver] = useState(false);
  const [carryoverError, setCarryoverError] = useState<string | null>(null);

  const carryoverPreview = useMemo(() => {
    const baseRows = carryoverScope === "filtered" ? filteredLogs : scopedLogsBase;
    const eligibleItems: Array<{ doc_id: string; idleKg: number }> = [];
    const sampleRows: Array<{
      doc_id: string;
      lot_no: string;
      partner_name: string;
      idleKg: number;
    }> = [];
    let totalIdleKg = 0;
    let skippedExistingCount = 0;
    let skippedSalesCount = 0;
    let skippedAdminCount = 0;
    let skippedZeroCount = 0;

    if (carryoverSourceMonth === carryoverTargetMonth) {
      return {
        totalRows: baseRows.length,
        eligibleItems,
        sampleRows,
        totalIdleKg,
        skippedExistingCount,
        skippedSalesCount,
        skippedAdminCount,
        skippedZeroCount,
      };
    }

    const srcFiscalIdx = FISCAL_MONTH_COLS.findIndex((m) => m.key === carryoverSourceMonth);

    baseRows.forEach((row: any) => {
      const srcCell = row[carryoverSourceMonth];
      const tgtCell = row[carryoverTargetMonth];

      let srcEndingKg = 0;
      if (srcFiscalIdx >= 0) {
        let running = 0;
        for (let i = 0; i <= srcFiscalIdx; i++) {
          const mKey = FISCAL_MONTH_COLS[i].key;
          const mCell = row[mKey];
          if (mCell) {
            running = computeCellEndingStock(mCell, running);
          }
        }
        srcEndingKg = srcCell ? running : 0;
      } else {
        srcEndingKg = srcCell ? computeCellEndingStock(srcCell, 0) : 0;
      }

      if (tgtCell) {
        skippedExistingCount += 1;
        if (normalizeOpnameUpdatedBy(tgtCell.updated_by) === "sales") {
          skippedSalesCount += 1;
        } else {
          skippedAdminCount += 1;
        }
        return;
      }

      if (!srcCell || srcEndingKg <= 0) {
        skippedZeroCount += 1;
        return;
      }

      const docId = String(row.doc_id || row._key || "").trim();
      if (!docId) return;

      eligibleItems.push({ doc_id: docId, idleKg: srcEndingKg });
      totalIdleKg += srcEndingKg;
      if (sampleRows.length < 5) {
        sampleRows.push({
          doc_id: docId,
          lot_no: String(row.lot_no || "-"),
          partner_name: String(
            row.partner_name ||
              (row.partner_id ? partnerById.get(row.partner_id)?.partner_name : "") ||
              "-",
          ),
          idleKg: srcEndingKg,
        });
      }
    });

    return {
      totalRows: baseRows.length,
      eligibleItems,
      sampleRows,
      totalIdleKg,
      skippedExistingCount,
      skippedSalesCount,
      skippedAdminCount,
      skippedZeroCount,
    };
  }, [
    carryoverScope,
    filteredLogs,
    scopedLogsBase,
    carryoverSourceMonth,
    carryoverTargetMonth,
    partnerById,
  ]);

  const handleOpenCarryoverModal = useCallback(() => {
    setCarryoverError(null);
    setCarryoverSourceMonth(defaultCarryoverMonths.source);
    setCarryoverTargetMonth(defaultCarryoverMonths.target);
    setCarryoverScope("scoped");
    setCarryoverModalOpen(true);
  }, [defaultCarryoverMonths]);

  const handleConfirmCarryover = useCallback(async () => {
    if (
      isCarryingOver ||
      carryoverSourceMonth === carryoverTargetMonth ||
      carryoverPreview.eligibleItems.length === 0
    ) {
      return;
    }

    setIsCarryingOver(true);
    setCarryoverError(null);
    try {
      const updatedCount = await carryoverOpnameLogsMonthFirestore(
        carryoverPreview.eligibleItems,
        carryoverTargetMonth,
      );
      await reloadFromFirestore();
      setCarryoverModalOpen(false);
      showToast(
        `Berhasil menyalin ${updatedCount} lot (${carryoverPreview.totalIdleKg.toLocaleString("id-ID")} Kg) dari ${carryoverSourceMonth.toUpperCase()} ke ${carryoverTargetMonth.toUpperCase()} (updated_by: admin).`,
      );
    } catch (err: any) {
      setCarryoverError(
        err?.message || "Gagal menyalin saldo bulan sebelumnya ke Firestore.",
      );
    } finally {
      setIsCarryingOver(false);
    }
  }, [
    isCarryingOver,
    carryoverSourceMonth,
    carryoverTargetMonth,
    carryoverPreview,
    reloadFromFirestore,
    showToast,
  ]);

  const buildEditRowDraft = useCallback((colKey: CollectionKey, row: any) => {
    if (colKey === "opname_logs") {
      const months: Record<
        string,
        {
          in: string;
          idle: string;
          pog: string;
          updated_by: OpnameUpdatedBy;
          weeks?: Partial<Record<WeekKey, WeeklyOpnameCell>>;
        }
      > = {};
      FISCAL_MONTH_COLS.forEach(({ key }) => {
        const c = row[key];
        const cleanWeeks = c?.weeks ? sanitizeWeeksMap(c.weeks) : undefined;
        months[key] = c
          ? {
              in: String(c.in ?? 0),
              idle: String(c.idle ?? 0),
              pog: String(c.pog ?? 0),
              updated_by: normalizeOpnameUpdatedBy(c.updated_by),
              ...(cleanWeeks ? { weeks: cleanWeeks } : {}),
            }
          : { in: "", idle: "", pog: "", updated_by: "sales" };
      });
      const part = row.partner_id ? partnerById.get(row.partner_id) : undefined;
      const chk = row.checker_id ? empById.get(row.checker_id) : undefined;
      return {
        doc_id: row.doc_id || row._key,
        partner_name: part?.partner_name || row.partner_name || "",
        partner_id: row.partner_id || "",
        lot_no: row.lot_no || "",
        sku: row.sku || "",
        _hadSku: Boolean(row.sku),
        checker_name: chk?.full_name || row.checker_name || "",
        checker_id: row.checker_id || "",
        crop_year: row.crop_year || "FY2026",
        months,
      };
    }
    if (colKey === "dr_shipments") {
      const part = row.partner_id ? partnerById.get(row.partner_id) : undefined;
      return {
        doc_id: row.doc_id,
        shipping_date: row.shipping_date || "",
        partner_name: part?.partner_name || row.partner_name || "",
        partner_id: row.partner_id || "",
        lot_no: row.lot_no || "",
        sku: row.sku || "",
        _hadSku: Boolean(row.sku),
        exp_date: formatToDDMMYYYY(row.exp_date || ""),
        shipped_qty_kg: String(row.shipped_qty_kg ?? 0),
      };
    }
    if (colKey === "hybrids") {
      return {
        doc_id: row.doc_id,
        hybrid_name: row.hybrid_name || "",
        sku: row.sku || "",
        _hadSku: Boolean(row.sku),
        crop_type: row.crop_type || "Field Corn",
      };
    }
    if (colKey === "partners") {
      const picEmp = row.pic_employee_id ? empById.get(row.pic_employee_id) : undefined;
      return {
        doc_id: row.doc_id,
        partner_name: row.partner_name || "",
        category: row.category || "R1",
        pic_employee_name: picEmp?.full_name || row.pic_employee_name || row._raw?.pic || "",
        pic_employee_id: row.pic_employee_id || "",
        division_group: row.division_group || "Field Corn",
        province: row.province || "",
        area: row.area || "",
      };
    }
    return {
      doc_id: row.doc_id,
      username: row.username || "",
      password: row.password || "123",
      full_name: row.full_name || "",
      position: row.position || "Business Solution",
      role_level: Number(row.role_level) || 1,
      upline_id: row.upline_id || "",
      subordinate_ids: row.subordinate_ids || [],
      access_scope_ids: row.access_scope_ids || [],
      division_group: row.division_group || "Field Corn",
      province: row.province || "",
      area: row.area || "",
      status: row.status || "Aktif",
    };
  }, [partnerById, empById]);

  const handleStartEditRow = useCallback(
    (colKey: CollectionKey, row: any) => {
      const docId = String(row.doc_id || row._key || "");
      if (!docId) return;
      setEditError(null);
      setViewMode("table");
      setInlineEdits((prev) => ({
        ...prev,
        [colKey]: {
          ...prev[colKey],
          [docId]: buildEditRowDraft(colKey, row),
        },
      }));
    },
    [buildEditRowDraft],
  );

  const handleStartEditSelected = useCallback(
    (colKey: CollectionKey, visibleRows: any[]) => {
      const ids = new Set(selectedRowIds[colKey] || []);
      if (ids.size === 0) return;
      setEditError(null);
      setViewMode("table");
      setInlineEdits((prev) => {
        const nextCol = { ...prev[colKey] };
        visibleRows.forEach((row) => {
          const docId = String(row.doc_id || row._key || "");
          if (docId && ids.has(docId) && !nextCol[docId]) {
            nextCol[docId] = buildEditRowDraft(colKey, row);
          }
        });
        return { ...prev, [colKey]: nextCol };
      });
    },
    [selectedRowIds, buildEditRowDraft],
  );

  const handleStartEditRows = useCallback(
    (colKey: CollectionKey, targetRows: any[]) => {
      if (!targetRows || targetRows.length === 0) return;
      setEditError(null);
      setViewMode("table");
      setInlineEdits((prev) => {
        const nextCol = { ...prev[colKey] };
        targetRows.forEach((row) => {
          const docId = String(row.doc_id || row._key || "");
          if (docId && !nextCol[docId]) {
            nextCol[docId] = buildEditRowDraft(colKey, row);
          }
        });
        return { ...prev, [colKey]: nextCol };
      });
    },
    [buildEditRowDraft],
  );

  const handleUpdateEditField = useCallback(
    (colKey: CollectionKey, docId: string, patch: Record<string, any>) => {
      setInlineEdits((prev) => {
        const existingRow = prev[colKey]?.[docId];
        if (!existingRow) return prev;
        const nextRow = { ...existingRow, ...patch };
        if ((colKey === "dr_shipments" || colKey === "opname_logs") && typeof patch.lot_no === "string") {
          const upperLot = patch.lot_no.toUpperCase();
          nextRow.lot_no = upperLot;
          const matchedLot = lotsCol.find((l) => l.doc_id.toUpperCase() === upperLot.trim());
          if (colKey === "dr_shipments") {
            const derived = matchedLot?.exp_date || extractExpFromLot(upperLot);
            if (derived && derived !== "N/A") nextRow.exp_date = formatToDDMMYYYY(derived);
          }
          if (patch.sku === undefined && !existingRow.sku) {
            const refSku = matchedLot?.sku || opnameLotOptions.map.get(upperLot.trim())?.sku;
            if (refSku) nextRow.sku = refSku;
          }
        }
        if (colKey === "employees" && typeof patch.position === "string") {
          nextRow.role_level = getEmployeeLevelFromPos(patch.position);
        }
        return {
          ...prev,
          [colKey]: {
            ...prev[colKey],
            [docId]: nextRow,
          },
        };
      });
    },
    [lotsCol, opnameLotOptions.map, getEmployeeLevelFromPos],
  );

  const handleUpdateEditOpnameMonthCell = useCallback(
    (docId: string, monthKey: string, metric: "in" | "idle" | "pog" | "updated_by", val: string) => {
      setInlineEdits((prev) => {
        const existingRow = prev.opname_logs?.[docId];
        if (!existingRow) return prev;
        const nextVal = metric === "updated_by" ? normalizeOpnameUpdatedBy(val) : val;
        const curCell = existingRow.months?.[monthKey] || {
          in: "",
          idle: "",
          pog: "",
          updated_by: "sales",
        };
        let extraPatch: Record<string, any> = {};
        if (metric === "pog") {
          const targetFiscalIdx = FISCAL_MONTH_COLS.findIndex((m) => m.key === monthKey);
          let prevMonthStock = 0;
          for (let i = 0; i < targetFiscalIdx; i++) {
            const mk = FISCAL_MONTH_COLS[i].key;
            const mc = existingRow.months?.[mk];
            if (
              mc &&
              (String(mc.in).trim() !== "" ||
                String(mc.idle).trim() !== "" ||
                String(mc.pog).trim() !== "" ||
                Boolean(mc.weeks))
            ) {
              prevMonthStock = computeCellEndingStock(
                {
                  in: Number(mc.in) || 0,
                  idle: Number(mc.idle) || 0,
                  pog: Number(mc.pog) || 0,
                },
                prevMonthStock,
              );
            }
          }
          const pogNum = Math.max(0, Number(val) || 0);
          extraPatch = {
            idle: String(Number((prevMonthStock - pogNum).toFixed(4))),
          };
        }
        return {
          ...prev,
          opname_logs: {
            ...prev.opname_logs,
            [docId]: {
              ...existingRow,
              months: {
                ...existingRow.months,
                [monthKey]: {
                  ...curCell,
                  ...extraPatch,
                  [metric]: nextVal,
                },
              },
            },
          },
        };
      });
    },
    [],
  );

  const handleUpdateEditOpnameWeekCell = useCallback(
    (
      docId: string,
      monthKey: FiscalMonthKey,
      weekKey: WeekKey,
      metric: "in" | "idle" | "pog",
      val: string,
    ) => {
      setInlineEdits((prev) => {
        const existingRow = prev.opname_logs?.[docId];
        if (!existingRow) return prev;
        const curMonth = existingRow.months?.[monthKey] || {
          in: "",
          idle: "",
          pog: "",
          updated_by: "sales" as OpnameUpdatedBy,
        };
        const curWeeks: Partial<Record<WeekKey, WeeklyOpnameCell>> = {
          ...(curMonth.weeks || {}),
        };
        const ranges = getWeekRangesForMonth(monthKey, activeWeekConfig);
        const defaultVisitDate = ranges[weekKey]?.start || "";
        const existingWc = curWeeks[weekKey] || {
          in: 0,
          idle: 0,
          pog: 0,
          visit_date: defaultVisitDate,
          updated_by: normalizeOpnameUpdatedBy(curMonth.updated_by),
        };
        const targetFiscalIdx = FISCAL_MONTH_COLS.findIndex((m) => m.key === monthKey);
        let prevMonthStock = 0;
        for (let i = 0; i < targetFiscalIdx; i++) {
          const mk = FISCAL_MONTH_COLS[i].key;
          const mc = existingRow.months?.[mk];
          if (
            mc &&
            (String(mc.in).trim() !== "" ||
              String(mc.idle).trim() !== "" ||
              String(mc.pog).trim() !== "" ||
              Boolean(mc.weeks))
          ) {
            prevMonthStock = computeCellEndingStock(
              {
                in: Number(mc.in) || 0,
                idle: Number(mc.idle) || 0,
                pog: Number(mc.pog) || 0,
              },
              prevMonthStock,
            );
          }
        }
        const curWkIdx = WEEK_KEYS.indexOf(weekKey);
        let priorWeeksPog = 0;
        for (let i = 0; i < curWkIdx; i++) {
          const wcPrior = curWeeks[WEEK_KEYS[i]];
          if (wcPrior) priorWeeksPog += Number(wcPrior.pog) || 0;
        }
        const carryoverBeforeWeek = Number((prevMonthStock - priorWeeksPog).toFixed(4));
        const rawParsed = Number(val);
        const safeRaw = Number.isFinite(rawParsed) ? rawParsed : 0;
        const numVal = metric === "idle" ? safeRaw : Math.max(0, safeRaw);
        const nextPog = metric === "pog" ? Number(numVal.toFixed(4)) : existingWc.pog;
        const nextWc: WeeklyOpnameCell = {
          ...existingWc,
          [metric]: Number(numVal.toFixed(4)),
          ...(metric !== "idle"
            ? { idle: Number((carryoverBeforeWeek - nextPog).toFixed(4)) }
            : {}),
          visit_date: existingWc.visit_date || defaultVisitDate,
          updated_by: "sales",
        };
        const rawMergedWeeks = sanitizeWeeksMap({
          ...curWeeks,
          [weekKey]: nextWc,
        });
        const nextWeeks =
          metric !== "idle"
            ? recalculateWeeksIdle(rawMergedWeeks, prevMonthStock)
            : rawMergedWeeks;
        const rolled = rollupMonthCellFromWeeks(
          nextWeeks,
          "sales",
          metric !== "idle" ? prevMonthStock : undefined,
        );
        return {
          ...prev,
          opname_logs: {
            ...prev.opname_logs,
            [docId]: {
              ...existingRow,
              months: {
                ...existingRow.months,
                [monthKey]: {
                  in: rolled ? String(rolled.in) : curMonth.in,
                  idle: rolled ? String(rolled.idle) : curMonth.idle,
                  pog: rolled ? String(rolled.pog) : curMonth.pog,
                  updated_by: rolled
                    ? rolled.updated_by
                    : normalizeOpnameUpdatedBy(curMonth.updated_by),
                  ...(nextWeeks ? { weeks: nextWeeks } : {}),
                },
              },
            },
          },
        };
      });
    },
    [activeWeekConfig],
  );

  const handleCancelEditRow = useCallback((colKey: CollectionKey, docId: string) => {
    setInlineEdits((prev) => {
      const nextCol = { ...prev[colKey] };
      delete nextCol[docId];
      return { ...prev, [colKey]: nextCol };
    });
  }, []);

  const handleClearAllEdits = useCallback((colKey: CollectionKey) => {
    setEditError(null);
    setInlineEdits((prev) => ({ ...prev, [colKey]: {} }));
  }, []);

  // ============================================================================
  // MULTI-ROW & MULTI-COLUMN EXCEL CLIPBOARD PASTE ENGINE
  // ============================================================================
  const parseExcelClipboard = useCallback((text: string): string[][] => {
    const normalized = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = normalized.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    return lines.map((line) => line.split("\t"));
  }, []);

  const getOrderedEditableFields = useCallback(
    (colKey: CollectionKey, mode: "draft" | "edit"): string[] => {
      if (colKey === "opname_logs") {
        return [
          "partner_name",
          "partner_id",
          "lot_no",
          "sku",
          "checker_name",
          "checker_id",
          "crop_year",
          ...FISCAL_MONTH_COLS.flatMap((m) => [
            `${m.key}.in`,
            `${m.key}.idle`,
            `${m.key}.pog`,
            `${m.key}.updated_by`,
          ]),
        ];
      }
      if (colKey === "dr_shipments") {
        return ["shipping_date", "partner_name", "partner_id", "lot_no", "sku", "exp_date", "shipped_qty_kg"];
      }
      if (colKey === "hybrids") {
        return ["hybrid_name", "sku", "crop_type"];
      }
      if (colKey === "partners") {
        return ["partner_name", "category", "pic_employee_name", "pic_employee_id", "division_group", "province", "area"];
      }
      return mode === "draft"
        ? ["username", "password", "full_name", "position", "upline_id", "division_group", "province", "area"]
        : ["username", "password", "full_name", "position", "upline_id", "status", "division_group", "province", "area"];
    },
    [],
  );

  const parsePastedNumber = useCallback((raw: string): string => {
    let s = String(raw || "").replace(/\s+/g, "").replace(/kg$/i, "").trim();
    if (!s) return "";
    const lastComma = s.lastIndexOf(",");
    const lastDot = s.lastIndexOf(".");
    if (lastComma !== -1 && lastDot !== -1) {
      if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
    } else if (lastComma !== -1) {
      if (/^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, "");
      else s = s.replace(",", ".");
    } else if (lastDot !== -1) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    }
    const num = Number(s);
    return Number.isFinite(num) ? String(num) : s;
  }, []);

  const resolvePartnerIdFromPaste = useCallback(
    (raw: string): string => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return "";
      const byId = partnersCol.find((p) => p.doc_id.toUpperCase() === trimmed.toUpperCase());
      if (byId) return byId.doc_id;
      const stripCorp = (s: string) => cleanForMatch(s).replace(/^(pt|cv|ud|toko|kios|udt|pd)+/, "");
      const ck = cleanForMatch(trimmed);
      const exactName = partnerByClean.get(ck);
      if (exactName) return exactName.doc_id;
      const stripped = stripCorp(trimmed);
      if (stripped) {
        const fuzzy = partnersCol.find((p) => stripCorp(p.partner_name) === stripped);
        if (fuzzy) return fuzzy.doc_id;
      }
      return "";
    },
    [partnersCol, partnerByClean],
  );

  const resolveHybridIdFromPaste = useCallback(
    (raw: string): string => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return "";
      const byId = hybridsCol.find((h) => h.doc_id.toUpperCase() === trimmed.toUpperCase());
      if (byId) return byId.doc_id;
      const byName = hybridByClean.get(cleanForMatch(trimmed));
      return byName ? byName.doc_id : "";
    },
    [hybridsCol, hybridByClean],
  );

  const resolveEmployeeIdFromPaste = useCallback(
    (raw: string): string => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return "";
      const byId = employeesCol.find((e) => e.doc_id.toUpperCase() === trimmed.toUpperCase());
      if (byId) return byId.doc_id;
      const ck = cleanForMatch(trimmed);
      const byName = empByClean.get(ck);
      if (byName) return byName.doc_id;
      const byUser = employeesCol.find((e) => cleanForMatch(e.username) === ck);
      return byUser ? byUser.doc_id : "";
    },
    [employeesCol, empByClean],
  );

  const resolveCheckerIdFromPaste = useCallback(
    (raw: string): string => {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return "";
      const saMatch = resolveCheckerByName(trimmed);
      if (saMatch) return saMatch.doc_id;
      return resolveEmployeeIdFromPaste(trimmed);
    },
    [resolveCheckerByName, resolveEmployeeIdFromPaste],
  );

  const applyPastedCellsToRow = useCallback(
    (
      colKey: CollectionKey,
      baseRow: Record<string, any>,
      colFields: string[],
      startColIdx: number,
      rowValues: string[],
    ): Record<string, any> => {
      const next: Record<string, any> = {
        ...baseRow,
        ...(baseRow.months ? { months: { ...baseRow.months } } : {}),
      };
      const touchedFields = new Set<string>();
      for (let c = 0; c < rowValues.length; c++) {
        const field = colFields[startColIdx + c];
        if (field) touchedFields.add(field);
      }

      for (let c = 0; c < rowValues.length; c++) {
        const field = colFields[startColIdx + c];
        if (!field) break;
        const rawVal = String(rowValues[c] ?? "").trim();

        if (field.includes(".")) {
          const [mKey, metric] = field.split(".") as [
            string,
            "in" | "idle" | "pog" | "updated_by",
          ];
          const currentCell = next.months?.[mKey] || {
            in: "",
            idle: "",
            pog: "",
            updated_by: "sales",
          };
          next.months = {
            ...(next.months || {}),
            [mKey]: {
              ...currentCell,
              [metric]:
                metric === "updated_by"
                  ? normalizeOpnameUpdatedBy(rawVal)
                  : parsePastedNumber(rawVal),
            },
          };
          continue;
        }

        if (field === "partner_name") {
          const matchedPrtId = resolvePartnerIdFromPaste(rawVal);
          next.partner_id = matchedPrtId;
          next.partner_name = matchedPrtId ? partnerById.get(matchedPrtId)?.partner_name || rawVal : rawVal;
        } else if (field === "partner_id") {
          const matchedPrtId = resolvePartnerIdFromPaste(rawVal);
          next.partner_id = matchedPrtId;
          if (!touchedFields.has("partner_name") && matchedPrtId) {
            next.partner_name = partnerById.get(matchedPrtId)?.partner_name || next.partner_name;
          }
        } else if (field === "checker_name") {
          const matchedChkId = resolveCheckerIdFromPaste(rawVal);
          next.checker_id = matchedChkId;
          next.checker_name = matchedChkId ? empById.get(matchedChkId)?.full_name || rawVal : rawVal;
        } else if (field === "pic_employee_name") {
          next.pic_employee_name = rawVal;
          if (!touchedFields.has("pic_employee_id")) {
            next.pic_employee_id = resolveEmployeeIdFromPaste(rawVal);
          }
        } else if (field === "hybrid_id") {
          next.hybrid_id = resolveHybridIdFromPaste(rawVal);
          if (!touchedFields.has("sku") && !next.sku && next.hybrid_id) {
            const hyb = hybridLookupMap.get(next.hybrid_id);
            if (hyb?.sku) next.sku = hyb.sku;
          }
        } else if (field === "checker_id") {
          const matchedChkId = resolveCheckerIdFromPaste(rawVal);
          next.checker_id = matchedChkId;
          if (!touchedFields.has("checker_name") && matchedChkId) {
            next.checker_name = empById.get(matchedChkId)?.full_name || next.checker_name;
          }
        } else if (field === "pic_employee_id" || field === "upline_id") {
          next[field] = resolveEmployeeIdFromPaste(rawVal);
        } else if (field === "lot_no") {
          const upperLot = rawVal.toUpperCase();
          next.lot_no = upperLot;
          const matchedLot = lotLookupMap.get(upperLot);
          const refLot = opnameLotOptions.map.get(upperLot);
          if (!touchedFields.has("exp_date") && !next.exp_date) {
            const derived = matchedLot?.exp_date || extractExpFromLot(upperLot);
            if (derived && derived !== "N/A") {
              next.exp_date = colKey === "dr_shipments" ? formatToDDMMYYYY(derived) : derived;
            }
          }
          if (!touchedFields.has("sku") && !next.sku) {
            const refSku = matchedLot?.sku || refLot?.sku;
            if (refSku) next.sku = refSku;
          }
        } else if (field === "sku") {
          next.sku = rawVal.toUpperCase().slice(0, 80);
        } else if (field === "hybrid_name") {
          next.hybrid_name = rawVal.toUpperCase();
        } else if (field === "shipping_date" || field === "exp_date") {
          if (colKey === "dr_shipments" && field === "exp_date") {
            next[field] = formatToDDMMYYYY(rawVal);
          } else {
            next[field] = toIsoDateStr(rawVal) || rawVal;
          }
        } else if (field === "shipped_qty_kg" || field === "initial_dr_kg") {
          next[field] = parsePastedNumber(rawVal) || "0";
        } else if (field === "crop_type") {
          const lower = rawVal.toLowerCase();
          next.crop_type = lower.includes("fresh")
            ? "Fresh Corn"
            : lower.includes("veg")
              ? "Vegetables"
              : "Field Corn";
        } else if (field === "division_group") {
          const lower = rawVal.toLowerCase();
          if (colKey === "employees" && lower === "all") {
            next.division_group = "All";
          } else {
            next.division_group = lower.includes("fresh")
              ? "Fresh Corn"
              : lower.includes("veg")
                ? "Vegetables"
                : "Field Corn";
          }
        } else if (field === "status") {
          next.status = rawVal.toLowerCase().includes("non") ? "Nonaktif" : "Aktif";
        } else if (field === "position") {
          next.position = rawVal || "Business Solution";
          next.role_level = getEmployeeLevelFromPos(next.position);
        } else if (field === "username") {
          next.username = rawVal.toLowerCase();
        } else {
          next[field] = rawVal;
        }
      }
      return next;
    },
    [
      parsePastedNumber,
      resolvePartnerIdFromPaste,
      resolveHybridIdFromPaste,
      resolveEmployeeIdFromPaste,
      resolveCheckerIdFromPaste,
      partnerById,
      empById,
      hybridLookupMap,
      lotLookupMap,
      opnameLotOptions.map,
      getEmployeeLevelFromPos,
    ],
  );

  const applyPastedMatrixToDrafts = useCallback(
    (colKey: CollectionKey, startDraftIdx: number, startField: string, matrix: string[][]) => {
      const colFields = getOrderedEditableFields(colKey, "draft");
      const startColIdx = colFields.indexOf(startField);
      if (startColIdx === -1 || matrix.length === 0) return;

      setBulkDraftError(null);
      setViewMode("table");
      setInlineDrafts((prev) => {
        const nextArr = [...(prev[colKey] || [])];
        while (nextArr.length < startDraftIdx + matrix.length) {
          nextArr.push(createEmptyDraftRow(colKey));
        }
        for (let r = 0; r < matrix.length; r++) {
          const targetIdx = startDraftIdx + r;
          nextArr[targetIdx] = applyPastedCellsToRow(
            colKey,
            nextArr[targetIdx],
            colFields,
            startColIdx,
            matrix[r],
          );
        }
        return { ...prev, [colKey]: nextArr };
      });
      showToast(`${matrix.length} baris dari Excel berhasil diisi ke tabel (${colKey}).`);
    },
    [getOrderedEditableFields, createEmptyDraftRow, applyPastedCellsToRow, showToast],
  );

  const handlePasteDraftCells = useCallback(
    (
      colKey: CollectionKey,
      startDraftIdx: number,
      startField: string,
      e: React.ClipboardEvent<HTMLElement>,
      isSelectTarget = false,
    ) => {
      const rawText = e.clipboardData?.getData("text/plain") ?? "";
      if (!rawText) return;
      const matrix = parseExcelClipboard(rawText);
      const isMulti = matrix.length > 1 || matrix.some((r) => r.length > 1);
      if (!isMulti && !isSelectTarget) return;

      e.preventDefault();
      applyPastedMatrixToDrafts(colKey, startDraftIdx, startField, matrix);
    },
    [parseExcelClipboard, applyPastedMatrixToDrafts],
  );

  const handlePasteEditCells = useCallback(
    (
      colKey: CollectionKey,
      visibleRows: any[],
      startRowIdx: number,
      startField: string,
      e: React.ClipboardEvent<HTMLElement>,
      isSelectTarget = false,
    ) => {
      const rawText = e.clipboardData?.getData("text/plain") ?? "";
      if (!rawText) return;
      const matrix = parseExcelClipboard(rawText);
      const isMulti = matrix.length > 1 || matrix.some((r) => r.length > 1);
      if (!isMulti && !isSelectTarget) return;

      e.preventDefault();
      const editColFields = getOrderedEditableFields(colKey, "edit");
      const draftColFields = getOrderedEditableFields(colKey, "draft");
      const startColIdx = editColFields.indexOf(startField);
      if (startColIdx === -1) return;

      const overflowRows: string[][] = [];
      let editedCount = 0;

      setEditError(null);
      setInlineEdits((prev) => {
        const nextCol = { ...(prev[colKey] || {}) };
        for (let r = 0; r < matrix.length; r++) {
          const targetIdx = startRowIdx + r;
          if (targetIdx < visibleRows.length) {
            const visibleRow = visibleRows[targetIdx];
            const docId = String(visibleRow.doc_id || visibleRow._key || "");
            if (!docId) continue;
            const existingDraft = nextCol[docId] || buildEditRowDraft(colKey, visibleRow);
            nextCol[docId] = applyPastedCellsToRow(
              colKey,
              existingDraft,
              editColFields,
              startColIdx,
              matrix[r],
            );
            editedCount++;
          } else {
            overflowRows.push(matrix[r]);
          }
        }
        return { ...prev, [colKey]: nextCol };
      });

      if (overflowRows.length > 0) {
        const draftStartIdx = Math.max(0, draftColFields.indexOf(startField));
        setInlineDrafts((prev) => {
          const existingDrafts = prev[colKey] || [];
          const appended = overflowRows.map((rowVals) =>
            applyPastedCellsToRow(
              colKey,
              createEmptyDraftRow(colKey),
              draftColFields,
              draftStartIdx,
              rowVals,
            ),
          );
          return { ...prev, [colKey]: [...existingDrafts, ...appended] };
        });
      }

      showToast(
        overflowRows.length > 0
          ? `${editedCount} baris bawah terisi edit + ${overflowRows.length} baris berlebih masuk ke baris baru.`
          : `${editedCount} baris Excel berhasil ditempel ke mode edit (${colKey}).`,
      );
    },
    [
      parseExcelClipboard,
      getOrderedEditableFields,
      buildEditRowDraft,
      applyPastedCellsToRow,
      createEmptyDraftRow,
      showToast,
    ],
  );

  const handleQuickPasteFromExcelButton = useCallback(async () => {
    try {
      if (navigator.clipboard?.readText) {
        const clipText = await navigator.clipboard.readText();
        if (clipText && clipText.trim() !== "") {
          const matrix = parseExcelClipboard(clipText);
          const colFields = getOrderedEditableFields(activeCollection, "draft");
          const startDraftIdx = inlineDrafts[activeCollection]?.length || 0;
          if (colFields.length > 0 && matrix.length > 0) {
            applyPastedMatrixToDrafts(activeCollection, startDraftIdx, colFields[0], matrix);
            return;
          }
        }
      }
    } catch {
      // Clipboard read permission denied in iframe/browser; open manual paste box fallback
    }
    setPasteModalText("");
    setPasteModalOpen(true);
  }, [
    activeCollection,
    inlineDrafts,
    parseExcelClipboard,
    getOrderedEditableFields,
    applyPastedMatrixToDrafts,
  ]);

  const handleApplyPasteModal = useCallback(() => {
    if (!pasteModalText.trim()) return;
    const matrix = parseExcelClipboard(pasteModalText);
    const colFields = getOrderedEditableFields(activeCollection, "draft");
    const startDraftIdx = inlineDrafts[activeCollection]?.length || 0;
    if (colFields.length > 0 && matrix.length > 0) {
      applyPastedMatrixToDrafts(activeCollection, startDraftIdx, colFields[0], matrix);
    }
    setPasteModalOpen(false);
    setPasteModalText("");
  }, [
    pasteModalText,
    activeCollection,
    inlineDrafts,
    parseExcelClipboard,
    getOrderedEditableFields,
    applyPastedMatrixToDrafts,
  ]);

  const handleSaveEditedRows = useCallback(
    async (colKey: CollectionKey, targetDocIds?: string[]) => {
      const editMap = inlineEdits[colKey] || {};
      const keys = targetDocIds && targetDocIds.length > 0 ? targetDocIds : Object.keys(editMap);
      const rowsToSave = keys.map((k) => editMap[k]).filter(Boolean);
      if (rowsToSave.length === 0) return;

      setIsSavingEdits(true);
      setEditError(null);

      try {
        const fsLots = firestoreDataset?.lots || [];
        const fsEmployees = firestoreDataset?.employees || [];
        const fsPartners = firestoreDataset?.partners || [];
        let updatedCount = 0;

        if (colKey === "hybrids") {
          updatedCount = await bulkUpdateHybridsFirestore(
            rowsToSave.map((r) => ({
              doc_id: r.doc_id,
              hybrid_name: r.hybrid_name,
              sku: r.sku || "",
              hadSku: Boolean(r._hadSku),
              crop_type: r.crop_type,
            })),
            firebaseUser,
          );
        } else if (colKey === "dr_shipments") {
          updatedCount = await bulkUpdateDrShipmentsFirestore(
            firebaseUser,
            rowsToSave.map((r) => ({
              doc_id: r.doc_id,
              shipping_date: r.shipping_date,
              partner_name: r.partner_name || "",
              partner_id: r.partner_id || null,
              lot_no: r.lot_no,
              sku: r.sku || "",
              hadSku: Boolean(r._hadSku),
              exp_date: r.exp_date,
              shipped_qty_kg: Number(r.shipped_qty_kg) || 0,
            })),
            fsLots,
            fsPartners,
          );
        } else if (colKey === "opname_logs") {
          updatedCount = await bulkUpdateOpnameLogsFirestore(
            firebaseUser,
            rowsToSave.map((r) => {
              const parsedMonths: Record<string, MonthlyOpnameCell | null> = {};
              FISCAL_MONTH_COLS.forEach(({ key }) => {
                const cell = r.months?.[key];
                if (
                  cell &&
                  (String(cell.in).trim() !== "" ||
                    String(cell.idle).trim() !== "" ||
                    String(cell.pog).trim() !== "" ||
                    Boolean(cell.weeks))
                ) {
                  const cleanWeeks = cell.weeks ? sanitizeWeeksMap(cell.weeks) : undefined;
                  parsedMonths[key] = {
                    in: Number(cell.in) || 0,
                    idle: Number(cell.idle) || 0,
                    pog: Number(cell.pog) || 0,
                    updated_by: normalizeOpnameUpdatedBy(cell.updated_by),
                    ...(cleanWeeks ? { weeks: cleanWeeks } : {}),
                  };
                } else {
                  parsedMonths[key] = null;
                }
              });
              const resolvedPrtId =
                r.partner_id || resolvePartnerByName(r.partner_name || "")?.doc_id || null;
              const resolvedChkId =
                r.checker_id || resolveCheckerByName(r.checker_name || "")?.doc_id || null;
              return {
                doc_id: r.doc_id,
                partner_id: resolvedPrtId,
                lot_no: r.lot_no,
                sku: r.sku || "",
                hadSku: Boolean(r._hadSku),
                checker_id: resolvedChkId,
                crop_year: r.crop_year || "FY2026",
                months: parsedMonths,
              };
            }),
            fsLots,
          );
        } else if (colKey === "partners") {
          updatedCount = await bulkUpdatePartnersFirestore(
            rowsToSave.map((r) => {
              const resolvedPicId =
                r.pic_employee_id || resolveEmployeeByName(r.pic_employee_name || "")?.doc_id || null;
              return {
                doc_id: r.doc_id,
                partner_name: r.partner_name,
                category: r.category || "R1",
                pic_employee_id: resolvedPicId,
                pic_name: r.pic_employee_name || "",
                division_group: toStrictDivision(r.division_group || defaultStrictDivision),
                province: r.province || "-",
                area: r.area || r.province || "-",
              };
            }),
            fsEmployees,
            firebaseUser,
          );
        } else if (colKey === "employees") {
          const creds = await bulkUpdateEmployeesFirestore(
            rowsToSave.map((r) => ({
              doc_id: r.doc_id,
              username: r.username,
              full_name: r.full_name,
              position: r.position || "Business Solution",
              role_level: Number(r.role_level) || 1,
              upline_id: r.upline_id || null,
              subordinate_ids: r.subordinate_ids || [],
              access_scope_ids: r.access_scope_ids || [],
              division_group: r.division_group || defaultStrictDivision,
              province: r.province || "-",
              area: r.area || r.province || "-",
              status: r.status || "Aktif",
              password: r.password,
            })),
            firebaseUser,
          );
          updatedCount = creds.length;
          try {
            const savedMap = JSON.parse(localStorage.getItem("radar_emp_passwords") || "{}");
            creds.forEach((c) => {
              if (c.password) {
                savedMap[c.doc_id] = c.password;
                if (c.username) savedMap[c.username] = c.password;
              }
            });
            localStorage.setItem("radar_emp_passwords", JSON.stringify(savedMap));
          } catch {
            // ignore localStorage quota
          }
        }

        await reloadFromFirestore();
        setInlineEdits((prev) => {
          const nextCol = { ...prev[colKey] };
          keys.forEach((k) => delete nextCol[k]);
          return { ...prev, [colKey]: nextCol };
        });
        setSelectedRowIds((prev) => ({
          ...prev,
          [colKey]: prev[colKey].filter((id) => !keys.includes(id)),
        }));
        showToast(`${updatedCount} baris berhasil diperbarui di Firestore (${colKey}).`);
      } catch (err: any) {
        setEditError(err?.message || "Gagal menyimpan perubahan ke Firestore.");
      } finally {
        setIsSavingEdits(false);
      }
    },
    [
      inlineEdits,
      firestoreDataset,
      firebaseUser,
      defaultStrictDivision,
      resolvePartnerByName,
      resolveEmployeeByName,
      resolveCheckerByName,
      reloadFromFirestore,
      showToast,
    ],
  );

  const handleToggleSelectRow = useCallback((colKey: CollectionKey, docId: string) => {
    setSelectedRowIds((prev) => {
      const current = prev[colKey] || [];
      const exists = current.includes(docId);
      return {
        ...prev,
        [colKey]: exists ? current.filter((id) => id !== docId) : [...current, docId],
      };
    });
  }, []);

  const handleToggleSelectAllVisible = useCallback((colKey: CollectionKey, visibleDocIds: string[]) => {
    setSelectedRowIds((prev) => {
      const current = new Set(prev[colKey] || []);
      const allSelected = visibleDocIds.length > 0 && visibleDocIds.every((id) => current.has(id));
      if (allSelected) {
        visibleDocIds.forEach((id) => current.delete(id));
      } else {
        visibleDocIds.forEach((id) => current.add(id));
      }
      return { ...prev, [colKey]: Array.from(current) };
    });
  }, []);

  const handleRequestDeleteRows = useCallback(
    (colKey: CollectionKey, docIds: string[], labels: string[]) => {
      if (docIds.length === 0) return;
      setDeleteConfirm({ colKey, docIds, labels });
    },
    [],
  );

  const handleConfirmDeleteRows = useCallback(async () => {
    if (!deleteConfirm || deleteConfirm.docIds.length === 0) return;
    const { colKey, docIds } = deleteConfirm;
    setIsDeletingRows(true);
    setEditError(null);
    try {
      const deletedCount = await bulkDeleteCollectionDocsFirestore(colKey, docIds, firebaseUser);
      removeLocalFirestoreDocs(colKey, docIds);
      setSelectedRowIds((prev) => ({
        ...prev,
        [colKey]: prev[colKey].filter((id) => !docIds.includes(id)),
      }));
      setInlineEdits((prev) => {
        const nextCol = { ...prev[colKey] };
        docIds.forEach((id) => delete nextCol[id]);
        return { ...prev, [colKey]: nextCol };
      });
      setDeleteConfirm(null);
      showToast(`${deletedCount} dokumen berhasil dihapus dari Firestore (${colKey}).`);
    } catch (err: any) {
      setEditError(err?.message || "Gagal menghapus dokumen dari Firestore.");
      setDeleteConfirm(null);
    } finally {
      setIsDeletingRows(false);
    }
  }, [deleteConfirm, firebaseUser, removeLocalFirestoreDocs, showToast]);

  const activeEditsMap = inlineEdits[activeCollection] || {};
  const activeEditCount = Object.keys(activeEditsMap).length;
  const activeSelectedIds = selectedRowIds[activeCollection] || [];

  const handleIdBadgeClick = (
    ev: React.MouseEvent<HTMLElement>,
    idVal: string,
    targetCol?: CollectionKey,
  ) => {
    ev.stopPropagation();
    const info = idInfoMap[idVal];
    const name = info?.name || idTooltipMap[idVal] || idVal;
    const detail = info?.detail || (targetCol ? `Koleksi: ${targetCol}` : "");
    const rect = ev.currentTarget.getBoundingClientRect();
    const tooltipWidth = 280;
    const left = Math.min(
      Math.max(12, rect.left),
      Math.max(12, window.innerWidth - tooltipWidth - 12),
    );
    const showAbove = rect.bottom + 125 > window.innerHeight && rect.top > 130;
    const top = showAbove ? rect.top - 8 : rect.bottom + 8;

    setActiveIdTooltip((prev) =>
      prev && prev.id === idVal
        ? null
        : {
            id: idVal,
            name,
            detail,
            targetCol: targetCol || info?.targetCol,
            x: left,
            y: top,
            placeAbove: showAbove,
          },
    );
  };

  const renderFkBadge = (fkId: string | null, targetCol?: CollectionKey) => {
    if (!fkId) return <span className="font-mono text-[11px] text-amber-600">null</span>;
    const tip = idTooltipMap[fkId] || fkId;
    const isActive = activeIdTooltip?.id === fkId;
    return (
      <button
        type="button"
        onClick={(ev) => handleIdBadgeClick(ev, fkId, targetCol)}
        title={`${tip} (Klik untuk lihat nama)`}
        className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded border cursor-pointer transition-colors ${
          isActive
            ? "bg-[#154be2] text-white border-[#154be2] shadow-xs"
            : "text-primary bg-[#f4f2ff] hover:bg-[#e6e6ff] border-[#e0e0fa]"
        }`}
      >
        {fkId}
      </button>
    );
  };

  const renderPkBadge = (pkId: string, targetCol: CollectionKey) => {
    const tip = idTooltipMap[pkId] || pkId;
    const isActive = activeIdTooltip?.id === pkId;
    return (
      <button
        type="button"
        onClick={(ev) => handleIdBadgeClick(ev, pkId, targetCol)}
        title={`${tip} (Klik untuk lihat nama)`}
        className={`font-mono font-bold px-2 py-0.5 rounded border cursor-pointer transition-colors text-left ${
          isActive
            ? "bg-[#154be2] text-white border-[#154be2] shadow-xs"
            : "text-[#181a2c] bg-[#f8f7ff] hover:bg-[#edecff] border-[#e0e0fa]"
        }`}
      >
        {pkId}
      </button>
    );
  };

  // Reusable Clickable Column Header Cell (Opens Modal with Sort, Search & Unique Data)
  const renderHeaderCell = (
    colKey: CollectionKey,
    field: string,
    label: string,
    align: "left" | "right" | "center" = "left",
  ) => {
    const isSorted = sortConfig.field === field;
    const searchVal = getColumnSearch(colKey, field);
    const uniqueSel = getColumnUniqueSelected(colKey, field);
    const hasFilter = Boolean(searchVal.trim()) || Array.isArray(uniqueSel);
    const alignClass =
      align === "right"
        ? "justify-end text-right"
        : align === "center"
          ? "justify-center text-center"
          : "justify-start text-left";

    return (
      <th key={`${colKey}.${field}`} className="py-2.5 px-3 align-middle min-w-[115px]">
        <button
          type="button"
          onClick={() => setHeaderModal({ colKey, field, label })}
          className={`w-full flex items-center gap-1.5 px-2 py-1 rounded-lg font-mono text-[11px] font-bold cursor-pointer select-none transition-colors ${alignClass} ${
            isSorted || hasFilter
              ? "bg-[#edecff]/80 text-primary border border-primary/25"
              : "text-[#434655] hover:bg-white hover:text-[#181a2c] border border-transparent"
          }`}
          title={`Klik untuk Urutkan (Sort), Cari (Search), & Filter Data Unique kolom ${label}`}
        >
          <span className="truncate">{label}</span>
          <span className="flex items-center gap-0.5 shrink-0">
            {hasFilter && (
              <span className="material-symbols-outlined text-[13px] text-emerald-600">
                filter_alt
              </span>
            )}
            <span className="material-symbols-outlined text-[14px]">
              {isSorted
                ? sortConfig.dir === "asc"
                  ? "arrow_upward"
                  : "arrow_downward"
                : "arrow_drop_down"}
            </span>
          </span>
        </button>
      </th>
    );
  };

  return (
    <div className="space-y-4">
      {(consolidationSuccessMsg || feedback) && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs font-semibold text-emerald-800 flex items-center justify-between">
          <span>{consolidationSuccessMsg || feedback}</span>
          {feedback && (
            <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer">
              ✕
            </button>
          )}
        </div>
      )}

      {/* Firebase Firestore Delta Mode & Refresh Bar */}
      <div className="bg-gradient-to-r from-[#154be2]/[0.06] via-white to-emerald-50/70 p-4 sm:p-5 rounded-2xl border border-[#154be2]/15 flex flex-col gap-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-bold ${
                  !isOnline
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-emerald-50 border-emerald-200 text-emerald-700"
                }`}
              >
                <span className="material-symbols-outlined text-[15px]">
                  {!isOnline ? "cloud_off" : "offline_bolt"}
                </span>
                {!isOnline
                  ? "Mode Offline (Cache Lokal)"
                  : syncMode === "cache"
                    ? "Delta Mode · Cache Perangkat"
                    : "Delta Mode"}
              </span>
              <span className="text-[11px] font-semibold text-[#434655]">
                Hemat Kuota 200+ User
              </span>
              {lastSyncAt && (
                <span className="text-[11px] text-[#747687] font-mono">
                  · Sinkron:{" "}
                  {new Date(lastSyncAt).toLocaleTimeString("id-ID", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
              {pendingOfflineCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 text-[11px] font-bold">
                  {pendingOfflineCount} Antrean Offline
                </span>
              )}
              {needsRefresh && isOnline && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold"
                  title={refreshReason || "Klik tombol Refresh untuk menarik data terbaru"}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-600 animate-pulse" />
                  Butuh Refresh
                </span>
              )}
            </div>
            <p className="text-xs text-[#434655] leading-relaxed break-words">
              {isMigrating && migrationStage
                ? migrationStage
                : isLoadingFirestore
                  ? "Menarik pembaruan delta terbaru dari Firestore..."
                  : !isOnline
                    ? "Koneksi terputus / susah sinyal — menampilkan data tersimpan di cache perangkat. Input tetap aman & otomatis terkirim saat sinyal kembali."
                    : hasFirestoreData
                      ? `Terhubung ke Firebase Firestore (${firebaseConfig.firestoreDatabaseId || firebaseConfig.projectId}) · Delta Mode aktif (tarik data berubah saja).`
                      : `Terhubung ke Firebase Firestore (${firebaseConfig.firestoreDatabaseId || firebaseConfig.projectId}) · Database kosong (0 dokumen). Siap menerima input atau tarik dari Google Sheets.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:justify-end">
            {pendingOfflineCount > 0 && isOnline && (
              <button
                type="button"
                disabled={isSyncingOfflineQueue}
                onClick={async () => {
                  const res = await syncOfflineQueueNow();
                  if (res.synced > 0) {
                    showToast(`${res.synced} data antrean offline berhasil dikirim ke Firestore.`);
                  } else if (res.failed > 0) {
                    showToast("Sinyal masih lemah. Data tetap aman di antrean perangkat.");
                  }
                }}
                className="h-9 px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-sm disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[16px]">cloud_upload</span>
                {isSyncingOfflineQueue ? "Mengirim..." : `Kirim Antrean (${pendingOfflineCount})`}
              </button>
            )}
            <button
              type="button"
              disabled={isLoadingFirestore || isMigrating}
              onClick={async () => {
                try {
                  const loaded = await reloadFromFirestore();
                  if (loaded) {
                    showToast(
                      !isOnline
                        ? "Data dimuat dari cache perangkat (Offline)."
                        : "Data terbaru berhasil diperbarui (Delta Refresh).",
                    );
                  }
                } catch (err: any) {
                  showToast(err?.message || "Gagal me-refresh data dari Firestore.");
                }
              }}
              aria-label={
                isLoadingFirestore
                  ? "Menyegarkan data"
                  : needsRefresh && isOnline
                    ? "Perlu Refresh"
                    : "Refresh data"
              }
              className={`relative h-9 rounded-xl text-white text-xs font-bold inline-flex items-center justify-center shrink-0 cursor-pointer shadow-sm transition-all disabled:opacity-50 ${
                needsRefresh && isOnline && !isLoadingFirestore && !isMigrating
                  ? "px-3.5 gap-1.5 whitespace-nowrap bg-amber-500 hover:bg-amber-600 ring-2 ring-amber-300/80"
                  : "w-9 bg-emerald-600 hover:bg-emerald-700"
              }`}
              title={
                needsRefresh && isOnline && refreshReason
                  ? refreshReason
                  : "Refresh cepat menggunakan Delta Mode (hanya menarik data baru/berubah & hemat kuota)"
              }
            >
              {needsRefresh && isOnline && !isLoadingFirestore && !isMigrating && (
                <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-80" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-600 border border-white" />
                </span>
              )}
              <span
                className={`material-symbols-outlined ${
                  needsRefresh && isOnline && !isLoadingFirestore && !isMigrating
                    ? "text-[16px]"
                    : "text-[18px]"
                } ${isLoadingFirestore ? "animate-spin" : ""}`}
              >
                refresh
              </span>
              {needsRefresh && isOnline && !isLoadingFirestore && !isMigrating && (
                <span>Perlu Refresh</span>
              )}
            </button>
            <button
              type="button"
              disabled={isLoadingFirestore || isMigrating || !isOnline}
              onClick={async () => {
                try {
                  await reloadFromFirestore({ forceFull: true });
                  showToast("Data penuh terbaru berhasil ditarik dari Firebase Firestore.");
                } catch (err: any) {
                  showToast(err?.message || "Gagal memuat ulang penuh data dari Firestore.");
                }
              }}
              className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              title={
                !isOnline
                  ? "Butuh koneksi internet untuk Muat Ulang Penuh"
                  : "Tarik ulang seluruh data dari awal (termasuk data yang dihapus pengguna lain)"
              }
            >
              <span className="material-symbols-outlined text-[15px] text-emerald-600">sync</span>
              Muat Ulang Penuh
            </button>
            <button
              type="button"
              disabled={isLoadingFirestore || isMigrating || !isOnline}
              onClick={async () => {
                try {
                  const res = await syncFromSourceToFirestore();
                  showToast(`Berhasil menarik & menyinkronkan ${res.totalDocs} dokumen ke Firestore.`);
                } catch (err: any) {
                  showToast(err?.message || "Gagal menarik database dari Google Sheets.");
                }
              }}
              className="h-9 px-3.5 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-sm disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[16px]">cloud_download</span>
              {isMigrating ? "Menarik Data..." : "Tarik Google Sheets"}
            </button>
            <button
              type="button"
              onClick={handleCopyFirestoreRules}
              className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              title="Salin seluruh isi firestore.rules ke clipboard"
            >
              <span className="material-symbols-outlined text-[15px] text-primary">
                {copiedRules ? "check" : "content_copy"}
              </span>
              {copiedRules ? "Tersalin!" : "Copy Rules"}
            </button>
            <button
              type="button"
              onClick={() => setShowRulesPanel((v) => !v)}
              className="h-9 px-3 rounded-xl bg-[#f4f2ff] border border-[#e0e0fa] hover:bg-[#e6e6ff] text-primary text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              title="Tampilkan atau sembunyikan isi firestore.rules"
            >
              <span className="material-symbols-outlined text-[15px]">
                {showRulesPanel ? "expand_less" : "security"}
              </span>
              {showRulesPanel ? "Tutup Rules" : "Lihat Rules"}
            </button>
            {isAuthorizedFirebase && (
              <button
                type="button"
                disabled={isMigrating}
                onClick={() => disconnectGoogle()}
                className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-red-50 hover:text-red-600 text-[#434655] text-xs font-semibold whitespace-nowrap cursor-pointer"
              >
                Putuskan
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Expandable firestore.rules Panel for Easy Copy & Publish */}
      {showRulesPanel && (
        <div className="bg-white rounded-2xl border border-[#e0e0fa] overflow-hidden shadow-sm">
          <div className="px-4 py-3 bg-[#f4f2ff]/70 border-b border-[#e0e0fa] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#181a2c] font-mono flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-[16px]">shield_lock</span>
                firestore.rules (Siap Paste ke Firebase Console → Firestore → Rules)
              </h3>
              <p className="text-[11px] text-[#434655] mt-0.5">
                Akses Terbuka (Baca, Input &amp; Edit Tanpa Login) &middot; Validasi Schema &amp; Integritas Relasi Aktif
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyFirestoreRules}
                className="h-8 px-3 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[14px]">
                  {copiedRules ? "check" : "content_copy"}
                </span>
                {copiedRules ? "Tersalin!" : "Salin Semua Rules"}
              </button>
              <button
                type="button"
                onClick={handleDownloadFirestoreRules}
                className="h-8 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[14px]">download</span>
                .rules
              </button>
            </div>
          </div>
          <pre className="p-4 text-[11px] font-mono text-[#181a2c] bg-[#fbf8ff] overflow-auto max-h-[340px] leading-relaxed select-all">
            {firestoreRulesText}
          </pre>
        </div>
      )}

      {/* Top Bar: Database Schema Info, Search & Export */}
      <div className="bg-white p-4 rounded-2xl border border-[#e0e0fa] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary text-[18px]">database</span>
            <h1 className="text-base font-bold text-[#181a2c] font-mono">
              firestore_db / {activeCollection}
            </h1>
          </div>
          <p className="text-[11px] font-mono text-[#747687] mt-0.5">
            PK: <strong className="text-[#181a2c]">{currentMeta.pk}</strong> · FK:{" "}
            <span className="text-primary">{currentMeta.fks}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 2. Hierarchy Login Scope Selector (Locked to active user unless Global BA) */}
          <select
            disabled={!isGlobalBa}
            value={simulatedLoginEmpId}
            onChange={(e) => setSimulatedLoginEmpId(e.target.value)}
            className={`h-9 px-3 rounded-xl bg-emerald-50 border border-emerald-200 font-mono text-xs font-semibold text-emerald-900 outline-none max-w-[260px] ${
              !isGlobalBa ? "opacity-85 cursor-not-allowed" : "cursor-pointer"
            }`}
            title={
              isGlobalBa
                ? "Admin melihat semua data divisi; Sales melihat data miliknya + bawahannya (under)"
                : "Terkunci sesuai User ID login dan bawahannya"
            }
          >
            {isGlobalBa && (
              <option value="ADMIN_DIV">
                {effectiveDivision === "All"
                  ? "Admin: Semua Data (Field Corn, Fresh Corn & Vegetables)"
                  : `Admin: Semua Data ${effectiveDivision} Saja`}
              </option>
            )}
            {employeesCol
              .filter(
                (emp) =>
                  (effectiveDivision === "All" || emp.division_group === effectiveDivision) &&
                  emp.role_level < 5,
              )
              .sort((a, b) => b.role_level - a.role_level || a.full_name.localeCompare(b.full_name))
              .map((emp) => (
                <option key={emp.doc_id} value={emp.doc_id}>
                  [Lv.{emp.role_level}] {emp.full_name} ({emp.position} · {emp.subordinate_ids.length} under)
                </option>
              ))}
          </select>

          {/* Search */}
          <div className="relative w-full sm:w-48">
            <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8E94B7] text-[15px]">
              search
            </span>
            <input
              type="text"
              placeholder="Filter doc_id / FK / value..."
              value={tempSearchQuery}
              onChange={(e) => setTempSearchQuery(e.target.value)}
              className="w-full h-9 bg-[#f4f2ff]/60 border border-[#e0e0fa] rounded-xl pl-8 pr-7 font-mono text-xs text-[#181a2c] outline-none focus:bg-white focus:border-primary"
            />
            {tempSearchQuery && (
              <button
                type="button"
                onClick={() => setTempSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8E94B7] hover:text-[#181a2c] cursor-pointer text-xs"
              >
                ✕
              </button>
            )}
          </div>

          {/* View Mode Switcher: Table vs JSON */}
          <div className="flex items-center bg-[#f4f2ff] p-1 rounded-xl border border-[#e0e0fa]">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold cursor-pointer ${
                viewMode === "table" ? "bg-white text-[#181a2c] shadow-sm" : "text-[#747687]"
              }`}
            >
              Table
            </button>
            <button
              type="button"
              onClick={() => setViewMode("json")}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold cursor-pointer ${
                viewMode === "json" ? "bg-white text-[#181a2c] shadow-sm" : "text-[#747687]"
              }`}
            >
              JSON
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleAddInlineRows(activeCollection, 1)}
            className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-mono font-semibold flex items-center gap-1 cursor-pointer shadow-sm"
          >
            <span className="material-symbols-outlined text-[15px]">playlist_add</span>
            + Tambah Baris
          </button>

          <button
            type="button"
            onClick={handleQuickPasteFromExcelButton}
            title="Paste beberapa baris langsung dari Excel ke tabel aktif"
            className="h-9 px-3 rounded-xl bg-white border border-emerald-300 hover:bg-emerald-50 text-emerald-800 text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <span className="material-symbols-outlined text-[15px] text-emerald-600">content_paste_go</span>
            Paste Excel
          </button>

          <button
            type="button"
            onClick={handleExportFirebaseJson}
            className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[15px] text-amber-600">data_object</span>
            Export .json
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={handleExportRelationalExcel}
            className="h-9 px-3 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[15px]">download</span>
            Export .xlsx
          </button>

          {onToggleFullscreen && (
            <button
              type="button"
              onClick={() => onToggleFullscreen()}
              className={`h-9 px-3 rounded-xl text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer border transition-colors ${
                isFullscreen
                  ? "bg-amber-400 hover:bg-amber-300 text-[#181a2c] border-amber-300 font-bold"
                  : "bg-white border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c]"
              }`}
              title={
                isFullscreen
                  ? "Keluar dari mode Fullscreen"
                  : "Perbesar tampilan ke Fullscreen"
              }
            >
              <span className="material-symbols-outlined text-[15px]">
                {isFullscreen ? "fullscreen_exit" : "fullscreen"}
              </span>
              {isFullscreen ? "Keluar Fullscreen" : "Fullscreen"}
            </button>
          )}
        </div>
      </div>

      {/* Collection Selector Tabs (5 Normalized Collections) */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-1.5 rounded-2xl border border-[#e0e0fa]">
        <div className="flex flex-wrap items-center gap-1.5">
          {collectionsMeta.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => handleSelectCollection(c.key)}
              className={`h-8 px-3 rounded-xl font-mono text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeCollection === c.key
                  ? "bg-[#181a2c] text-white shadow-sm"
                  : "text-[#434655] hover:bg-[#f4f2ff] hover:text-[#181a2c]"
              }`}
            >
              <span>{c.key}</span>
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded ${
                  activeCollection === c.key ? "bg-white/20 text-white" : "bg-[#f4f2ff] text-[#747687]"
                }`}
              >
                {c.count}
              </span>
            </button>
          ))}
        </div>

        {hasActiveColFilters && (
          <button
            type="button"
            onClick={clearActiveCollectionFilters}
            className="h-7 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 font-mono text-[11px] font-semibold cursor-pointer mr-1"
          >
            Reset Filter Kolom ✕
          </button>
        )}
      </div>

      {/* View Mode: Raw Firebase JSON Document Tree */}
      {viewMode === "json" ? (
        <div className="bg-[#181a2c] text-[#f1efff] rounded-2xl border border-[#e0e0fa] p-4 overflow-x-auto">
          <div className="flex items-center justify-between pb-3 mb-3 border-b border-white/10 text-xs font-mono text-[#8E94B7]">
            <span>Collection Path: /{activeCollection}/&#123;doc_id&#125;</span>
            <span>Klik &quot;Export .json&quot; untuk mengunduh seluruh koleksi</span>
          </div>
          <pre className="font-mono text-[11px] leading-relaxed">
            {JSON.stringify(firebaseCollectionsPayload[activeCollection], null, 2)}
          </pre>
        </div>
      ) : (
        /* View Mode: Pure Database Table (Strict Document ID & Foreign Keys + Inline Multi-Row Drafts) */
        <div className="bg-white rounded-2xl border border-[#e0e0fa] overflow-clip">
          <datalist id="inline-lots-list">
            {opnameLotOptions.list.map((l) => (
              <option key={l.lot_no} value={l.lot_no} />
            ))}
          </datalist>
          <datalist id="inline-skus-list">
            {opnameSkuOptions.map((skuVal) => (
              <option key={skuVal} value={skuVal} />
            ))}
          </datalist>
          <datalist id="inline-partners-list">
            {Array.from(
              new Set([
                ...partnersCol
                  .filter((p) => effectiveDivision === "All" || p.division_group === effectiveDivision)
                  .map((p) => p.partner_name),
                ...partnersCol.map((p) => p.partner_name),
              ]),
            ).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <datalist id="inline-employees-list">
            {Array.from(
              new Set([
                ...employeesCol
                  .filter(
                    (e) =>
                      effectiveDivision === "All" ||
                      e.division_group === effectiveDivision ||
                      e.division_group === "All",
                  )
                  .map((e) => e.full_name),
                ...employeesCol.map((e) => e.full_name),
              ]),
            ).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <datalist id="inline-sales-agronomists-list">
            {salesAgronomistOptions.all.map((e) => (
              <option key={e.doc_id} value={e.full_name} />
            ))}
          </datalist>
          <datalist id="inline-categories-list">
            {(allCategories && allCategories.length > 0
              ? allCategories
              : ["Distributor", "R1", "R2"]
            ).map((cat) => (
              <option key={cat} value={cat} />
            ))}
          </datalist>
          <datalist id="inline-divisions-list">
            <option value="Field Corn" />
            <option value="Vegetables" />
            <option value="Fresh Corn" />
          </datalist>
          <datalist id="inline-prov-list">
            {(availableProvinces || []).map((prov) => (
              <option key={prov} value={prov} />
            ))}
          </datalist>

          {activeDrafts.length > 0 && (
            <div className="px-4 py-2.5 bg-emerald-50 border-b border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="text-xs text-emerald-950 flex flex-col gap-0.5">
                <div className="font-bold flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-emerald-700">edit_square</span>
                  <span>
                    {activeDrafts.length} baris baru siap diisi langsung pada tabel ({activeCollection})
                  </span>
                </div>
                {bulkDraftError && (
                  <p className="text-red-700 font-semibold text-[11px]">{bulkDraftError}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleQuickPasteFromExcelButton}
                  title="Paste multi-baris dari Excel"
                  className="h-8 px-2.5 rounded-lg bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-900 font-mono text-[11px] font-bold cursor-pointer flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[14px] text-emerald-700">content_paste</span>
                  Paste Excel
                </button>
                <button
                  type="button"
                  onClick={() => handleAddInlineRows(activeCollection, 1)}
                  className="h-8 px-2.5 rounded-lg bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-900 font-mono text-[11px] font-bold cursor-pointer"
                >
                  +1 Baris
                </button>
                <button
                  type="button"
                  onClick={() => handleAddInlineRows(activeCollection, 5)}
                  className="h-8 px-2.5 rounded-lg bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-900 font-mono text-[11px] font-bold cursor-pointer"
                >
                  +5 Baris
                </button>
                <button
                  type="button"
                  disabled={isSavingBulkDrafts}
                  onClick={() => handleClearInlineDrafts(activeCollection)}
                  className="h-8 px-2.5 rounded-lg bg-white border border-red-200 hover:bg-red-50 text-red-700 font-mono text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isSavingBulkDrafts}
                  onClick={handleSaveAllInlineDrafts}
                  className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-mono text-[11px] font-bold cursor-pointer shadow-sm disabled:opacity-60 flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[15px]">save</span>
                  {isSavingBulkDrafts ? "Menyimpan..." : `Simpan Semua (${activeDrafts.length})`}
                </button>
              </div>
            </div>
          )}

          {(activeSelectedIds.length > 0 || activeEditCount > 0 || editError) && (
            <div className="px-4 py-2.5 bg-indigo-50 border-b border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="text-xs text-indigo-950 flex flex-col gap-0.5">
                <div className="font-bold flex flex-wrap items-center gap-2">
                  <span className="material-symbols-outlined text-[16px] text-primary">tune</span>
                  {activeEditCount > 0 && (
                    <span>
                      {activeEditCount} baris sedang diedit inline ({activeCollection})
                    </span>
                  )}
                  {activeSelectedIds.length > 0 && (
                    <span className="px-2 py-0.5 rounded bg-white border border-indigo-200 text-primary font-mono text-[11px]">
                      {activeSelectedIds.length} baris terpilih
                    </span>
                  )}
                </div>
                {editError && (
                  <p className="text-red-700 font-semibold text-[11px]">{editError}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {activeSelectedIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const visible =
                          activeCollection === "opname_logs"
                            ? filteredLogs
                            : activeCollection === "dr_shipments"
                              ? filteredDr
                              : activeCollection === "hybrids"
                                ? filteredHybrids
                                : activeCollection === "partners"
                                  ? filteredPartners
                                  : filteredEmployees;
                        handleStartEditSelected(activeCollection, visible);
                      }}
                      className="h-8 px-3 rounded-lg bg-white border border-indigo-300 hover:bg-indigo-100 text-primary font-mono text-[11px] font-bold cursor-pointer flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[14px]">edit</span>
                      Edit Terpilih ({activeSelectedIds.length})
                    </button>
                    <button
                      type="button"
                      disabled={isDeletingRows}
                      onClick={() =>
                        handleRequestDeleteRows(activeCollection, activeSelectedIds, activeSelectedIds)
                      }
                      className="h-8 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-mono text-[11px] font-bold cursor-pointer flex items-center gap-1 disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-[14px]">delete</span>
                      Hapus Terpilih ({activeSelectedIds.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedRowIds((prev) => ({ ...prev, [activeCollection]: [] }))}
                      className="h-8 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] font-mono text-[11px] font-semibold cursor-pointer"
                    >
                      Batal Pilih
                    </button>
                  </>
                )}
                {activeEditCount > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={isSavingEdits}
                      onClick={() => handleClearAllEdits(activeCollection)}
                      className="h-8 px-2.5 rounded-lg bg-white border border-red-200 hover:bg-red-50 text-red-700 font-mono text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Batal Edit Semua
                    </button>
                    <button
                      type="button"
                      disabled={isSavingEdits}
                      onClick={() => handleSaveEditedRows(activeCollection)}
                      className="h-8 px-3.5 rounded-lg bg-[#154be2] hover:bg-[#154be2]/90 text-white font-mono text-[11px] font-bold cursor-pointer shadow-sm disabled:opacity-60 flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[15px]">save</span>
                      {isSavingEdits ? "Menyimpan..." : `Simpan Perubahan (${activeEditCount})`}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Sub-bar Arsitektur: 1 Tabel Gabungan vs Filter Metrik + Aksi Edit Massal */}
          {activeCollection === "opname_logs" && (
            <div className="px-4 py-3.5 bg-[#f4f2ff]/45 border-b border-[#e0e0fa] flex flex-col gap-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <p className="min-w-0 flex-1 text-xs text-[#434655] leading-relaxed">
                  <span className="font-bold text-[#181a2c]">
                    1 Tabel Gabungan (FY2026 · Apr → Mar):
                  </span>{" "}
                  Partner, Lot, SKU &amp; Checker (khusus{" "}
                  <span className="font-semibold text-[#181a2c]">Sales Agronomist</span>) terhubung
                  ke tabel referensi.
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleOpenWeekConfigModal("FY2026")}
                    className="h-8 px-3 rounded-lg bg-sky-50 border border-sky-300 hover:bg-sky-100 text-sky-900 font-mono text-[11px] font-bold whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                    title="Atur tanggal mulai & selesai Minggu 1 s/d Minggu 4 secara manual per bulan"
                  >
                    <span className="material-symbols-outlined text-[14px]">date_range</span>
                    Atur Minggu (W1–W4)
                  </button>
                  <button
                    type="button"
                    disabled={scopedLogsBase.length === 0}
                    onClick={handleOpenCarryoverModal}
                    className="h-8 px-3 rounded-lg bg-violet-50 border border-violet-300 hover:bg-violet-100 text-violet-800 font-mono text-[11px] font-bold whitespace-nowrap cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                    title="Salin saldo idle bulan sebelumnya ke bulan berikutnya (updated_by: admin)"
                  >
                    <span className="material-symbols-outlined text-[14px]">content_copy</span>
                    Salin Saldo Bulan
                  </button>
                  <button
                    type="button"
                    disabled={paginatedLogs.length === 0}
                    onClick={() => handleStartEditRows("opname_logs", paginatedLogs)}
                    className="h-8 px-3 rounded-lg bg-white border border-indigo-300 hover:bg-indigo-50 text-primary font-mono text-[11px] font-bold whitespace-nowrap cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                    title="Masuk mode edit untuk seluruh baris di halaman ini"
                  >
                    <span className="material-symbols-outlined text-[14px]">edit_note</span>
                    Edit Halaman ({paginatedLogs.length})
                  </button>
                  <button
                    type="button"
                    disabled={filteredLogs.length === 0}
                    onClick={() => handleStartEditRows("opname_logs", filteredLogs)}
                    className="h-8 px-3 rounded-lg bg-[#154be2] hover:bg-[#154be2]/90 text-white font-mono text-[11px] font-bold whitespace-nowrap cursor-pointer disabled:opacity-40 flex items-center gap-1.5 shadow-2xs"
                    title="Edit seluruh data opname_logs yang tampil saat ini"
                  >
                    <span className="material-symbols-outlined text-[14px]">edit</span>
                    Edit Seluruh Data ({filteredLogs.length})
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1 bg-white p-1 rounded-xl border border-[#e0e0fa] w-fit max-w-full">
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("combined")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "combined"
                      ? "bg-[#181a2c] text-white shadow-2xs"
                      : "text-[#434655] hover:bg-[#f4f2ff]"
                  }`}
                >
                  Semua (IN · IDLE · POG)
                </button>
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("weeks")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "weeks"
                      ? "bg-sky-600 text-white shadow-2xs"
                      : "text-sky-700 hover:bg-sky-50"
                  }`}
                >
                  Per Minggu (W1–W4)
                </button>
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("in")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "in"
                      ? "bg-blue-600 text-white shadow-2xs"
                      : "text-blue-700 hover:bg-blue-50"
                  }`}
                >
                  Hanya IN
                </button>
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("idle")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "idle"
                      ? "bg-amber-600 text-white shadow-2xs"
                      : "text-amber-700 hover:bg-amber-50"
                  }`}
                >
                  Hanya IDLE
                </button>
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("pog")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "pog"
                      ? "bg-emerald-600 text-white shadow-2xs"
                      : "text-emerald-700 hover:bg-emerald-50"
                  }`}
                >
                  Hanya POG
                </button>
                <button
                  type="button"
                  onClick={() => setOpnameMetricView("updated_by")}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold whitespace-nowrap cursor-pointer transition-colors ${
                    opnameMetricView === "updated_by"
                      ? "bg-violet-600 text-white shadow-2xs"
                      : "text-violet-700 hover:bg-violet-50"
                  }`}
                >
                  Admin / Sales
                </button>
              </div>

              {opnameMetricView === "weeks" && (
                <div className="flex flex-wrap items-center gap-1.5 bg-sky-50/80 border border-sky-200 rounded-xl px-2.5 py-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-sky-900 mr-1">
                    Fokus Minggu:
                  </span>
                  <button
                    type="button"
                    onClick={() => setWeekFocusMonth("all")}
                    className={`px-2 py-1 rounded-lg font-mono text-[10.5px] font-bold cursor-pointer transition-colors ${
                      weekFocusMonth === "all"
                        ? "bg-sky-700 text-white shadow-2xs"
                        : "bg-white border border-sky-200 text-sky-900 hover:bg-sky-100"
                    }`}
                  >
                    Semua Bulan (Apr–Mar)
                  </button>
                  {FISCAL_MONTH_COLS.map((m) => (
                    <button
                      key={`wk-focus-${m.key}`}
                      type="button"
                      onClick={() => setWeekFocusMonth(m.key)}
                      className={`px-2 py-1 rounded-lg font-mono text-[10.5px] font-bold uppercase cursor-pointer transition-colors ${
                        weekFocusMonth === m.key
                          ? "bg-sky-700 text-white shadow-2xs"
                          : "bg-white border border-sky-200 text-sky-900 hover:bg-sky-100"
                      }`}
                    >
                      {m.key}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <StickyHorizontalScroll>
            {/* 1. opname_logs (Header Per Bulan: April -> Maret dengan IN, IDLE, POG) */}
            {activeCollection === "opname_logs" && (
              <div>

                <table className="w-full text-left border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[#e0e0fa] bg-[#f4f2ff]/60">
                      <th className="py-2 px-3 align-top w-8">
                        <input
                          type="checkbox"
                          checked={
                            paginatedLogs.length > 0 &&
                            paginatedLogs.every((r) => selectedRowIds.opname_logs.includes(r.doc_id || r._key))
                          }
                          onChange={() =>
                            handleToggleSelectAllVisible(
                              "opname_logs",
                              paginatedLogs.map((r) => r.doc_id || r._key),
                            )
                          }
                          className="cursor-pointer accent-[#154be2]"
                          title="Pilih semua baris di halaman ini"
                        />
                      </th>
                      {renderHeaderCell("opname_logs", "partner_name", "partner_name")}
                      {renderHeaderCell("opname_logs", "partner_id", "partner_id (FK)")}
                      {renderHeaderCell("opname_logs", "lot_no", "lot_no (FK)")}
                      {renderHeaderCell("opname_logs", "sku", "sku")}
                      {renderHeaderCell("opname_logs", "checker_name", "checker_name")}
                      {renderHeaderCell("opname_logs", "checker_id", "checker_id (FK)")}
                      {renderHeaderCell("opname_logs", "crop_year", "crop_year")}
                      {opnameMetricView === "weeks" && weekFocusMonth !== "all" ? (
                        (() => {
                          const focusedRanges = getWeekRangesForMonth(
                            weekFocusMonth,
                            activeWeekConfig,
                          );
                          const focusedMeta = FISCAL_MONTH_COLS.find(
                            (m) => m.key === weekFocusMonth,
                          );
                          return (
                            <>
                              {WEEK_KEYS.map((wk) => {
                                const r = focusedRanges[wk];
                                const days = getWeekRangeDayCount(r);
                                return (
                                  <th
                                    key={`${weekFocusMonth}-${wk}`}
                                    className="py-2 px-2.5 text-center align-top border-l border-sky-200 bg-sky-50/70 whitespace-nowrap"
                                  >
                                    <span className="block font-bold text-[11px] text-sky-900 uppercase">
                                      {wk.toUpperCase()} · {weekFocusMonth.toUpperCase()}
                                    </span>
                                    <span className="block text-[9.5px] font-semibold text-sky-700 mt-0.5">
                                      {formatWeekRangeShort(r)} ({days}hr)
                                    </span>
                                  </th>
                                );
                              })}
                              {renderHeaderCell(
                                "opname_logs",
                                weekFocusMonth,
                                `Total ${focusedMeta?.label || weekFocusMonth}`,
                                "center",
                              )}
                            </>
                          );
                        })()
                      ) : (
                        FISCAL_MONTH_COLS.map((m) =>
                          renderHeaderCell("opname_logs", m.key, m.label, "center"),
                        )
                      )}
                      <th className="py-2 px-3 text-right align-top font-bold text-[11px] text-[#434655] whitespace-nowrap">
                        actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f1f0fa] text-[#181a2c]">
                    {inlineDrafts.opname_logs.map((d, draftIdx) => (
                      <tr key={d._draftId} className="bg-emerald-50/45 border-b border-emerald-200/70">
                        <td className="py-2 px-3 text-[10px] font-bold text-emerald-700">+</td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <select
                            value={d.partner_id || ""}
                            onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "partner_name", e, true)}
                            onChange={(e) => {
                              const prtId = e.target.value;
                              const matched = prtId ? opnamePartnerOptions.map.get(prtId) : undefined;
                              handleUpdateInlineDraft("opname_logs", d._draftId, {
                                partner_id: prtId,
                                partner_name: matched ? matched.partner_name : "",
                              });
                            }}
                            className="h-8 w-48 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none cursor-pointer"
                          >
                            <option value="">-- Pilih Partner (partners) --</option>
                            {opnamePartnerOptions.primary.map((p) => (
                              <option key={p.doc_id} value={p.doc_id}>
                                {p.partner_name} ({p.category || "-"} · {p.area || p.province || "-"})
                              </option>
                            ))}
                            {opnamePartnerOptions.secondary.length > 0 && (
                              <optgroup label="Partner Divisi/Scope Lain">
                                {opnamePartnerOptions.secondary.map((p) => (
                                  <option key={p.doc_id} value={p.doc_id}>
                                    {p.partner_name} ({p.division_group} · {p.area || p.province || "-"})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <select
                            value={d.partner_id || ""}
                            onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "partner_id", e, true)}
                            onChange={(e) => {
                              const prtId = e.target.value;
                              const matched = prtId ? opnamePartnerOptions.map.get(prtId) : undefined;
                              handleUpdateInlineDraft("opname_logs", d._draftId, {
                                partner_id: prtId,
                                partner_name: matched ? matched.partner_name : "",
                              });
                            }}
                            className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-mono font-bold text-primary outline-none cursor-pointer"
                          >
                            <option value="">null</option>
                            {opnamePartnerOptions.primary.map((p) => (
                              <option key={p.doc_id} value={p.doc_id}>
                                {p.doc_id}
                              </option>
                            ))}
                            {opnamePartnerOptions.secondary.map((p) => (
                              <option key={p.doc_id} value={p.doc_id}>
                                {p.doc_id} ({p.division_group})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            {d._customLot ? (
                              <input
                                type="text"
                                list="inline-lots-list"
                                value={d.lot_no || ""}
                                onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "lot_no", e)}
                                onChange={(e) =>
                                  handleUpdateInlineDraft("opname_logs", d._draftId, {
                                    lot_no: e.target.value.toUpperCase(),
                                  })
                                }
                                placeholder="Nomor Lot*"
                                className="h-8 w-32 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                              />
                            ) : (
                              <select
                                value={String(d.lot_no || "").toUpperCase()}
                                onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "lot_no", e, true)}
                                onChange={(e) => {
                                  const lotVal = e.target.value.toUpperCase();
                                  const ref = opnameLotOptions.map.get(lotVal);
                                  handleUpdateInlineDraft("opname_logs", d._draftId, {
                                    lot_no: lotVal,
                                    ...(ref?.sku ? { sku: ref.sku } : {}),
                                  });
                                }}
                                className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none cursor-pointer"
                              >
                                <option value="">-- Pilih Lot --</option>
                                {d.lot_no && !opnameLotOptions.map.has(String(d.lot_no).toUpperCase()) && (
                                  <option value={String(d.lot_no).toUpperCase()}>
                                    {String(d.lot_no).toUpperCase()} (Baru)
                                  </option>
                                )}
                                {opnameLotOptions.list.map((l) => (
                                  <option key={l.lot_no} value={l.lot_no}>
                                    {l.lot_no}
                                    {l.hybrid_name ? ` — ${l.hybrid_name}` : ""}
                                    {l.sku ? ` [${l.sku}]` : ""}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateInlineDraft("opname_logs", d._draftId, {
                                  _customLot: !d._customLot,
                                })
                              }
                              title={d._customLot ? "Pilih dari referensi Lot" : "Ketik Lot baru manual"}
                              className="h-8 px-1.5 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-100 text-[10px] font-bold text-emerald-800 cursor-pointer"
                            >
                              {d._customLot ? "Ref" : "✎"}
                            </button>
                          </div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1">
                            {d._customSku ? (
                              <input
                                type="text"
                                list="inline-skus-list"
                                value={d.sku || ""}
                                onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "sku", e)}
                                onChange={(e) =>
                                  handleUpdateInlineDraft("opname_logs", d._draftId, {
                                    sku: e.target.value.toUpperCase(),
                                  })
                                }
                                placeholder="SKU"
                                className="h-8 w-24 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                              />
                            ) : (
                              <select
                                value={String(d.sku || "").toUpperCase()}
                                onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "sku", e, true)}
                                onChange={(e) =>
                                  handleUpdateInlineDraft("opname_logs", d._draftId, {
                                    sku: e.target.value.toUpperCase(),
                                  })
                                }
                                className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-bold uppercase outline-none cursor-pointer"
                              >
                                <option value="">-- SKU --</option>
                                {d.sku && !opnameSkuOptions.includes(String(d.sku).toUpperCase()) && (
                                  <option value={String(d.sku).toUpperCase()}>
                                    {String(d.sku).toUpperCase()}
                                  </option>
                                )}
                                {opnameSkuOptions.map((s) => (
                                  <option key={s} value={s}>
                                    {s}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateInlineDraft("opname_logs", d._draftId, {
                                  _customSku: !d._customSku,
                                })
                              }
                              title={d._customSku ? "Pilih dari referensi SKU" : "Ketik SKU manual"}
                              className="h-8 px-1.5 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-100 text-[10px] font-bold text-emerald-800 cursor-pointer"
                            >
                              {d._customSku ? "Ref" : "✎"}
                            </button>
                          </div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <select
                            value={d.checker_id || ""}
                            onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "checker_name", e, true)}
                            onChange={(e) => {
                              const chkId = e.target.value;
                              const matched = chkId ? empById.get(chkId) : undefined;
                              handleUpdateInlineDraft("opname_logs", d._draftId, {
                                checker_id: chkId,
                                checker_name: matched ? matched.full_name : "",
                              });
                            }}
                            className="h-8 w-44 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none cursor-pointer"
                          >
                            <option value="">-- Sales Agronomist --</option>
                            {d.checker_id && !salesAgronomistOptions.saMap.has(d.checker_id) && (
                              <option value={d.checker_id}>
                                {d.checker_name || empById.get(d.checker_id)?.full_name || d.checker_id} (Non-SA)
                              </option>
                            )}
                            {salesAgronomistOptions.primary.map((emp) => (
                              <option key={emp.doc_id} value={emp.doc_id}>
                                {emp.full_name} ({emp.area || emp.province || emp.division_group})
                                {emp.status === "Nonaktif" ? " [Nonaktif]" : ""}
                              </option>
                            ))}
                            {salesAgronomistOptions.secondary.length > 0 && (
                              <optgroup label="Sales Agronomist Divisi Lain">
                                {salesAgronomistOptions.secondary.map((emp) => (
                                  <option key={emp.doc_id} value={emp.doc_id}>
                                    {emp.full_name} ({emp.division_group} · {emp.area || emp.province})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <select
                            value={d.checker_id || ""}
                            onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "checker_id", e, true)}
                            onChange={(e) => {
                              const chkId = e.target.value;
                              const matched = chkId ? empById.get(chkId) : undefined;
                              handleUpdateInlineDraft("opname_logs", d._draftId, {
                                checker_id: chkId,
                                checker_name: matched ? matched.full_name : "",
                              });
                            }}
                            className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-mono font-bold text-primary outline-none cursor-pointer"
                          >
                            <option value="">null</option>
                            {d.checker_id && !salesAgronomistOptions.saMap.has(d.checker_id) && (
                              <option value={d.checker_id}>{d.checker_id} (Non-SA)</option>
                            )}
                            {salesAgronomistOptions.all.map((emp) => (
                              <option key={emp.doc_id} value={emp.doc_id}>
                                {emp.doc_id}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <select
                            value={d.crop_year || "FY2026"}
                            onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, "crop_year", e, true)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("opname_logs", d._draftId, {
                                crop_year: e.target.value,
                              })
                            }
                            className="h-8 w-24 bg-white border border-emerald-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-semibold outline-none text-center cursor-pointer"
                          >
                            {d.crop_year && !opnameCropYearOptions.includes(d.crop_year) && (
                              <option value={d.crop_year}>{d.crop_year}</option>
                            )}
                            {opnameCropYearOptions.map((cy) => (
                              <option key={cy} value={cy}>
                                {cy}
                              </option>
                            ))}
                          </select>
                        </td>
                        {opnameMetricView === "weeks" && weekFocusMonth !== "all" ? (
                          (() => {
                            const key = weekFocusMonth;
                            const cell = d.months?.[key] || {
                              in: "",
                              idle: "",
                              pog: "",
                              updated_by: "sales" as OpnameUpdatedBy,
                            };
                            const updRole = normalizeOpnameUpdatedBy(cell.updated_by);
                            return (
                              <>
                                {WEEK_KEYS.map((wk) => (
                                  <td
                                    key={`draft-wk-${wk}`}
                                    className="py-1.5 px-2 text-center text-[10px] text-[#8E94B7] border-l border-emerald-200/70 whitespace-nowrap"
                                  >
                                    ({wk.toUpperCase()} auto)
                                  </td>
                                ))}
                                <td className="py-1.5 px-1.5 border-l border-emerald-200/70 whitespace-nowrap">
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="text"
                                      placeholder="in"
                                      value={cell.in}
                                      onChange={(e) =>
                                        handleUpdateOpnameMonthCell(d._draftId, key, "in", e.target.value)
                                      }
                                      className="h-7 w-12 bg-white border border-blue-200 rounded px-1 text-[10px] text-center font-semibold text-blue-700 outline-none"
                                    />
                                    <input
                                      type="text"
                                      placeholder="idl"
                                      value={cell.idle}
                                      onChange={(e) =>
                                        handleUpdateOpnameMonthCell(d._draftId, key, "idle", e.target.value)
                                      }
                                      className="h-7 w-12 bg-white border border-amber-200 rounded px-1 text-[10px] text-center font-semibold text-amber-700 outline-none"
                                    />
                                    <input
                                      type="text"
                                      placeholder="pog"
                                      value={cell.pog}
                                      onChange={(e) =>
                                        handleUpdateOpnameMonthCell(d._draftId, key, "pog", e.target.value)
                                      }
                                      className="h-7 w-12 bg-white border border-emerald-300 rounded px-1 text-[10px] text-center font-semibold text-emerald-700 outline-none"
                                    />
                                    <select
                                      value={updRole}
                                      onChange={(e) =>
                                        handleUpdateOpnameMonthCell(d._draftId, key, "updated_by", e.target.value)
                                      }
                                      className="h-7 w-14 border rounded px-1 text-[10px] font-bold uppercase outline-none"
                                    >
                                      <option value="sales">sales</option>
                                      <option value="admin">admin</option>
                                    </select>
                                  </div>
                                </td>
                              </>
                            );
                          })()
                        ) : (
                        FISCAL_MONTH_COLS.map(({ key }) => {
                          const cell = d.months?.[key] || {
                            in: "",
                            idle: "",
                            pog: "",
                            updated_by: "sales" as OpnameUpdatedBy,
                          };
                          const updRole = normalizeOpnameUpdatedBy(cell.updated_by);
                          return (
                            <td key={key} className="py-1.5 px-1.5 border-l border-emerald-200/70 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  placeholder="in"
                                  title={`${key.toUpperCase()} IN (Kg)`}
                                  value={cell.in}
                                  onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, `${key}.in`, e)}
                                  onChange={(e) =>
                                    handleUpdateOpnameMonthCell(d._draftId, key, "in", e.target.value)
                                  }
                                  className="h-7 w-12 bg-white border border-blue-200 focus:border-blue-500 rounded px-1 text-[10px] text-center font-semibold text-blue-700 outline-none"
                                />
                                <input
                                  type="text"
                                  placeholder="idl"
                                  title={`${key.toUpperCase()} IDLE (Kg)`}
                                  value={cell.idle}
                                  onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, `${key}.idle`, e)}
                                  onChange={(e) =>
                                    handleUpdateOpnameMonthCell(d._draftId, key, "idle", e.target.value)
                                  }
                                  className="h-7 w-12 bg-white border border-amber-200 focus:border-amber-500 rounded px-1 text-[10px] text-center font-semibold text-amber-700 outline-none"
                                />
                                <input
                                  type="text"
                                  placeholder="pog"
                                  title={`${key.toUpperCase()} POG (Kg)`}
                                  value={cell.pog}
                                  onPaste={(e) => handlePasteDraftCells("opname_logs", draftIdx, `${key}.pog`, e)}
                                  onChange={(e) =>
                                    handleUpdateOpnameMonthCell(d._draftId, key, "pog", e.target.value)
                                  }
                                  className="h-7 w-12 bg-white border border-emerald-300 focus:border-emerald-600 rounded px-1 text-[10px] text-center font-semibold text-emerald-700 outline-none"
                                />
                                <select
                                  value={updRole}
                                  title={`${key.toUpperCase()} Updated By (admin / sales)`}
                                  onPaste={(e) =>
                                    handlePasteDraftCells("opname_logs", draftIdx, `${key}.updated_by`, e, true)
                                  }
                                  onChange={(e) =>
                                    handleUpdateOpnameMonthCell(d._draftId, key, "updated_by", e.target.value)
                                  }
                                  className={`h-7 w-14 border rounded px-1 text-[10px] font-bold uppercase outline-none cursor-pointer ${
                                    updRole === "admin"
                                      ? "bg-violet-50 border-violet-300 text-violet-700"
                                      : "bg-teal-50 border-teal-300 text-teal-700"
                                  }`}
                                >
                                  <option value="sales">sales</option>
                                  <option value="admin">admin</option>
                                </select>
                              </div>
                            </td>
                          );
                        })
                        )}
                        <td className="py-2 px-3 text-right whitespace-nowrap font-sans">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDuplicateInlineDraft("opname_logs", d)}
                              title="Duplikat baris ini"
                              className="px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[10px] font-bold cursor-pointer"
                            >
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveInlineDraft("opname_logs", d._draftId)}
                              title="Hapus baris draft"
                              className="px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold cursor-pointer"
                            >
                              ✕
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {paginatedLogs.map((l, rowIdx) => {
                      const rowId = l.doc_id || l._key;
                      const editRow = inlineEdits.opname_logs[rowId];
                      const isChecked = selectedRowIds.opname_logs.includes(rowId);

                      if (editRow) {
                        return (
                          <tr key={rowId} className="bg-indigo-50/55 border-b border-indigo-200">
                            <td className="py-2 px-3">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => handleToggleSelectRow("opname_logs", rowId)}
                                className="cursor-pointer accent-[#154be2]"
                              />
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={editRow.partner_id || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "partner_name", e, true)
                                }
                                onChange={(e) => {
                                  const prtId = e.target.value;
                                  const matched = prtId ? opnamePartnerOptions.map.get(prtId) : undefined;
                                  handleUpdateEditField("opname_logs", rowId, {
                                    partner_id: prtId,
                                    partner_name: matched ? matched.partner_name : "",
                                  });
                                }}
                                className="h-8 w-48 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none cursor-pointer"
                              >
                                <option value="">-- Pilih Partner (partners) --</option>
                                {opnamePartnerOptions.primary.map((p) => (
                                  <option key={p.doc_id} value={p.doc_id}>
                                    {p.partner_name} ({p.category || "-"} · {p.area || p.province || "-"})
                                  </option>
                                ))}
                                {opnamePartnerOptions.secondary.length > 0 && (
                                  <optgroup label="Partner Divisi/Scope Lain">
                                    {opnamePartnerOptions.secondary.map((p) => (
                                      <option key={p.doc_id} value={p.doc_id}>
                                        {p.partner_name} ({p.division_group} · {p.area || p.province || "-"})
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              </select>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={editRow.partner_id || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "partner_id", e, true)
                                }
                                onChange={(e) => {
                                  const prtId = e.target.value;
                                  const matched = prtId ? opnamePartnerOptions.map.get(prtId) : undefined;
                                  handleUpdateEditField("opname_logs", rowId, {
                                    partner_id: prtId,
                                    partner_name: matched ? matched.partner_name : "",
                                  });
                                }}
                                className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-mono font-bold text-primary outline-none cursor-pointer"
                              >
                                <option value="">null</option>
                                {opnamePartnerOptions.primary.map((p) => (
                                  <option key={p.doc_id} value={p.doc_id}>
                                    {p.doc_id}
                                  </option>
                                ))}
                                {opnamePartnerOptions.secondary.map((p) => (
                                  <option key={p.doc_id} value={p.doc_id}>
                                    {p.doc_id} ({p.division_group})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                {editRow._customLot ? (
                                  <input
                                    type="text"
                                    list="inline-lots-list"
                                    value={editRow.lot_no || ""}
                                    onPaste={(e) =>
                                      handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "lot_no", e)
                                    }
                                    onChange={(e) =>
                                      handleUpdateEditField("opname_logs", rowId, {
                                        lot_no: e.target.value.toUpperCase(),
                                      })
                                    }
                                    className="h-8 w-32 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                                  />
                                ) : (
                                  <select
                                    value={String(editRow.lot_no || "").toUpperCase()}
                                    onPaste={(e) =>
                                      handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "lot_no", e, true)
                                    }
                                    onChange={(e) => {
                                      const lotVal = e.target.value.toUpperCase();
                                      const ref = opnameLotOptions.map.get(lotVal);
                                      handleUpdateEditField("opname_logs", rowId, {
                                        lot_no: lotVal,
                                        ...(ref?.sku ? { sku: ref.sku } : {}),
                                      });
                                    }}
                                    className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none cursor-pointer"
                                  >
                                    <option value="">-- Pilih Lot --</option>
                                    {editRow.lot_no && !opnameLotOptions.map.has(String(editRow.lot_no).toUpperCase()) && (
                                      <option value={String(editRow.lot_no).toUpperCase()}>
                                        {String(editRow.lot_no).toUpperCase()} (Baru)
                                      </option>
                                    )}
                                    {opnameLotOptions.list.map((l) => (
                                      <option key={l.lot_no} value={l.lot_no}>
                                        {l.lot_no}
                                        {l.hybrid_name ? ` — ${l.hybrid_name}` : ""}
                                        {l.sku ? ` [${l.sku}]` : ""}
                                      </option>
                                    ))}
                                  </select>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateEditField("opname_logs", rowId, {
                                      _customLot: !editRow._customLot,
                                    })
                                  }
                                  title={editRow._customLot ? "Pilih dari referensi Lot" : "Ketik Lot manual"}
                                  className="h-8 px-1.5 rounded-lg bg-white border border-indigo-200 hover:bg-indigo-100 text-[10px] font-bold text-primary cursor-pointer"
                                >
                                  {editRow._customLot ? "Ref" : "✎"}
                                </button>
                              </div>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                {editRow._customSku ? (
                                  <input
                                    type="text"
                                    list="inline-skus-list"
                                    value={editRow.sku || ""}
                                    onPaste={(e) =>
                                      handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "sku", e)
                                    }
                                    onChange={(e) =>
                                      handleUpdateEditField("opname_logs", rowId, {
                                        sku: e.target.value.toUpperCase(),
                                      })
                                    }
                                    placeholder="SKU"
                                    className="h-8 w-24 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                                  />
                                ) : (
                                  <select
                                    value={String(editRow.sku || "").toUpperCase()}
                                    onPaste={(e) =>
                                      handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "sku", e, true)
                                    }
                                    onChange={(e) =>
                                      handleUpdateEditField("opname_logs", rowId, {
                                        sku: e.target.value.toUpperCase(),
                                      })
                                    }
                                    className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-bold uppercase outline-none cursor-pointer"
                                  >
                                    <option value="">-- SKU --</option>
                                    {editRow.sku && !opnameSkuOptions.includes(String(editRow.sku).toUpperCase()) && (
                                      <option value={String(editRow.sku).toUpperCase()}>
                                        {String(editRow.sku).toUpperCase()}
                                      </option>
                                    )}
                                    {opnameSkuOptions.map((s) => (
                                      <option key={s} value={s}>
                                        {s}
                                      </option>
                                    ))}
                                  </select>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateEditField("opname_logs", rowId, {
                                      _customSku: !editRow._customSku,
                                    })
                                  }
                                  title={editRow._customSku ? "Pilih dari referensi SKU" : "Ketik SKU manual"}
                                  className="h-8 px-1.5 rounded-lg bg-white border border-indigo-200 hover:bg-indigo-100 text-[10px] font-bold text-primary cursor-pointer"
                                >
                                  {editRow._customSku ? "Ref" : "✎"}
                                </button>
                              </div>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={editRow.checker_id || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "checker_name", e, true)
                                }
                                onChange={(e) => {
                                  const chkId = e.target.value;
                                  const matched = chkId ? empById.get(chkId) : undefined;
                                  handleUpdateEditField("opname_logs", rowId, {
                                    checker_id: chkId,
                                    checker_name: matched ? matched.full_name : "",
                                  });
                                }}
                                className="h-8 w-44 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none cursor-pointer"
                              >
                                <option value="">-- Sales Agronomist --</option>
                                {editRow.checker_id && !salesAgronomistOptions.saMap.has(editRow.checker_id) && (
                                  <option value={editRow.checker_id}>
                                    {editRow.checker_name ||
                                      empById.get(editRow.checker_id)?.full_name ||
                                      editRow.checker_id}{" "}
                                    (Non-SA Eksisting)
                                  </option>
                                )}
                                {salesAgronomistOptions.primary.map((emp) => (
                                  <option key={emp.doc_id} value={emp.doc_id}>
                                    {emp.full_name} ({emp.area || emp.province || emp.division_group})
                                    {emp.status === "Nonaktif" ? " [Nonaktif]" : ""}
                                  </option>
                                ))}
                                {salesAgronomistOptions.secondary.length > 0 && (
                                  <optgroup label="Sales Agronomist Divisi Lain">
                                    {salesAgronomistOptions.secondary.map((emp) => (
                                      <option key={emp.doc_id} value={emp.doc_id}>
                                        {emp.full_name} ({emp.division_group} · {emp.area || emp.province})
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              </select>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={editRow.checker_id || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "checker_id", e, true)
                                }
                                onChange={(e) => {
                                  const chkId = e.target.value;
                                  const matched = chkId ? empById.get(chkId) : undefined;
                                  handleUpdateEditField("opname_logs", rowId, {
                                    checker_id: chkId,
                                    checker_name: matched ? matched.full_name : "",
                                  });
                                }}
                                className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-mono font-bold text-primary outline-none cursor-pointer"
                              >
                                <option value="">null</option>
                                {editRow.checker_id && !salesAgronomistOptions.saMap.has(editRow.checker_id) && (
                                  <option value={editRow.checker_id}>{editRow.checker_id} (Non-SA)</option>
                                )}
                                {salesAgronomistOptions.all.map((emp) => (
                                  <option key={emp.doc_id} value={emp.doc_id}>
                                    {emp.doc_id}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <select
                                value={editRow.crop_year || "FY2026"}
                                onPaste={(e) =>
                                  handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, "crop_year", e, true)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("opname_logs", rowId, {
                                    crop_year: e.target.value,
                                  })
                                }
                                className="h-8 w-24 bg-white border border-indigo-300 focus:border-primary rounded-lg px-1.5 text-[11px] font-semibold outline-none text-center cursor-pointer"
                              >
                                {editRow.crop_year && !opnameCropYearOptions.includes(editRow.crop_year) && (
                                  <option value={editRow.crop_year}>{editRow.crop_year}</option>
                                )}
                                {opnameCropYearOptions.map((cy) => (
                                  <option key={cy} value={cy}>
                                    {cy}
                                  </option>
                                ))}
                              </select>
                            </td>
                            {opnameMetricView === "weeks" && weekFocusMonth !== "all" ? (
                              (() => {
                                const key = weekFocusMonth;
                                const cell = editRow.months?.[key] || {
                                  in: "",
                                  idle: "",
                                  pog: "",
                                  updated_by: "sales" as OpnameUpdatedBy,
                                };
                                const updRole = normalizeOpnameUpdatedBy(cell.updated_by);
                                return (
                                  <>
                                    {WEEK_KEYS.map((wk) => {
                                      const wc = cell.weeks?.[wk];
                                      return (
                                        <td
                                          key={`edit-${key}-${wk}`}
                                          className="py-1.5 px-1.5 border-l border-sky-200 bg-sky-50/35 whitespace-nowrap"
                                        >
                                          <div className="flex items-center gap-1">
                                            <input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              placeholder="in"
                                              title={`${wk.toUpperCase()} IN`}
                                              value={wc ? wc.in : ""}
                                              onChange={(e) =>
                                                handleUpdateEditOpnameWeekCell(
                                                  rowId,
                                                  key,
                                                  wk,
                                                  "in",
                                                  e.target.value,
                                                )
                                              }
                                              className="h-7 w-11 bg-white border border-blue-200 focus:border-blue-500 rounded px-1 text-[10px] text-center font-semibold text-blue-700 outline-none"
                                            />
                                            <input
                                              type="number"
                                              step="0.01"
                                              placeholder="idl"
                                              title={`${wk.toUpperCase()} IDLE`}
                                              value={wc ? wc.idle : ""}
                                              onChange={(e) =>
                                                handleUpdateEditOpnameWeekCell(
                                                  rowId,
                                                  key,
                                                  wk,
                                                  "idle",
                                                  e.target.value,
                                                )
                                              }
                                              className="h-7 w-11 bg-white border border-amber-200 focus:border-amber-500 rounded px-1 text-[10px] text-center font-semibold text-amber-700 outline-none"
                                            />
                                            <input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              placeholder="pog"
                                              title={`${wk.toUpperCase()} POG`}
                                              value={wc ? wc.pog : ""}
                                              onChange={(e) =>
                                                handleUpdateEditOpnameWeekCell(
                                                  rowId,
                                                  key,
                                                  wk,
                                                  "pog",
                                                  e.target.value,
                                                )
                                              }
                                              className="h-7 w-11 bg-white border border-emerald-300 focus:border-emerald-600 rounded px-1 text-[10px] text-center font-semibold text-emerald-700 outline-none"
                                            />
                                          </div>
                                        </td>
                                      );
                                    })}
                                    <td className="py-1.5 px-1.5 border-l border-indigo-200/70 whitespace-nowrap">
                                      <div className="flex items-center gap-1">
                                        <span className="px-1.5 py-0.5 rounded bg-white border border-[#e0e0fa] text-[10px] font-semibold">
                                          in:{cell.in || 0} | idl:{cell.idle || 0} | pog:{cell.pog || 0}
                                        </span>
                                        <select
                                          value={updRole}
                                          onChange={(e) =>
                                            handleUpdateEditOpnameMonthCell(
                                              rowId,
                                              key,
                                              "updated_by",
                                              e.target.value,
                                            )
                                          }
                                          className="h-7 w-14 border rounded px-1 text-[10px] font-bold uppercase outline-none"
                                        >
                                          <option value="sales">sales</option>
                                          <option value="admin">admin</option>
                                        </select>
                                      </div>
                                    </td>
                                  </>
                                );
                              })()
                            ) : (
                            FISCAL_MONTH_COLS.map(({ key }) => {
                              const cell = editRow.months?.[key] || {
                                in: "",
                                idle: "",
                                pog: "",
                                updated_by: "sales" as OpnameUpdatedBy,
                              };
                              const updRole = normalizeOpnameUpdatedBy(cell.updated_by);
                              return (
                                <td key={key} className="py-1.5 px-1.5 border-l border-indigo-200/70 whitespace-nowrap align-top">
                                  <div className="flex flex-col gap-1">
                                    <div className="flex items-center gap-1">
                                      <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        placeholder="in"
                                        value={cell.in}
                                        onPaste={(e) =>
                                          handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, `${key}.in`, e)
                                        }
                                        onChange={(e) =>
                                          handleUpdateEditOpnameMonthCell(rowId, key, "in", e.target.value)
                                        }
                                        className="h-7 w-12 bg-white border border-blue-200 focus:border-blue-500 rounded px-1 text-[10px] text-center font-semibold text-blue-700 outline-none"
                                      />
                                      <input
                                        type="number"
                                        step="0.01"
                                        placeholder="idl"
                                        value={cell.idle}
                                        onPaste={(e) =>
                                          handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, `${key}.idle`, e)
                                        }
                                        onChange={(e) =>
                                          handleUpdateEditOpnameMonthCell(rowId, key, "idle", e.target.value)
                                        }
                                        className="h-7 w-12 bg-white border border-amber-200 focus:border-amber-500 rounded px-1 text-[10px] text-center font-semibold text-amber-700 outline-none"
                                      />
                                      <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        placeholder="pog"
                                        value={cell.pog}
                                        onPaste={(e) =>
                                          handlePasteEditCells("opname_logs", paginatedLogs, rowIdx, `${key}.pog`, e)
                                        }
                                        onChange={(e) =>
                                          handleUpdateEditOpnameMonthCell(rowId, key, "pog", e.target.value)
                                        }
                                        className="h-7 w-12 bg-white border border-emerald-300 focus:border-emerald-600 rounded px-1 text-[10px] text-center font-semibold text-emerald-700 outline-none"
                                      />
                                      <select
                                        value={updRole}
                                        title={`${key.toUpperCase()} Updated By (admin / sales)`}
                                        onPaste={(e) =>
                                          handlePasteEditCells(
                                            "opname_logs",
                                            paginatedLogs,
                                            rowIdx,
                                            `${key}.updated_by`,
                                            e,
                                            true,
                                          )
                                        }
                                        onChange={(e) =>
                                          handleUpdateEditOpnameMonthCell(rowId, key, "updated_by", e.target.value)
                                        }
                                        className={`h-7 w-14 border rounded px-1 text-[10px] font-bold uppercase outline-none cursor-pointer ${
                                          updRole === "admin"
                                            ? "bg-violet-50 border-violet-300 text-violet-700"
                                            : "bg-teal-50 border-teal-300 text-teal-700"
                                        }`}
                                      >
                                        <option value="sales">sales</option>
                                        <option value="admin">admin</option>
                                      </select>
                                    </div>
                                    {opnameMetricView === "weeks" && (
                                      <div className="flex flex-col gap-0.5 pt-1 border-t border-sky-200/70">
                                        {WEEK_KEYS.map((wk) => {
                                          const wc = cell.weeks?.[wk];
                                          return (
                                            <div key={wk} className="flex items-center gap-1">
                                              <span className="w-5 text-[9px] font-bold text-sky-800 uppercase">
                                                {wk}
                                              </span>
                                              <input
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                placeholder="in"
                                                value={wc ? wc.in : ""}
                                                onChange={(e) =>
                                                  handleUpdateEditOpnameWeekCell(
                                                    rowId,
                                                    key,
                                                    wk,
                                                    "in",
                                                    e.target.value,
                                                  )
                                                }
                                                className="h-6 w-10 bg-sky-50/70 border border-sky-200 rounded px-1 text-[9.5px] text-center font-semibold text-blue-700 outline-none"
                                              />
                                              <input
                                                type="number"
                                                step="0.01"
                                                placeholder="idl"
                                                value={wc ? wc.idle : ""}
                                                onChange={(e) =>
                                                  handleUpdateEditOpnameWeekCell(
                                                    rowId,
                                                    key,
                                                    wk,
                                                    "idle",
                                                    e.target.value,
                                                  )
                                                }
                                                className="h-6 w-10 bg-sky-50/70 border border-sky-200 rounded px-1 text-[9.5px] text-center font-semibold text-amber-700 outline-none"
                                              />
                                              <input
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                placeholder="pog"
                                                value={wc ? wc.pog : ""}
                                                onChange={(e) =>
                                                  handleUpdateEditOpnameWeekCell(
                                                    rowId,
                                                    key,
                                                    wk,
                                                    "pog",
                                                    e.target.value,
                                                  )
                                                }
                                                className="h-6 w-10 bg-sky-50/70 border border-sky-200 rounded px-1 text-[9.5px] text-center font-semibold text-emerald-700 outline-none"
                                              />
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              );
                            })
                            )}
                            <td className="py-2 px-3 text-right whitespace-nowrap font-sans">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isSavingEdits}
                                  onClick={() => handleSaveEditedRows("opname_logs", [rowId])}
                                  className="px-2 py-1 rounded bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                >
                                  Simpan
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleCancelEditRow("opname_logs", rowId)}
                                  className="px-2 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] text-[10px] font-semibold cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      return (
                        <tr key={rowId} className={`hover:bg-[#f4f2ff]/30 ${isChecked ? "bg-indigo-50/30" : ""}`}>
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSelectRow("opname_logs", rowId)}
                              className="cursor-pointer accent-[#154be2]"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-sans font-semibold text-[#181a2c] whitespace-nowrap">
                            {l.partner_name || "-"}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {renderFkBadge(l.partner_id, "partners")}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {renderFkBadge(l.lot_no)}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-[#181a2c] whitespace-nowrap">
                            {l.sku || "-"}
                          </td>
                          <td className="py-2.5 px-3 font-sans font-semibold text-[#181a2c] whitespace-nowrap">
                            {l.checker_name || "-"}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {renderFkBadge(l.checker_id, "employees")}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-[#434655] whitespace-nowrap">
                            {l.crop_year}
                          </td>
                          {(() => {
                            let runStock = 0;
                            const monthEndingMap: Record<string, number> = {};
                            const monthOpeningMap: Record<string, number> = {};
                            FISCAL_MONTH_COLS.forEach(({ key: mKey }) => {
                              monthOpeningMap[mKey] = runStock;
                              const mc = l[mKey];
                              if (mc) {
                                runStock = computeCellEndingStock(mc, runStock);
                              }
                              monthEndingMap[mKey] = runStock;
                            });

                            if (opnameMetricView === "weeks" && weekFocusMonth !== "all") {
                              const cell = l[weekFocusMonth];
                              const updRole = cell ? normalizeOpnameUpdatedBy(cell.updated_by) : "sales";
                              let wkRun = monthOpeningMap[weekFocusMonth] || 0;
                              return (
                                <>
                                  {WEEK_KEYS.map((wk) => {
                                    const wc = cell?.weeks?.[wk];
                                    if (wc) {
                                      wkRun = computeCellEndingStock(wc, wkRun, { isWeekly: true });
                                    }
                                    const wkStock = wc ? wkRun : 0;
                                    return (
                                      <td
                                        key={`${weekFocusMonth}-${wk}`}
                                        className="py-2 px-2 border-l border-sky-100 whitespace-nowrap align-middle"
                                      >
                                        {wc ? (
                                          <div
                                            className="flex flex-col gap-0.5 text-[10px] bg-sky-50/80 px-2 py-1 rounded border border-sky-200"
                                            title={
                                              wc.visit_date
                                                ? `Input ${wc.visit_date} (${wc.updated_by}) · Real Stock: ${wkStock} kg`
                                                : `Input ${wk.toUpperCase()} (${wc.updated_by}) · Real Stock: ${wkStock} kg`
                                            }
                                          >
                                            <div className="flex items-center justify-between gap-1.5">
                                              <span className="text-blue-700 font-semibold">+{wc.in}</span>
                                              <span className={`font-bold ${wc.idle < 0 ? "text-rose-600" : "text-amber-700"}`}>idl:{wc.idle}</span>
                                              <span className="text-emerald-700 font-bold">p:{wc.pog}</span>
                                              <span className="text-[#181a2c] font-extrabold">stk:{wkStock}</span>
                                            </div>
                                            {wc.visit_date && (
                                              <span className="text-[9px] text-[#747687]">
                                                tgl: {wc.visit_date.slice(5)} · {wc.updated_by}
                                              </span>
                                            )}
                                          </div>
                                        ) : (
                                          <div className="text-center text-[10px] text-[#b5b7cb] bg-[#fbfaff] px-2 py-1 rounded border border-dashed border-[#e5e4f5]">
                                            {wk.toUpperCase()}: -
                                          </div>
                                        )}
                                      </td>
                                    );
                                  })}
                                  <td className="py-2 px-2.5 border-l border-[#f4f2ff] whitespace-nowrap">
                                    {cell ? (
                                      <div className="flex items-center justify-between gap-1.5 text-[10px] bg-[#f9f8ff] px-2 py-1 rounded border border-[#e8e6fc]">
                                        <span className="text-blue-700 font-semibold">in:{cell.in}</span>
                                        <span className="text-[#c0c2d4]">|</span>
                                        <span className={`font-bold ${cell.idle < 0 ? "text-rose-600" : "text-amber-700"}`}>idl:{cell.idle}</span>
                                        <span className="text-[#c0c2d4]">|</span>
                                        <span className="text-emerald-700 font-bold">pog:{cell.pog}</span>
                                        <span className="text-[#c0c2d4]">|</span>
                                        <span className="text-[#181a2c] font-extrabold" title="Real Stock (In + Idle)">
                                          stk:{monthEndingMap[weekFocusMonth] ?? 0}
                                        </span>
                                        <span className="text-[#c0c2d4]">|</span>
                                        <span className="uppercase font-bold text-[#434655]">{updRole}</span>
                                      </div>
                                    ) : (
                                      <span className="text-[#c0c2d4] block text-center">-</span>
                                    )}
                                  </td>
                                </>
                              );
                            }

                            return FISCAL_MONTH_COLS.map(({ key }) => {
                              const cell = l[key];
                              const monthStock = monthEndingMap[key] ?? 0;
                              if (opnameMetricView === "weeks") {
                                let wkRun = monthOpeningMap[key] || 0;
                                return (
                                  <td
                                    key={key}
                                    className="py-2 px-2 border-l border-[#f4f2ff] whitespace-nowrap align-top"
                                  >
                                    <div className="flex flex-col gap-1">
                                      {WEEK_KEYS.map((wk) => {
                                        const wc = cell?.weeks?.[wk];
                                        if (wc) {
                                          wkRun = computeCellEndingStock(wc, wkRun, { isWeekly: true });
                                          const wkStock = wkRun;
                                          return (
                                            <div
                                              key={wk}
                                              className="flex items-center gap-1.5 text-[10px] bg-sky-50/80 px-1.5 py-0.5 rounded border border-sky-200/80"
                                              title={
                                                wc.visit_date
                                                  ? `Input ${wc.visit_date} (${wc.updated_by}) · Real Stock: ${wkStock} kg`
                                                  : `Input ${wk.toUpperCase()} (${wc.updated_by}) · Real Stock: ${wkStock} kg`
                                              }
                                            >
                                              <span className="font-bold text-sky-800 uppercase w-5">
                                                {wk}
                                              </span>
                                              <span className="text-blue-700">+{wc.in}</span>
                                              <span className={`font-bold ${wc.idle < 0 ? "text-rose-600" : "text-amber-700"}`}>
                                                idl:{wc.idle}
                                              </span>
                                              <span className="text-emerald-700 font-bold">
                                                p:{wc.pog}
                                              </span>
                                              <span className="text-[#181a2c] font-extrabold">
                                                stk:{wkStock}
                                              </span>
                                              {wc.visit_date && (
                                                <span className="text-[#747687]">
                                                  ({wc.visit_date.slice(5)})
                                                </span>
                                              )}
                                            </div>
                                          );
                                        }
                                        return (
                                          <div
                                            key={wk}
                                            className="flex items-center gap-1.5 text-[9.5px] text-[#9fa2bc] bg-[#fbfaff] px-1.5 py-0.5 rounded border border-dashed border-[#eae8fa]"
                                          >
                                            <span className="font-bold uppercase w-5">{wk}</span>
                                            <span>—</span>
                                          </div>
                                        );
                                      })}
                                      {cell && (
                                        <div className="text-[9.5px] text-[#5c6078] bg-[#f4f2ff]/70 px-1.5 py-0.5 rounded border border-[#e0e0fa] font-semibold">
                                          Bulanan: in:{cell.in} · idl:{cell.idle} · pog:{cell.pog} · stk:{monthStock}
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                );
                              }
                              if (!cell) {
                                return (
                                  <td
                                    key={key}
                                    className="py-2.5 px-3 text-center text-[#c0c2d4] border-l border-[#f4f2ff]"
                                  >
                                    -
                                  </td>
                                );
                              }
                              const updRole = normalizeOpnameUpdatedBy(cell.updated_by);
                              if (opnameMetricView === "in") {
                                return (
                                  <td
                                    key={key}
                                    className="py-2.5 px-3 text-right tabular-nums font-bold text-blue-700 border-l border-[#f4f2ff]"
                                  >
                                    {cell.in}
                                  </td>
                                );
                              }
                              if (opnameMetricView === "idle") {
                                return (
                                  <td
                                    key={key}
                                    className={`py-2.5 px-3 text-right tabular-nums font-bold border-l border-[#f4f2ff] ${
                                      cell.idle < 0 ? "text-rose-600" : "text-amber-700"
                                    }`}
                                  >
                                    {cell.idle}
                                  </td>
                                );
                              }
                              if (opnameMetricView === "pog") {
                                return (
                                  <td
                                    key={key}
                                    className="py-2.5 px-3 text-right tabular-nums font-bold text-emerald-700 border-l border-[#f4f2ff]"
                                  >
                                    {cell.pog}
                                  </td>
                                );
                              }
                              if (opnameMetricView === "updated_by") {
                                return (
                                  <td
                                    key={key}
                                    className="py-2 px-3 text-center border-l border-[#f4f2ff] whitespace-nowrap"
                                  >
                                    <span
                                      className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                        updRole === "admin"
                                          ? "bg-violet-100 text-violet-700 border border-violet-200"
                                          : "bg-teal-100 text-teal-700 border border-teal-200"
                                      }`}
                                    >
                                      {updRole}
                                    </span>
                                  </td>
                                );
                              }
                              const populatedWeeksCount = cell.weeks
                                ? WEEK_KEYS.filter((wk) => Boolean(cell.weeks?.[wk]))
                                : [];
                              return (
                                <td
                                  key={key}
                                  className="py-2 px-2.5 border-l border-[#f4f2ff] whitespace-nowrap"
                                >
                                  <div className="flex flex-col gap-1">
                                    <div className="flex items-center justify-between gap-1.5 text-[10px] leading-tight bg-[#f9f8ff] px-2 py-1 rounded border border-[#e8e6fc]">
                                      <span className="text-blue-700 font-semibold" title="Stock In (kg)">
                                        in:{cell.in}
                                      </span>
                                      <span className="text-[#c0c2d4]">|</span>
                                      <span
                                        className={`font-bold ${cell.idle < 0 ? "text-rose-600" : "text-amber-700"}`}
                                        title="Idle / Sisa Carryover (kg)"
                                      >
                                        idle:{cell.idle}
                                      </span>
                                      <span className="text-[#c0c2d4]">|</span>
                                      <span className="text-emerald-700 font-bold" title="POG / Terserap (kg)">
                                        pog:{cell.pog}
                                      </span>
                                      <span className="text-[#c0c2d4]">|</span>
                                      <span className="text-[#181a2c] font-extrabold" title="Real Stock = In + Idle (kg)">
                                        stk:{monthStock}
                                      </span>
                                      <span className="text-[#c0c2d4]">|</span>
                                      <span
                                        className={`px-1 py-0.2 rounded font-bold uppercase ${
                                          updRole === "admin"
                                            ? "bg-violet-100 text-violet-700"
                                            : "bg-teal-100 text-teal-700"
                                        }`}
                                        title="Diupdate oleh (admin / sales)"
                                    >
                                      {updRole}
                                    </span>
                                  </div>
                                  {populatedWeeksCount.length > 0 && (
                                    <div className="flex items-center gap-1 flex-wrap">
                                      {populatedWeeksCount.map((wk) => (
                                        <span
                                          key={wk}
                                          className="px-1.5 py-0.2 rounded bg-sky-50 border border-sky-200 text-sky-800 text-[9px] font-bold uppercase"
                                          title={`${wk.toUpperCase()} · In: ${cell.weeks?.[wk]?.in ?? 0} | Idle: ${cell.weeks?.[wk]?.idle ?? 0} | POG: ${cell.weeks?.[wk]?.pog ?? 0}`}
                                        >
                                          {wk}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </td>
                            );
                          });
                          })()}
                          <td className="py-2.5 px-3 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleStartEditRow("opname_logs", l)}
                                className="px-2 py-0.5 rounded bg-[#f4f2ff] hover:bg-[#e6e6ff] text-primary text-[11px] font-semibold cursor-pointer"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleRequestDeleteRows("opname_logs", [rowId], [
                                    `${l.partner_id || "NO_PRT"} · ${l.lot_no}`,
                                  ])
                                }
                                className="px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold cursor-pointer"
                              >
                                Del
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* 3. dr_shipments */}
            {activeCollection === "dr_shipments" && (
              <div>
                {/* Solusi Upload DR dengan Nama Partner (Auto-Mapping ke partner_id FK) */}
                <div className="px-4 py-3 bg-[#f4f2ff]/40 border-b border-[#e0e0fa] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                  <div className="text-xs text-[#434655] space-y-0.5">
                    <div className="font-bold text-[#181a2c]">
                      Upload DR Pakai <span className="text-primary">Nama Partner</span> → Otomatis Jadi{" "}
                      <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-[#e0e0fa] text-primary">
                        partner_id (FK)
                      </code>
                    </div>
                    <div className="text-[11px]">
                      Saat upload Excel/CSV dengan kolom <code className="font-mono">nama_partner</code>, sistem otomatis mencocokkan nama (abaikan huruf besar/titik/PT/CV) ke tabel <strong>partners</strong> untuk mengisi <code className="font-mono">partner_id</code>. Jika toko belum ada, otomatis dibuatkan <code className="font-mono">PRT-xxx</code> baru.
                    </div>
                    {drUploadStats && (
                      <div className="text-[11px] font-semibold text-emerald-700 pt-0.5">
                        Upload terakhir: {drUploadStats.total} baris ({drUploadStats.matchedExisting} cocok ke partner existing · {drUploadStats.autoCreatedPartner} partner baru dibuat otomatis).
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleDownloadDrTemplate}
                      className="h-8 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] text-[11px] font-mono font-semibold cursor-pointer"
                    >
                      Template .xlsx
                    </button>
                    <label className="h-8 px-3 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[11px] font-mono font-bold flex items-center gap-1.5 cursor-pointer">
                      <span className="material-symbols-outlined text-[15px]">upload_file</span>
                      {isUploadingDr ? "Memproses..." : "Upload DR (.xlsx / .csv)"}
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={handleUploadDrSpreadsheet}
                        disabled={isUploadingDr}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <table className="w-full text-left border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[#e0e0fa] bg-[#f4f2ff]/60">
                      <th className="py-2 px-3 align-top w-8">
                        <input
                          type="checkbox"
                          checked={
                            paginatedDr.length > 0 &&
                            paginatedDr.every((r) => selectedRowIds.dr_shipments.includes(r.doc_id))
                          }
                          onChange={() =>
                            handleToggleSelectAllVisible(
                              "dr_shipments",
                              paginatedDr.map((r) => r.doc_id),
                            )
                          }
                          className="cursor-pointer accent-[#154be2]"
                        />
                      </th>
                      {renderHeaderCell("dr_shipments", "doc_id", "doc_id (PK)")}
                      {renderHeaderCell("dr_shipments", "shipping_date", "shipping_date")}
                      {renderHeaderCell("dr_shipments", "partner_name", "partner_name")}
                      {renderHeaderCell("dr_shipments", "partner_id", "partner_id (FK)")}
                      {renderHeaderCell("dr_shipments", "lot_no", "lot_no (FK)")}
                      {renderHeaderCell("dr_shipments", "sku", "sku")}
                      {renderHeaderCell("dr_shipments", "exp_date", "exp_date")}
                      {renderHeaderCell("dr_shipments", "shipped_qty_kg", "shipped_qty_kg", "right")}
                      <th className="py-2 px-4 text-right align-top font-bold text-[11px] text-[#434655]">
                        actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f1f0fa] text-[#181a2c]">
                    {inlineDrafts.dr_shipments.map((d, draftIdx) => (
                      <tr key={d._draftId} className="bg-emerald-50/45 border-b border-emerald-200/70">
                        <td className="py-2 px-3 text-[10px] font-bold text-emerald-700">+</td>
                        <td className="py-2 px-4 text-[11px] text-emerald-700 font-semibold italic">
                          (auto)
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            maxLength={8}
                            value={d.shipping_date}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "shipping_date", e)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                shipping_date: e.target.value,
                              })
                            }
                            placeholder="DDMMYYYY"
                            className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-mono font-semibold outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            list="inline-partners-list"
                            value={d.partner_name || ""}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "partner_name", e)}
                            onChange={(e) => {
                              const val = e.target.value;
                              const matched = resolvePartnerByName(val);
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                partner_name: val,
                                partner_id: matched ? matched.doc_id : "",
                              });
                            }}
                            placeholder="Nama Partner*"
                            className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold uppercase outline-none"
                          />
                        </td>
                        <td className="py-2 px-3 text-[11px] font-mono font-bold text-primary whitespace-nowrap">
                          {d.partner_id || <span className="text-[#8E94B7] italic font-normal">(Auto)</span>}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            list="inline-lots-list"
                            value={d.lot_no}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "lot_no", e)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                lot_no: e.target.value,
                              })
                            }
                            placeholder="Nomor Lot*"
                            className="h-8 w-32 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={d.sku || ""}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "sku", e)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                sku: e.target.value.toUpperCase(),
                              })
                            }
                            placeholder="SKU"
                            className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            maxLength={8}
                            value={d.exp_date}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "exp_date", e)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                exp_date: e.target.value,
                              })
                            }
                            placeholder="DDMMYYYY"
                            className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-mono font-semibold outline-none"
                          />
                        </td>
                        <td className="py-2 px-3 text-right">
                          <input
                            type="text"
                            value={d.shipped_qty_kg}
                            onPaste={(e) => handlePasteDraftCells("dr_shipments", draftIdx, "shipped_qty_kg", e)}
                            onChange={(e) =>
                              handleUpdateInlineDraft("dr_shipments", d._draftId, {
                                shipped_qty_kg: e.target.value,
                              })
                            }
                            className="h-8 w-24 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold text-right outline-none"
                          />
                        </td>
                        <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDuplicateInlineDraft("dr_shipments", d)}
                              className="px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[10px] font-bold cursor-pointer"
                            >
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveInlineDraft("dr_shipments", d._draftId)}
                              className="px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold cursor-pointer"
                            >
                              ✕
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {paginatedDr.map((d, rowIdx) => {
                      const editRow = inlineEdits.dr_shipments[d.doc_id];
                      const isChecked = selectedRowIds.dr_shipments.includes(d.doc_id);
                      if (editRow) {
                        return (
                          <tr key={d.doc_id} className="bg-indigo-50/55 border-b border-indigo-200">
                            <td className="py-2 px-3">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => handleToggleSelectRow("dr_shipments", d.doc_id)}
                                className="cursor-pointer accent-[#154be2]"
                              />
                            </td>
                            <td className="py-2 px-4 font-bold text-primary">{d.doc_id}</td>
                            <td className="py-2 px-3">
                              <input
                                type="date"
                                value={editRow.shipping_date}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "shipping_date", e)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    shipping_date: e.target.value,
                                  })
                                }
                                className="h-8 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                list="inline-partners-list"
                                value={editRow.partner_name || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "partner_name", e)
                                }
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const matched = resolvePartnerByName(val);
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    partner_name: val,
                                    partner_id: matched ? matched.doc_id : "",
                                  });
                                }}
                                placeholder="Nama Partner*"
                                className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold uppercase outline-none"
                              />
                            </td>
                            <td className="py-2 px-3 text-[11px] font-mono font-bold text-primary whitespace-nowrap">
                              {editRow.partner_id || <span className="text-[#8E94B7] italic font-normal">(Auto)</span>}
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                list="inline-lots-list"
                                value={editRow.lot_no}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "lot_no", e)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    lot_no: e.target.value,
                                  })
                                }
                                className="h-8 w-32 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={editRow.sku || ""}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "sku", e)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    sku: e.target.value.toUpperCase(),
                                  })
                                }
                                placeholder="SKU"
                                className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                maxLength={8}
                                value={editRow.exp_date}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "exp_date", e)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    exp_date: e.target.value,
                                  })
                                }
                                placeholder="DDMMYYYY"
                                className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-mono font-semibold outline-none"
                              />
                            </td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="text"
                                value={editRow.shipped_qty_kg}
                                onPaste={(e) =>
                                  handlePasteEditCells("dr_shipments", paginatedDr, rowIdx, "shipped_qty_kg", e)
                                }
                                onChange={(e) =>
                                  handleUpdateEditField("dr_shipments", d.doc_id, {
                                    shipped_qty_kg: e.target.value,
                                  })
                                }
                                className="h-8 w-24 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold text-right outline-none"
                              />
                            </td>
                            <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isSavingEdits}
                                  onClick={() => handleSaveEditedRows("dr_shipments", [d.doc_id])}
                                  className="px-2 py-1 rounded bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                >
                                  Simpan
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleCancelEditRow("dr_shipments", d.doc_id)}
                                  className="px-2 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] text-[10px] font-semibold cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      }
                      return (
                        <tr key={d.doc_id} className={`hover:bg-[#f4f2ff]/30 ${isChecked ? "bg-indigo-50/30" : ""}`}>
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSelectRow("dr_shipments", d.doc_id)}
                              className="cursor-pointer accent-[#154be2]"
                            />
                          </td>
                          <td className="py-2.5 px-4 font-bold">{renderPkBadge(d.doc_id, "dr_shipments")}</td>
                          <td className="py-2.5 px-4 text-[#434655]">{d.shipping_date}</td>
                          <td className="py-2.5 px-4 font-sans font-semibold text-[#181a2c]">{d.partner_name || "-"}</td>
                          <td className="py-2.5 px-4">{renderFkBadge(d.partner_id, "partners")}</td>
                          <td className="py-2.5 px-4">{renderFkBadge(d.lot_no)}</td>
                          <td className="py-2.5 px-4 font-semibold text-[#181a2c]">{d.sku || "-"}</td>
                          <td className="py-2.5 px-4 text-[#434655]">{d.exp_date || "null"}</td>
                          <td className="py-2.5 px-4 text-right tabular-nums font-bold">
                            {d.shipped_qty_kg}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleStartEditRow("dr_shipments", d)}
                                className="px-2 py-0.5 rounded bg-[#f4f2ff] hover:bg-[#e6e6ff] text-primary text-[11px] font-semibold cursor-pointer"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleRequestDeleteRows("dr_shipments", [d.doc_id], [`${d.doc_id} (${d.lot_no})`])
                                }
                                className="px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold cursor-pointer"
                              >
                                Del
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* 4. hybrids */}
            {activeCollection === "hybrids" && (
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#e0e0fa] bg-[#f4f2ff]/60">
                    <th className="py-2 px-3 align-top w-8">
                      <input
                        type="checkbox"
                        checked={
                          paginatedHybrids.length > 0 &&
                          paginatedHybrids.every((r) => selectedRowIds.hybrids.includes(r.doc_id))
                        }
                        onChange={() =>
                          handleToggleSelectAllVisible(
                            "hybrids",
                            paginatedHybrids.map((r) => r.doc_id),
                          )
                        }
                        className="cursor-pointer accent-[#154be2]"
                      />
                    </th>
                    {renderHeaderCell("hybrids", "doc_id", "doc_id (PK)")}
                    {renderHeaderCell("hybrids", "hybrid_name", "hybrid_name")}
                    {renderHeaderCell("hybrids", "sku", "sku")}
                    {renderHeaderCell("hybrids", "crop_type", "crop_type")}
                    <th className="py-2 px-4 text-right align-top font-bold text-[11px] text-[#434655]">
                      actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f0fa] text-[#181a2c]">
                  {inlineDrafts.hybrids.map((d, draftIdx) => (
                    <tr key={d._draftId} className="bg-emerald-50/45 border-b border-emerald-200/70">
                      <td className="py-2 px-3 text-[10px] font-bold text-emerald-700">+</td>
                      <td className="py-2 px-4 text-[11px] text-emerald-700 font-semibold italic">
                        (auto)
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={d.hybrid_name}
                          onPaste={(e) => handlePasteDraftCells("hybrids", draftIdx, "hybrid_name", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("hybrids", d._draftId, {
                              hybrid_name: e.target.value.toUpperCase(),
                            })
                          }
                          placeholder="Nama Hybrid (mis. ADV-777)*"
                          className="h-8 w-56 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={d.sku || ""}
                          onPaste={(e) => handlePasteDraftCells("hybrids", draftIdx, "sku", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("hybrids", d._draftId, {
                              sku: e.target.value.toUpperCase(),
                            })
                          }
                          placeholder="SKU (mis. SKU-ADV777)"
                          className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <select
                          value={d.crop_type}
                          onPaste={(e) => handlePasteDraftCells("hybrids", draftIdx, "crop_type", e, true)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("hybrids", d._draftId, {
                              crop_type: e.target.value,
                            })
                          }
                          className="h-8 w-36 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        >
                          <option value="Field Corn">Field Corn</option>
                          <option value="Fresh Corn">Fresh Corn</option>
                          <option value="Vegetables">Vegetables</option>
                        </select>
                      </td>
                      <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDuplicateInlineDraft("hybrids", d)}
                            className="px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[10px] font-bold cursor-pointer"
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveInlineDraft("hybrids", d._draftId)}
                            className="px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {paginatedHybrids.map((h, rowIdx) => {
                    const editRow = inlineEdits.hybrids[h.doc_id];
                    const isChecked = selectedRowIds.hybrids.includes(h.doc_id);
                    if (editRow) {
                      return (
                        <tr key={h.doc_id} className="bg-indigo-50/55 border-b border-indigo-200">
                          <td className="py-2 px-3">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSelectRow("hybrids", h.doc_id)}
                              className="cursor-pointer accent-[#154be2]"
                            />
                          </td>
                          <td className="py-2 px-4 font-bold text-primary">{h.doc_id}</td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={editRow.hybrid_name}
                              onPaste={(e) =>
                                handlePasteEditCells("hybrids", paginatedHybrids, rowIdx, "hybrid_name", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("hybrids", h.doc_id, {
                                  hybrid_name: e.target.value.toUpperCase(),
                                })
                              }
                              className="h-8 w-56 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={editRow.sku || ""}
                              onPaste={(e) =>
                                handlePasteEditCells("hybrids", paginatedHybrids, rowIdx, "sku", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("hybrids", h.doc_id, {
                                  sku: e.target.value.toUpperCase(),
                                })
                              }
                              placeholder="SKU"
                              className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-bold uppercase outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <select
                              value={editRow.crop_type}
                              onPaste={(e) =>
                                handlePasteEditCells("hybrids", paginatedHybrids, rowIdx, "crop_type", e, true)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("hybrids", h.doc_id, {
                                  crop_type: e.target.value,
                                })
                              }
                              className="h-8 w-36 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            >
                              <option value="Field Corn">Field Corn</option>
                              <option value="Fresh Corn">Fresh Corn</option>
                              <option value="Vegetables">Vegetables</option>
                            </select>
                          </td>
                          <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isSavingEdits}
                                onClick={() => handleSaveEditedRows("hybrids", [h.doc_id])}
                                className="px-2 py-1 rounded bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Simpan
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelEditRow("hybrids", h.doc_id)}
                                className="px-2 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] text-[10px] font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={h.doc_id} className={`hover:bg-[#f4f2ff]/30 ${isChecked ? "bg-indigo-50/30" : ""}`}>
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSelectRow("hybrids", h.doc_id)}
                            className="cursor-pointer accent-[#154be2]"
                          />
                        </td>
                        <td className="py-2.5 px-4 font-bold">{renderPkBadge(h.doc_id, "hybrids")}</td>
                        <td className="py-2.5 px-4 font-sans font-semibold text-primary">
                          {h.hybrid_name}
                        </td>
                        <td className="py-2.5 px-4 font-semibold text-[#181a2c]">{h.sku || "-"}</td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{h.crop_type}</td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap font-sans">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartEditRow("hybrids", h)}
                              className="px-2 py-0.5 rounded bg-[#f4f2ff] hover:bg-[#e6e6ff] text-primary text-[11px] font-semibold cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleRequestDeleteRows("hybrids", [h.doc_id], [`${h.doc_id} · ${h.hybrid_name}`])
                              }
                              className="px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold cursor-pointer"
                            >
                              Del
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* 6. partners */}
            {activeCollection === "partners" && (
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#e0e0fa] bg-[#f4f2ff]/60">
                    <th className="py-2 px-3 align-top w-8">
                      <input
                        type="checkbox"
                        checked={
                          paginatedPartners.length > 0 &&
                          paginatedPartners.every((r) => selectedRowIds.partners.includes(r.doc_id))
                        }
                        onChange={() =>
                          handleToggleSelectAllVisible(
                            "partners",
                            paginatedPartners.map((r) => r.doc_id),
                          )
                        }
                        className="cursor-pointer accent-[#154be2]"
                      />
                    </th>
                    {renderHeaderCell("partners", "doc_id", "doc_id (PK)")}
                    {renderHeaderCell("partners", "partner_name", "partner_name")}
                    {renderHeaderCell("partners", "category", "category")}
                    {renderHeaderCell("partners", "pic_employee_name", "pic_employee_name")}
                    {renderHeaderCell("partners", "pic_employee_id", "pic_employee_id (FK)")}
                    {renderHeaderCell("partners", "division_group", "division_group")}
                    {renderHeaderCell("partners", "province", "province")}
                    {renderHeaderCell("partners", "area", "area")}
                    <th className="py-2 px-4 text-right align-top font-bold text-[11px] text-[#434655]">
                      actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f0fa] text-[#181a2c]">
                  {inlineDrafts.partners.map((d, draftIdx) => (
                    <tr key={d._draftId} className="bg-emerald-50/45 border-b border-emerald-200/70">
                      <td className="py-2 px-3 text-[10px] font-bold text-emerald-700">+</td>
                      <td className="py-2 px-4 text-[11px] text-emerald-700 font-semibold italic">
                        (auto)
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={d.partner_name}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "partner_name", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("partners", d._draftId, {
                              partner_name: e.target.value,
                            })
                          }
                          placeholder="Nama Partner / Kios*"
                          className="h-8 w-48 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          list="inline-categories-list"
                          value={d.category}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "category", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("partners", d._draftId, {
                              category: e.target.value,
                            })
                          }
                          placeholder="R1 / R2 / Dist"
                          className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          list="inline-employees-list"
                          value={d.pic_employee_name || ""}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "pic_employee_name", e)}
                          onChange={(e) => {
                            const val = e.target.value;
                            const matched = resolveEmployeeByName(val);
                            handleUpdateInlineDraft("partners", d._draftId, {
                              pic_employee_name: val,
                              pic_employee_id: matched ? matched.doc_id : "",
                            });
                          }}
                          placeholder="Nama PIC Employee"
                          className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-3 text-[11px] font-mono font-bold text-primary whitespace-nowrap">
                        {d.pic_employee_id || <span className="text-[#8E94B7] italic font-normal">(Auto)</span>}
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          list="inline-divisions-list"
                          value={d.division_group}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "division_group", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("partners", d._draftId, {
                              division_group: e.target.value,
                            })
                          }
                          placeholder="Field Corn / Fresh Corn / Vegetables"
                          className="h-8 w-36 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          list="inline-prov-list"
                          value={d.province}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "province", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("partners", d._draftId, {
                              province: e.target.value,
                            })
                          }
                          placeholder="Provinsi"
                          className="h-8 w-32 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={d.area}
                          onPaste={(e) => handlePasteDraftCells("partners", draftIdx, "area", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("partners", d._draftId, {
                              area: e.target.value,
                            })
                          }
                          placeholder="Area"
                          className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDuplicateInlineDraft("partners", d)}
                            className="px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[10px] font-bold cursor-pointer"
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveInlineDraft("partners", d._draftId)}
                            className="px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {paginatedPartners.map((p, rowIdx) => {
                    const editRow = inlineEdits.partners[p.doc_id];
                    const isChecked = selectedRowIds.partners.includes(p.doc_id);
                    if (editRow) {
                      return (
                        <tr key={p.doc_id} className="bg-indigo-50/55 border-b border-indigo-200">
                          <td className="py-2 px-3">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSelectRow("partners", p.doc_id)}
                              className="cursor-pointer accent-[#154be2]"
                            />
                          </td>
                          <td className="py-2 px-4 font-bold text-primary">{p.doc_id}</td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={editRow.partner_name}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "partner_name", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("partners", p.doc_id, {
                                  partner_name: e.target.value,
                                })
                              }
                              className="h-8 w-48 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              list="inline-categories-list"
                              value={editRow.category}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "category", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("partners", p.doc_id, {
                                  category: e.target.value,
                                })
                              }
                              placeholder="R1 / R2 / Dist"
                              className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              list="inline-employees-list"
                              value={editRow.pic_employee_name || ""}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "pic_employee_name", e)
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                const matched = resolveEmployeeByName(val);
                                handleUpdateEditField("partners", p.doc_id, {
                                  pic_employee_name: val,
                                  pic_employee_id: matched ? matched.doc_id : "",
                                });
                              }}
                              placeholder="Nama PIC Employee"
                              className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-3 text-[11px] font-mono font-bold text-primary whitespace-nowrap">
                            {editRow.pic_employee_id || <span className="text-[#8E94B7] italic font-normal">(Auto)</span>}
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              list="inline-divisions-list"
                              value={editRow.division_group}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "division_group", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("partners", p.doc_id, {
                                  division_group: e.target.value,
                                })
                              }
                              placeholder="Field Corn / Fresh Corn / Vegetables"
                              className="h-8 w-36 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              list="inline-prov-list"
                              value={editRow.province}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "province", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("partners", p.doc_id, {
                                  province: e.target.value,
                                })
                              }
                              className="h-8 w-32 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={editRow.area}
                              onPaste={(e) =>
                                handlePasteEditCells("partners", paginatedPartners, rowIdx, "area", e)
                              }
                              onChange={(e) =>
                                handleUpdateEditField("partners", p.doc_id, {
                                  area: e.target.value,
                                })
                              }
                              className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isSavingEdits}
                                onClick={() => handleSaveEditedRows("partners", [p.doc_id])}
                                className="px-2 py-1 rounded bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Simpan
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelEditRow("partners", p.doc_id)}
                                className="px-2 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] text-[10px] font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={p.doc_id} className={`hover:bg-[#f4f2ff]/30 ${isChecked ? "bg-indigo-50/30" : ""}`}>
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSelectRow("partners", p.doc_id)}
                            className="cursor-pointer accent-[#154be2]"
                          />
                        </td>
                        <td className="py-2.5 px-4 font-bold">{renderPkBadge(p.doc_id, "partners")}</td>
                        <td className="py-2.5 px-4 font-sans font-semibold">{p.partner_name}</td>
                        <td className="py-2.5 px-4 text-primary font-semibold">{p.category}</td>
                        <td className="py-2.5 px-4 font-sans font-semibold text-[#181a2c]">
                          {p.pic_employee_name || "-"}
                        </td>
                        <td className="py-2.5 px-4">
                          {renderFkBadge(p.pic_employee_id, "employees")}
                        </td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{p.division_group}</td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{p.province}</td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{p.area}</td>
                        <td className="py-2.5 px-4 text-right font-sans whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartEditRow("partners", p)}
                              className="px-2 py-0.5 rounded bg-[#f4f2ff] hover:bg-[#e6e6ff] text-primary text-[11px] font-semibold cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleRequestDeleteRows("partners", [p.doc_id], [`${p.doc_id} · ${p.partner_name}`])
                              }
                              className="px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold cursor-pointer"
                            >
                              Del
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* 7. employees */}
            {activeCollection === "employees" && (
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-[#e0e0fa] bg-[#f4f2ff]/60">
                    <th className="py-2 px-3 align-top w-8">
                      <input
                        type="checkbox"
                        checked={
                          paginatedEmployees.length > 0 &&
                          paginatedEmployees.every((r) => selectedRowIds.employees.includes(r.doc_id))
                        }
                        onChange={() =>
                          handleToggleSelectAllVisible(
                            "employees",
                            paginatedEmployees.map((r) => r.doc_id),
                          )
                        }
                        className="cursor-pointer accent-[#154be2]"
                      />
                    </th>
                    {renderHeaderCell("employees", "doc_id", "doc_id (PK)")}
                    {renderHeaderCell("employees", "username", "username")}
                    {renderHeaderCell("employees", "password", "password")}
                    {renderHeaderCell("employees", "full_name", "full_name")}
                    {renderHeaderCell("employees", "position", "position")}
                    {renderHeaderCell("employees", "role_level", "role_level", "center")}
                    {renderHeaderCell("employees", "upline_id", "upline_id (FK)")}
                    {renderHeaderCell("employees", "subordinate_ids", "subordinate_ids (Under)")}
                    {renderHeaderCell("employees", "division_group", "division_group")}
                    {renderHeaderCell("employees", "province", "province")}
                    {renderHeaderCell("employees", "area", "area")}
                    <th className="py-2 px-4 text-right align-top font-bold text-[11px] text-[#434655]">
                      actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f0fa] text-[#181a2c]">
                  {inlineDrafts.employees.map((d, draftIdx) => (
                    <tr key={d._draftId} className="bg-emerald-50/45 border-b border-emerald-200/70">
                      <td className="py-2 px-3 text-[10px] font-bold text-emerald-700">+</td>
                      <td className="py-2 px-4 text-[11px] text-emerald-700 font-semibold italic">
                        (auto)
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={d.username}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "username", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              username: e.target.value.toLowerCase(),
                            })
                          }
                          placeholder="username"
                          className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={d.password}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "password", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              password: e.target.value,
                            })
                          }
                          placeholder="123"
                          className="h-8 w-20 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={d.full_name}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "full_name", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              full_name: e.target.value,
                            })
                          }
                          placeholder="Nama Lengkap*"
                          className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <select
                          value={d.position}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "position", e, true)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              position: e.target.value,
                            })
                          }
                          className="h-8 w-40 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        >
                          <option value="Business Analyst">Business Analyst</option>
                          <option value="Commercial Lead">Commercial Lead</option>
                          <option value="Vegetables Sales Manager">Vegetables Sales Manager</option>
                          <option value="Area Sales Manager">Area Sales Manager</option>
                          <option value="Sales Agronomist">Sales Agronomist</option>
                          <option value="Business Solution">Business Solution</option>
                        </select>
                      </td>
                      <td className="py-2 px-2 text-center font-bold text-emerald-800">
                        Lv.{d.role_level}
                      </td>
                      <td className="py-2 px-2">
                        <select
                          value={d.upline_id}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "upline_id", e, true)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              upline_id: e.target.value,
                            })
                          }
                          className="h-8 w-36 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        >
                          <option value="">-- Tanpa Upline --</option>
                          {employeesCol.map((emp) => (
                            <option key={emp.doc_id} value={emp.doc_id}>
                              {emp.doc_id} · {emp.full_name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 px-2 text-[11px] text-[#8E94B7] italic">(auto)</td>
                      <td className="py-2 px-2">
                        <select
                          value={d.division_group}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "division_group", e, true)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              division_group: e.target.value,
                            })
                          }
                          className="h-8 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                        >
                          <option value="Field Corn">Field Corn</option>
                          <option value="Fresh Corn">Fresh Corn</option>
                          <option value="Vegetables">Vegetables</option>
                          <option value="All">All</option>
                        </select>
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          list="inline-prov-list"
                          value={d.province}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "province", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              province: e.target.value,
                            })
                          }
                          placeholder="Provinsi"
                          className="h-8 w-28 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={d.area}
                          onPaste={(e) => handlePasteDraftCells("employees", draftIdx, "area", e)}
                          onChange={(e) =>
                            handleUpdateInlineDraft("employees", d._draftId, {
                              area: e.target.value,
                            })
                          }
                          placeholder="Area"
                          className="h-8 w-24 bg-white border border-emerald-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                        />
                      </td>
                      <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDuplicateInlineDraft("employees", d)}
                            className="px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[10px] font-bold cursor-pointer"
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveInlineDraft("employees", d._draftId)}
                            className="px-2 py-1 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[10px] font-bold cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {paginatedEmployees.map((e, rowIdx) => {
                    const editRow = inlineEdits.employees[e.doc_id];
                    const isChecked = selectedRowIds.employees.includes(e.doc_id);
                    if (editRow) {
                      return (
                        <tr key={e.doc_id} className="bg-indigo-50/55 border-b border-indigo-200">
                          <td className="py-2 px-3">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSelectRow("employees", e.doc_id)}
                              className="cursor-pointer accent-[#154be2]"
                            />
                          </td>
                          <td className="py-2 px-4 font-bold text-primary">{e.doc_id}</td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={editRow.username}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "username", ev)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  username: ev.target.value.toLowerCase(),
                                })
                              }
                              className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={editRow.password}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "password", ev)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  password: ev.target.value,
                                })
                              }
                              className="h-8 w-20 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={editRow.full_name}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "full_name", ev)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  full_name: ev.target.value,
                                })
                              }
                              className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={editRow.position}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "position", ev, true)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  position: ev.target.value,
                                })
                              }
                              className="h-8 w-40 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            >
                              <option value="Business Analyst">Business Analyst</option>
                              <option value="Commercial Lead">Commercial Lead</option>
                              <option value="Vegetables Sales Manager">Vegetables Sales Manager</option>
                              <option value="Area Sales Manager">Area Sales Manager</option>
                              <option value="Sales Agronomist">Sales Agronomist</option>
                              <option value="Business Solution">Business Solution</option>
                            </select>
                          </td>
                          <td className="py-2 px-2 text-center font-bold text-primary">
                            Lv.{editRow.role_level}
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={editRow.upline_id}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "upline_id", ev, true)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  upline_id: ev.target.value,
                                })
                              }
                              className="h-8 w-36 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            >
                              <option value="">-- Tanpa Upline --</option>
                              {employeesCol
                                .filter((other) => other.doc_id !== e.doc_id)
                                .map((emp) => (
                                  <option key={emp.doc_id} value={emp.doc_id}>
                                    {emp.doc_id} · {emp.full_name}
                                  </option>
                                ))}
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={editRow.status}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "status", ev, true)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  status: ev.target.value,
                                })
                              }
                              className="h-8 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            >
                              <option value="Aktif">Aktif</option>
                              <option value="Nonaktif">Nonaktif</option>
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={editRow.division_group}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "division_group", ev, true)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  division_group: ev.target.value,
                                })
                              }
                              className="h-8 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-semibold outline-none"
                            >
                              <option value="Field Corn">Field Corn</option>
                              <option value="Fresh Corn">Fresh Corn</option>
                              <option value="Vegetables">Vegetables</option>
                              <option value="All">All</option>
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              list="inline-prov-list"
                              value={editRow.province}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "province", ev)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  province: ev.target.value,
                                })
                              }
                              className="h-8 w-28 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={editRow.area}
                              onPaste={(ev) =>
                                handlePasteEditCells("employees", paginatedEmployees, rowIdx, "area", ev)
                              }
                              onChange={(ev) =>
                                handleUpdateEditField("employees", e.doc_id, {
                                  area: ev.target.value,
                                })
                              }
                              className="h-8 w-24 bg-white border border-indigo-300 focus:border-primary rounded-lg px-2 text-[11px] font-sans font-semibold outline-none"
                            />
                          </td>
                          <td className="py-2 px-4 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isSavingEdits}
                                onClick={() => handleSaveEditedRows("employees", [e.doc_id])}
                                className="px-2 py-1 rounded bg-[#154be2] hover:bg-[#154be2]/90 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Simpan
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelEditRow("employees", e.doc_id)}
                                className="px-2 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#434655] text-[10px] font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={e.doc_id} className={`hover:bg-[#f4f2ff]/30 ${isChecked ? "bg-indigo-50/30" : ""}`}>
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSelectRow("employees", e.doc_id)}
                            className="cursor-pointer accent-[#154be2]"
                          />
                        </td>
                        <td className="py-2.5 px-4 font-bold">{renderPkBadge(e.doc_id, "employees")}</td>
                        <td className="py-2.5 px-4 text-[#434655]">{e.username}</td>
                        <td className="py-2.5 px-4 text-[#434655] font-mono">
                          {e.password || "123"}
                        </td>
                        <td className="py-2.5 px-4 font-sans font-semibold">{e.full_name}</td>
                        <td className="py-2.5 px-4 font-sans text-primary font-medium">
                          <div className="flex items-center gap-1.5">
                            <span>{e.position}</span>
                            {e.role_level >= 5 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                Super User
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-center font-bold">Lv.{e.role_level}</td>
                        <td className="py-2.5 px-4">{renderFkBadge(e.upline_id, "employees")}</td>
                        <td className="py-2.5 px-4">
                          {e.subordinate_ids.length === 0 ? (
                            <span className="text-[#8E94B7] text-[11px]">[] (Terbawah)</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1 max-w-[260px]">
                              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                {e.subordinate_ids.length} under:
                              </span>
                              {e.subordinate_ids.slice(0, 4).map((subId) => (
                                <React.Fragment key={subId}>
                                  {renderFkBadge(subId, "employees")}
                                </React.Fragment>
                              ))}
                              {e.subordinate_ids.length > 4 && (
                                <span
                                  className="text-[10px] text-[#747687] font-semibold"
                                  title={e.subordinate_ids
                                    .map((id) => `${id}: ${idTooltipMap[id] || ""}`)
                                    .join("\n")}
                                >
                                  +{e.subordinate_ids.length - 4} lagi
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{e.division_group}</td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{e.province}</td>
                        <td className="py-2.5 px-4 font-sans text-[#434655]">{e.area}</td>
                        <td className="py-2.5 px-4 text-right font-sans whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartEditRow("employees", e)}
                              className="px-2 py-0.5 rounded bg-[#f4f2ff] hover:bg-[#e6e6ff] text-primary text-[11px] font-semibold cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleRequestDeleteRows("employees", [e.doc_id], [`${e.doc_id} · ${e.full_name}`])
                              }
                              className="px-2 py-0.5 rounded bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold cursor-pointer"
                            >
                              Del
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </StickyHorizontalScroll>

          {/* Pagination Control Bar */}
          <div className="px-4 py-3 bg-[#fbf8ff] border-t border-[#e0e0fa] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[#434655] font-mono text-[11px]">
              <span>
                Menampilkan{" "}
                <strong className="text-[#181a2c]">
                  {activeTotalRows === 0 ? 0 : (currentPage - 1) * pageSize + 1}
                </strong>
                –
                <strong className="text-[#181a2c]">
                  {Math.min(currentPage * pageSize, activeTotalRows)}
                </strong>{" "}
                dari <strong className="text-[#181a2c]">{activeTotalRows.toLocaleString("id-ID")}</strong> baris
              </span>
              <span className="text-[#c0c2d4]">|</span>
              <label className="inline-flex items-center gap-1.5">
                <span>Per halaman:</span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value) || 50)}
                  className="h-7 px-2 rounded-lg bg-white border border-[#e0e0fa] font-mono text-[11px] font-bold text-[#181a2c] outline-none cursor-pointer"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </label>
            </div>

            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage(1)}
                className="h-7 px-2 rounded-lg bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title="Halaman pertama"
              >
                «
              </button>
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="h-7 px-2.5 rounded-lg bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Prev
              </button>
              <span className="px-2.5 py-1 rounded-lg bg-[#f4f2ff] border border-[#e0e0fa] text-primary font-bold">
                Hal {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 px-2.5 rounded-lg bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#181a2c] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Next
              </button>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(totalPages)}
                className="h-7 px-2 rounded-lg bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title="Halaman terakhir"
              >
                »
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modals for Add/Edit/Delete */}
      {partnerEditModal && setPartnerEditModal && handleEditPartnerSave && (
        <PartnerEditModal
          isOpen={partnerEditModal.isOpen}
          item={partnerEditModal.item}
          onClose={() => setPartnerEditModal({ isOpen: false, item: null })}
          onSave={handleEditPartnerSave}
          isSaving={isActionLoading}
          activeEmployees={myActiveSubordinates}
          allProvinces={availableProvinces}
          allCategories={allCategories}
          userData={userData}
          allGroups={availableGroups}
        />
      )}
      {partnerDeleteModal && setPartnerDeleteModal && handleDeletePartnerConfirm && (
        <PartnerDeleteModal
          isOpen={partnerDeleteModal.isOpen}
          onClose={() => setPartnerDeleteModal({ isOpen: false, item: null })}
          onConfirm={handleDeletePartnerConfirm}
          isProcessing={isActionLoading}
          itemName={partnerDeleteModal.item?.name}
        />
      )}
      {employeeEditModal && setEmployeeEditModal && handleEditEmployeeSave && (
        <EmployeeEditModal
          isOpen={employeeEditModal.isOpen}
          item={employeeEditModal.item}
          onClose={() => setEmployeeEditModal({ isOpen: false, item: null })}
          onSave={handleEditEmployeeSave}
          isSaving={isActionLoading}
          userData={userData}
          allProvinces={availableProvinces}
          accessRules={accessRules}
          allEmployees={employees}
        />
      )}
      {employeeDeleteModal && setEmployeeDeleteModal && handleDeleteEmployeeConfirm && (
        <EmployeeDeleteModal
          isOpen={employeeDeleteModal.isOpen}
          onClose={() => setEmployeeDeleteModal({ isOpen: false, item: null })}
          onConfirm={handleDeleteEmployeeConfirm}
          isProcessing={isActionLoading}
          itemName={employeeDeleteModal.item?.name}
        />
      )}

      {deleteConfirm && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#181a2c]/45 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#e0e0fa] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-red-50/80 border-b border-red-100 flex items-center gap-2.5">
              <span className="material-symbols-outlined text-red-600 text-[20px]">warning</span>
              <div>
                <h3 className="text-sm font-bold text-[#181a2c]">
                  Konfirmasi Hapus ({deleteConfirm.colKey})
                </h3>
                <p className="text-[11px] text-red-700">
                  {deleteConfirm.docIds.length} dokumen akan dihapus permanen dari Firebase Firestore.
                </p>
              </div>
            </div>
            <div className="p-5 space-y-3">
              <div className="max-h-40 overflow-y-auto rounded-xl bg-[#f9f8ff] border border-[#e0e0fa] p-3 font-mono text-[11px] text-[#181a2c] space-y-1">
                {deleteConfirm.labels.slice(0, 12).map((lbl, idx) => (
                  <div key={`${lbl}_${idx}`} className="truncate">
                    • {lbl}
                  </div>
                ))}
                {deleteConfirm.labels.length > 12 && (
                  <div className="text-[#747687] italic">
                    +{deleteConfirm.labels.length - 12} dokumen lainnya...
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={isDeletingRows}
                  onClick={() => setDeleteConfirm(null)}
                  className="h-9 px-4 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isDeletingRows}
                  onClick={handleConfirmDeleteRows}
                  className="h-9 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-60"
                >
                  <span className="material-symbols-outlined text-[15px]">delete</span>
                  {isDeletingRows ? "Menghapus..." : `Ya, Hapus (${deleteConfirm.docIds.length})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pasteModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#181a2c]/45 backdrop-blur-xs p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white border border-[#e0e0fa] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-emerald-50/90 border-b border-emerald-200 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <span className="material-symbols-outlined text-emerald-700 text-[20px]">
                  content_paste_go
                </span>
                <div>
                  <h3 className="text-sm font-bold text-[#181a2c]">
                    Paste Data Multi-Baris dari Excel ({activeCollection})
                  </h3>
                  <p className="text-[11px] text-emerald-800">
                    Copy beberapa baris/kolom dari Excel lalu tekan <strong>Ctrl+V</strong> /{" "}
                    <strong>Cmd+V</strong> di bawah ini (atau langsung paste di kolom input tabel).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="text-[#747687] hover:text-[#181a2c] text-sm font-bold cursor-pointer px-2 py-1"
              >
                ✕
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="rounded-xl bg-[#f9f8ff] border border-[#e0e0fa] px-3 py-2 text-[11px] font-mono text-[#434655]">
                <span className="font-bold text-[#181a2c]">Urutan Kolom ({activeCollection}): </span>
                {getOrderedEditableFields(activeCollection, "draft").slice(0, 8).join(" → ")}
                {getOrderedEditableFields(activeCollection, "draft").length > 8 ? " → ..." : ""}
              </div>
              <textarea
                rows={7}
                value={pasteModalText}
                onChange={(e) => setPasteModalText(e.target.value)}
                placeholder="Paste (Ctrl+V) baris-baris dari Excel di sini..."
                className="w-full rounded-xl border border-[#e0e0fa] focus:border-primary p-3 font-mono text-xs text-[#181a2c] outline-none"
                autoFocus
              />
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setPasteModalOpen(false);
                    setPasteModalText("");
                  }}
                  className="h-9 px-4 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleApplyPasteModal}
                  className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">playlist_add_check</span>
                  Masukkan ke Baris Tabel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {carryoverModalOpen && (
        <div className="fixed inset-0 z-[105] flex items-center justify-center bg-[#181a2c]/45 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-2xl bg-white border border-[#e0e0fa] shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-4 bg-violet-50/90 border-b border-violet-200 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="material-symbols-outlined text-violet-700 text-[20px] shrink-0">
                  content_copy
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#181a2c]">
                    Salin Saldo Bulan Sebelumnya (Carryover Admin)
                  </h3>
                  <p className="text-[11px] text-violet-800">
                    Menyalin saldo <strong>IDLE &gt; 0</strong> ke bulan tujuan dengan{" "}
                    <code>in: 0</code>, <code>pog: 0</code>, dan{" "}
                    <code>updated_by: admin</code>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isCarryingOver}
                onClick={() => setCarryoverModalOpen(false)}
                className="text-[#747687] hover:text-[#181a2c] text-sm font-bold cursor-pointer px-2 py-1 disabled:opacity-40"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-[#434655] mb-1">
                    Bulan Sumber (Saldo Diambil)
                  </label>
                  <select
                    value={carryoverSourceMonth}
                    disabled={isCarryingOver}
                    onChange={(e) => {
                      setCarryoverError(null);
                      setCarryoverSourceMonth(e.target.value as FiscalMonthKey);
                    }}
                    className="h-9 w-full rounded-xl border border-[#d6d8f5] bg-[#fafbff] px-3 font-mono text-xs font-bold text-[#181a2c] outline-none focus:border-violet-600 cursor-pointer"
                  >
                    {FISCAL_MONTH_COLS.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-[#434655] mb-1">
                    Bulan Tujuan (Diisi Admin)
                  </label>
                  <select
                    value={carryoverTargetMonth}
                    disabled={isCarryingOver}
                    onChange={(e) => {
                      const nextTarget = e.target.value as FiscalMonthKey;
                      setCarryoverError(null);
                      setCarryoverTargetMonth(nextTarget);
                      const targetIdx = FISCAL_MONTH_COLS.findIndex(
                        (m) => m.key === nextTarget,
                      );
                      if (targetIdx > 0) {
                        setCarryoverSourceMonth(FISCAL_MONTH_COLS[targetIdx - 1].key);
                      }
                    }}
                    className="h-9 w-full rounded-xl border border-violet-300 bg-violet-50/50 px-3 font-mono text-xs font-bold text-violet-900 outline-none focus:border-violet-600 cursor-pointer"
                  >
                    {FISCAL_MONTH_COLS.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {filteredLogs.length !== scopedLogsBase.length && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f9f8ff] border border-[#e0e0fa] px-3 py-2">
                  <span className="text-[11px] font-semibold text-[#434655]">
                    Cakupan Data:
                  </span>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={isCarryingOver}
                      onClick={() => setCarryoverScope("scoped")}
                      className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold cursor-pointer ${
                        carryoverScope === "scoped"
                          ? "bg-violet-700 text-white"
                          : "bg-white border border-[#e0e0fa] text-[#434655]"
                      }`}
                    >
                      Semua ({scopedLogsBase.length})
                    </button>
                    <button
                      type="button"
                      disabled={isCarryingOver}
                      onClick={() => setCarryoverScope("filtered")}
                      className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold cursor-pointer ${
                        carryoverScope === "filtered"
                          ? "bg-violet-700 text-white"
                          : "bg-white border border-[#e0e0fa] text-[#434655]"
                      }`}
                    >
                      Sesuai Filter Tabel ({filteredLogs.length})
                    </button>
                  </div>
                </div>
              )}

              {carryoverSourceMonth === carryoverTargetMonth ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
                  Bulan sumber dan bulan tujuan tidak boleh sama.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="rounded-xl border border-violet-200 bg-violet-50/70 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-violet-700">
                      Siap Disalin
                    </p>
                    <p className="text-lg font-bold font-mono text-[#181a2c] mt-0.5">
                      {carryoverPreview.eligibleItems.length} lot
                    </p>
                    <p className="text-[11px] font-mono text-violet-800">
                      {carryoverPreview.totalIdleKg.toLocaleString("id-ID")} Kg total
                    </p>
                  </div>

                  <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-teal-800">
                      Dilewati (Sudah Terisi)
                    </p>
                    <p className="text-lg font-bold font-mono text-[#181a2c] mt-0.5">
                      {carryoverPreview.skippedExistingCount} lot
                    </p>
                    <p className="text-[11px] font-mono text-teal-800">
                      {carryoverPreview.skippedSalesCount} sales ·{" "}
                      {carryoverPreview.skippedAdminCount} admin
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#e0e0fa] bg-[#fafbff] p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-[#646987]">
                      Dilewati (Saldo 0 / Kosong)
                    </p>
                    <p className="text-lg font-bold font-mono text-[#181a2c] mt-0.5">
                      {carryoverPreview.skippedZeroCount} lot
                    </p>
                    <p className="text-[11px] font-mono text-[#646987]">
                      Tidak perlu dibawa
                    </p>
                  </div>
                </div>
              )}

              {carryoverPreview.sampleRows.length > 0 && (
                <div className="rounded-xl border border-[#e0e0fa] bg-[#fafbff] overflow-hidden">
                  <div className="px-3 py-1.5 border-b border-[#e0e0fa] text-[10px] font-bold uppercase tracking-wide text-[#646987]">
                    Contoh Data yang Akan Disalin (Maks. 5 Baris)
                  </div>
                  <div className="divide-y divide-[#eff0fc]">
                    {carryoverPreview.sampleRows.map((s) => (
                      <div
                        key={s.doc_id}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-mono font-bold text-[#181a2c]">
                            {s.lot_no}
                          </span>{" "}
                          <span className="text-[#646987]">· {s.partner_name}</span>
                        </div>
                        <span className="font-mono font-bold text-violet-700 shrink-0">
                          {s.idleKg.toLocaleString("id-ID")} Kg →{" "}
                          {carryoverTargetMonth.toUpperCase()} (admin)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-[#f4f2ff]/60 border border-[#e0e0fa] px-3 py-2 text-[11px] text-[#434655] leading-relaxed">
                Status sel bulan <strong>{carryoverTargetMonth.toUpperCase()}</strong> akan
                ditandai <strong>admin</strong> sehingga belum dihitung sebagai kunjungan
                sales. Begitu sales menginput atau mengonfirmasi stok lot tersebut,{" "}
                <code>updated_by</code> otomatis berubah menjadi <strong>sales</strong>.
              </div>

              {carryoverError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                  {carryoverError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={isCarryingOver}
                  onClick={() => setCarryoverModalOpen(false)}
                  className="h-9 px-4 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={
                    isCarryingOver ||
                    carryoverSourceMonth === carryoverTargetMonth ||
                    carryoverPreview.eligibleItems.length === 0
                  }
                  onClick={handleConfirmCarryover}
                  className="h-9 px-4 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold cursor-pointer disabled:opacity-45 flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    content_copy
                  </span>
                  {isCarryingOver
                    ? "Menyalin ke Firestore..."
                    : `Salin ${carryoverPreview.eligibleItems.length} Lot ke ${carryoverTargetMonth.toUpperCase()}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {weekConfigModalOpen && (
        <div className="fixed inset-0 z-[106] flex items-center justify-center bg-[#181a2c]/45 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-white border border-[#e0e0fa] shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-4 bg-sky-50/90 border-b border-sky-200 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="material-symbols-outlined text-sky-700 text-[20px] shrink-0">
                  date_range
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#181a2c]">
                    Pengaturan Rentang 4 Minggu Manual (W1–W4)
                  </h3>
                  <p className="text-[11px] text-sky-900">
                    Tentukan tanggal mulai &amp; selesai per minggu. Setiap bulan tepat memiliki 4 minggu (boleh lebih dari 7 hari per minggu).
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSavingWeekConfig}
                onClick={() => setWeekConfigModalOpen(false)}
                className="text-[#747687] hover:text-[#181a2c] text-sm font-bold cursor-pointer px-2 py-1 disabled:opacity-40"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-[#434655] mb-1">
                    Crop Year
                  </label>
                  <select
                    value={weekConfigCropYear}
                    disabled={isSavingWeekConfig}
                    onChange={(e) => handleChangeWeekConfigCropYear(e.target.value)}
                    className="h-9 w-full rounded-xl border border-[#d6d8f5] bg-[#fafbff] px-3 font-mono text-xs font-bold text-[#181a2c] outline-none focus:border-sky-600 cursor-pointer"
                  >
                    {Array.from(new Set([...opnameCropYearOptions, "FY2026", "FY2027"])).map((cy) => (
                      <option key={cy} value={cy}>
                        {cy}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-[#434655] mb-1">
                    Pilih Bulan
                  </label>
                  <select
                    value={weekConfigSelectedMonth}
                    disabled={isSavingWeekConfig}
                    onChange={(e) => {
                      setWeekConfigError(null);
                      setWeekConfigSelectedMonth(e.target.value as FiscalMonthKey);
                    }}
                    className="h-9 w-full rounded-xl border border-sky-300 bg-sky-50/50 px-3 font-mono text-xs font-bold text-sky-950 outline-none focus:border-sky-600 cursor-pointer"
                  >
                    {FISCAL_MONTH_COLS.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.key.toUpperCase()} ({getFiscalPeriodForMonth(m.key, weekConfigCropYear)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="rounded-xl border border-[#e0e0fa] overflow-hidden">
                <div className="px-4 py-2.5 bg-[#f8f7ff] border-b border-[#e0e0fa] flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#181a2c] font-mono">
                    {weekConfigSelectedMonth.toUpperCase()} ·{" "}
                    {getFiscalPeriodForMonth(weekConfigSelectedMonth, weekConfigCropYear)} (4 Minggu)
                  </span>
                  <button
                    type="button"
                    disabled={isSavingWeekConfig}
                    onClick={() => handleResetWeekMonthDefault(weekConfigSelectedMonth)}
                    className="text-[11px] font-semibold text-sky-700 hover:text-sky-900 hover:underline cursor-pointer"
                  >
                    Reset Default Bulan Ini
                  </button>
                </div>

                <div className="divide-y divide-[#eff0fc]">
                  {WEEK_KEYS.map((wk, idx) => {
                    const range = weekConfigDraft.months[weekConfigSelectedMonth]?.[wk] || {
                      start: "",
                      end: "",
                    };
                    const daysCount = getWeekRangeDayCount(range);
                    const isInvalidRange = Boolean(range.start && range.end && range.end < range.start);
                    return (
                      <div
                        key={wk}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white"
                      >
                        <div className="min-w-[140px]">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-md bg-sky-100 text-sky-900 font-mono text-xs font-bold uppercase">
                              {wk}
                            </span>
                            <span className="text-xs font-semibold text-[#181a2c]">
                              Minggu {idx + 1}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#747687] mt-0.5 font-mono">
                            {isInvalidRange ? (
                              <span className="text-red-600 font-bold">Tanggal tidak valid</span>
                            ) : daysCount > 0 ? (
                              <span>
                                {formatWeekRangeShort(range)} ({daysCount} hari)
                              </span>
                            ) : (
                              "Pilih rentang"
                            )}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-[#747687] mb-0.5">
                              Dari Tanggal
                            </label>
                            <input
                              type="date"
                              value={range.start}
                              disabled={isSavingWeekConfig}
                              onChange={(e) =>
                                handleUpdateWeekRangeField(
                                  weekConfigSelectedMonth,
                                  wk,
                                  "start",
                                  e.target.value,
                                )
                              }
                              className="h-8 rounded-lg border border-[#d6d8f5] bg-[#fafbff] px-2.5 font-mono text-xs text-[#181a2c] outline-none focus:border-sky-600"
                            />
                          </div>
                          <span className="text-xs font-bold text-[#747687] pt-4">→</span>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-[#747687] mb-0.5">
                              Sampai Tanggal
                            </label>
                            <input
                              type="date"
                              value={range.end}
                              disabled={isSavingWeekConfig}
                              onChange={(e) =>
                                handleUpdateWeekRangeField(
                                  weekConfigSelectedMonth,
                                  wk,
                                  "end",
                                  e.target.value,
                                )
                              }
                              className="h-8 rounded-lg border border-[#d6d8f5] bg-[#fafbff] px-2.5 font-mono text-xs text-[#181a2c] outline-none focus:border-sky-600"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl bg-[#f4f2ff]/60 border border-[#e0e0fa] px-3 py-2 text-[11px] text-[#434655] leading-relaxed">
                Contoh: Jika bulan memiliki 31 hari, Anda dapat mengatur <strong>W4</strong> menjadi tanggal{" "}
                <strong>22 s/d 31 (10 hari)</strong>, atau mengatur tanggal lintas bulan sesuai jadwal cut-off tim.
                Sales tetap melihat hanya <strong>4 minggu (W1–W4)</strong> per bulan.
              </div>

              {weekConfigError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">
                  {weekConfigError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={isSavingWeekConfig}
                  onClick={handleResetWeekYearDefault}
                  className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Reset Default 1 Tahun
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isSavingWeekConfig}
                    onClick={() => setWeekConfigModalOpen(false)}
                    className="h-9 px-4 rounded-xl bg-white border border-[#e0e0fa] hover:bg-[#f4f2ff] text-[#434655] text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={isSavingWeekConfig}
                    onClick={handleSaveWeekConfig}
                    className="h-9 px-4 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold cursor-pointer disabled:opacity-45 flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[15px]">save</span>
                    {isSavingWeekConfig ? "Menyimpan..." : "Simpan Jadwal Minggu"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Column Header Modal: Sort, Search & Data Unique */}
      {headerModal && (() => {
        const { colKey, field, label } = headerModal;
        const searchVal = getColumnSearch(colKey, field);
        const searchLower = searchVal.trim().toLowerCase();
        const selectedArr = getColumnUniqueSelected(colKey, field);
        const allOptionValues = headerModalUniqueEntries.map((u) => u.value);
        const visibleUniqueEntries = searchLower
          ? headerModalUniqueEntries.filter(
              (u) =>
                u.value.toLowerCase().includes(searchLower) ||
                u.subLabel.toLowerCase().includes(searchLower),
            )
          : headerModalUniqueEntries;
        const isCurrentAsc = sortConfig.field === field && sortConfig.dir === "asc";
        const isCurrentDesc = sortConfig.field === field && sortConfig.dir === "desc";
        const selectedSet = selectedArr === undefined ? null : new Set(selectedArr);

        return (
          <div
            className="fixed inset-0 z-[110] flex items-center justify-center bg-[#181a2c]/45 backdrop-blur-xs p-4"
            onClick={() => setHeaderModal(null)}
          >
            <div
              className="w-full max-w-md rounded-2xl bg-white border border-[#e0e0fa] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
              onClick={(ev) => ev.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="px-5 py-3.5 bg-[#f4f2ff] border-b border-[#e0e0fa] flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-mono uppercase tracking-wider text-[#747687] font-semibold">
                    Kolom · {colKey}
                  </p>
                  <h3 className="text-sm font-bold text-[#181a2c] font-mono truncate">
                    {label}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setHeaderModal(null)}
                  className="size-7 rounded-lg bg-white border border-[#e0e0fa] hover:bg-[#edecff] text-[#434655] flex items-center justify-center cursor-pointer text-xs font-bold shrink-0"
                >
                  ✕
                </button>
              </div>

              <div className="p-4 space-y-4 overflow-y-auto flex-1">
                {/* 1. Sort Controls */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    Urutkan (Sort)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSortConfig({ field, dir: "asc" })}
                      className={`h-9 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                        isCurrentAsc
                          ? "bg-[#154be2] text-white border-[#154be2] shadow-sm"
                          : "bg-white text-[#181a2c] border-[#e0e0fa] hover:bg-[#f4f2ff]"
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]">arrow_upward</span>
                      Sort A → Z
                    </button>
                    <button
                      type="button"
                      onClick={() => setSortConfig({ field, dir: "desc" })}
                      className={`h-9 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                        isCurrentDesc
                          ? "bg-[#154be2] text-white border-[#154be2] shadow-sm"
                          : "bg-white text-[#181a2c] border-[#e0e0fa] hover:bg-[#f4f2ff]"
                      }`}
                    >
                      <span className="material-symbols-outlined text-[16px]">arrow_downward</span>
                      Sort Z → A
                    </button>
                  </div>
                </div>

                {/* 2. Search Input */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                    Cari (Search)
                  </p>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[#8E94B7] text-[16px]">
                      search
                    </span>
                    <input
                      type="text"
                      value={searchVal}
                      onChange={(e) => setColumnSearch(colKey, field, e.target.value)}
                      placeholder={`Cari nilai atau nama di kolom ${label}...`}
                      autoFocus
                      className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#f9f8ff] border border-[#e0e0fa] focus:bg-white focus:border-primary font-mono text-xs text-[#181a2c] outline-none"
                    />
                    {searchVal && (
                      <button
                        type="button"
                        onClick={() => setColumnSearch(colKey, field, "")}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8E94B7] hover:text-[#181a2c] text-xs cursor-pointer"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                {/* 3. Unique Data Checklist */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-bold text-[#434655] uppercase tracking-wider">
                      Data Unique ({visibleUniqueEntries.length} / {headerModalUniqueEntries.length})
                    </p>
                    <div className="flex items-center gap-2 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setColumnUniqueAll(colKey, field)}
                        className="text-primary hover:underline cursor-pointer"
                      >
                        Pilih Semua
                      </button>
                      <span className="text-[#c0c2d4]">·</span>
                      <button
                        type="button"
                        onClick={() => clearColumnUniqueAll(colKey, field)}
                        className="text-red-600 hover:underline cursor-pointer"
                      >
                        Kosongkan
                      </button>
                    </div>
                  </div>

                  <div className="max-h-56 overflow-y-auto rounded-xl border border-[#e0e0fa] bg-[#f9f8ff] divide-y divide-[#efeffd]">
                    {visibleUniqueEntries.length === 0 ? (
                      <div className="p-4 text-center text-xs text-[#747687]">
                        Tidak ada data unique yang cocok dengan pencarian.
                      </div>
                    ) : (
                      visibleUniqueEntries.map((item) => {
                        const checked = selectedSet === null ? true : selectedSet.has(item.value);
                        return (
                          <label
                            key={item.value}
                            className="flex items-center justify-between gap-2.5 px-3 py-2 hover:bg-white cursor-pointer transition-colors"
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  toggleColumnUniqueValue(colKey, field, item.value, allOptionValues)
                                }
                                className="cursor-pointer accent-[#154be2] shrink-0"
                              />
                              <span className="min-w-0">
                                <span className="block font-mono text-xs font-semibold text-[#181a2c] truncate">
                                  {item.value}
                                </span>
                                {item.subLabel && (
                                  <span className="block font-sans text-[11px] text-[#747687] truncate">
                                    {item.subLabel}
                                  </span>
                                )}
                              </span>
                            </span>
                            <span className="text-[10px] font-mono font-bold text-[#747687] bg-white border border-[#e0e0fa] px-1.5 py-0.5 rounded-md shrink-0">
                              {item.count}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3 bg-[#f9f8ff] border-t border-[#e0e0fa] flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setColumnSearch(colKey, field, "");
                    setColumnUniqueAll(colKey, field);
                  }}
                  className="h-9 px-3 rounded-xl bg-white border border-[#e0e0fa] hover:bg-red-50 hover:text-red-700 text-[#434655] text-xs font-semibold cursor-pointer"
                >
                  Reset Filter Kolom
                </button>
                <button
                  type="button"
                  onClick={() => setHeaderModal(null)}
                  className="h-9 px-4 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-xs font-bold cursor-pointer"
                >
                  Terapkan
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Click Tooltip for IDs (shows Name & Details when ID is clicked) */}
      {activeIdTooltip && (
        <>
          <div
            className="fixed inset-0 z-[115]"
            onClick={() => setActiveIdTooltip(null)}
          />
          <div
            className="fixed z-[120] w-[280px] rounded-xl bg-[#181a2c] text-white shadow-2xl border border-white/15 p-3 space-y-1.5 animate-in fade-in duration-150"
            style={{
              left: `${activeIdTooltip.x}px`,
              top: `${activeIdTooltip.y}px`,
              transform: activeIdTooltip.placeAbove ? "translateY(-100%)" : undefined,
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="inline-block font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/15 text-cyan-200 mb-1">
                  {activeIdTooltip.id}
                </span>
                <p className="text-xs font-bold text-white leading-snug break-words">
                  {activeIdTooltip.name}
                </p>
                {activeIdTooltip.detail && (
                  <p className="text-[11px] text-[#c7cbe3] mt-0.5 leading-snug break-words">
                    {activeIdTooltip.detail}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActiveIdTooltip(null)}
                className="text-white/70 hover:text-white text-xs font-bold px-1 cursor-pointer shrink-0"
              >
                ✕
              </button>
            </div>
            {activeIdTooltip.targetCol && activeIdTooltip.targetCol !== activeCollection && (
              <div className="pt-1 border-t border-white/10 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const { targetCol, id } = activeIdTooltip;
                    if (targetCol) {
                      handleSelectCollection(targetCol);
                      setTempSearchQuery(id);
                    }
                    setActiveIdTooltip(null);
                  }}
                  className="text-[10px] font-mono font-bold text-cyan-300 hover:text-cyan-200 cursor-pointer flex items-center gap-1"
                >
                  Buka di {activeIdTooltip.targetCol} →
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default TempTab;

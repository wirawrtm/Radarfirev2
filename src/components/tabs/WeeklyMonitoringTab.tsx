import React, { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import * as XLSX from "xlsx";
import {
  CROP_OPTIONS,
  CROP_YEAR_MONTH_LABELS,
  INDO_MONTHS_FULL,
  MONTH_KEYS,
  resolveMonthIdxFromFilter,
} from "../../utils/constants";
import {
  checkCropMatch,
  cleanForMatch,
  formatOverviewVal,
  getValidCategory,
  matchNames,
  safeParseFloat,
} from "../../utils/formatters";
import {
  computeCellEndingStock,
  FISCAL_MONTH_COLS,
  formatWeekRangeShort,
  getFiscalPeriodForMonth,
  getTodayIsoLocal,
  getWeekRangeDayCount,
  getWeekRangesForMonth,
  sanitizeWeeksMap,
  WEEK_KEYS,
  type FiscalMonthKey,
  type WeekConfigFsDoc,
  type WeekKey,
  type WeeklyOpnameCell,
} from "../../utils/firestoreNormalization";
import { getFromRecord, getResolvedPic } from "../../utils/hierarchy";
import { StickyHorizontalScroll } from "../common/StickyHorizontalScroll";

export interface WeeklyMonitoringTabProps {
  scopedRawWorkingData: any[];
  myKiosks: any[];
  allKiosks: any[];
  isBusinessAnalyst: boolean;
  teamMembers: string[];
  teamAreas: Record<string, string>;
  teamPositions: Record<string, string>;
  employees: any[];
  activeWeekConfig: WeekConfigFsDoc;
  effectiveInputMonthKey: FiscalMonthKey;
  effectiveInputWeekKey: WeekKey;
  filterBelowMonth: string;
  setFilterBelowMonth: (v: string) => void;
  filterBelowCrop: string;
  setFilterBelowCrop: (v: string) => void;
  overviewUseMt: boolean;
  workingCategoryMap: Record<string, string>;
  normalizeName: (name: string) => string;
  userData: any;
  onSelectPartnerForInput?: (partnerName: string, targetWeekKey?: WeekKey, targetDateIso?: string) => void;
}

type WeekFilterKey = "all" | WeekKey;
type DetailViewMode = "kiosk" | "lot";
type VisitStatusFilter = "all" | "visited" | "unvisited";
type ChartMetricMode = "volume" | "compliance";

interface WeekBreakdown {
  hasData: boolean;
  inKg: number;
  pogKg: number;
  idleKg: number;
  openingKg: number;
  endingKg: number;
  visitDate: string;
  updatedBy: string;
}

interface LotWeeklyItem {
  rowKey: string;
  partnerKey: string;
  partnerId: string | null;
  kiosk: string;
  category: string;
  pic: string;
  area: string;
  crops: string;
  lot: string;
  hybrid: string;
  aging: string;
  monthOpeningKg: number;
  hasWeeklyAny: boolean;
  hasMonthlyOnly: boolean;
  monthlyInKg: number;
  monthlyPogKg: number;
  monthlyIdleKg: number;
  monthlyEndingKg: number;
  totalWeeklyInKg: number;
  totalWeeklyPogKg: number;
  latestIdleKg: number;
  latestEndingKg: number;
  latestVisitDate: string;
  latestUpdatedBy: string;
  weeks: Record<WeekKey, WeekBreakdown>;
}

interface KioskWeeklySummary {
  partnerKey: string;
  partnerId: string | null;
  kiosk: string;
  category: string;
  pic: string;
  area: string;
  cropsSet: string[];
  lotCount: number;
  monthOpeningKg: number;
  hasWeeklyAny: boolean;
  hasMonthlyOnlyAny: boolean;
  totalInKg: number;
  totalPogKg: number;
  endingKg: number;
  idleKg: number;
  latestVisitDate: string;
  weeks: Record<
    WeekKey,
    {
      visited: boolean;
      lotCount: number;
      inKg: number;
      pogKg: number;
      idleKg: number;
      endingKg: number;
      visitDate: string;
    }
  >;
  lots: LotWeeklyItem[];
}

function fmtMetric(kg: number, useMt: boolean): string {
  const res = formatOverviewVal(kg, useMt);
  return `${res.valueStr} ${res.unit}`;
}

function fmtShortVisitDate(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "-";
  const [, mm, dd] = isoDate.split("-");
  const mNames = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Ags", "Sep", "Okt", "Nov", "Des"];
  return `${dd} ${mNames[(Number(mm) || 1) - 1] || mm}`;
}

function toChartUnit(kg: number, useMt: boolean): number {
  return Number((useMt ? kg / 1000 : kg).toFixed(2));
}

function getMonthLabelFromKey(monthKey: FiscalMonthKey, cropYear = "FY2026"): string {
  const calIdx = MONTH_KEYS.indexOf(monthKey);
  const fullMonth = calIdx >= 0 ? INDO_MONTHS_FULL[calIdx] : monthKey.toUpperCase();
  const period = getFiscalPeriodForMonth(monthKey, cropYear);
  const year = period.split("-")[0] || "2026";
  return `${fullMonth} ${year}`;
}

export default function WeeklyMonitoringTab({
  scopedRawWorkingData,
  myKiosks,
  allKiosks,
  isBusinessAnalyst,
  teamMembers,
  teamAreas,
  employees,
  activeWeekConfig,
  effectiveInputMonthKey,
  effectiveInputWeekKey,
  filterBelowMonth,
  setFilterBelowMonth,
  filterBelowCrop,
  setFilterBelowCrop,
  overviewUseMt,
  workingCategoryMap,
  normalizeName,
  userData,
  onSelectPartnerForInput,
}: WeeklyMonitoringTabProps) {
  const activeMonthKey = useMemo<FiscalMonthKey>(() => {
    if (filterBelowMonth && filterBelowMonth !== "All") {
      const idx = resolveMonthIdxFromFilter(filterBelowMonth);
      if (idx !== -1 && MONTH_KEYS[idx]) {
        return MONTH_KEYS[idx] as FiscalMonthKey;
      }
    }
    return effectiveInputMonthKey;
  }, [filterBelowMonth, effectiveInputMonthKey]);

  const activeMonthLabel = useMemo(
    () => getMonthLabelFromKey(activeMonthKey, activeWeekConfig?.crop_year || "FY2026"),
    [activeMonthKey, activeWeekConfig?.crop_year],
  );

  const weekRanges = useMemo(
    () => getWeekRangesForMonth(activeMonthKey, activeWeekConfig),
    [activeMonthKey, activeWeekConfig],
  );

  const [selectedWeek, setSelectedWeek] = useState<WeekFilterKey>("all");
  const [viewMode, setViewMode] = useState<DetailViewMode>("kiosk");
  const [visitStatusFilter, setVisitStatusFilter] = useState<VisitStatusFilter>("all");
  const [chartMode, setChartMode] = useState<ChartMetricMode>("volume");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPicFilter, setSelectedPicFilter] = useState("All");
  const [selectedAreaFilter, setSelectedAreaFilter] = useState("All");
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState("All");
  const [expandedKiosks, setExpandedKiosks] = useState<Record<string, boolean>>({});
  const [localUseMt, setLocalUseMt] = useState<boolean>(overviewUseMt);

  const fiscalMonthOptions = useMemo(() => {
    const cy = activeWeekConfig?.crop_year || "FY2026";
    return FISCAL_MONTH_COLS.map((m) => {
      const label = getMonthLabelFromKey(m.key, cy);
      const matchingGlobal =
        CROP_YEAR_MONTH_LABELS.find(
          (gl) => resolveMonthIdxFromFilter(gl) === MONTH_KEYS.indexOf(m.key),
        ) || label;
      return { key: m.key, label, globalLabel: matchingGlobal };
    });
  }, [activeWeekConfig?.crop_year]);

  const baseLotItems = useMemo<LotWeeklyItem[]>(() => {
    const scopedKiosks = isBusinessAnalyst ? allKiosks : myKiosks;
    const empById: Record<string, any> = {};
    (employees || []).forEach((e) => {
      if (e.doc_id) empById[String(e.doc_id)] = e;
    });

    const kiosksMapById: Record<string, any> = {};
    const kiosksMapByClean: Record<string, any> = {};
    scopedKiosks.forEach((k) => {
      if (k.doc_id) kiosksMapById[String(k.doc_id)] = k;
      if (k.id) kiosksMapById[String(k.id)] = k;
      const ck = cleanForMatch(k.name);
      if (ck && !kiosksMapByClean[ck]) kiosksMapByClean[ck] = k;
    });

    const targetMonthPos = FISCAL_MONTH_COLS.findIndex((m) => m.key === activeMonthKey);
    const dedupMap = new Map<string, any>();

    (scopedRawWorkingData || []).forEach((d) => {
      const pKey = d.partner_id ? String(d.partner_id) : cleanForMatch(d.kiosk);
      const lotKey = String(d.lot || "").trim().toUpperCase();
      if (!pKey || !lotKey) return;
      const rk = `${pKey}__${lotKey}`;
      if (!dedupMap.has(rk)) {
        dedupMap.set(rk, d);
      } else {
        const existing = dedupMap.get(rk);
        const curHasWeeks = Boolean(d[`weeks_${activeMonthKey}`]);
        const prevHasWeeks = Boolean(existing[`weeks_${activeMonthKey}`]);
        if (curHasWeeks && !prevHasWeeks) {
          dedupMap.set(rk, d);
        }
      }
    });

    const items: LotWeeklyItem[] = [];

    dedupMap.forEach((d, rowKey) => {
      const cleanKName = cleanForMatch(d.kiosk);
      const kInfo =
        (d.partner_id ? kiosksMapById[String(d.partner_id)] : undefined) ||
        kiosksMapByClean[cleanKName] ||
        scopedKiosks.find((k) => matchNames(k.name, d.kiosk)) ||
        {};

      const empByChecker = d.checker_id ? empById[String(d.checker_id)] : undefined;
      const pic = normalizeName(
        empByChecker?.name ||
          getResolvedPic(d.kiosk, kInfo.pic, d.user, d.lot, d.pic),
      );
      const area =
        (empByChecker?.area && empByChecker.area !== "-" ? empByChecker.area : "") ||
        getFromRecord<string>(teamAreas, pic) ||
        (d.area && d.area !== "-" ? d.area : "") ||
        kInfo.area ||
        userData?.area ||
        "-";
      const category = getValidCategory(
        d.category,
        kInfo.category,
        d.kiosk,
        workingCategoryMap,
      );
      const crops =
        d.crops && String(d.crops).trim() !== "" ? String(d.crops).trim() : "Belum Terpetakan";

      if (filterBelowCrop && filterBelowCrop !== "All" && !checkCropMatch(crops, filterBelowCrop)) {
        return;
      }

      // Compute opening stock prior to activeMonthKey
      let priorOpening = 0;
      let hasPrior = false;
      for (let i = 0; i < targetMonthPos; i++) {
        const pm = FISCAL_MONTH_COLS[i].key;
        if (d[`has_${pm}`]) {
          priorOpening = safeParseFloat(d[pm]);
          hasPrior = true;
        }
      }

      const hasMonthCell = Boolean(d[`has_${activeMonthKey}`]);
      const monthlyInKg = hasMonthCell ? safeParseFloat(d[`in_${activeMonthKey}`]) : 0;
      const monthlyPogKg = hasMonthCell ? safeParseFloat(d[`pog_${activeMonthKey}`]) : 0;
      const monthlyIdleRaw =
        hasMonthCell && d[`idle_raw_${activeMonthKey}`] !== undefined
          ? safeParseFloat(d[`idle_raw_${activeMonthKey}`])
          : Number((priorOpening - monthlyPogKg).toFixed(4));
      const monthlyEndingKg = hasMonthCell ? safeParseFloat(d[activeMonthKey]) : priorOpening;

      // Handle initial carryover-only April import (in = 0, pog = 0, idle > 0)
      const effectiveMonthOpening =
        !hasPrior && hasMonthCell && monthlyInKg === 0 && monthlyPogKg === 0 && monthlyIdleRaw > 0
          ? monthlyIdleRaw
          : priorOpening;

      const rawWeeks = sanitizeWeeksMap(d[`weeks_${activeMonthKey}`]);
      const hasWeeklyAny = Boolean(rawWeeks && Object.keys(rawWeeks).length > 0);
      const hasMonthlyOnly = Boolean(
        hasMonthCell && !hasWeeklyAny && (monthlyInKg > 0 || monthlyPogKg > 0 || monthlyEndingKg > 0),
      );

      // Skip totally empty lots with zero balance & zero movement before/during this month
      if (
        effectiveMonthOpening === 0 &&
        !hasMonthCell &&
        !hasWeeklyAny
      ) {
        return;
      }

      const weekMap = {} as Record<WeekKey, WeekBreakdown>;
      let runningWeekBal = effectiveMonthOpening;
      let totalWeeklyInKg = 0;
      let totalWeeklyPogKg = 0;
      let latestIdleKg = effectiveMonthOpening;
      let latestEndingKg = effectiveMonthOpening;
      let latestVisitDate = "";
      let latestUpdatedBy = String(d[`upd_${activeMonthKey}`] || "");

      WEEK_KEYS.forEach((wk) => {
        const wc: WeeklyOpnameCell | undefined = rawWeeks?.[wk];
        if (wc) {
          const wIn = safeParseFloat(wc.in);
          const wPog = safeParseFloat(wc.pog);
          const wIdle = safeParseFloat(wc.idle);
          const wOpen = runningWeekBal;
          const wEnd = computeCellEndingStock(wc, runningWeekBal, { isWeekly: true });
          runningWeekBal = wEnd;
          totalWeeklyInKg += wIn;
          totalWeeklyPogKg += wPog;
          latestIdleKg = wIdle;
          latestEndingKg = wEnd;
          if (wc.visit_date && (!latestVisitDate || wc.visit_date >= latestVisitDate)) {
            latestVisitDate = wc.visit_date;
          }
          if (wc.updated_by) {
            latestUpdatedBy = wc.updated_by;
          }
          weekMap[wk] = {
            hasData: true,
            inKg: wIn,
            pogKg: wPog,
            idleKg: wIdle,
            openingKg: wOpen,
            endingKg: wEnd,
            visitDate: wc.visit_date || "",
            updatedBy: wc.updated_by || "sales",
          };
        } else {
          weekMap[wk] = {
            hasData: false,
            inKg: 0,
            pogKg: 0,
            idleKg: latestIdleKg,
            openingKg: runningWeekBal,
            endingKg: runningWeekBal,
            visitDate: "",
            updatedBy: "",
          };
        }
      });

      if (!hasWeeklyAny && hasMonthCell) {
        latestEndingKg = monthlyEndingKg;
        latestIdleKg = monthlyIdleRaw;
      }

      const partnerKey = d.partner_id
        ? String(d.partner_id)
        : cleanForMatch(kInfo.name || d.kiosk);

      items.push({
        rowKey,
        partnerKey,
        partnerId: d.partner_id || kInfo.doc_id || null,
        kiosk: kInfo.name || d.kiosk,
        category,
        pic,
        area: String(area || "-").trim(),
        crops,
        lot: String(d.lot || "").trim().toUpperCase(),
        hybrid: String(d.hybrid || "Belum Terpetakan").trim(),
        aging: String(d.aging || "-"),
        monthOpeningKg: effectiveMonthOpening,
        hasWeeklyAny,
        hasMonthlyOnly,
        monthlyInKg,
        monthlyPogKg,
        monthlyIdleKg: monthlyIdleRaw,
        monthlyEndingKg,
        totalWeeklyInKg: Number(totalWeeklyInKg.toFixed(4)),
        totalWeeklyPogKg: Number(totalWeeklyPogKg.toFixed(4)),
        latestIdleKg: Number(latestIdleKg.toFixed(4)),
        latestEndingKg: Number(latestEndingKg.toFixed(4)),
        latestVisitDate,
        latestUpdatedBy,
        weeks: weekMap,
      });
    });

    return items;
  }, [
    scopedRawWorkingData,
    isBusinessAnalyst,
    allKiosks,
    myKiosks,
    employees,
    activeMonthKey,
    filterBelowCrop,
    teamAreas,
    userData?.area,
    workingCategoryMap,
    normalizeName,
  ]);

  // Also include active scoped kiosks that have 0 active lots yet so compliance reflects all target kiosks!
  const allScopedKiosksBase = useMemo<KioskWeeklySummary[]>(() => {
    const scopedKiosks = isBusinessAnalyst ? allKiosks : myKiosks;
    const kioskMap = new Map<string, KioskWeeklySummary>();

    const makeEmptyWeeks = (): KioskWeeklySummary["weeks"] => ({
      w1: { visited: false, lotCount: 0, inKg: 0, pogKg: 0, idleKg: 0, endingKg: 0, visitDate: "" },
      w2: { visited: false, lotCount: 0, inKg: 0, pogKg: 0, idleKg: 0, endingKg: 0, visitDate: "" },
      w3: { visited: false, lotCount: 0, inKg: 0, pogKg: 0, idleKg: 0, endingKg: 0, visitDate: "" },
      w4: { visited: false, lotCount: 0, inKg: 0, pogKg: 0, idleKg: 0, endingKg: 0, visitDate: "" },
    });

    scopedKiosks.forEach((k) => {
      if (filterBelowCrop && filterBelowCrop !== "All" && k.division && !checkCropMatch(k.division, filterBelowCrop)) {
        return;
      }
      const pKey = k.doc_id || k.id ? String(k.doc_id || k.id) : cleanForMatch(k.name);
      if (!pKey || kioskMap.has(pKey)) return;
      const pic = normalizeName(k.pic || "-");
      const area =
        (k.area && k.area !== "-" ? k.area : "") ||
        getFromRecord<string>(teamAreas, pic) ||
        "-";
      kioskMap.set(pKey, {
        partnerKey: pKey,
        partnerId: k.doc_id || k.id || null,
        kiosk: k.name,
        category: getValidCategory(k.category, undefined, k.name, workingCategoryMap),
        pic,
        area: String(area || "-").trim(),
        cropsSet: k.division ? [String(k.division)] : [],
        lotCount: 0,
        monthOpeningKg: 0,
        hasWeeklyAny: false,
        hasMonthlyOnlyAny: false,
        totalInKg: 0,
        totalPogKg: 0,
        endingKg: 0,
        idleKg: 0,
        latestVisitDate: "",
        weeks: makeEmptyWeeks(),
        lots: [],
      });
    });

    baseLotItems.forEach((lot) => {
      let entry = kioskMap.get(lot.partnerKey);
      if (!entry) {
        entry = {
          partnerKey: lot.partnerKey,
          partnerId: lot.partnerId,
          kiosk: lot.kiosk,
          category: lot.category,
          pic: lot.pic,
          area: lot.area,
          cropsSet: [lot.crops],
          lotCount: 0,
          monthOpeningKg: 0,
          hasWeeklyAny: false,
          hasMonthlyOnlyAny: false,
          totalInKg: 0,
          totalPogKg: 0,
          endingKg: 0,
          idleKg: 0,
          latestVisitDate: "",
          weeks: makeEmptyWeeks(),
          lots: [],
        };
        kioskMap.set(lot.partnerKey, entry);
      }

      entry.lots.push(lot);
      entry.lotCount += 1;
      entry.monthOpeningKg += lot.monthOpeningKg;
      if (lot.hasWeeklyAny) entry.hasWeeklyAny = true;
      if (lot.hasMonthlyOnly) entry.hasMonthlyOnlyAny = true;
      if (!entry.cropsSet.includes(lot.crops)) entry.cropsSet.push(lot.crops);

      // Sum weekly or monthly metrics into kiosk summary
      entry.totalInKg += lot.hasWeeklyAny ? lot.totalWeeklyInKg : 0;
      entry.totalPogKg += lot.hasWeeklyAny ? lot.totalWeeklyPogKg : 0;
      entry.endingKg += lot.latestEndingKg;
      entry.idleKg += lot.latestIdleKg;
      if (lot.latestVisitDate && (!entry.latestVisitDate || lot.latestVisitDate >= entry.latestVisitDate)) {
        entry.latestVisitDate = lot.latestVisitDate;
      }

      WEEK_KEYS.forEach((wk) => {
        const lw = lot.weeks[wk];
        const kw = entry!.weeks[wk];
        if (lw.hasData) {
          kw.visited = true;
          kw.lotCount += 1;
          kw.inKg += lw.inKg;
          kw.pogKg += lw.pogKg;
          kw.idleKg += lw.idleKg;
          kw.endingKg += lw.endingKg;
          if (lw.visitDate && (!kw.visitDate || lw.visitDate >= kw.visitDate)) {
            kw.visitDate = lw.visitDate;
          }
        } else {
          // Carry forward balance to unvisited week snapshot for accurate ending inventory
          kw.endingKg += lw.endingKg;
          kw.idleKg += lw.idleKg;
        }
      });
    });

    return Array.from(kioskMap.values()).sort((a, b) => {
      if (b.totalPogKg !== a.totalPogKg) return b.totalPogKg - a.totalPogKg;
      if (b.endingKg !== a.endingKg) return b.endingKg - a.endingKg;
      return a.kiosk.localeCompare(b.kiosk);
    });
  }, [
    isBusinessAnalyst,
    allKiosks,
    myKiosks,
    filterBelowCrop,
    baseLotItems,
    normalizeName,
    teamAreas,
    workingCategoryMap,
  ]);

  // Filter options derived from scoped kiosks
  const filterMeta = useMemo(() => {
    const pics = new Set<string>();
    const areas = new Set<string>();
    const cats = new Set<string>();
    allScopedKiosksBase.forEach((k) => {
      if (k.pic && k.pic !== "-" && k.pic !== "Belum Terpetakan") pics.add(k.pic);
      if (k.area && k.area !== "-") areas.add(k.area);
      if (k.category && k.category !== "Uncategorized") cats.add(k.category);
    });
    return {
      pics: Array.from(pics).sort(),
      areas: Array.from(areas).sort(),
      categories: Array.from(cats).sort(),
    };
  }, [allScopedKiosksBase]);

  // Kiosks filtered by dimension controls (before visitStatusFilter, used for aggregate W1-W4 KPIs & charts)
  const dimensionFilteredKiosks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allScopedKiosksBase.filter((k) => {
      if (selectedPicFilter !== "All" && k.pic !== selectedPicFilter) return false;
      if (selectedAreaFilter !== "All" && k.area !== selectedAreaFilter) return false;
      if (selectedCategoryFilter !== "All" && k.category !== selectedCategoryFilter) return false;
      if (q) {
        const hitKiosk = k.kiosk.toLowerCase().includes(q);
        const hitPic = k.pic.toLowerCase().includes(q);
        const hitArea = k.area.toLowerCase().includes(q);
        const hitLot = k.lots.some(
          (l) => l.lot.toLowerCase().includes(q) || l.hybrid.toLowerCase().includes(q),
        );
        if (!hitKiosk && !hitPic && !hitArea && !hitLot) return false;
      }
      return true;
    });
  }, [
    allScopedKiosksBase,
    selectedPicFilter,
    selectedAreaFilter,
    selectedCategoryFilter,
    searchQuery,
  ]);

  // Apply visit status filter & selected week for table rendering
  const displayedKiosks = useMemo(() => {
    return dimensionFilteredKiosks.filter((k) => {
      const isVisited =
        selectedWeek === "all"
          ? k.hasWeeklyAny
          : k.weeks[selectedWeek].visited;
      if (visitStatusFilter === "visited") return isVisited;
      if (visitStatusFilter === "unvisited") return !isVisited;
      return true;
    });
  }, [dimensionFilteredKiosks, selectedWeek, visitStatusFilter]);

  const displayedLots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const out: LotWeeklyItem[] = [];
    displayedKiosks.forEach((k) => {
      k.lots.forEach((lot) => {
        if (q) {
          const hit =
            lot.lot.toLowerCase().includes(q) ||
            lot.hybrid.toLowerCase().includes(q) ||
            lot.kiosk.toLowerCase().includes(q) ||
            lot.pic.toLowerCase().includes(q);
          if (!hit) return;
        }
        if (selectedWeek !== "all") {
          const isVisitedLot = lot.weeks[selectedWeek].hasData;
          if (visitStatusFilter === "visited" && !isVisitedLot) return;
          if (visitStatusFilter === "unvisited" && isVisitedLot) return;
        } else {
          if (visitStatusFilter === "visited" && !lot.hasWeeklyAny) return;
          if (visitStatusFilter === "unvisited" && lot.hasWeeklyAny) return;
        }
        out.push(lot);
      });
    });
    return out;
  }, [displayedKiosks, searchQuery, selectedWeek, visitStatusFilter]);

  // Weekly 4-bucket aggregation (W1..W4) computed from dimensionFilteredKiosks
  const weeklyCardsData = useMemo(() => {
    const totalKiosks = dimensionFilteredKiosks.length;
    return WEEK_KEYS.map((wk) => {
      let stockInKg = 0;
      let pogKg = 0;
      let idleKg = 0;
      let endingKg = 0;
      let visitedKiosks = 0;
      let recordedLots = 0;

      dimensionFilteredKiosks.forEach((k) => {
        const kw = k.weeks[wk];
        if (kw.visited) {
          visitedKiosks += 1;
          recordedLots += kw.lotCount;
          stockInKg += kw.inKg;
          pogKg += kw.pogKg;
          idleKg += kw.idleKg;
          endingKg += kw.endingKg;
        }
      });

      const completionPct =
        totalKiosks > 0 ? Math.round((visitedKiosks / totalKiosks) * 100) : 0;

      return {
        weekKey: wk,
        weekLabel: wk.toUpperCase(),
        rangeLabel: formatWeekRangeShort(weekRanges[wk]),
        daysCount: getWeekRangeDayCount(weekRanges[wk]),
        visitedKiosks,
        totalKiosks,
        unvisitedKiosks: Math.max(0, totalKiosks - visitedKiosks),
        completionPct,
        recordedLots,
        stockInKg: Number(stockInKg.toFixed(4)),
        pogKg: Number(pogKg.toFixed(4)),
        idleKg: Number(idleKg.toFixed(4)),
        endingKg: Number(endingKg.toFixed(4)),
        // Chart values in active unit
        StockInChart: toChartUnit(stockInKg, localUseMt),
        PogChart: toChartUnit(pogKg, localUseMt),
        IdleChart: toChartUnit(idleKg, localUseMt),
      };
    });
  }, [dimensionFilteredKiosks, weekRanges, localUseMt]);

  // Top KPI totals respecting selectedWeek ("all" vs "w1".."w4")
  const kpiSummary = useMemo(() => {
    const totalKiosks = dimensionFilteredKiosks.length;
    if (selectedWeek !== "all") {
      const card = weeklyCardsData.find((w) => w.weekKey === selectedWeek);
      return {
        visitedKiosks: card?.visitedKiosks || 0,
        totalKiosks,
        unvisitedKiosks: card?.unvisitedKiosks || totalKiosks,
        completionPct: card?.completionPct || 0,
        recordedLots: card?.recordedLots || 0,
        stockInKg: card?.stockInKg || 0,
        pogKg: card?.pogKg || 0,
        idleKg: card?.idleKg || 0,
        monthlyOnlyLotsCount: 0,
      };
    }

    let visitedKiosks = 0;
    let recordedLots = 0;
    let stockInKg = 0;
    let pogKg = 0;
    let idleKg = 0;
    let monthlyOnlyLotsCount = 0;

    dimensionFilteredKiosks.forEach((k) => {
      if (k.hasWeeklyAny) visitedKiosks += 1;
      stockInKg += k.totalInKg;
      pogKg += k.totalPogKg;
      idleKg += k.idleKg;
      k.lots.forEach((l) => {
        if (l.hasWeeklyAny) recordedLots += 1;
        if (l.hasMonthlyOnly) monthlyOnlyLotsCount += 1;
      });
    });

    return {
      visitedKiosks,
      totalKiosks,
      unvisitedKiosks: Math.max(0, totalKiosks - visitedKiosks),
      completionPct: totalKiosks > 0 ? Math.round((visitedKiosks / totalKiosks) * 100) : 0,
      recordedLots,
      stockInKg: Number(stockInKg.toFixed(4)),
      pogKg: Number(pogKg.toFixed(4)),
      idleKg: Number(idleKg.toFixed(4)),
      monthlyOnlyLotsCount,
    };
  }, [dimensionFilteredKiosks, weeklyCardsData, selectedWeek]);

  // PIC / Sales Team weekly compliance breakdown
  const picComplianceRows = useMemo(() => {
    const map = new Map<
      string,
      {
        pic: string;
        area: string;
        targetKiosks: number;
        uniqueVisited: number;
        wVisited: Record<WeekKey, number>;
        wPogKg: Record<WeekKey, number>;
        totalInKg: number;
        totalPogKg: number;
      }
    >();

    dimensionFilteredKiosks.forEach((k) => {
      const picName = k.pic || "Belum Terpetakan";
      let row = map.get(picName);
      if (!row) {
        row = {
          pic: picName,
          area: k.area || "-",
          targetKiosks: 0,
          uniqueVisited: 0,
          wVisited: { w1: 0, w2: 0, w3: 0, w4: 0 },
          wPogKg: { w1: 0, w2: 0, w3: 0, w4: 0 },
          totalInKg: 0,
          totalPogKg: 0,
        };
        map.set(picName, row);
      }
      row.targetKiosks += 1;
      if (k.hasWeeklyAny) row.uniqueVisited += 1;
      row.totalInKg += k.totalInKg;
      row.totalPogKg += k.totalPogKg;
      WEEK_KEYS.forEach((wk) => {
        if (k.weeks[wk].visited) {
          row!.wVisited[wk] += 1;
          row!.wPogKg[wk] += k.weeks[wk].pogKg;
        }
      });
    });

    // Ensure assigned teamMembers without filtered out kiosks still remain visible if no specific PIC filter is on
    if (selectedPicFilter === "All" && selectedAreaFilter === "All" && !searchQuery.trim()) {
      teamMembers.forEach((m) => {
        const norm = normalizeName(m);
        if (norm && norm !== "Belum Terpetakan" && !map.has(norm)) {
          map.set(norm, {
            pic: norm,
            area: getFromRecord<string>(teamAreas, norm) || "-",
            targetKiosks: 0,
            uniqueVisited: 0,
            wVisited: { w1: 0, w2: 0, w3: 0, w4: 0 },
            wPogKg: { w1: 0, w2: 0, w3: 0, w4: 0 },
            totalInKg: 0,
            totalPogKg: 0,
          });
        }
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.totalPogKg !== a.totalPogKg) return b.totalPogKg - a.totalPogKg;
      return b.targetKiosks - a.targetKiosks;
    });
  }, [dimensionFilteredKiosks, teamMembers, normalizeName, teamAreas, selectedPicFilter, selectedAreaFilter, searchQuery]);

  const hasAnyWeeklyAcrossMonth = useMemo(
    () => weeklyCardsData.some((w) => w.visitedKiosks > 0),
    [weeklyCardsData],
  );

  const toggleKioskExpand = (partnerKey: string) => {
    setExpandedKiosks((prev) => ({ ...prev, [partnerKey]: !prev[partnerKey] }));
  };

  const handleJumpToInput = (kioskName: string, wkOverride?: WeekKey) => {
    if (!onSelectPartnerForInput) return;
    const wk = wkOverride || (selectedWeek !== "all" ? selectedWeek : effectiveInputWeekKey);
    const range = weekRanges[wk];
    const today = getTodayIsoLocal();
    const visitIso =
      range?.start && range?.end
        ? today >= range.start && today <= range.end
          ? today
          : range.start
        : today;
    onSelectPartnerForInput(kioskName, wk, visitIso);
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();

    const summarySheetRows = weeklyCardsData.map((w) => ({
      Bulan: activeMonthLabel,
      Minggu: w.weekLabel,
      Rentang_Tanggal: w.rangeLabel,
      Kios_Dikunjungi: w.visitedKiosks,
      Total_Kios: w.totalKiosks,
      Persentase_Kepatuhan: `${w.completionPct}%`,
      Lot_Terinput: w.recordedLots,
      Stock_In_Kg: w.stockInKg,
      POG_Kg: w.pogKg,
      Idle_Snapshot_Kg: w.idleKg,
    }));
    const ws1 = XLSX.utils.json_to_sheet(summarySheetRows);
    XLSX.utils.book_append_sheet(wb, ws1, "Ringkasan_Mingguan");

    const kioskSheetRows = displayedKiosks.map((k) => ({
      Partner_Kios: k.kiosk,
      Kategori: k.category,
      PIC: k.pic,
      Area: k.area,
      Opening_Bulan_Kg: k.monthOpeningKg,
      W1_IN_Kg: k.weeks.w1.inKg,
      W1_POG_Kg: k.weeks.w1.pogKg,
      W1_Tanggal: k.weeks.w1.visitDate || "-",
      W2_IN_Kg: k.weeks.w2.inKg,
      W2_POG_Kg: k.weeks.w2.pogKg,
      W2_Tanggal: k.weeks.w2.visitDate || "-",
      W3_IN_Kg: k.weeks.w3.inKg,
      W3_POG_Kg: k.weeks.w3.pogKg,
      W3_Tanggal: k.weeks.w3.visitDate || "-",
      W4_IN_Kg: k.weeks.w4.inKg,
      W4_POG_Kg: k.weeks.w4.pogKg,
      W4_Tanggal: k.weeks.w4.visitDate || "-",
      Total_IN_Mingguan_Kg: k.totalInKg,
      Total_POG_Mingguan_Kg: k.totalPogKg,
      Idle_Akhir_Kg: k.idleKg,
      Real_Stock_Kg: k.endingKg,
    }));
    const ws2 = XLSX.utils.json_to_sheet(kioskSheetRows);
    XLSX.utils.book_append_sheet(wb, ws2, "Monitoring_Kios");

    const lotSheetRows = displayedLots.map((l) => ({
      Nomor_Lot: l.lot,
      Hybrid: l.hybrid,
      Partner_Kios: l.kiosk,
      PIC: l.pic,
      Area: l.area,
      Crop: l.crops,
      Opening_Bulan_Kg: l.monthOpeningKg,
      W1_IN: l.weeks.w1.inKg,
      W1_POG: l.weeks.w1.pogKg,
      W1_Idle: l.weeks.w1.idleKg,
      W2_IN: l.weeks.w2.inKg,
      W2_POG: l.weeks.w2.pogKg,
      W2_Idle: l.weeks.w2.idleKg,
      W3_IN: l.weeks.w3.inKg,
      W3_POG: l.weeks.w3.pogKg,
      W3_Idle: l.weeks.w3.idleKg,
      W4_IN: l.weeks.w4.inKg,
      W4_POG: l.weeks.w4.pogKg,
      W4_Idle: l.weeks.w4.idleKg,
      Total_IN_Kg: l.totalWeeklyInKg,
      Total_POG_Kg: l.totalWeeklyPogKg,
      Idle_Akhir_Kg: l.latestIdleKg,
      Real_Stock_Kg: l.latestEndingKg,
      Tanggal_Terakhir: l.latestVisitDate || "-",
    }));
    const ws3 = XLSX.utils.json_to_sheet(lotSheetRows);
    XLSX.utils.book_append_sheet(wb, ws3, "Detail_Lot_Mingguan");

    XLSX.writeFile(wb, `Monitoring_Mingguan_${activeMonthKey.toUpperCase()}.xlsx`);
  };

  const resetAllFilters = () => {
    setSelectedWeek("all");
    setVisitStatusFilter("all");
    setSearchQuery("");
    setSelectedPicFilter("All");
    setSelectedAreaFilter("All");
    setSelectedCategoryFilter("All");
    setFilterBelowCrop("All");
  };

  const hasActiveLocalFilters =
    selectedWeek !== "all" ||
    visitStatusFilter !== "all" ||
    searchQuery.trim() !== "" ||
    selectedPicFilter !== "All" ||
    selectedAreaFilter !== "All" ||
    selectedCategoryFilter !== "All" ||
    filterBelowCrop !== "All";

  const unitLabel = localUseMt ? "MT" : "Kg";

  return (
    <div className="animate-in fade-in slide-in-from-right-4 duration-300 space-y-5">
      {/* Header Zone */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 px-1">
        <div>
          <h1 className="text-xl font-bold text-[#181a2c] tracking-tight">
            Monitoring Mingguan
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#646987] mt-1 font-medium">
            <span>{activeMonthLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{activeWeekConfig?.crop_year || "FY2026"}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {dimensionFilteredKiosks.length} Kios dalam cakupan
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Month Selector */}
          <select
            aria-label="Pilih Bulan Fiskal"
            value={activeMonthKey}
            onChange={(e) => {
              const found = fiscalMonthOptions.find((m) => m.key === e.target.value);
              if (found) setFilterBelowMonth(found.globalLabel);
            }}
            className="h-9 px-3 rounded-xl bg-white border border-[#e2e8f0] text-xs font-semibold text-[#181a2c] focus:outline-none focus:border-[#154be2] cursor-pointer"
          >
            {fiscalMonthOptions.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>

          {/* Unit Switcher */}
          <div className="inline-flex items-center p-1 bg-white border border-[#e2e8f0] rounded-xl">
            <button
              type="button"
              onClick={() => setLocalUseMt(false)}
              className={`px-3 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                !localUseMt
                  ? "bg-[#154be2] text-white"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Kg
            </button>
            <button
              type="button"
              onClick={() => setLocalUseMt(true)}
              className={`px-3 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                localUseMt
                  ? "bg-[#154be2] text-white"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              MT
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            className="h-9 px-4 rounded-xl bg-[#154be2] hover:bg-[#154be2]/90 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">download</span>
            Export Excel
          </button>
        </div>
      </div>

      {/* Filter & Week Focus Bar */}
      <div className="bg-white rounded-2xl border border-[#e6e7f7] p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Segmented Week Focus Control */}
          <div className="flex items-center gap-1 p-1 bg-[#f4f2ff] rounded-xl overflow-x-auto no-scrollbar-x">
            <button
              type="button"
              onClick={() => setSelectedWeek("all")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedWeek === "all"
                  ? "bg-white text-[#154be2] shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Semua Minggu (W1–W4)
            </button>
            {WEEK_KEYS.map((wk) => (
              <button
                key={wk}
                type="button"
                onClick={() => setSelectedWeek(wk)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedWeek === wk
                    ? "bg-white text-[#154be2] shadow-sm"
                    : "text-[#646987] hover:text-[#181a2c]"
                }`}
              >
                {wk.toUpperCase()} · {formatWeekRangeShort(weekRanges[wk])}
              </button>
            ))}
          </div>

          {/* Visit Status Filter */}
          <div className="flex items-center gap-1 p-1 bg-[#f4f2ff] rounded-xl shrink-0">
            <button
              type="button"
              onClick={() => setVisitStatusFilter("all")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visitStatusFilter === "all"
                  ? "bg-white text-[#181a2c] shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Semua Status
            </button>
            <button
              type="button"
              onClick={() => setVisitStatusFilter("visited")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visitStatusFilter === "visited"
                  ? "bg-white text-emerald-700 shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Sudah Input
            </button>
            <button
              type="button"
              onClick={() => setVisitStatusFilter("unvisited")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visitStatusFilter === "unvisited"
                  ? "bg-white text-rose-700 shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Belum Input
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="relative sm:col-span-2 lg:col-span-1">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-[#8E94B7]">
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari kios, PIC, lot..."
              className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#fbfaff] border border-[#e2e8f0] text-xs font-medium text-[#181a2c] placeholder:text-[#8E94B7] focus:outline-none focus:border-[#154be2]"
            />
          </div>

          <select
            aria-label="Filter PIC"
            value={selectedPicFilter}
            onChange={(e) => setSelectedPicFilter(e.target.value)}
            className="h-9 px-3 rounded-xl bg-[#fbfaff] border border-[#e2e8f0] text-xs font-medium text-[#181a2c] focus:outline-none focus:border-[#154be2] cursor-pointer"
          >
            <option value="All">Semua PIC / Sales</option>
            {filterMeta.pics.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Area"
            value={selectedAreaFilter}
            onChange={(e) => setSelectedAreaFilter(e.target.value)}
            className="h-9 px-3 rounded-xl bg-[#fbfaff] border border-[#e2e8f0] text-xs font-medium text-[#181a2c] focus:outline-none focus:border-[#154be2] cursor-pointer"
          >
            <option value="All">Semua Area</option>
            {filterMeta.areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Kategori Partner"
            value={selectedCategoryFilter}
            onChange={(e) => setSelectedCategoryFilter(e.target.value)}
            className="h-9 px-3 rounded-xl bg-[#fbfaff] border border-[#e2e8f0] text-xs font-medium text-[#181a2c] focus:outline-none focus:border-[#154be2] cursor-pointer"
          >
            <option value="All">Semua Kategori</option>
            {filterMeta.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter Divisi Crop"
              value={filterBelowCrop}
              onChange={(e) => setFilterBelowCrop(e.target.value)}
              className="flex-1 h-9 px-3 rounded-xl bg-[#fbfaff] border border-[#e2e8f0] text-xs font-medium text-[#181a2c] focus:outline-none focus:border-[#154be2] cursor-pointer"
            >
              <option value="All">Semua Crop</option>
              {CROP_OPTIONS.map((crop) => (
                <option key={crop} value={crop}>
                  {crop}
                </option>
              ))}
            </select>
            {hasActiveLocalFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="h-9 px-3 rounded-xl border border-[#e2e8f0] bg-white hover:bg-slate-50 text-xs font-semibold text-[#434655] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* KPI Strip (4 Columns) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-[#e6e7f7] p-5 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#646987]">
              Check-In Kios ({selectedWeek === "all" ? "W1–W4" : selectedWeek.toUpperCase()})
            </span>
            <span className="font-mono tabular-nums text-xs font-bold text-[#154be2]">
              {kpiSummary.completionPct}%
            </span>
          </div>
          <div className="text-2xl font-bold text-[#181a2c] font-mono tabular-nums">
            {kpiSummary.visitedKiosks} / {kpiSummary.totalKiosks}
          </div>
          <div className="space-y-1.5">
            <div className="h-1.5 w-full bg-[#eef0fb] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#154be2] rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, kpiSummary.completionPct))}%` }}
              />
            </div>
            <p className="text-[11px] text-[#646987] font-medium tabular-nums">
              {kpiSummary.recordedLots} lot tercatat · {kpiSummary.unvisitedKiosks} kios belum input
            </p>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#e6e7f7] p-5 flex flex-col justify-between gap-2">
          <span className="text-xs font-semibold text-[#646987]">
            Total Stock In ({selectedWeek === "all" ? "Bulan Ini" : selectedWeek.toUpperCase()})
          </span>
          <div className="text-2xl font-bold text-[#154be2] font-mono tabular-nums">
            {fmtMetric(kpiSummary.stockInKg, localUseMt)}
          </div>
          <p className="text-[11px] text-[#646987] font-medium">
            Penambahan stok baru tercatat
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#e6e7f7] p-5 flex flex-col justify-between gap-2">
          <span className="text-xs font-semibold text-[#646987]">
            Total POG / Keluar ({selectedWeek === "all" ? "Bulan Ini" : selectedWeek.toUpperCase()})
          </span>
          <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums">
            {fmtMetric(kpiSummary.pogKg, localUseMt)}
          </div>
          <p className="text-[11px] text-[#646987] font-medium">
            Total penjualan / distribusi lapangan
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#e6e7f7] p-5 flex flex-col justify-between gap-2">
          <span className="text-xs font-semibold text-[#646987]">
            Sisa Idle (Carryover - POG)
          </span>
          <div
            className={`text-2xl font-bold font-mono tabular-nums ${
              kpiSummary.idleKg < 0 ? "text-rose-600" : "text-amber-700"
            }`}
          >
            {fmtMetric(kpiSummary.idleKg, localUseMt)}
          </div>
          <p className="text-[11px] text-[#646987] font-medium">
            {kpiSummary.idleKg < 0
              ? "Penjualan melampaui saldo carryover"
              : "Stok carryover tidak bergerak"}
          </p>
        </div>
      </div>

      {/* Transparency notice when monthly-only rows exist */}
      {kpiSummary.monthlyOnlyLotsCount > 0 && (
        <div className="rounded-2xl bg-amber-50/70 border border-amber-200 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900">
          <span className="material-symbols-outlined text-amber-600 text-[18px] shrink-0">
            info
          </span>
          <span>
            Terdapat <strong className="font-mono tabular-nums">{kpiSummary.monthlyOnlyLotsCount} lot</strong> pada bulan{" "}
            <strong>{activeMonthLabel}</strong> yang tercatat sebagai data bulanan tanpa rincian kunjungan mingguan (W1–W4). Input ulang melalui menu Input Activity akan otomatis mengisi rincian minggu aktif.
          </span>
        </div>
      )}

      {/* Section A: 4-Week Progression Grid & Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left: 4 Weekly Cards (clickable week selectors) */}
        <div className="xl:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {weeklyCardsData.map((wk) => {
            const isSelected = selectedWeek === wk.weekKey;
            const isCurrentActiveWeek =
              activeMonthKey === effectiveInputMonthKey && wk.weekKey === effectiveInputWeekKey;

            return (
              <button
                key={wk.weekKey}
                type="button"
                onClick={() =>
                  setSelectedWeek((prev) => (prev === wk.weekKey ? "all" : wk.weekKey))
                }
                className={`text-left rounded-2xl p-4 border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                  isSelected
                    ? "bg-[#eef2ff]/60 border-[#154be2] ring-1 ring-[#154be2]"
                    : "bg-white border-[#e6e7f7] hover:border-[#b9c5f8]"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-bold text-[#181a2c]">
                        {wk.weekLabel}
                      </span>
                      {isCurrentActiveWeek && (
                        <span className="text-[11px] font-semibold text-[#154be2]">
                          · Berjalan
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#646987] font-mono tabular-nums mt-0.5">
                      {wk.rangeLabel}
                      {wk.daysCount > 0 ? ` (${wk.daysCount} hr)` : ""}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-bold font-mono tabular-nums ${
                      wk.completionPct >= 80
                        ? "text-emerald-700"
                        : wk.completionPct > 0
                          ? "text-amber-700"
                          : "text-[#646987]"
                    }`}
                  >
                    {wk.completionPct}%
                  </span>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] text-[#646987] font-medium mb-1">
                    <span>Kios Terinput</span>
                    <span className="font-mono tabular-nums font-semibold text-[#181a2c]">
                      {wk.visitedKiosks}/{wk.totalKiosks} ({wk.recordedLots} lot)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#eef0fb] overflow-hidden">
                    <div
                      className="h-full bg-[#154be2] rounded-full transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, wk.completionPct))}%` }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-[#f0f1fa] text-xs">
                  <div>
                    <span className="block text-[10px] font-semibold text-[#8E94B7]">
                      IN
                    </span>
                    <span className="font-mono tabular-nums font-bold text-[#154be2]">
                      {formatOverviewVal(wk.stockInKg, localUseMt).valueStr}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-semibold text-[#8E94B7]">
                      IDLE
                    </span>
                    <span
                      className={`font-mono tabular-nums font-bold ${
                        wk.idleKg < 0 ? "text-rose-600" : "text-amber-700"
                      }`}
                    >
                      {formatOverviewVal(wk.idleKg, localUseMt).valueStr}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] font-semibold text-[#8E94B7]">
                      POG
                    </span>
                    <span className="font-mono tabular-nums font-bold text-emerald-700">
                      {formatOverviewVal(wk.pogKg, localUseMt).valueStr}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right: Recharts Weekly Trend */}
        <div className="xl:col-span-7 bg-white rounded-2xl border border-[#e6e7f7] p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#f0f1fa]">
            <div>
              <h2 className="text-sm font-bold text-[#181a2c]">
                Grafik Pergerakan Mingguan ({activeMonthLabel})
              </h2>
              <p className="text-xs text-[#646987] mt-0.5">
                Perbandingan W1 hingga W4 berdasarkan rentang tanggal aktif
              </p>
            </div>
            <div className="inline-flex items-center p-1 bg-[#f4f2ff] rounded-xl self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setChartMode("volume")}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  chartMode === "volume"
                    ? "bg-white text-[#154be2] shadow-sm"
                    : "text-[#646987] hover:text-[#181a2c]"
                }`}
              >
                Volume Stok ({unitLabel})
              </button>
              <button
                type="button"
                onClick={() => setChartMode("compliance")}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  chartMode === "compliance"
                    ? "bg-white text-[#154be2] shadow-sm"
                    : "text-[#646987] hover:text-[#181a2c]"
                }`}
              >
                Kepatuhan Kunjungan
              </button>
            </div>
          </div>

          {!hasAnyWeeklyAcrossMonth ? (
            <div className="flex-1 min-h-[220px] flex flex-col items-center justify-center text-center px-4 py-8">
              <span className="material-symbols-outlined text-[32px] text-[#8E94B7] mb-2">
                calendar_view_week
              </span>
              <p className="text-sm font-semibold text-[#181a2c]">
                Belum ada log kunjungan mingguan di bulan {activeMonthLabel}
              </p>
              <p className="text-xs text-[#646987] mt-1 max-w-md">
                Data mingguan (W1–W4) akan tampil otomatis setelah tim sales menginput atau memperbarui opname di halaman Input Activity.
              </p>
            </div>
          ) : chartMode === "volume" ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={weeklyCardsData}
                  margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e6e7f7" />
                  <XAxis
                    dataKey="weekLabel"
                    tick={{ fill: "#4e5572", fontSize: 11, fontWeight: 700 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "#8E94B7", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#ffffff",
                      borderRadius: "12px",
                      border: "1px solid #e6e7f7",
                      boxShadow: "0 8px 24px rgba(24,26,44,0.08)",
                    }}
                    labelStyle={{ fontSize: "12px", fontWeight: 700, color: "#181a2c" }}
                    itemStyle={{ fontSize: "11px" }}
                    formatter={(value: any) => [`${Number(value || 0).toLocaleString("id-ID")} ${unitLabel}`]}
                  />
                  <Legend
                    iconSize={10}
                    wrapperStyle={{ fontSize: "11px", fontWeight: 600 }}
                  />
                  <Bar
                    dataKey="StockInChart"
                    name={`Stock In (${unitLabel})`}
                    fill="#154be2"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={36}
                  />
                  <Bar
                    dataKey="PogChart"
                    name={`POG (${unitLabel})`}
                    fill="#16a34a"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={36}
                  />
                  <Line
                    type="monotone"
                    dataKey="IdleChart"
                    name={`Idle Snapshot (${unitLabel})`}
                    stroke="#d97706"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: "#d97706" }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={weeklyCardsData}
                  margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e6e7f7" />
                  <XAxis
                    dataKey="weekLabel"
                    tick={{ fill: "#4e5572", fontSize: 11, fontWeight: 700 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "#8E94B7", fontSize: 10 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#ffffff",
                      borderRadius: "12px",
                      border: "1px solid #e6e7f7",
                      boxShadow: "0 8px 24px rgba(24,26,44,0.08)",
                    }}
                    labelStyle={{ fontSize: "12px", fontWeight: 700, color: "#181a2c" }}
                    itemStyle={{ fontSize: "11px" }}
                  />
                  <Legend
                    iconSize={10}
                    wrapperStyle={{ fontSize: "11px", fontWeight: 600 }}
                  />
                  <Bar
                    dataKey="visitedKiosks"
                    name="Kios Sudah Input"
                    stackId="visit"
                    fill="#154be2"
                    radius={[0, 0, 0, 0]}
                    maxBarSize={44}
                  />
                  <Bar
                    dataKey="unvisitedKiosks"
                    name="Kios Belum Input"
                    stackId="visit"
                    fill="#e2e8f0"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={44}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Section B: Rekap Kepatuhan Kunjungan per PIC / Sales */}
      <div className="bg-white rounded-2xl border border-[#e6e7f7] overflow-clip">
        <div className="px-5 py-4 border-b border-[#f0f1fa] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#181a2c]">
              Rekap Kunjungan & Kepatuhan Tim Sales
            </h2>
            <p className="text-xs text-[#646987] mt-0.5">
              Klik baris PIC untuk memfilter rincian kios dan lot di bawah
            </p>
          </div>
          {selectedPicFilter !== "All" && (
            <button
              type="button"
              onClick={() => setSelectedPicFilter("All")}
              className="px-3 py-1.5 rounded-lg border border-[#e2e8f0] text-xs font-semibold text-[#154be2] hover:bg-[#f4f2ff] self-start sm:self-auto whitespace-nowrap shrink-0 cursor-pointer"
            >
              Tampilkan Semua PIC
            </button>
          )}
        </div>

        <StickyHorizontalScroll>
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="bg-[#fbfaff] border-b border-[#f0f1fa] text-[11px] font-bold text-[#646987]">
                <th className="px-5 py-3">PIC / Sales</th>
                <th className="px-3 py-3">Area</th>
                <th className="px-3 py-3 text-right">Target Kios</th>
                {WEEK_KEYS.map((wk) => (
                  <th key={wk} className="px-3 py-3 text-center">
                    {wk.toUpperCase()}
                  </th>
                ))}
                <th className="px-3 py-3 text-right">Check-In Bulan</th>
                <th className="px-3 py-3 text-right">Total IN ({unitLabel})</th>
                <th className="px-5 py-3 text-right">Total POG ({unitLabel})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0f1fa] text-xs">
              {picComplianceRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-5 py-8 text-center text-[#646987]">
                    Tidak ada data tim yang sesuai filter saat ini.
                  </td>
                </tr>
              ) : (
                picComplianceRows.map((row) => {
                  const pct =
                    row.targetKiosks > 0
                      ? Math.round((row.uniqueVisited / row.targetKiosks) * 100)
                      : 0;
                  const isActivePic = selectedPicFilter === row.pic;
                  return (
                    <tr
                      key={row.pic}
                      onClick={() =>
                        setSelectedPicFilter((prev) => (prev === row.pic ? "All" : row.pic))
                      }
                      className={`h-11 transition-colors cursor-pointer ${
                        isActivePic ? "bg-[#eef2ff]/60" : "hover:bg-[#fbfaff]"
                      }`}
                    >
                      <td className="px-5 py-2.5 font-semibold text-[#181a2c]">
                        {row.pic}
                      </td>
                      <td className="px-3 py-2.5 text-[#646987]">{row.area}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-[#181a2c]">
                        {row.targetKiosks}
                      </td>
                      {WEEK_KEYS.map((wk) => {
                        const vis = row.wVisited[wk];
                        const wPct =
                          row.targetKiosks > 0
                            ? Math.round((vis / row.targetKiosks) * 100)
                            : 0;
                        return (
                          <td key={wk} className="px-3 py-2.5 text-center font-mono tabular-nums">
                            <span
                              className={`font-semibold ${
                                vis === 0
                                  ? "text-[#8E94B7]"
                                  : wPct >= 80
                                    ? "text-emerald-700"
                                    : "text-[#154be2]"
                              }`}
                            >
                              {vis}/{row.targetKiosks}
                            </span>
                            {row.wPogKg[wk] > 0 && (
                              <span className="block text-[10px] text-[#646987]">
                                {formatOverviewVal(row.wPogKg[wk], localUseMt).valueStr}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        <span
                          className={`font-bold ${
                            pct >= 80
                              ? "text-emerald-700"
                              : pct > 0
                                ? "text-amber-700"
                                : "text-rose-600"
                          }`}
                        >
                          {row.uniqueVisited}/{row.targetKiosks} ({pct}%)
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-[#154be2]">
                        {formatOverviewVal(row.totalInKg, localUseMt).valueStr}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums font-bold text-emerald-700">
                        {formatOverviewVal(row.totalPogKg, localUseMt).valueStr}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </StickyHorizontalScroll>
      </div>

      {/* Section C: Partner / Kios & Lot Weekly Matrix */}
      <div className="bg-white rounded-2xl border border-[#e6e7f7] overflow-clip">
        <div className="px-5 py-4 border-b border-[#f0f1fa] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#181a2c]">
              Matriks Monitoring Per Minggu ({activeMonthLabel})
            </h2>
            <p className="text-xs text-[#646987] mt-0.5 tabular-nums">
              {viewMode === "kiosk"
                ? `${displayedKiosks.length} Kios ditampilkan · Klik baris untuk melihat rincian lot`
                : `${displayedLots.length} Lot aktif ditampilkan`}
            </p>
          </div>

          <div className="inline-flex items-center p-1 bg-[#f4f2ff] rounded-xl self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setViewMode("kiosk")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === "kiosk"
                  ? "bg-white text-[#154be2] shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Per Kios / Partner
            </button>
            <button
              type="button"
              onClick={() => setViewMode("lot")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === "lot"
                  ? "bg-white text-[#154be2] shadow-sm"
                  : "text-[#646987] hover:text-[#181a2c]"
              }`}
            >
              Detail Per Lot
            </button>
          </div>
        </div>

        {viewMode === "kiosk" ? (
          <StickyHorizontalScroll>
            <table className="w-full text-left border-collapse min-w-[980px]">
              <thead>
                <tr className="bg-[#fbfaff] border-b border-[#f0f1fa] text-[11px] font-bold text-[#646987]">
                  <th className="sticky left-0 z-10 bg-[#fbfaff] px-5 py-3 border-r border-[#f0f1fa] min-w-[230px]">
                    Partner / Kios
                  </th>
                  <th className="px-3 py-3 text-right">Opening ({unitLabel})</th>
                  {WEEK_KEYS.map((wk) => (
                    <th
                      key={wk}
                      className={`px-3 py-3 text-center min-w-[120px] ${
                        selectedWeek === wk ? "bg-[#eef2ff]/70 text-[#154be2]" : ""
                      }`}
                    >
                      <div>{wk.toUpperCase()}</div>
                      <div className="text-[10px] font-normal text-[#8E94B7] font-mono">
                        {formatWeekRangeShort(weekRanges[wk])}
                      </div>
                    </th>
                  ))}
                  <th className="px-3 py-3 text-right">Total IN</th>
                  <th className="px-3 py-3 text-right">Total POG</th>
                  <th className="px-3 py-3 text-right">Idle Akhir</th>
                  <th className="px-3 py-3 text-right">Real Stock</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0f1fa] text-xs">
                {displayedKiosks.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-5 py-10 text-center text-[#646987]">
                      Tidak ada kios yang cocok dengan filter yang dipilih.
                    </td>
                  </tr>
                ) : (
                  displayedKiosks.map((k) => {
                    const isExpanded = !!expandedKiosks[k.partnerKey];
                    const canExpand = k.lots.length > 0;
                    return (
                      <React.Fragment key={k.partnerKey}>
                        <tr
                          onClick={() => canExpand && toggleKioskExpand(k.partnerKey)}
                          className={`transition-colors ${
                            canExpand ? "cursor-pointer hover:bg-[#fbfaff]" : ""
                          }`}
                        >
                          <td className="sticky left-0 z-10 bg-white px-5 py-3 border-r border-[#f0f1fa]">
                            <div className="flex items-start gap-2">
                              {canExpand && (
                                <span className="material-symbols-outlined text-[18px] text-[#154be2] mt-0.5 shrink-0">
                                  {isExpanded ? "keyboard_arrow_down" : "keyboard_arrow_right"}
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="font-bold text-[#181a2c] truncate max-w-[190px]">
                                  {k.kiosk}
                                </div>
                                <div className="text-[11px] text-[#646987] flex items-center gap-1.5 mt-0.5 truncate max-w-[200px]">
                                  <span>{k.category}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="truncate">{k.pic}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums">{k.lotCount} lot</span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[#434655] font-semibold">
                            {formatOverviewVal(k.monthOpeningKg, localUseMt).valueStr}
                          </td>
                          {WEEK_KEYS.map((wk) => {
                            const kw = k.weeks[wk];
                            return (
                              <td
                                key={wk}
                                className={`px-3 py-2.5 text-center font-mono tabular-nums ${
                                  selectedWeek === wk ? "bg-[#eef2ff]/35" : ""
                                }`}
                              >
                                {kw.visited ? (
                                  <div className="space-y-0.5">
                                    <div className="text-[10px] font-semibold text-emerald-700">
                                      {kw.visitDate ? fmtShortVisitDate(kw.visitDate) : "Terinput"}
                                    </div>
                                    <div className="text-[11px] font-bold text-[#181a2c]">
                                      <span className="text-[#154be2]">
                                        +{formatOverviewVal(kw.inKg, localUseMt).valueStr}
                                      </span>
                                      {" / "}
                                      <span className="text-emerald-700">
                                        -{formatOverviewVal(kw.pogKg, localUseMt).valueStr}
                                      </span>
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-[#8E94B7]">
                                    Belum Input
                                  </span>
                                )}
                              </td>
                            );
                          })}
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold text-[#154be2]">
                            {formatOverviewVal(k.totalInKg, localUseMt).valueStr}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                            {formatOverviewVal(k.totalPogKg, localUseMt).valueStr}
                          </td>
                          <td
                            className={`px-3 py-3 text-right font-mono tabular-nums font-semibold ${
                              k.idleKg < 0 ? "text-rose-600" : "text-amber-700"
                            }`}
                          >
                            {formatOverviewVal(k.idleKg, localUseMt).valueStr}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-bold text-[#181a2c]">
                            {formatOverviewVal(k.endingKg, localUseMt).valueStr}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {onSelectPartnerForInput && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleJumpToInput(k.kiosk);
                                }}
                                className="px-3 py-1.5 rounded-lg border border-[#e2e8f0] hover:border-[#154be2] hover:text-[#154be2] text-xs font-semibold text-[#434655] transition-colors cursor-pointer"
                              >
                                Input
                              </button>
                            )}
                          </td>
                        </tr>

                        {isExpanded && k.lots.length > 0 && (
                          <tr className="bg-[#fbfaff]">
                            <td colSpan={10} className="px-5 py-3">
                              <div className="border border-[#e6e7f7] rounded-xl bg-white overflow-x-auto">
                                <table className="w-full text-left border-collapse min-w-[820px]">
                                  <thead>
                                    <tr className="border-b border-[#f0f1fa] text-[10px] font-bold text-[#8E94B7] bg-[#fbfaff]">
                                      <th className="px-3.5 py-2">Lot & Hybrid</th>
                                      <th className="px-3 py-2 text-right">Opening</th>
                                      {WEEK_KEYS.map((wk) => (
                                        <th key={wk} className="px-3 py-2 text-center">
                                          {wk.toUpperCase()} (IN / POG)
                                        </th>
                                      ))}
                                      <th className="px-3 py-2 text-right">Idle Akhir</th>
                                      <th className="px-3.5 py-2 text-right">Real Stock</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[#f4f5fc] text-[11px]">
                                    {k.lots.map((lot) => (
                                      <tr key={lot.rowKey} className="h-9">
                                        <td className="px-3.5 py-1.5">
                                          <span className="font-mono font-bold text-[#181a2c]">
                                            {lot.lot}
                                          </span>
                                          <span className="text-[#646987] ml-1.5">
                                            · {lot.hybrid}
                                          </span>
                                          {lot.hasMonthlyOnly && (
                                            <span className="text-[10px] text-amber-700 ml-1.5 font-medium">
                                              (Bulanan saja)
                                            </span>
                                          )}
                                        </td>
                                        <td className="px-3 py-1.5 text-right font-mono tabular-nums text-[#434655]">
                                          {formatOverviewVal(lot.monthOpeningKg, localUseMt).valueStr}
                                        </td>
                                        {WEEK_KEYS.map((wk) => {
                                          const lw = lot.weeks[wk];
                                          return (
                                            <td
                                              key={wk}
                                              className="px-3 py-1.5 text-center font-mono tabular-nums"
                                            >
                                              {lw.hasData ? (
                                                <span>
                                                  <span className="text-[#154be2] font-semibold">
                                                    +{formatOverviewVal(lw.inKg, localUseMt).valueStr}
                                                  </span>
                                                  {" / "}
                                                  <span className="text-emerald-700 font-semibold">
                                                    -{formatOverviewVal(lw.pogKg, localUseMt).valueStr}
                                                  </span>
                                                </span>
                                              ) : (
                                                <span className="text-[#8E94B7]">-</span>
                                              )}
                                            </td>
                                          );
                                        })}
                                        <td
                                          className={`px-3 py-1.5 text-right font-mono tabular-nums font-semibold ${
                                            lot.latestIdleKg < 0 ? "text-rose-600" : "text-amber-700"
                                          }`}
                                        >
                                          {formatOverviewVal(lot.latestIdleKg, localUseMt).valueStr}
                                        </td>
                                        <td className="px-3.5 py-1.5 text-right font-mono tabular-nums font-bold text-[#181a2c]">
                                          {formatOverviewVal(lot.latestEndingKg, localUseMt).valueStr}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </StickyHorizontalScroll>
        ) : (
          <StickyHorizontalScroll>
            <table className="w-full text-left border-collapse min-w-[1040px]">
              <thead>
                <tr className="bg-[#fbfaff] border-b border-[#f0f1fa] text-[11px] font-bold text-[#646987]">
                  <th className="sticky left-0 z-10 bg-[#fbfaff] px-5 py-3 border-r border-[#f0f1fa] min-w-[210px]">
                    Nomor Lot & Hybrid
                  </th>
                  <th className="px-3 py-3">Partner / Kios</th>
                  <th className="px-3 py-3">PIC</th>
                  <th className="px-3 py-3 text-right">Opening ({unitLabel})</th>
                  {WEEK_KEYS.map((wk) => (
                    <th key={wk} className="px-3 py-3 text-center">
                      {wk.toUpperCase()} (IN / POG)
                    </th>
                  ))}
                  <th className="px-3 py-3 text-right">Total IN</th>
                  <th className="px-3 py-3 text-right">Total POG</th>
                  <th className="px-3 py-3 text-right">Idle Akhir</th>
                  <th className="px-4 py-3 text-right">Real Stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0f1fa] text-xs">
                {displayedLots.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="px-5 py-10 text-center text-[#646987]">
                      Tidak ada lot aktif yang cocok dengan filter saat ini.
                    </td>
                  </tr>
                ) : (
                  displayedLots.map((lot) => (
                    <tr key={lot.rowKey} className="h-11 hover:bg-[#fbfaff] transition-colors">
                      <td className="sticky left-0 z-10 bg-white px-5 py-2.5 border-r border-[#f0f1fa]">
                        <div className="font-mono font-bold text-[#181a2c]">
                          {lot.lot}
                        </div>
                        <div className="text-[11px] text-[#646987] truncate max-w-[190px]">
                          {lot.hybrid} · Aging {lot.aging} bln
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-[#181a2c]">
                        {lot.kiosk}
                      </td>
                      <td className="px-3 py-2.5 text-[#646987]">{lot.pic}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#434655]">
                        {formatOverviewVal(lot.monthOpeningKg, localUseMt).valueStr}
                      </td>
                      {WEEK_KEYS.map((wk) => {
                        const lw = lot.weeks[wk];
                        return (
                          <td
                            key={wk}
                            className={`px-3 py-2.5 text-center font-mono tabular-nums ${
                              selectedWeek === wk ? "bg-[#eef2ff]/35" : ""
                            }`}
                          >
                            {lw.hasData ? (
                              <div>
                                <div className="text-[10px] text-[#646987]">
                                  {lw.visitDate ? fmtShortVisitDate(lw.visitDate) : "Input"}
                                </div>
                                <div className="font-semibold">
                                  <span className="text-[#154be2]">
                                    +{formatOverviewVal(lw.inKg, localUseMt).valueStr}
                                  </span>
                                  {" / "}
                                  <span className="text-emerald-700">
                                    -{formatOverviewVal(lw.pogKg, localUseMt).valueStr}
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <span className="text-[#8E94B7]">-</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-[#154be2]">
                        {formatOverviewVal(lot.totalWeeklyInKg, localUseMt).valueStr}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-emerald-700">
                        {formatOverviewVal(lot.totalWeeklyPogKg, localUseMt).valueStr}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          lot.latestIdleKg < 0 ? "text-rose-600" : "text-amber-700"
                        }`}
                      >
                        {formatOverviewVal(lot.latestIdleKg, localUseMt).valueStr}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-bold text-[#181a2c]">
                        {formatOverviewVal(lot.latestEndingKg, localUseMt).valueStr}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </StickyHorizontalScroll>
        )}
      </div>
    </div>
  );
}

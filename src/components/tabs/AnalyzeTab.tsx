import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import * as XLSX from "xlsx";
import { CROP_OPTIONS, resolveMonthIdxFromFilter } from "../../utils/constants";
import { StickyHorizontalScroll } from "../common/StickyHorizontalScroll";
import {
  checkCropMatch,
  cleanForMatch,
  formatOverviewVal,
  getValidCategory,
  safeParseFloat,
} from "../../utils/formatters";
import { getFromRecord, getResolvedPic, normalizePosition } from "../../utils/hierarchy";

type AnalyzeSubject = "partner" | "team";
type CompareMetricKey = "pog" | "sellIn" | "ending" | "idle";
type TotalChartPicklist = "all" | "channel" | "hybrid" | "employee";
type MatrixMetricKey = "pog" | "sellIn" | "ending" | "idle";

const FISCAL_MONTHS = [
  { key: "2026-04", label: "Apr 26", fullLabel: "April 2026", prop: "apr", monthIdx: 3 },
  { key: "2026-05", label: "Mei 26", fullLabel: "Mei 2026", prop: "mei", monthIdx: 4 },
  { key: "2026-06", label: "Jun 26", fullLabel: "Juni 2026", prop: "jun", monthIdx: 5 },
  { key: "2026-07", label: "Jul 26", fullLabel: "Juli 2026", prop: "jul", monthIdx: 6 },
  { key: "2026-08", label: "Ags 26", fullLabel: "Agustus 2026", prop: "ags", monthIdx: 7 },
  { key: "2026-09", label: "Sep 26", fullLabel: "September 2026", prop: "sep", monthIdx: 8 },
  { key: "2026-10", label: "Okt 26", fullLabel: "Oktober 2026", prop: "okt", monthIdx: 9 },
  { key: "2026-11", label: "Nov 26", fullLabel: "November 2026", prop: "nov", monthIdx: 10 },
  { key: "2026-12", label: "Des 26", fullLabel: "Desember 2026", prop: "des", monthIdx: 11 },
  { key: "2027-01", label: "Jan 27", fullLabel: "Januari 2027", prop: "jan", monthIdx: 0 },
  { key: "2027-02", label: "Feb 27", fullLabel: "Februari 2027", prop: "feb", monthIdx: 1 },
  { key: "2027-03", label: "Mar 27", fullLabel: "Maret 2027", prop: "mar", monthIdx: 2 },
] as const;

const FISCAL_PROPS = FISCAL_MONTHS.map((m) => m.prop);
const TEAM_LINE_COLORS = [
  "#154be2",
  "#06b6d4",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
  "#f97316",
  "#6366f1",
  "#84cc16",
];

interface MonthlyBucket {
  monthKey: string;
  monthLabel: string;
  fullLabel: string;
  prop: string;
  openingKg: number;
  sellInKg: number;
  endingKg: number;
  pogKg: number;
  idleKg: number;
  pogRatePct: number;
  activePartners: number;
  visitedPartners: number;
  visitPct: number;
  // Unit-converted values for Recharts
  Opening: number;
  SellIn: number;
  Ending: number;
  POG: number;
  Idle: number;
}

interface EntityOption {
  cleanKey: string;
  label: string;
  subLabel: string;
  area: string;
  totalPogKg: number;
  latestEndingKg: number;
  latestIdleKg: number;
  agingOver6Kg: number;
  monthlyKg: Record<string, { pog: number; ending: number; idle: number; sellIn: number }>;
}

interface RecommendationItem {
  id: string;
  priority: "Tinggi" | "Sedang" | "Peluang";
  title: string;
  detail: string;
  action: string;
}

export interface AnalyzeTabProps {
  allPeriodPogItems?: any[];
  pogDataProcessed: any[];
  scopedRawWorkingData: any[];
  myKiosks: any[];
  allKiosks: any[];
  isBusinessAnalyst: boolean;
  teamMembers: string[];
  teamStats: Array<{ name: string; total: number; totalVisited: number }>;
  teamPositions: Record<string, string>;
  teamAreas: Record<string, string>;
  teamProvinces: Record<string, string>;
  employees: any[];
  filterBelowMonth: string;
  filterBelowCrop: string;
  setFilterBelowCrop: (v: string) => void;
  overviewUseMt: boolean;
  onSelectPartnerForInput?: (partnerName: string) => void;
}

function fmtMetric(kg: number, useMt: boolean): string {
  const res = formatOverviewVal(kg, useMt);
  return `${res.valueStr} ${res.unit}`;
}

function toChartUnit(kg: number, useMt: boolean): number {
  return Number((useMt ? kg / 1000 : kg).toFixed(2));
}

function formatCompactAxis(value: number): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  const abs = Math.abs(num);
  if (abs >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}jt`;
  }
  if (abs >= 1_000) {
    return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}rb`;
  }
  return String(Math.round(num * 10) / 10);
}

function parseAgingMonths(row: any): number {
  const raw = row?.aging ?? row?.latestRow?.aging;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const PRIORITY_STYLE: Record<RecommendationItem["priority"], string> = {
  Tinggi: "bg-rose-50 text-rose-700 border-rose-200",
  Sedang: "bg-amber-50 text-amber-800 border-amber-200",
  Peluang: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

export default function AnalyzeTab({
  allPeriodPogItems,
  pogDataProcessed,
  scopedRawWorkingData,
  myKiosks,
  allKiosks,
  isBusinessAnalyst,
  teamMembers,
  teamPositions,
  teamAreas,
  employees,
  filterBelowMonth,
  filterBelowCrop,
  setFilterBelowCrop,
  overviewUseMt,
  onSelectPartnerForInput,
}: AnalyzeTabProps) {
  const [subject, setSubject] = useState<AnalyzeSubject>("partner");
  const [selectedEntityKey, setSelectedEntityKey] = useState<string>("ALL");
  const [entitySearch, setEntitySearch] = useState<string>("");
  const [compareMetric, setCompareMetric] = useState<CompareMetricKey>("pog");
  const [totalChartPicklist, setTotalChartPicklist] =
    useState<TotalChartPicklist>("all");
  const [selectedTotalChannel, setSelectedTotalChannel] = useState<string>("ALL");
  const [isChannelDropdownOpen, setIsChannelDropdownOpen] = useState<boolean>(false);
  const [channelSearchQuery, setChannelSearchQuery] = useState<string>("");
  const channelDropdownRef = useRef<HTMLDivElement | null>(null);
  const channelSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedTotalHybrid, setSelectedTotalHybrid] = useState<string>("ALL");
  const [selectedTotalEmployee, setSelectedTotalEmployee] = useState<string>("ALL");
  const [matrixMetric, setMatrixMetric] = useState<MatrixMetricKey>("pog");
  const [teamLineLimit, setTeamLineLimit] = useState<"top5" | "top8" | "all">("top5");
  const [customTeamKeys, setCustomTeamKeys] = useState<string[] | null>(null);
  const [showTeamValueLabels, setShowTeamValueLabels] = useState<boolean>(true);

  const unitLabel = overviewUseMt ? "MT" : "Kg";

  // Switch subject cleanly and reset entity selection
  const handleChangeSubject = (next: AnalyzeSubject) => {
    setSubject(next);
    setSelectedEntityKey("ALL");
    setEntitySearch("");
  };

  // Deduplicated lot items across all 12 months
  const normalizedLotItems = useMemo(() => {
    const source =
      allPeriodPogItems && allPeriodPogItems.length > 0
        ? allPeriodPogItems
        : pogDataProcessed && pogDataProcessed.length > 0
          ? pogDataProcessed
          : (scopedRawWorkingData || []).map((d) => ({
              kiosk: d.kiosk || "Tanpa Partner",
              pic: getResolvedPic(d.kiosk, "", d.user, d.lot, d.pic) || "Belum Terpetakan",
              area: d.area || "-",
              category: getValidCategory(d.category, undefined, d.kiosk) || "Uncategorized",
              crops: d.crops || "Belum Terpetakan",
              hybrid: d.hybrid || "Belum Terpetakan",
              lot: d.lot || "",
              latestRow: d,
            }));

    return source.filter((item) => {
      if (
        filterBelowCrop &&
        filterBelowCrop !== "All" &&
        !checkCropMatch(item.crops, filterBelowCrop)
      ) {
        return false;
      }
      return true;
    });
  }, [allPeriodPogItems, pogDataProcessed, scopedRawWorkingData, filterBelowCrop]);

  // Build entity directory & per-month metrics for the active subject (Partner or Team)
  const entityOptions = useMemo<EntityOption[]>(() => {
    const map = new Map<string, EntityOption>();
    const scopedKiosks = isBusinessAnalyst ? allKiosks : myKiosks;
    const empById: Record<string, any> = {};
    (employees || []).forEach((e) => {
      if (e?.doc_id) empById[String(e.doc_id)] = e;
    });

    const makeEmptyMonthly = () => {
      const m: Record<string, { pog: number; ending: number; idle: number; sellIn: number }> = {};
      FISCAL_MONTHS.forEach((fm) => {
        m[fm.prop] = { pog: 0, ending: 0, idle: 0, sellIn: 0 };
      });
      return m;
    };

    if (subject === "partner") {
      if (!filterBelowCrop || filterBelowCrop === "All") {
        (scopedKiosks || []).forEach((k) => {
          const name = String(k?.name || k?.partner_name || "").trim();
          const clean = cleanForMatch(name);
          if (!clean) return;
          const emp = k?.pic_employee_id ? empById[String(k.pic_employee_id)] : null;
          const picName =
            emp?.name ||
            getResolvedPic(name, k?.pic, undefined, undefined, k?.pic_name) ||
            "Belum Terpetakan";
          const area = String(k?.area || emp?.area || "-").trim() || "-";
          const category = getValidCategory(k?.category, undefined, name) || "Partner";
          map.set(clean, {
            cleanKey: clean,
            label: name,
            subLabel: `${category} · ${picName}`,
            area,
            totalPogKg: 0,
            latestEndingKg: 0,
            latestIdleKg: 0,
            agingOver6Kg: 0,
            monthlyKg: makeEmptyMonthly(),
          });
        });
      }
    } else {
      (teamMembers || []).forEach((mName) => {
        const clean = cleanForMatch(mName);
        if (!clean) return;
        const pos = normalizePosition(getFromRecord<string>(teamPositions, mName) || "");
        if (pos === "Unknown" || pos === "Belum Terpetakan") return;
        const area = getFromRecord<string>(teamAreas, mName) || "-";
        map.set(clean, {
          cleanKey: clean,
          label: mName,
          subLabel: `${pos} · ${area}`,
          area,
          totalPogKg: 0,
          latestEndingKg: 0,
          latestIdleKg: 0,
          agingOver6Kg: 0,
          monthlyKg: makeEmptyMonthly(),
        });
      });
    }

    const currCalMonth = new Date().getMonth();

    normalizedLotItems.forEach((item) => {
      const entityName =
        subject === "partner"
          ? String(item.kiosk || "Tanpa Partner").trim()
          : String(item.pic || "").trim();
      const clean = cleanForMatch(entityName);
      if (
        !clean ||
        (subject === "team" && (clean === "belumterpetakan" || clean === "unknown"))
      ) {
        return;
      }

      const existing = map.get(clean) || {
        cleanKey: clean,
        label: entityName,
        subLabel:
          subject === "partner"
            ? `${item.category || "Partner"} · ${item.pic || "-"}`
            : `${normalizePosition(getFromRecord<string>(teamPositions, entityName) || "Sales")} · ${item.area || "-"}`,
        area: String(item.area || "-"),
        totalPogKg: 0,
        latestEndingKg: 0,
        latestIdleKg: 0,
        agingOver6Kg: 0,
        monthlyKg: makeEmptyMonthly(),
      };

      const d = item.latestRow || {};
      const hasAnyFiscal = FISCAL_PROPS.some((p) => Boolean(d["has_" + p]));

      if (!hasAnyFiscal) {
        const fallbackCfg =
          FISCAL_MONTHS.find((fm) => fm.monthIdx === currCalMonth) || FISCAL_MONTHS[0];
        const qty = safeParseFloat(d.stock);
        existing.monthlyKg[fallbackCfg.prop].sellIn += qty;
        existing.monthlyKg[fallbackCfg.prop].ending += qty;
        existing.latestEndingKg += qty;
      } else {
        let runningQty = 0;
        let hasStarted = false;
        let lastKnownEnding = 0;
        let lastKnownIdle = 0;

        FISCAL_MONTHS.forEach((cfg) => {
          const hasCell = Boolean(d["has_" + cfg.prop]);
          const inVal = hasCell ? safeParseFloat(d["in_" + cfg.prop]) : 0;
          const endingVal = hasCell
            ? safeParseFloat(d[cfg.prop])
            : hasStarted
              ? runningQty
              : 0;
          const openingVal = hasStarted ? runningQty : 0;
          const recordedPog = hasCell ? safeParseFloat(d["pog_" + cfg.prop]) : 0;
          const pogVal = hasCell
            ? (recordedPog > 0 ? recordedPog : Math.max(0, openingVal + inVal - endingVal))
            : 0;
          const idleVal =
            hasCell && d["idle_raw_" + cfg.prop] !== undefined
              ? safeParseFloat(d["idle_raw_" + cfg.prop])
              : Number((openingVal - Math.max(0, pogVal)).toFixed(4));

          if (hasCell || hasStarted) {
            existing.monthlyKg[cfg.prop].sellIn += inVal;
            existing.monthlyKg[cfg.prop].ending += endingVal;
            existing.monthlyKg[cfg.prop].pog += pogVal;
            existing.monthlyKg[cfg.prop].idle += idleVal;
            existing.totalPogKg += pogVal;
            lastKnownEnding = endingVal;
            lastKnownIdle = idleVal;
          }
          if (hasCell) {
            hasStarted = true;
            runningQty = endingVal;
          }
        });

        existing.latestEndingKg += lastKnownEnding;
        existing.latestIdleKg += lastKnownIdle;
        if (parseAgingMonths(item) >= 6 && lastKnownEnding > 0) {
          existing.agingOver6Kg += lastKnownEnding;
        }
      }

      map.set(clean, existing);
    });

    const list = Array.from(map.values());
    list.sort((a, b) => b.totalPogKg - a.totalPogKg || a.label.localeCompare(b.label));
    return list;
  }, [
    subject,
    filterBelowCrop,
    isBusinessAnalyst,
    allKiosks,
    myKiosks,
    employees,
    teamMembers,
    teamPositions,
    teamAreas,
    normalizedLotItems,
  ]);

  const filteredEntityOptions = useMemo(() => {
    const q = entitySearch.trim().toLowerCase();
    if (!q) return entityOptions;
    return entityOptions.filter(
      (e) =>
        e.label.toLowerCase().includes(q) ||
        e.subLabel.toLowerCase().includes(q) ||
        e.area.toLowerCase().includes(q),
    );
  }, [entityOptions, entitySearch]);

  const selectedEntity = useMemo(
    () =>
      selectedEntityKey === "ALL"
        ? null
        : entityOptions.find((e) => e.cleanKey === selectedEntityKey) || null,
    [entityOptions, selectedEntityKey],
  );

  // Build 12-month dataset for the active Subject + Selected Entity (ALL or specific)
  const monthlySeries = useMemo<MonthlyBucket[]>(() => {
    const buckets: Record<
      string,
      {
        openingKg: number;
        sellInKg: number;
        endingKg: number;
        pogKg: number;
        idleKg: number;
        activePartnerSet: Set<string>;
        visitedPartnerSet: Set<string>;
      }
    > = {};

    FISCAL_MONTHS.forEach((fm) => {
      buckets[fm.prop] = {
        openingKg: 0,
        sellInKg: 0,
        endingKg: 0,
        pogKg: 0,
        idleKg: 0,
        activePartnerSet: new Set<string>(),
        visitedPartnerSet: new Set<string>(),
      };
    });

    const q = entitySearch.trim().toLowerCase();
    const currCalMonth = new Date().getMonth();

    normalizedLotItems.forEach((item) => {
      const targetName =
        subject === "partner"
          ? String(item.kiosk || "Tanpa Partner").trim()
          : String(item.pic || "").trim();
      const targetClean = cleanForMatch(targetName);

      if (selectedEntityKey !== "ALL") {
        if (targetClean !== selectedEntityKey) return;
      } else if (q) {
        const matchesName = targetName.toLowerCase().includes(q);
        const matchesArea = String(item.area || "").toLowerCase().includes(q);
        if (!matchesName && !matchesArea) return;
      }

      const d = item.latestRow || {};
      const kioskClean = cleanForMatch(item.kiosk || "Tanpa Partner");
      const hasAnyFiscal = FISCAL_PROPS.some((p) => Boolean(d["has_" + p]));

      if (!hasAnyFiscal) {
        const fallbackCfg =
          FISCAL_MONTHS.find((fm) => fm.monthIdx === currCalMonth) || FISCAL_MONTHS[0];
        const qty = safeParseFloat(d.stock);
        buckets[fallbackCfg.prop].sellInKg += qty;
        buckets[fallbackCfg.prop].endingKg += qty;
        if (kioskClean) buckets[fallbackCfg.prop].activePartnerSet.add(kioskClean);
        if (
          kioskClean &&
          String(d["upd_" + fallbackCfg.prop] || "").trim().toLowerCase() === "sales"
        ) {
          buckets[fallbackCfg.prop].visitedPartnerSet.add(kioskClean);
        }
        return;
      }

      let runningQty = 0;
      let hasStarted = false;

      FISCAL_MONTHS.forEach((cfg) => {
        const hasCell = Boolean(d["has_" + cfg.prop]);
        const inVal = hasCell ? safeParseFloat(d["in_" + cfg.prop]) : 0;
        const endingVal = hasCell
          ? safeParseFloat(d[cfg.prop])
          : hasStarted
            ? runningQty
            : 0;
        const openingVal = hasStarted ? runningQty : 0;
        const recordedPog = hasCell ? safeParseFloat(d["pog_" + cfg.prop]) : 0;
        const pogVal = hasCell
          ? (recordedPog > 0 ? recordedPog : Math.max(0, openingVal + inVal - endingVal))
          : 0;
        const idleVal =
          hasCell && d["idle_raw_" + cfg.prop] !== undefined
            ? safeParseFloat(d["idle_raw_" + cfg.prop])
            : Number((openingVal - Math.max(0, pogVal)).toFixed(4));

        if (hasCell || hasStarted) {
          buckets[cfg.prop].openingKg += openingVal;
          buckets[cfg.prop].sellInKg += inVal;
          buckets[cfg.prop].endingKg += endingVal;
          buckets[cfg.prop].pogKg += pogVal;
          buckets[cfg.prop].idleKg += idleVal;

          if (kioskClean && (hasCell || endingVal > 0)) {
            buckets[cfg.prop].activePartnerSet.add(kioskClean);
            if (String(d["upd_" + cfg.prop] || "").trim().toLowerCase() === "sales") {
              buckets[cfg.prop].visitedPartnerSet.add(kioskClean);
            }
          }
        }

        if (hasCell) {
          hasStarted = true;
          runningQty = endingVal;
        }
      });
    });

    return FISCAL_MONTHS.map((fm) => {
      const b = buckets[fm.prop];
      const denom = b.openingKg + b.sellInKg;
      const pogRatePct = denom > 0 ? Math.max(0, Math.min(100, (b.pogKg / denom) * 100)) : 0;
      const activePartners = b.activePartnerSet.size;
      const visitedPartners = b.visitedPartnerSet.size;
      const visitPct =
        activePartners > 0 ? Math.round((visitedPartners / activePartners) * 100) : 0;

      return {
        monthKey: fm.key,
        monthLabel: fm.label,
        fullLabel: fm.fullLabel,
        prop: fm.prop,
        openingKg: b.openingKg,
        sellInKg: b.sellInKg,
        endingKg: b.endingKg,
        pogKg: b.pogKg,
        idleKg: b.idleKg,
        pogRatePct: Number(pogRatePct.toFixed(1)),
        activePartners,
        visitedPartners,
        visitPct,
        Opening: toChartUnit(b.openingKg, overviewUseMt),
        SellIn: toChartUnit(b.sellInKg, overviewUseMt),
        Ending: toChartUnit(b.endingKg, overviewUseMt),
        POG: toChartUnit(b.pogKg, overviewUseMt),
        Idle: toChartUnit(b.idleKg, overviewUseMt),
      };
    });
  }, [normalizedLotItems, subject, selectedEntityKey, entitySearch, overviewUseMt]);

  useEffect(() => {
    if (!isChannelDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        channelDropdownRef.current &&
        !channelDropdownRef.current.contains(e.target as Node)
      ) {
        setIsChannelDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsChannelDropdownOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    const timer = window.setTimeout(() => {
      channelSearchInputRef.current?.focus();
    }, 20);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
      window.clearTimeout(timer);
    };
  }, [isChannelDropdownOpen, totalChartPicklist]);

  const handleChangeTotalPicklist = (next: TotalChartPicklist) => {
    setTotalChartPicklist(next);
    setIsChannelDropdownOpen(false);
    setChannelSearchQuery("");

    if (next === "channel") {
      setSelectedTotalHybrid("ALL");
      setSelectedTotalEmployee("ALL");
    } else if (next === "hybrid") {
      setSelectedTotalChannel("ALL");
      setSelectedTotalEmployee("ALL");
    } else if (next === "employee") {
      setSelectedTotalChannel("ALL");
      setSelectedTotalHybrid("ALL");
    } else {
      if (selectedTotalChannel === "CATEGORY:DISTRIBUTOR") {
        setSelectedTotalChannel("ALL");
      }
      setSelectedTotalHybrid("ALL");
      setSelectedTotalEmployee("ALL");
    }
  };

  // All available channels (partners) for the searchable dropdown + Distributor lookup
  const { distributorCleanSet, channelDropdownOptions } = useMemo(() => {
    const distSet = new Set<string>();
    const optMap = new Map<
      string,
      { cleanKey: string; label: string; category: string; area: string }
    >();
    const scopedKiosks = isBusinessAnalyst ? allKiosks : myKiosks;

    (scopedKiosks || []).forEach((k) => {
      const label = String(k?.name || k?.partner_name || "").trim();
      const clean = cleanForMatch(label);
      if (!clean) return;
      const cat = getValidCategory(k?.category, undefined, label) || "Partner";
      if (cleanForMatch(cat) === "distributor") {
        distSet.add(clean);
      }
      optMap.set(clean, {
        cleanKey: clean,
        label,
        category: cat,
        area: String(k?.area || "-").trim() || "-",
      });
    });

    normalizedLotItems.forEach((item) => {
      const label = String(item.kiosk || "").trim();
      const clean = cleanForMatch(label);
      if (!clean) return;
      const cat = getValidCategory(item.category, undefined, label) || "Partner";
      if (cleanForMatch(cat) === "distributor") {
        distSet.add(clean);
      }
      if (!optMap.has(clean)) {
        optMap.set(clean, {
          cleanKey: clean,
          label,
          category: cat,
          area: String(item.area || "-").trim() || "-",
        });
      }
    });

    const list = Array.from(optMap.values()).sort((a, b) =>
      a.label.localeCompare(b.label, "id-ID"),
    );

    return { distributorCleanSet: distSet, channelDropdownOptions: list };
  }, [isBusinessAnalyst, allKiosks, myKiosks, normalizedLotItems]);

  const distributorChannelOptions = useMemo(
    () =>
      channelDropdownOptions.filter(
        (opt) =>
          cleanForMatch(opt.category) === "distributor" ||
          distributorCleanSet.has(opt.cleanKey),
      ),
    [channelDropdownOptions, distributorCleanSet],
  );

  const filteredChannelOptions = useMemo(() => {
    const q = channelSearchQuery.trim().toLowerCase();
    if (!q) return channelDropdownOptions;
    return channelDropdownOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.category.toLowerCase().includes(q) ||
        opt.area.toLowerCase().includes(q),
    );
  }, [channelDropdownOptions, channelSearchQuery]);

  const selectedTotalChannelMeta = useMemo(() => {
    if (selectedTotalChannel === "ALL") {
      return { key: "ALL", label: "Semua Channel" };
    }
    if (selectedTotalChannel === "CATEGORY:DISTRIBUTOR") {
      return { key: "CATEGORY:DISTRIBUTOR", label: "Semua Distributor" };
    }
    const found = channelDropdownOptions.find(
      (o) => o.cleanKey === selectedTotalChannel,
    );
    return found
      ? { key: found.cleanKey, label: found.label }
      : { key: "ALL", label: "Semua Channel" };
  }, [selectedTotalChannel, channelDropdownOptions]);

  // All available hybrids for the Picklist = Hybrid dropdown
  const hybridDropdownOptions = useMemo(() => {
    const map = new Map<string, { cleanKey: string; label: string; crops: string }>();
    normalizedLotItems.forEach((item) => {
      const label = String(item.hybrid || "").trim();
      const clean = cleanForMatch(label);
      if (!clean || clean === "belumterpetakan" || clean === "unknown") return;
      if (!map.has(clean)) {
        map.set(clean, {
          cleanKey: clean,
          label,
          crops: String(item.crops || "-").trim() || "-",
        });
      }
    });
    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, "id-ID"),
    );
  }, [normalizedLotItems]);

  const filteredHybridOptions = useMemo(() => {
    const q = channelSearchQuery.trim().toLowerCase();
    if (!q) return hybridDropdownOptions;
    return hybridDropdownOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.crops.toLowerCase().includes(q),
    );
  }, [hybridDropdownOptions, channelSearchQuery]);

  const selectedTotalHybridMeta = useMemo(() => {
    if (selectedTotalHybrid === "ALL") {
      return { key: "ALL", label: "Semua Hybrids" };
    }
    const found = hybridDropdownOptions.find(
      (o) => o.cleanKey === selectedTotalHybrid,
    );
    return found
      ? { key: found.cleanKey, label: found.label }
      : { key: "ALL", label: "Semua Hybrids" };
  }, [selectedTotalHybrid, hybridDropdownOptions]);

  // All available employees for the searchable Employee dropdown
  const employeeDropdownOptions = useMemo(() => {
    const map = new Map<
      string,
      { cleanKey: string; label: string; position: string; area: string }
    >();

    (teamMembers || []).forEach((mName) => {
      const clean = cleanForMatch(mName);
      if (!clean) return;
      const pos = normalizePosition(getFromRecord<string>(teamPositions, mName) || "");
      if (pos === "Unknown" || pos === "Belum Terpetakan") return;
      const area = getFromRecord<string>(teamAreas, mName) || "-";
      map.set(clean, {
        cleanKey: clean,
        label: mName,
        position: pos,
        area: String(area || "-").trim() || "-",
      });
    });

    (employees || []).forEach((emp) => {
      const label = String(emp?.name || emp?.full_name || "").trim();
      const clean = cleanForMatch(label);
      if (!clean) return;
      const pos = normalizePosition(String(emp?.position || "Sales"));
      if (pos === "Unknown" || pos === "Belum Terpetakan") return;
      if (!map.has(clean)) {
        map.set(clean, {
          cleanKey: clean,
          label,
          position: pos,
          area: String(emp?.area || "-").trim() || "-",
        });
      }
    });

    normalizedLotItems.forEach((item) => {
      const label = String(item.pic || "").trim();
      const clean = cleanForMatch(label);
      if (!clean || clean === "belumterpetakan" || clean === "unknown") return;
      if (!map.has(clean)) {
        map.set(clean, {
          cleanKey: clean,
          label,
          position: normalizePosition(
            getFromRecord<string>(teamPositions, label) || "Sales",
          ),
          area: String(item.area || "-").trim() || "-",
        });
      }
    });

    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, "id-ID"),
    );
  }, [teamMembers, teamPositions, teamAreas, employees, normalizedLotItems]);

  const filteredEmployeeOptions = useMemo(() => {
    const q = channelSearchQuery.trim().toLowerCase();
    if (!q) return employeeDropdownOptions;
    return employeeDropdownOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.position.toLowerCase().includes(q) ||
        opt.area.toLowerCase().includes(q),
    );
  }, [employeeDropdownOptions, channelSearchQuery]);

  const selectedTotalEmployeeMeta = useMemo(() => {
    if (selectedTotalEmployee === "ALL") {
      return { key: "ALL", label: "Semua Employee" };
    }
    const found = employeeDropdownOptions.find(
      (o) => o.cleanKey === selectedTotalEmployee,
    );
    return found
      ? { key: found.cleanKey, label: found.label }
      : { key: "ALL", label: "Semua Employee" };
  }, [selectedTotalEmployee, employeeDropdownOptions]);

  // Single-line Total monthly series (filtered by Picklist / Channel / Hybrid / Employee)
  const totalLineSeries = useMemo(() => {
    const metricLabel =
      compareMetric === "sellIn"
        ? "Stock In"
        : compareMetric === "ending"
          ? "Ending Stock"
          : compareMetric === "idle"
            ? "Idle Stock"
            : "POG";

    let points: Array<{
      monthLabel: string;
      fullLabel: string;
      totalKg: number;
      totalValue: number;
    }>;

    if (
      selectedTotalChannelMeta.key === "ALL" &&
      selectedTotalHybridMeta.key === "ALL" &&
      selectedTotalEmployeeMeta.key === "ALL"
    ) {
      points = monthlySeries.map((m) => {
        const kg =
          compareMetric === "sellIn"
            ? m.sellInKg
            : compareMetric === "ending"
              ? m.endingKg
              : compareMetric === "idle"
                ? m.idleKg
                : m.pogKg;
        const safeKg = compareMetric === "idle" ? kg : Math.max(0, kg);
        return {
          monthLabel: m.monthLabel,
          fullLabel: m.fullLabel,
          totalKg: safeKg,
          totalValue: toChartUnit(safeKg, overviewUseMt),
        };
      });
    } else {
      const buckets: Record<
        string,
        { sellInKg: number; endingKg: number; pogKg: number; idleKg: number }
      > = {};
      FISCAL_MONTHS.forEach((fm) => {
        buckets[fm.prop] = { sellInKg: 0, endingKg: 0, pogKg: 0, idleKg: 0 };
      });

      const currCalMonth = new Date().getMonth();
      const q = entitySearch.trim().toLowerCase();
      const isAllChannel = selectedTotalChannelMeta.key === "ALL";
      const isDistOnly = selectedTotalChannelMeta.key === "CATEGORY:DISTRIBUTOR";

      normalizedLotItems.forEach((item) => {
        const kioskName = String(item.kiosk || "").trim();
        const kioskClean = cleanForMatch(kioskName);
        const hybridClean = cleanForMatch(item.hybrid || "");
        const picClean = cleanForMatch(item.pic || "");

        if (selectedTotalHybridMeta.key !== "ALL") {
          if (hybridClean !== selectedTotalHybridMeta.key) return;
        }

        if (selectedTotalEmployeeMeta.key !== "ALL") {
          if (picClean !== selectedTotalEmployeeMeta.key) return;
        }

        if (isDistOnly) {
          const isDist =
            cleanForMatch(item.category) === "distributor" ||
            (kioskClean && distributorCleanSet.has(kioskClean));
          if (!isDist) return;
        } else if (!isAllChannel && kioskClean !== selectedTotalChannelMeta.key) {
          return;
        }

        if (
          selectedTotalEmployeeMeta.key === "ALL" &&
          subject === "team" &&
          selectedEntityKey !== "ALL"
        ) {
          if (picClean !== selectedEntityKey) return;
        } else if (
          (isAllChannel || isDistOnly) &&
          subject === "partner" &&
          selectedEntityKey !== "ALL"
        ) {
          if (kioskClean !== selectedEntityKey) return;
        } else if ((isAllChannel || isDistOnly) && q) {
          const targetName =
            subject === "partner" ? kioskName : String(item.pic || "").trim();
          const matchesName = targetName.toLowerCase().includes(q);
          const matchesArea = String(item.area || "").toLowerCase().includes(q);
          if (!matchesName && !matchesArea) return;
        }

        const d = item.latestRow || {};
        const hasAnyFiscal = FISCAL_PROPS.some((p) => Boolean(d["has_" + p]));

        if (!hasAnyFiscal) {
          const fallbackCfg =
            FISCAL_MONTHS.find((fm) => fm.monthIdx === currCalMonth) || FISCAL_MONTHS[0];
          const qty = safeParseFloat(d.stock);
          buckets[fallbackCfg.prop].sellInKg += qty;
          buckets[fallbackCfg.prop].endingKg += qty;
          return;
        }

        let runningQty = 0;
        let hasStarted = false;

        FISCAL_MONTHS.forEach((cfg) => {
          const hasCell = Boolean(d["has_" + cfg.prop]);
          const inVal = hasCell ? safeParseFloat(d["in_" + cfg.prop]) : 0;
          const endingVal = hasCell
            ? safeParseFloat(d[cfg.prop])
            : hasStarted
              ? runningQty
              : 0;
          const openingVal = hasStarted ? runningQty : 0;
          const recordedPog = hasCell ? safeParseFloat(d["pog_" + cfg.prop]) : 0;
          const pogVal = hasCell
            ? (recordedPog > 0 ? recordedPog : Math.max(0, openingVal + inVal - endingVal))
            : 0;
          const idleVal =
            hasCell && d["idle_raw_" + cfg.prop] !== undefined
              ? safeParseFloat(d["idle_raw_" + cfg.prop])
              : Number((openingVal - Math.max(0, pogVal)).toFixed(4));

          if (hasCell || hasStarted) {
            buckets[cfg.prop].sellInKg += inVal;
            buckets[cfg.prop].endingKg += endingVal;
            buckets[cfg.prop].pogKg += pogVal;
            buckets[cfg.prop].idleKg += idleVal;
          }

          if (hasCell) {
            hasStarted = true;
            runningQty = endingVal;
          }
        });
      });

      points = FISCAL_MONTHS.map((fm) => {
        const b = buckets[fm.prop];
        const kg =
          compareMetric === "sellIn"
            ? b.sellInKg
            : compareMetric === "ending"
              ? b.endingKg
              : compareMetric === "idle"
                ? b.idleKg
                : b.pogKg;
        const safeKg = compareMetric === "idle" ? kg : Math.max(0, kg);
        return {
          monthLabel: fm.label,
          fullLabel: fm.fullLabel,
          totalKg: safeKg,
          totalValue: toChartUnit(safeKg, overviewUseMt),
        };
      });
    }

    const activePts = points.filter((p) =>
      compareMetric === "idle" ? p.totalKg !== 0 : p.totalKg > 0,
    );
    const sumKg = points.reduce((s, p) => s + p.totalKg, 0);
    const avgKg = activePts.length > 0 ? sumKg / activePts.length : 0;
    const peakPoint =
      [...points].sort((a, b) => b.totalKg - a.totalKg)[0] || points[0];
    const latestPoint =
      activePts[activePts.length - 1] || points[points.length - 1];

    return {
      metricLabel,
      points,
      sumKg,
      avgKg,
      peakLabel: peakPoint?.monthLabel || "-",
      peakKg: peakPoint?.totalKg || 0,
      latestLabel: latestPoint?.monthLabel || "-",
      latestKg: latestPoint?.totalKg || 0,
    };
  }, [
    compareMetric,
    selectedTotalChannelMeta,
    selectedTotalHybridMeta,
    selectedTotalEmployeeMeta,
    monthlySeries,
    overviewUseMt,
    normalizedLotItems,
    distributorCleanSet,
    subject,
    selectedEntityKey,
    entitySearch,
  ]);

  // Highlighted month from global Header selector
  const highlightedMonthLabel = useMemo(() => {
    const idx = resolveMonthIdxFromFilter(filterBelowMonth);
    if (idx === -1) return null;
    const found = FISCAL_MONTHS.find((fm) => fm.monthIdx === idx);
    return found ? found.label : null;
  }, [filterBelowMonth]);

  // KPI Summary across 12 months
  const kpiSummary = useMemo(() => {
    const totalPogKg = monthlySeries.reduce((s, m) => s + m.pogKg, 0);
    const totalSellInKg = monthlySeries.reduce((s, m) => s + m.sellInKg, 0);
    const activeMonths = monthlySeries.filter(
      (m) => m.endingKg > 0 || m.sellInKg > 0 || m.pogKg > 0,
    );
    const latestActive = activeMonths[activeMonths.length - 1] || monthlySeries[monthlySeries.length - 1];
    const peakMonth =
      [...monthlySeries].sort((a, b) => b.pogKg - a.pogKg)[0] || monthlySeries[0];
    const avgMonthlyPogKg =
      activeMonths.length > 0 ? totalPogKg / activeMonths.length : 0;

    const totalActivePartnerMonths = monthlySeries.reduce((s, m) => s + m.activePartners, 0);
    const totalVisitedPartnerMonths = monthlySeries.reduce((s, m) => s + m.visitedPartners, 0);
    const avgVisitPct =
      totalActivePartnerMonths > 0
        ? Math.round((totalVisitedPartnerMonths / totalActivePartnerMonths) * 100)
        : 0;

    const firstActiveMonth = monthlySeries.find(
      (m) => m.openingKg > 0 || m.sellInKg > 0 || m.endingKg > 0 || m.pogKg > 0,
    );
    const initialOpeningKg = firstActiveMonth ? firstActiveMonth.openingKg : 0;
    const overallDenom = initialOpeningKg + totalSellInKg;
    const overallPogRatePct =
      overallDenom > 0
        ? Math.max(0, Math.min(100, (totalPogKg / overallDenom) * 100))
        : 0;
    const latestIdlePct =
      latestActive && latestActive.endingKg > 0
        ? (latestActive.idleKg / latestActive.endingKg) * 100
        : 0;

    const agingKg = selectedEntity
      ? selectedEntity.agingOver6Kg
      : filteredEntityOptions.reduce((s, e) => s + e.agingOver6Kg, 0);

    return {
      totalPogKg,
      totalSellInKg,
      latestEndingKg: latestActive?.endingKg || 0,
      latestIdleKg: latestActive?.idleKg || 0,
      latestIdlePct,
      latestMonthLabel: latestActive?.monthLabel || "-",
      peakMonthLabel: peakMonth?.monthLabel || "-",
      peakPogKg: peakMonth?.pogKg || 0,
      avgMonthlyPogKg,
      avgVisitPct,
      overallPogRatePct,
      agingKg,
    };
  }, [monthlySeries, selectedEntity, filteredEntityOptions]);

  // Subject-aware recommendations derived from the 12-month trajectory
  const recommendations = useMemo<RecommendationItem[]>(() => {
    const recs: RecommendationItem[] = [];
    const activeMonths = monthlySeries.filter(
      (m) => m.endingKg > 0 || m.sellInKg > 0 || m.pogKg > 0,
    );
    const subjectTitle = selectedEntity
      ? selectedEntity.label
      : subject === "partner"
        ? "Seluruh Partner"
        : "Seluruh Tim";

    if (kpiSummary.agingKg > 0) {
      recs.push({
        id: "rec_aging",
        priority: "Tinggi",
        title: `Stok Aging >= 6 Bulan Terdeteksi pada ${subjectTitle}`,
        detail: `Terdapat ${fmtMetric(kpiSummary.agingKg, overviewUseMt)} stok berusia >= 6 bulan yang berisiko menurunkan kualitas benih.`,
        action:
          subject === "partner"
            ? "Prioritaskan program percepatan sell-out atau relokasi lot ke partner dengan serapan tinggi."
            : "Arahkan anggota tim memfokuskan kunjungan pada partner dengan lot aging tertinggi.",
      });
    }

    const lowVisitMonths = activeMonths.filter(
      (m) => m.activePartners > 0 && m.visitPct < 60,
    );
    if (lowVisitMonths.length > 0) {
      recs.push({
        id: "rec_visit",
        priority: lowVisitMonths.length >= 4 ? "Tinggi" : "Sedang",
        title: `Kepatuhan Kunjungan Sales < 60% di ${lowVisitMonths.length} Bulan Aktif`,
        detail: `Bulan dengan cakupan kunjungan rendah: ${lowVisitMonths.slice(0, 4).map((m) => `${m.monthLabel} (${m.visitPct}%)`).join(", ")}.`,
        action:
          subject === "partner"
            ? "Jadwalkan kunjungan sales opname rutin tiap bulan agar selisih stok dan POG tercatat akurat."
            : "Evaluasi jadwal rute tim agar seluruh partner berstok dikunjungi sebelum penutupan bulan.",
      });
    }

    const highIdleMonths = activeMonths.filter(
      (m) => m.endingKg > 0 && m.idleKg >= m.endingKg * 0.45,
    );
    if (highIdleMonths.length > 0) {
      const worst = [...highIdleMonths].sort((a, b) => b.idleKg - a.idleKg)[0];
      recs.push({
        id: "rec_idle",
        priority: "Sedang",
        title: `Penumpukan Stok Idle pada ${highIdleMonths.length} Bulan`,
        detail: `Puncak stok tertahan terjadi pada ${worst.monthLabel} sebesar ${fmtMetric(worst.idleKg, overviewUseMt)} dari ending stock ${fmtMetric(worst.endingKg, overviewUseMt)}.`,
        action:
          "Kurangi pengiriman baru sementara saat rasio idle > 45% dan dorong aktivitas demand creation.",
      });
    }

    if (kpiSummary.peakPogKg > 0) {
      recs.push({
        id: "rec_peak",
        priority: "Peluang",
        title: `Puncak Serapan POG ${subjectTitle} di Bulan ${kpiSummary.peakMonthLabel}`,
        detail: `POG tertinggi mencapai ${fmtMetric(kpiSummary.peakPogKg, overviewUseMt)} (rata-rata ${fmtMetric(kpiSummary.avgMonthlyPogKg, overviewUseMt)}/bulan aktif).`,
        action:
          "Siapkan buffer pengiriman DR 1 bulan sebelum periode puncak musim tanam agar tidak terjadi stock-out.",
      });
    }

    return recs;
  }, [monthlySeries, selectedEntity, subject, kpiSummary, overviewUseMt]);

  // TEAM x MONTH MATRIX CHART DATA (Left Y-axis: Team Names, Bottom X-axis: Months)
  const teamMatrix = useMemo(() => {
    const teamMap = new Map<
      string,
      {
        cleanKey: string;
        name: string;
        subLabel: string;
        totalPogKg: number;
        totalMetricKg: number;
        months: Record<
          string,
          { pog: number; sellIn: number; ending: number; idle: number }
        >;
      }
    >();

    const makeMonths = () => {
      const m: Record<string, { pog: number; sellIn: number; ending: number; idle: number }> = {};
      FISCAL_MONTHS.forEach((fm) => {
        m[fm.prop] = { pog: 0, sellIn: 0, ending: 0, idle: 0 };
      });
      return m;
    };

    (teamMembers || []).forEach((mName) => {
      const clean = cleanForMatch(mName);
      if (!clean) return;
      const pos = normalizePosition(getFromRecord<string>(teamPositions, mName) || "");
      if (pos === "Unknown" || pos === "Belum Terpetakan") return;
      const area = getFromRecord<string>(teamAreas, mName) || "-";
      teamMap.set(clean, {
        cleanKey: clean,
        name: mName,
        subLabel: `${pos} · ${area}`,
        totalPogKg: 0,
        totalMetricKg: 0,
        months: makeMonths(),
      });
    });

    const currCalMonth = new Date().getMonth();

    normalizedLotItems.forEach((item) => {
      const picName = String(item.pic || "").trim();
      const clean = cleanForMatch(picName);
      if (!clean || clean === "belumterpetakan" || clean === "unknown") return;

      const entry = teamMap.get(clean) || {
        cleanKey: clean,
        name: picName,
        subLabel: `${normalizePosition(getFromRecord<string>(teamPositions, picName) || "Sales")} · ${item.area || "-"}`,
        totalPogKg: 0,
        totalMetricKg: 0,
        months: makeMonths(),
      };

      const d = item.latestRow || {};
      const hasAnyFiscal = FISCAL_PROPS.some((p) => Boolean(d["has_" + p]));

      if (!hasAnyFiscal) {
        const fallbackCfg =
          FISCAL_MONTHS.find((fm) => fm.monthIdx === currCalMonth) || FISCAL_MONTHS[0];
        const qty = safeParseFloat(d.stock);
        entry.months[fallbackCfg.prop].sellIn += qty;
        entry.months[fallbackCfg.prop].ending += qty;
      } else {
        let runningQty = 0;
        let hasStarted = false;

        FISCAL_MONTHS.forEach((cfg) => {
          const hasCell = Boolean(d["has_" + cfg.prop]);
          const inVal = hasCell ? safeParseFloat(d["in_" + cfg.prop]) : 0;
          const endingVal = hasCell
            ? safeParseFloat(d[cfg.prop])
            : hasStarted
              ? runningQty
              : 0;
          const openingVal = hasStarted ? runningQty : 0;
          const recordedPog = hasCell ? safeParseFloat(d["pog_" + cfg.prop]) : 0;
          const pogVal = hasCell
            ? (recordedPog > 0 ? recordedPog : Math.max(0, openingVal + inVal - endingVal))
            : 0;
          const idleVal =
            hasCell && d["idle_raw_" + cfg.prop] !== undefined
              ? safeParseFloat(d["idle_raw_" + cfg.prop])
              : Number((openingVal - Math.max(0, pogVal)).toFixed(4));

          if (hasCell || hasStarted) {
            entry.months[cfg.prop].sellIn += inVal;
            entry.months[cfg.prop].ending += endingVal;
            entry.months[cfg.prop].pog += pogVal;
            entry.months[cfg.prop].idle += idleVal;
            entry.totalPogKg += pogVal;
          }

          if (hasCell) {
            hasStarted = true;
            runningQty = endingVal;
          }
        });
      }

      teamMap.set(clean, entry);
    });

    const rows = Array.from(teamMap.values()).map((row) => {
      const totalMetricKg = FISCAL_MONTHS.reduce(
        (s, fm) => s + (row.months[fm.prop]?.[matrixMetric] || 0),
        0,
      );
      return { ...row, totalMetricKg };
    });

    rows.sort(
      (a, b) =>
        b.totalMetricKg - a.totalMetricKg ||
        b.totalPogKg - a.totalPogKg ||
        a.name.localeCompare(b.name),
    );

    const lineData = FISCAL_MONTHS.map((fm) => {
      const point: Record<string, any> = {
        monthLabel: fm.label,
        fullMonthLabel: fm.fullLabel,
      };
      rows.forEach((row) => {
        const kgVal = row.months[fm.prop]?.[matrixMetric] || 0;
        const safeMatrixKg = matrixMetric === "idle" ? kgVal : Math.max(0, kgVal);
        point[row.cleanKey] = toChartUnit(safeMatrixKg, overviewUseMt);
      });
      return point;
    });

    return { rows, lineData };
  }, [
    teamMembers,
    teamPositions,
    teamAreas,
    normalizedLotItems,
    matrixMetric,
    overviewUseMt,
  ]);

  const activeTeamLineRows = useMemo(() => {
    if (customTeamKeys && customTeamKeys.length > 0) {
      const set = new Set(customTeamKeys);
      const matched = teamMatrix.rows.filter((r) => set.has(r.cleanKey));
      if (matched.length > 0) return matched;
    }
    if (teamLineLimit === "all") return teamMatrix.rows;
    if (teamLineLimit === "top8") return teamMatrix.rows.slice(0, 8);
    return teamMatrix.rows.slice(0, 5);
  }, [teamMatrix.rows, teamLineLimit, customTeamKeys]);

  const activeTeamKeySet = useMemo(
    () => new Set(activeTeamLineRows.map((r) => r.cleanKey)),
    [activeTeamLineRows],
  );

  const toggleTeamLineRow = (cleanKey: string) => {
    const currentActiveKeys = activeTeamLineRows.map((r) => r.cleanKey);
    if (currentActiveKeys.includes(cleanKey)) {
      if (currentActiveKeys.length <= 1) return;
      setCustomTeamKeys(currentActiveKeys.filter((k) => k !== cleanKey));
    } else {
      setCustomTeamKeys([...currentActiveKeys, cleanKey]);
    }
  };

  const matrixMetricMeta = useMemo(() => {
    switch (matrixMetric) {
      case "sellIn":
        return { label: "Sell-In", color: "#10b981" };
      case "ending":
        return { label: "Ending Stock", color: "#06b6d4" };
      case "idle":
        return { label: "Idle Stock", color: "#f59e0b" };
      default:
        return { label: "POG", color: "#154be2" };
    }
  }, [matrixMetric]);

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        monthlySeries.map((m) => ({
          Bulan: m.fullLabel,
          Opening_Kg: Math.round(m.openingKg),
          Sell_In_Kg: Math.round(m.sellInKg),
          Ending_Stock_Kg: Math.round(m.endingKg),
          POG_Kg: Math.round(m.pogKg),
          POG_Rate_Pct: m.pogRatePct,
          Idle_Kg: Math.round(m.idleKg),
          Partner_Aktif: m.activePartners,
          Partner_Dikunjungi_Sales: m.visitedPartners,
          Kunjungan_Sales_Pct: m.visitPct,
        })),
      ),
      "Tren 12 Bulan",
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        filteredEntityOptions.map((e) => ({
          Subjek: subject === "partner" ? "Partner" : "Team",
          Nama: e.label,
          Keterangan: e.subLabel,
          Area: e.area,
          Total_POG_12Bln_Kg: Math.round(e.totalPogKg),
          Ending_Terakhir_Kg: Math.round(e.latestEndingKg),
          Idle_Terakhir_Kg: Math.round(e.latestIdleKg),
          Aging_Over6Bln_Kg: Math.round(e.agingOver6Kg),
        })),
      ),
      subject === "partner" ? "Ringkasan Partner" : "Ringkasan Tim",
    );

    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        recommendations.map((r) => ({
          Prioritas: r.priority,
          Judul: r.title,
          Temuan: r.detail,
          Rekomendasi: r.action,
        })),
      ),
      "Rekomendasi",
    );

    const slug = `${subject}-${selectedEntity ? selectedEntity.label.replace(/\s+/g, "-") : "semua"}`;
    XLSX.writeFile(wb, `RADAR-Analyze-${slug}.xlsx`);
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header Control Bar */}
      <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4 sm:p-5 flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-[#181a2c] tracking-tight">
              Analyze — Grafik Tren Setiap Bulan
            </h1>
            <p className="text-xs text-[#646987] mt-0.5">
              Subjek:{" "}
              <span className="font-semibold text-[#181a2c]">
                {subject === "partner" ? "Partner" : "Team"}
              </span>{" "}
              · Rentang:{" "}
              <span className="font-semibold text-[#181a2c]">
                Apr 2026 – Mar 2027 (12 Bulan)
              </span>{" "}
              · Satuan:{" "}
              <span className="font-semibold text-[#181a2c]">{unitLabel}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Subject Switcher: Partner vs Team */}
            <div
              role="group"
              aria-label="Pilih Subjek Analisa"
              className="flex items-center p-1 bg-[#f3f5ff] rounded-xl border border-[#e0e0fa]"
            >
              <button
                type="button"
                onClick={() => handleChangeSubject("partner")}
                className={`h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  subject === "partner"
                    ? "bg-[#154be2] text-white shadow-sm"
                    : "text-[#646987] hover:text-[#181a2c]"
                }`}
              >
                <span className="material-symbols-outlined text-[15px]">
                  handshake
                </span>
                <span>Partner</span>
              </button>
              <button
                type="button"
                onClick={() => handleChangeSubject("team")}
                className={`h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  subject === "team"
                    ? "bg-[#154be2] text-white shadow-sm"
                    : "text-[#646987] hover:text-[#181a2c]"
                }`}
              >
                <span className="material-symbols-outlined text-[15px]">
                  groups
                </span>
                <span>Team</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportExcel}
              className="h-9 px-3.5 rounded-lg bg-[#154be2] hover:bg-[#103cc0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span className="material-symbols-outlined text-[16px]">
                download
              </span>
              <span>Export Excel</span>
            </button>
          </div>
        </div>

        {/* Filter Row: Entity Selector, Search, Crop */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[#eff0fc]">
          <div className="relative">
            <span className="material-symbols-outlined text-[16px] text-[#8E94B7] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
              search
            </span>
            <input
              type="text"
              value={entitySearch}
              onChange={(e) => setEntitySearch(e.target.value)}
              placeholder={
                subject === "partner"
                  ? "Cari nama partner / area..."
                  : "Cari anggota tim / area..."
              }
              className="h-9 pl-8 pr-3 w-48 sm:w-56 rounded-lg border border-[#d6d8f5] bg-[#fafbff] text-xs font-medium text-[#181a2c] outline-none focus:border-[#154be2]"
            />
          </div>

          <select
            aria-label={
              subject === "partner" ? "Pilih Partner" : "Pilih Anggota Tim"
            }
            value={selectedEntityKey}
            onChange={(e) => setSelectedEntityKey(e.target.value)}
            className="h-9 px-3 rounded-lg border border-[#d6d8f5] bg-[#fafbff] text-xs font-semibold text-[#181a2c] max-w-xs outline-none cursor-pointer"
          >
            <option value="ALL">
              {subject === "partner"
                ? `Semua Partner (${filteredEntityOptions.length})`
                : `Semua Anggota Tim (${filteredEntityOptions.length})`}
            </option>
            {filteredEntityOptions.map((opt) => (
              <option key={opt.cleanKey} value={opt.cleanKey}>
                {opt.label} ({opt.area})
              </option>
            ))}
          </select>

          <select
            aria-label="Filter Komoditas"
            value={filterBelowCrop}
            onChange={(e) => setFilterBelowCrop(e.target.value)}
            className="h-9 px-3 rounded-lg border border-[#d6d8f5] bg-[#fafbff] text-xs font-semibold text-[#181a2c] outline-none cursor-pointer"
          >
            <option value="All">Semua Komoditas</option>
            {CROP_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {selectedEntityKey !== "ALL" && (
            <button
              type="button"
              onClick={() => setSelectedEntityKey("ALL")}
              className="h-9 px-3 rounded-lg border border-[#d6d8f5] bg-white hover:bg-[#f3f5ff] text-xs font-semibold text-[#154be2] cursor-pointer whitespace-nowrap shrink-0"
            >
              Reset ke Semua
            </button>
          )}

          {subject === "partner" && selectedEntity && onSelectPartnerForInput && (
            <button
              type="button"
              onClick={() => onSelectPartnerForInput(selectedEntity.label)}
              className="h-9 px-3 rounded-lg border border-[#154be2]/30 bg-[#eef2ff] hover:bg-[#dfe6ff] text-xs font-bold text-[#154be2] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ml-auto"
            >
              <span className="material-symbols-outlined text-[15px]">
                edit_note
              </span>
              <span>Input Opname Partner</span>
            </button>
          )}
        </div>
      </div>

      {/* 4-Column KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#646987]">
            Total POG (12 Bulan)
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#154be2]">
            {fmtMetric(kpiSummary.totalPogKg, overviewUseMt)}
          </div>
          <p className="text-[11px] text-[#646987] mt-1 font-mono tabular-nums">
            Sell-through {kpiSummary.overallPogRatePct.toFixed(1)}% dari stok tersedia
          </p>
        </div>

        <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#646987]">
            Ending &amp; Idle ({kpiSummary.latestMonthLabel})
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#181a2c]">
            {fmtMetric(kpiSummary.latestEndingKg, overviewUseMt)}
          </div>
          <p
            className={`text-[11px] mt-1 font-mono tabular-nums ${
              kpiSummary.latestIdleKg < 0 ? "text-rose-600 font-semibold" : "text-[#646987]"
            }`}
          >
            Idle: {fmtMetric(kpiSummary.latestIdleKg, overviewUseMt)} (
            {kpiSummary.latestIdlePct.toFixed(1)}%)
          </p>
        </div>

        <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#646987]">
            Bulan Puncak POG
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#181a2c]">
            {kpiSummary.peakMonthLabel}
          </div>
          <p className="text-[11px] text-[#646987] mt-1 font-mono tabular-nums">
            Puncak {fmtMetric(kpiSummary.peakPogKg, overviewUseMt)} · Rata-rata{" "}
            {fmtMetric(kpiSummary.avgMonthlyPogKg, overviewUseMt)}/bln
          </p>
        </div>

        <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#646987]">
            Kunjungan Sales &amp; Aging
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#181a2c]">
            {kpiSummary.avgVisitPct}%
          </div>
          <p
            className={`text-[11px] mt-1 font-mono tabular-nums ${
              kpiSummary.agingKg > 0 ? "text-rose-600 font-semibold" : "text-[#646987]"
            }`}
          >
            Aging &gt;= 6 bln: {fmtMetric(kpiSummary.agingKg, overviewUseMt)}
          </p>
        </div>
      </div>

      {/* SECONDARY CHARTS ROW */}
      <div className="grid grid-cols-1 gap-5 min-w-0 w-full">
        {/* Single-Line Total Trend across all 12 months (+ Searchable Channel Dropdown) */}
        <div className="bg-white border border-[#e0e0fa] rounded-[20px] p-5 flex flex-col gap-4 min-w-0 w-full relative">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#eff0fc] min-w-0">
            <div className="min-w-0 flex-1">
              <h3 className="text-[15px] font-bold text-[#181a2c] leading-snug">
                Total {totalLineSeries.metricLabel} Setiap Bulan
                {selectedTotalChannelMeta.key !== "ALL"
                  ? ` · ${selectedTotalChannelMeta.label}`
                  : ""}
                {selectedTotalHybridMeta.key !== "ALL"
                  ? ` · ${selectedTotalHybridMeta.label}`
                  : ""}
                {selectedTotalEmployeeMeta.key !== "ALL"
                  ? ` · ${selectedTotalEmployeeMeta.label}`
                  : ""}
              </h3>
              <p className="text-xs text-[#646987] mt-0.5 leading-relaxed">
                {selectedTotalChannelMeta.key === "CATEGORY:DISTRIBUTOR"
                  ? `Tren total khusus kategori Distributor (${distributorCleanSet.size} distributor, ${unitLabel}).`
                  : selectedTotalChannelMeta.key !== "ALL" ||
                      selectedTotalHybridMeta.key !== "ALL" ||
                      selectedTotalEmployeeMeta.key !== "ALL"
                    ? `Tren total${selectedTotalChannelMeta.key !== "ALL" ? ` channel ${selectedTotalChannelMeta.label}` : ""}${selectedTotalHybridMeta.key !== "ALL" ? ` hybrid ${selectedTotalHybridMeta.label}` : ""}${selectedTotalEmployeeMeta.key !== "ALL" ? ` employee ${selectedTotalEmployeeMeta.label}` : ""} (${unitLabel}).`
                    : `Tren total ${selectedEntity ? selectedEntity.label : subject === "partner" ? "seluruh partner" : "seluruh tim"} dalam satu garis (${unitLabel}).`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
              {/* Picklist (Channel, Hybrid, Employee) */}
              <select
                aria-label="Picklist Fokus Grafik Total"
                value={totalChartPicklist}
                onChange={(e) =>
                  handleChangeTotalPicklist(e.target.value as TotalChartPicklist)
                }
                className={`h-9 px-3 rounded-xl border text-xs font-bold cursor-pointer shrink-0 w-full sm:w-auto outline-none transition-colors ${
                  totalChartPicklist !== "all"
                    ? "bg-[#eef2ff] border-[#154be2] text-[#154be2]"
                    : "bg-[#fafbff] border-[#d6d8f5] text-[#181a2c] hover:border-[#154be2]"
                }`}
              >
                <option value="all">Picklist: Semua</option>
                <option value="channel">Channel</option>
                <option value="hybrid">Hybrid</option>
                <option value="employee">Employee</option>
              </select>

              {/* Searchable Dropdown (dynamic based on Picklist selection on the left) */}
              <div className="relative flex-1 sm:flex-initial" ref={channelDropdownRef}>
                <button
                  type="button"
                  onClick={() => setIsChannelDropdownOpen((prev) => !prev)}
                  aria-expanded={isChannelDropdownOpen}
                  aria-haspopup="listbox"
                  className={`h-9 px-3 rounded-xl border text-xs font-bold inline-flex items-center justify-between gap-2 cursor-pointer whitespace-nowrap w-full sm:min-w-[205px] sm:max-w-[260px] transition-colors ${
                    (
                      totalChartPicklist === "hybrid"
                        ? selectedTotalHybridMeta.key !== "ALL"
                        : totalChartPicklist === "employee"
                          ? selectedTotalEmployeeMeta.key !== "ALL"
                          : selectedTotalChannelMeta.key !== "ALL"
                    )
                      ? "bg-[#eef2ff] border-[#154be2] text-[#154be2]"
                      : "bg-[#fafbff] border-[#d6d8f5] text-[#181a2c] hover:border-[#154be2]"
                  }`}
                  title={
                    totalChartPicklist === "hybrid"
                      ? "Pilih atau cari nama hybrid"
                      : totalChartPicklist === "employee"
                        ? "Pilih atau cari nama employee"
                        : "Pilih atau cari nama channel"
                  }
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="material-symbols-outlined text-[15px] shrink-0">
                      {totalChartPicklist === "hybrid"
                        ? "eco"
                        : totalChartPicklist === "employee"
                          ? "badge"
                          : "storefront"}
                    </span>
                    <span className="truncate">
                      {totalChartPicklist === "hybrid"
                        ? selectedTotalHybridMeta.label
                        : totalChartPicklist === "employee"
                          ? selectedTotalEmployeeMeta.label
                          : selectedTotalChannelMeta.label}
                    </span>
                  </span>
                  <span className="material-symbols-outlined text-[16px] opacity-75 shrink-0">
                    {isChannelDropdownOpen ? "expand_less" : "expand_more"}
                  </span>
                </button>

                {isChannelDropdownOpen && (
                  <div className="absolute left-0 sm:left-auto sm:right-0 mt-1.5 w-full sm:w-80 bg-white border border-[#e0e0fa] rounded-2xl shadow-xl z-50 overflow-hidden">
                    <div className="p-2.5 border-b border-[#eff0fc] bg-[#fafbff]">
                      <div className="relative">
                        <span className="material-symbols-outlined text-[16px] text-[#8E94B7] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
                          search
                        </span>
                        <input
                          ref={channelSearchInputRef}
                          type="text"
                          value={channelSearchQuery}
                          onChange={(e) => setChannelSearchQuery(e.target.value)}
                          placeholder={
                            totalChartPicklist === "hybrid"
                              ? "Cari nama hybrid / crop..."
                              : totalChartPicklist === "employee"
                                ? "Cari nama employee / area..."
                                : "Cari nama channel / area..."
                          }
                          className="h-8 w-full pl-8 pr-7 rounded-lg border border-[#d6d8f5] bg-white text-xs font-medium text-[#181a2c] outline-none focus:border-[#154be2]"
                        />
                        {channelSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setChannelSearchQuery("")}
                            aria-label="Hapus pencarian"
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8E94B7] hover:text-[#181a2c] cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[15px]">
                              close
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div
                      role="listbox"
                      aria-label={
                        totalChartPicklist === "hybrid"
                          ? "Daftar Hybrids"
                          : totalChartPicklist === "employee"
                            ? "Daftar Employee"
                            : "Daftar Nama Channel"
                      }
                      className="max-h-64 overflow-y-auto p-1.5 space-y-0.5 custom-scrollbar"
                    >
                      {totalChartPicklist === "hybrid" ? (
                        <>
                          {(!channelSearchQuery.trim() ||
                            "semua hybrids".includes(
                              channelSearchQuery.trim().toLowerCase(),
                            )) && (
                            <button
                              type="button"
                              role="option"
                              aria-selected={selectedTotalHybridMeta.key === "ALL"}
                              onClick={() => {
                                setSelectedTotalHybrid("ALL");
                                setIsChannelDropdownOpen(false);
                              }}
                              className={`w-full px-3 py-2 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                selectedTotalHybridMeta.key === "ALL"
                                  ? "bg-[#eef2ff] text-[#154be2] font-bold"
                                  : "text-[#181a2c] font-semibold hover:bg-[#f6f7ff]"
                              }`}
                            >
                              <span>
                                Semua Hybrids ({hybridDropdownOptions.length})
                              </span>
                              {selectedTotalHybridMeta.key === "ALL" && (
                                <span className="material-symbols-outlined text-[15px] text-[#154be2]">
                                  check
                                </span>
                              )}
                            </button>
                          )}

                          {filteredHybridOptions.length > 0 && (
                            <div className="my-1 border-t border-[#eff0fc]" />
                          )}

                          {filteredHybridOptions.length === 0 ? (
                            <div className="py-5 px-3 text-center text-xs text-[#646987]">
                              Nama hybrid tidak ditemukan.
                            </div>
                          ) : (
                            filteredHybridOptions.map((opt) => {
                              const isSelected =
                                selectedTotalHybridMeta.key === opt.cleanKey;
                              return (
                                <button
                                  key={opt.cleanKey}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  onClick={() => {
                                    setSelectedTotalHybrid(opt.cleanKey);
                                    setIsChannelDropdownOpen(false);
                                  }}
                                  className={`w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                    isSelected
                                      ? "bg-[#eef2ff] text-[#154be2]"
                                      : "text-[#181a2c] hover:bg-[#f6f7ff]"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold truncate">
                                      {opt.label}
                                    </p>
                                    <p className="text-[10px] text-[#646987] truncate">
                                      {opt.crops}
                                    </p>
                                  </div>
                                  {isSelected && (
                                    <span className="material-symbols-outlined text-[15px] text-[#154be2] shrink-0">
                                      check
                                    </span>
                                  )}
                                </button>
                              );
                            })
                          )}
                        </>
                      ) : totalChartPicklist === "employee" ? (
                        <>
                          {(!channelSearchQuery.trim() ||
                            "semua employee".includes(
                              channelSearchQuery.trim().toLowerCase(),
                            )) && (
                            <button
                              type="button"
                              role="option"
                              aria-selected={selectedTotalEmployeeMeta.key === "ALL"}
                              onClick={() => {
                                setSelectedTotalEmployee("ALL");
                                setIsChannelDropdownOpen(false);
                              }}
                              className={`w-full px-3 py-2 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                selectedTotalEmployeeMeta.key === "ALL"
                                  ? "bg-[#eef2ff] text-[#154be2] font-bold"
                                  : "text-[#181a2c] font-semibold hover:bg-[#f6f7ff]"
                              }`}
                            >
                              <span>
                                Semua Employee ({employeeDropdownOptions.length})
                              </span>
                              {selectedTotalEmployeeMeta.key === "ALL" && (
                                <span className="material-symbols-outlined text-[15px] text-[#154be2]">
                                  check
                                </span>
                              )}
                            </button>
                          )}

                          {filteredEmployeeOptions.length > 0 && (
                            <div className="my-1 border-t border-[#eff0fc]" />
                          )}

                          {filteredEmployeeOptions.length === 0 ? (
                            <div className="py-5 px-3 text-center text-xs text-[#646987]">
                              Nama employee tidak ditemukan.
                            </div>
                          ) : (
                            filteredEmployeeOptions.map((opt) => {
                              const isSelected =
                                selectedTotalEmployeeMeta.key === opt.cleanKey;
                              return (
                                <button
                                  key={opt.cleanKey}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  onClick={() => {
                                    setSelectedTotalEmployee(opt.cleanKey);
                                    setIsChannelDropdownOpen(false);
                                  }}
                                  className={`w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                    isSelected
                                      ? "bg-[#eef2ff] text-[#154be2]"
                                      : "text-[#181a2c] hover:bg-[#f6f7ff]"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold truncate">
                                      {opt.label}
                                    </p>
                                    <p className="text-[10px] text-[#646987] truncate">
                                      {opt.position} · {opt.area}
                                    </p>
                                  </div>
                                  {isSelected && (
                                    <span className="material-symbols-outlined text-[15px] text-[#154be2] shrink-0">
                                      check
                                    </span>
                                  )}
                                </button>
                              );
                            })
                          )}
                        </>
                      ) : (
                        <>
                          {(totalChartPicklist === "all" || totalChartPicklist === "channel") &&
                            (!channelSearchQuery.trim() ||
                              "semua channel".includes(
                                channelSearchQuery.trim().toLowerCase(),
                              )) && (
                              <button
                                type="button"
                                role="option"
                                aria-selected={selectedTotalChannelMeta.key === "ALL"}
                                onClick={() => {
                                  setSelectedTotalChannel("ALL");
                                  setIsChannelDropdownOpen(false);
                                }}
                                className={`w-full px-3 py-2 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                  selectedTotalChannelMeta.key === "ALL"
                                    ? "bg-[#eef2ff] text-[#154be2] font-bold"
                                    : "text-[#181a2c] font-semibold hover:bg-[#f6f7ff]"
                                }`}
                              >
                                <span>
                                  Semua Channel ({channelDropdownOptions.length})
                                </span>
                                {selectedTotalChannelMeta.key === "ALL" && (
                                  <span className="material-symbols-outlined text-[15px] text-[#154be2]">
                                    check
                                  </span>
                                )}
                              </button>
                            )}

                          {(!channelSearchQuery.trim() ||
                            "semua distributor".includes(
                              channelSearchQuery.trim().toLowerCase(),
                            )) && (
                            <button
                              type="button"
                              role="option"
                              aria-selected={
                                selectedTotalChannelMeta.key ===
                                "CATEGORY:DISTRIBUTOR"
                              }
                              onClick={() => {
                                setSelectedTotalChannel("CATEGORY:DISTRIBUTOR");
                                setIsChannelDropdownOpen(false);
                              }}
                              className={`w-full px-3 py-2 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                selectedTotalChannelMeta.key ===
                                "CATEGORY:DISTRIBUTOR"
                                  ? "bg-[#eef2ff] text-[#154be2] font-bold"
                                  : "text-[#181a2c] font-semibold hover:bg-[#f6f7ff]"
                              }`}
                            >
                              <span>
                                Semua Distributor ({distributorChannelOptions.length})
                              </span>
                              {selectedTotalChannelMeta.key ===
                                "CATEGORY:DISTRIBUTOR" && (
                                <span className="material-symbols-outlined text-[15px] text-[#154be2]">
                                  check
                                </span>
                              )}
                            </button>
                          )}

                          {filteredChannelOptions.length > 0 && (
                            <div className="my-1 border-t border-[#eff0fc]" />
                          )}

                          {filteredChannelOptions.length === 0 ? (
                            <div className="py-5 px-3 text-center text-xs text-[#646987]">
                              Nama channel tidak ditemukan.
                            </div>
                          ) : (
                            filteredChannelOptions.map((opt) => {
                              const isSelected =
                                selectedTotalChannelMeta.key === opt.cleanKey;
                              return (
                                <button
                                  key={opt.cleanKey}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  onClick={() => {
                                    setSelectedTotalChannel(opt.cleanKey);
                                    setIsChannelDropdownOpen(false);
                                  }}
                                  className={`w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                    isSelected
                                      ? "bg-[#eef2ff] text-[#154be2]"
                                      : "text-[#181a2c] hover:bg-[#f6f7ff]"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold truncate">
                                      {opt.label}
                                    </p>
                                    <p className="text-[10px] text-[#646987] truncate">
                                      {opt.category} · {opt.area}
                                    </p>
                                  </div>
                                  {isSelected && (
                                    <span className="material-symbols-outlined text-[15px] text-[#154be2] shrink-0">
                                      check
                                    </span>
                                  )}
                                </button>
                              );
                            })
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <select
                aria-label="Pilih Metrik Grafik Total"
                value={compareMetric}
                onChange={(e) => setCompareMetric(e.target.value as CompareMetricKey)}
                className="h-9 px-3 rounded-xl border border-[#d6d8f5] bg-[#fafbff] text-xs font-semibold text-[#181a2c] cursor-pointer shrink-0 w-full sm:w-auto outline-none focus:border-[#154be2]"
              >
                <option value="pog">Metrik: POG</option>
                <option value="sellIn">Metrik: Stock In</option>
                <option value="ending">Metrik: Ending Stock</option>
                <option value="idle">Metrik: Idle Stock</option>
              </select>
            </div>
          </div>

          <div className="h-72 w-full min-w-0 overflow-hidden">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart
                data={totalLineSeries.points}
                margin={{ top: 22, right: 16, left: 2, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#eef0fc" vertical={false} />
                <XAxis
                  dataKey="monthLabel"
                  tick={{ fontSize: 11, fill: "#646987" }}
                  tickFormatter={(v) => String(v).split(" ")[0]}
                  tickLine={false}
                  axisLine={{ stroke: "#e0e0fa" }}
                  tickMargin={8}
                  padding={{ left: 12, right: 12 }}
                  interval={0}
                />
                <YAxis
                  width={48}
                  tickFormatter={formatCompactAxis}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: "#646987" }}
                />
                <Tooltip
                  labelFormatter={(label, payload) =>
                    payload?.[0]?.payload?.fullLabel || String(label)
                  }
                  formatter={(value: any, name: any) => [
                    `${Number(value || 0).toLocaleString("id-ID")} ${unitLabel}`,
                    name,
                  ]}
                  contentStyle={{
                    borderRadius: "12px",
                    borderColor: "#e0e0fa",
                    fontSize: "12px",
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="totalValue"
                  name={
                    selectedTotalChannelMeta.key !== "ALL"
                      ? `Total ${totalLineSeries.metricLabel} (${selectedTotalChannelMeta.label})`
                      : selectedTotalHybridMeta.key !== "ALL"
                        ? `Total ${totalLineSeries.metricLabel} (${selectedTotalHybridMeta.label})`
                        : selectedTotalEmployeeMeta.key !== "ALL"
                          ? `Total ${totalLineSeries.metricLabel} (${selectedTotalEmployeeMeta.label})`
                          : `Total ${totalLineSeries.metricLabel}`
                  }
                  stroke={
                    selectedTotalChannelMeta.key !== "ALL" ||
                    selectedTotalHybridMeta.key !== "ALL" ||
                    selectedTotalEmployeeMeta.key !== "ALL"
                      ? "#0891b2"
                      : "#154be2"
                  }
                  strokeWidth={2.75}
                  dot={{
                    r: 4,
                    fill:
                      selectedTotalChannelMeta.key !== "ALL" ||
                      selectedTotalHybridMeta.key !== "ALL" ||
                      selectedTotalEmployeeMeta.key !== "ALL"
                        ? "#0891b2"
                        : "#154be2",
                    stroke: "#ffffff",
                    strokeWidth: 2,
                  }}
                  activeDot={{ r: 6 }}
                >
                  <LabelList
                    dataKey="totalValue"
                    position="top"
                    offset={8}
                    formatter={(val: any) => {
                      const num = Number(val);
                      if (!Number.isFinite(num) || num === 0) return "";
                      return formatCompactAxis(num);
                    }}
                    style={{
                      fontSize: "10px",
                      fontWeight: 700,
                      fill:
                        selectedTotalChannelMeta.key !== "ALL" ||
                        selectedTotalHybridMeta.key !== "ALL" ||
                        selectedTotalEmployeeMeta.key !== "ALL"
                          ? "#0e7490"
                          : "#154be2",
                    }}
                  />
                </Line>
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-3 border-t border-[#eff0fc]">
            <div className="px-3 py-2 rounded-xl bg-[#fafbff] border border-[#e0e0fa] flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#646987]">
                {compareMetric === "pog" || compareMetric === "sellIn"
                  ? "Total 12 Bulan"
                  : `Posisi Terakhir (${totalLineSeries.latestLabel})`}
              </span>
              <span className="text-xs font-bold font-mono tabular-nums text-[#181a2c]">
                {fmtMetric(
                  compareMetric === "pog" || compareMetric === "sellIn"
                    ? totalLineSeries.sumKg
                    : totalLineSeries.latestKg,
                  overviewUseMt,
                )}
              </span>
            </div>
            <div className="px-3 py-2 rounded-xl bg-[#fafbff] border border-[#e0e0fa] flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#646987]">
                Rata-rata / Bulan
              </span>
              <span className="text-xs font-bold font-mono tabular-nums text-[#181a2c]">
                {fmtMetric(totalLineSeries.avgKg, overviewUseMt)}
              </span>
            </div>
            <div className="px-3 py-2 rounded-xl bg-[#fafbff] border border-[#e0e0fa] flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[#646987]">
                Puncak ({totalLineSeries.peakLabel})
              </span>
              <span className="text-xs font-bold font-mono tabular-nums text-[#154be2]">
                {fmtMetric(totalLineSeries.peakKg, overviewUseMt)}
              </span>
            </div>
          </div>
        </div>

        {/* Monthly Sell-Through Rate % & Sales Visit Coverage % */}
        <div className="bg-white border border-[#e0e0fa] rounded-[20px] p-5 flex flex-col gap-4 min-w-0 w-full overflow-hidden">
          <div className="min-w-0 pb-3 border-b border-[#eff0fc]">
            <h3 className="text-[15px] font-bold text-[#181a2c] leading-snug">
              POG Rate (%) &amp; Kepatuhan Kunjungan Sales per Bulan
            </h3>
            <p className="text-xs text-[#646987] mt-0.5 leading-relaxed">
              Memantau hubungan antara kunjungan sales opname dan kecepatan sell-through setiap bulan.
            </p>
          </div>

          <div className="h-72 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <ComposedChart
                data={monthlySeries}
                margin={{ top: 10, right: 14, left: 2, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#eef0fc" vertical={false} />
                <XAxis
                  dataKey="monthLabel"
                  tick={{ fontSize: 11, fill: "#646987" }}
                  tickFormatter={(v) => String(v).split(" ")[0]}
                  tickLine={false}
                  axisLine={{ stroke: "#e0e0fa" }}
                  tickMargin={8}
                  padding={{ left: 10, right: 10 }}
                  interval={0}
                />
                <YAxis
                  width={48}
                  domain={[0, 100]}
                  tickFormatter={(v) => `${v}%`}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: "#646987" }}
                />
                <Tooltip
                  labelFormatter={(label, payload) =>
                    payload?.[0]?.payload?.fullLabel || String(label)
                  }
                  formatter={(value: any, name: any) => [`${value}%`, name]}
                  contentStyle={{
                    borderRadius: "12px",
                    borderColor: "#e0e0fa",
                    fontSize: "12px",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }} />
                <Bar
                  dataKey="visitPct"
                  name="Kunjungan Sales %"
                  fill="#06b6d4"
                  fillOpacity={0.8}
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  type="monotone"
                  dataKey="pogRatePct"
                  name="POG Rate %"
                  stroke="#154be2"
                  strokeWidth={2.5}
                  dot={{ r: 3.5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* CONTAINER 5: TEAM LINE CHART WITH VALUE LABELS & MONTHS ON BOTTOM AXIS */}
      <div className="bg-white border border-[#e0e0fa] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div>
            <h3 className="text-base font-bold text-[#181a2c]">
              Line Chart Performa Tim Setiap Bulan ({matrixMetricMeta.label})
            </h3>
            <p className="text-xs text-[#646987]">
              Daftar anggota tim di sebelah kiri · Bulan (Apr 2026 – Mar 2027) di sumbu bawah · Menampilkan label angka pada tiap titik ({unitLabel}).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="Jumlah Tim Ditampilkan"
              className="flex items-center p-0.5 bg-[#f3f5ff] rounded-lg border border-[#e0e0fa]"
            >
              {(
                [
                  { id: "top5", label: "Top 5" },
                  { id: "top8", label: "Top 8" },
                  { id: "all", label: "Semua" },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setCustomTeamKeys(null);
                    setTeamLineLimit(preset.id);
                  }}
                  className={`h-7 px-2.5 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                    !customTeamKeys && teamLineLimit === preset.id
                      ? "bg-white text-[#154be2] shadow-sm font-bold"
                      : "text-[#646987] hover:text-[#181a2c]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowTeamValueLabels((v) => !v)}
              className={`h-8 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                showTeamValueLabels
                  ? "bg-[#eef2ff] border-[#154be2]/40 text-[#154be2]"
                  : "bg-[#fafbff] border-[#d6d8f5] text-[#646987]"
              }`}
            >
              <span className="material-symbols-outlined text-[14px]">
                label
              </span>
              <span>Value Label</span>
            </button>

            <select
              aria-label="Pilih Metrik Line Chart Tim"
              value={matrixMetric}
              onChange={(e) => setMatrixMetric(e.target.value as MatrixMetricKey)}
              className="h-8 px-3 rounded-lg border border-[#d6d8f5] bg-[#fafbff] text-xs font-semibold text-[#181a2c] cursor-pointer"
            >
              <option value="pog">Metrik: POG ({unitLabel})</option>
              <option value="sellIn">Metrik: Sell-In ({unitLabel})</option>
              <option value="ending">Metrik: Ending Stock ({unitLabel})</option>
              <option value="idle">Metrik: Idle Stock ({unitLabel})</option>
            </select>
          </div>
        </div>

        {teamMatrix.rows.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#646987]">
            Belum ada data anggota tim yang sesuai dengan filter aktif.
          </div>
        ) : (
          <div className="flex flex-col lg:flex-row gap-4 items-stretch">
            {/* Left Measure: Interactive Team Names Panel */}
            <div className="lg:w-64 shrink-0 border border-[#eff0fc] rounded-xl bg-[#fafbff] p-2.5 flex flex-col gap-1 max-h-[360px] overflow-y-auto">
              <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#646987] flex items-center justify-between">
                <span>Nama Tim ({teamMatrix.rows.length})</span>
                <span>Total {matrixMetricMeta.label}</span>
              </div>
              {teamMatrix.rows.map((row, idx) => {
                const isActive = activeTeamKeySet.has(row.cleanKey);
                const lineColor = TEAM_LINE_COLORS[idx % TEAM_LINE_COLORS.length];
                return (
                  <button
                    key={row.cleanKey}
                    type="button"
                    onClick={() => toggleTeamLineRow(row.cleanKey)}
                    title="Klik untuk menampilkan atau menyembunyikan garis tim ini"
                    className={`w-full px-2.5 py-2 rounded-lg text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isActive
                        ? "bg-white border border-[#d6d8f5] shadow-xs"
                        : "opacity-55 hover:opacity-85 hover:bg-white/60 border border-transparent"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="size-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: isActive ? lineColor : "#cbd5e1" }}
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#181a2c] truncate">
                          {row.name}
                        </p>
                        <p className="text-[10px] text-[#646987] truncate">
                          {row.subLabel}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums font-semibold text-[#181a2c] shrink-0">
                      {fmtMetric(row.totalMetricKg, overviewUseMt)}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Line Chart: Months at bottom + Value Labels */}
            <div className="flex-1 min-w-0 h-[360px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={teamMatrix.lineData}
                  margin={{ top: 24, right: 24, bottom: 8, left: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#eef0fc" />
                  <XAxis
                    dataKey="monthLabel"
                    tick={{ fontSize: 11, fill: "#646987" }}
                    interval={0}
                  />
                  <YAxis tick={{ fontSize: 11, fill: "#646987" }} />
                  <Tooltip
                    formatter={(value: any, name: any) => [
                      `${Number(value || 0).toLocaleString("id-ID")} ${unitLabel}`,
                      name,
                    ]}
                    contentStyle={{
                      borderRadius: "12px",
                      borderColor: "#e0e0fa",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  {activeTeamLineRows.map((row) => {
                    const globalIdx = teamMatrix.rows.findIndex(
                      (r) => r.cleanKey === row.cleanKey,
                    );
                    const color =
                      TEAM_LINE_COLORS[
                        (globalIdx >= 0 ? globalIdx : 0) % TEAM_LINE_COLORS.length
                      ];
                    return (
                      <Line
                        key={row.cleanKey}
                        type="monotone"
                        dataKey={row.cleanKey}
                        name={row.name}
                        stroke={color}
                        strokeWidth={2.25}
                        dot={{ r: 3.5, fill: color }}
                        activeDot={{ r: 5.5 }}
                      >
                        {showTeamValueLabels && (
                          <LabelList
                            dataKey={row.cleanKey}
                            position="top"
                            offset={8}
                            formatter={(val: any) => {
                              const num = Number(val);
                              if (!Number.isFinite(num) || num === 0) return "";
                              if (!overviewUseMt && Math.abs(num) >= 1000) {
                                return `${(num / 1000).toFixed(1)}k`;
                              }
                              return Number.isInteger(num)
                                ? String(num)
                                : num.toFixed(1);
                            }}
                            style={{
                              fontSize: "10px",
                              fontWeight: 700,
                              fill: color,
                            }}
                          />
                        )}
                      </Line>
                    );
                  })}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* RECOMMENDATIONS + 12-MONTH SUMMARY TABLE */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4 items-start">
        {/* Recommendations Panel */}
        <div className="lg:col-span-2 bg-white border border-[#e0e0fa] rounded-2xl p-4 sm:p-5 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#181a2c]">
              Rekomendasi ({subject === "partner" ? "Partner" : "Team"})
            </h3>
            <p className="text-[11px] text-[#646987]">
              Insight otomatis berdasarkan pola pergerakan 12 bulan.
            </p>
          </div>

          {recommendations.length === 0 ? (
            <p className="text-xs text-[#646987] py-4">
              Belum ada anomali atau catatan khusus untuk filter saat ini.
            </p>
          ) : (
            <div className="divide-y divide-[#eff0fc]">
              {recommendations.map((rec) => (
                <div key={rec.id} className="py-3 first:pt-0 last:pb-0 space-y-1">
                  <div className="flex items-center gap-2 text-[11px]">
                    <span
                      className={`px-2 py-0.5 rounded border font-bold ${PRIORITY_STYLE[rec.priority]}`}
                    >
                      Prioritas {rec.priority}
                    </span>
                  </div>
                  <h4 className="text-xs font-bold text-[#181a2c]">{rec.title}</h4>
                  <p className="text-[11px] text-[#4b516e] leading-relaxed">
                    {rec.detail}
                  </p>
                  <p className="text-[11px] font-semibold text-[#181a2c]">
                    Aksi: <span className="font-normal text-[#343852]">{rec.action}</span>
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 12-Month Breakdown Table */}
        <div className="lg:col-span-3 bg-white border border-[#e0e0fa] rounded-2xl overflow-clip">
          <div className="px-4 py-3 border-b border-[#eceefd] flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#181a2c]">
              Rincian Angka Setiap Bulan (Apr 26 – Mar 27)
            </h3>
            <span className="text-[11px] text-[#646987]">Satuan: {unitLabel}</span>
          </div>
          <StickyHorizontalScroll>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#f7f8ff] border-b border-[#e8e8fa] text-[10px] uppercase tracking-wide text-[#646987]">
                  <th className="py-2.5 px-3 font-semibold">Bulan</th>
                  <th className="py-2.5 px-2.5 font-semibold text-right">Opening</th>
                  <th className="py-2.5 px-2.5 font-semibold text-right">Sell-In</th>
                  <th className="py-2.5 px-2.5 font-semibold text-right">Ending</th>
                  <th className="py-2.5 px-2.5 font-semibold text-right">POG</th>
                  <th className="py-2.5 px-2.5 font-semibold text-right">Idle</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Kunjungan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eff0fc]">
                {monthlySeries.map((m) => {
                  const isHighlighted = highlightedMonthLabel === m.monthLabel;
                  return (
                    <tr
                      key={m.monthKey}
                      className={isHighlighted ? "bg-[#eef2ff]/60" : "hover:bg-[#fafbff]"}
                    >
                      <td className="py-2 px-3 font-semibold text-[#181a2c] whitespace-nowrap">
                        {m.monthLabel}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMetric(m.openingKg, overviewUseMt)}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMetric(m.sellInKg, overviewUseMt)}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtMetric(m.endingKg, overviewUseMt)}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-[#154be2] whitespace-nowrap">
                        {fmtMetric(m.pogKg, overviewUseMt)}
                      </td>
                      <td
                        className={`py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                          m.idleKg < 0 ? "text-rose-600 font-semibold" : "text-amber-700"
                        }`}
                      >
                        {fmtMetric(m.idleKg, overviewUseMt)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {m.activePartners > 0
                          ? `${m.visitedPartners}/${m.activePartners} (${m.visitPct}%)`
                          : "-"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </StickyHorizontalScroll>
        </div>
      </div>
    </div>
  );
}

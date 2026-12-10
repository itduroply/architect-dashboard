import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../lib/supbase';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  Legend, 
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell
} from 'recharts';
import {
  TrendingUp,
  Users,
  CheckCircle,
  XCircle,
  Layers,
  Coins,
  Download,
  RefreshCw,
  Award,
  FileSpreadsheet,
  Calendar
} from 'lucide-react';

// Same extraction/name-cleanup rules as Architect Accounts, so an architect
// groups under the same id/name on both pages.
const extractArchitectId = (fullName) => {
  if (!fullName) return 'UNKNOWN';
  const str = String(fullName);
  return str.includes('|') ? str.split('|')[0].trim() : str.trim();
};

const getArchitectDisplayName = (fullName) => {
  if (!fullName) return 'Unmapped Architect';

  let nameWithDetails = String(fullName).split('|').pop().trim();
  nameWithDetails = nameWithDetails
    .replace(/^(?:ar\.?|architect)\s+/i, '')
    .replace(/\s*@\s*architect\b/ig, '')
    .split(/\s+-\s+/)[0]
    .trim();

  const repeatedName = nameWithDetails.match(/^(.+?)\1$/i);
  if (repeatedName) nameWithDetails = repeatedName[1].trim();

  const onlyLetters = nameWithDetails.replace(/[^a-z]/ig, '');
  if (onlyLetters.length > 1 && onlyLetters === onlyLetters.toUpperCase()) {
    nameWithDetails = nameWithDetails.toLowerCase().replace(/(^|[\s.])([a-z])/g, (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`);
  }

  nameWithDetails = nameWithDetails.replace(
    /\b([a-z]+?)(prasad|kalandre|pratab|yadav|kohli|singhai|charate|singhal|agarawal|agarwal|bansal|bhatt|chopra|gupta|jain|kapoor|khanna|maddela|mali|mehta|murthy|nawal|patel|rathore|reddy|sharma|singh|verma|kumar|powar)\b/ig,
    '$1 $2'
  );

  return nameWithDetails
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/\.(?=[A-Za-z])/g, '. ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s.])([a-z])/g, (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`)
    .trim() || 'Unmapped Architect';
};

// commission_ledger dates arrive as either a plain date ("2026-07-21") or a
// timestamptz. Plain dates are parsed as local so they never slide back a day.
const toLocalDate = (value) => {
  if (!value) return null;
  const str = String(value);
  if (str.includes('T')) {
    const parsed = new Date(str);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const [y, m, d] = str.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
};

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatShortDate = (value) => {
  const date = toLocalDate(value);
  if (!date) return '';
  return `${String(date.getDate()).padStart(2, '0')} ${MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}`;
};

export default function DashboardPage() {
  const [loading, setLoading] = useState(true);
  // null means "not fetched yet", distinct from an empty ledger.
  const [rawLedgerRows, setRawLedgerRows] = useState(null);
  // Lead IDs that are still linked to an architect in the Lead Master.
  const [linkedLeadIds, setLinkedLeadIds] = useState(new Set());
  // Ventura paid remittance lines. Shown only as KPI totals here, never as architects.
  const [venturaRows, setVenturaRows] = useState([]);
  const [architectsList, setArchitectsList] = useState([]);
  const [categoryBusinessData, setCategoryBusinessData] = useState([]);
  const [skuBusinessData, setSkuBusinessData] = useState([]);
  const [allSkuExcelData, setAllSkuExcelData] = useState([]);
  const [skuLimit, setSkuLimit] = useState(6);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [kpi, setKpi] = useState({
    totalArchitects: 0,
    eligibleCount: 0,
    ineligibleCount: 0,
    totalBusiness: 0,
    totalCommission: 0,
    avgBusinessPerArchitect: 0
  });

  const syncDashboardMetrics = useCallback(async () => {
    setLoading(true);
    try {
      // Supabase caps a single request at 1,000 rows. commission_ledger has
      // crossed that (same fix as Architect Accounts) - a plain select silently
      // drops every row past the first 1,000, which is why this page's totals
      // used to drift from Architect Accounts.
      let ledger = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data: pageData, error } = await supabase
          .from('commission_ledger')
          .select('*')
          .order('claim_no')
          .range(from, from + pageSize - 1);

        if (error) throw error;
        ledger = ledger.concat(pageData || []);
        if (!pageData || pageData.length < pageSize) break;
      }

      // The ledger is written once per claim and never refreshed, so a lead
      // whose architect was later removed in the Lead Master still has its
      // sheets here. Same check as Architect Accounts: count only rows whose
      // lead is still linked to an architect, so both pages show one total.
      const ledgerLeadIds = [...new Set(
        ledger.map(row => String(row.lead_id || '').trim()).filter(Boolean)
      )];
      const leadIdChunks = [];
      for (let i = 0; i < ledgerLeadIds.length; i += 200) {
        leadIdChunks.push(ledgerLeadIds.slice(i, i + 200));
      }
      const leadChunkResults = await Promise.all(leadIdChunks.map(chunk =>
        supabase.from('leads_master').select('lead_id, linked_architect').in('lead_id', chunk)
      ));
      const linked = new Set();
      leadChunkResults.forEach(({ data: leadRows, error: leadError }) => {
        if (leadError) throw leadError;
        (leadRows || []).forEach(lead => {
          if (lead.linked_architect && String(lead.linked_architect).trim()) {
            linked.add(String(lead.lead_id || '').trim());
          }
        });
      });

      // Ventura lines are optional: if this table is missing or fails, the Duroply numbers still load.
      const { data: venturaData, error: venturaError } = await supabase
        .from('ventura_paid_remittances')
        .select('product_delivery_date, business_contribution, payout_amount');
      if (venturaError) console.error('Ventura Fetch Error:', venturaError.message);
      setVenturaRows(venturaError ? [] : (venturaData || []));

      setLinkedLeadIds(linked);
      setRawLedgerRows(ledger);
    } catch (err) {
      console.error('Ledger Fetch Error:', err.message);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    syncDashboardMetrics();
  }, [syncDashboardMetrics]);

  // Recomputes purely from the already-fetched ledger rows whenever the
  // claim-date range changes, so picking a range never re-hits Supabase.
  useEffect(() => {
    if (rawLedgerRows === null) return;
    try {
      const start = startDate ? toLocalDate(startDate) : null;
      const end = endDate ? toLocalDate(endDate) : null;

      // Conversion source rows are retained at zero only as an upload
      // safeguard and must not appear in any account/product summary - same
      // filter Architect Accounts applies before aggregating.
      const dataRows = rawLedgerRows.filter((row) => {
        if (Number(row.total_eligible_sheets || row.totalSheets || row.sheets || 0) <= 0) return false;
        if (!linkedLeadIds.has(String(row.lead_id || '').trim())) return false;
        if (start || end) {
          const claimDate = toLocalDate(row.claim_date);
          if (!claimDate) return false;
          if (start && claimDate < start) return false;
          if (end && claimDate > end) return false;
        }
        return true;
      });
      const aggregationMap = {};

      // Manual eligibility overrides set from Architect Accounts are cached
      // here under the same key, so a status change made there is reflected
      // here too without needing its own round trip.
      let eligibilityOverrides = {};
      try {
        const saved = localStorage.getItem('architect_eligibility_registry_v2');
        eligibilityOverrides = saved ? JSON.parse(saved) : {};
      } catch {
        eligibilityOverrides = {};
      }

      const categoryPayoutMap = { PW: 0, BB: 0, FD: 0, Decorative: 0 };
      const skuPayoutMap = {};
      const skuSheetsMap = {};
      const skuPayoutSumMap = {};

      // Pass 1: Parse name fields, isolate the Architect ID prefix, and group arrays
      dataRows.forEach((row) => {
        if (!row) return;

        const rawNameField = String(row.architect_name || row.architectName || '').trim();
        const extractedId = extractArchitectId(rawNameField);
        const extractedName = getArchitectDisplayName(rawNameField);

        // Group rows using the same key Architect Accounts uses, so a manual
        // eligibility override made there applies to the same architect here.
        const uniqueKey = extractedId;

        const sheets = parseFloat(row.total_eligible_sheets || row.totalSheets || row.sheets || 0);
        const payout = parseFloat(row.total_payout_amount || row.payoutAmount || row.amount || 0);
        const rowStatus = String(row.status || row.eligibilityStatus || '').toLowerCase();
        const rawProductSku = String(row.product_sku || row.product_code || row.item_code || '').trim();

        if (!aggregationMap[uniqueKey]) {
          aggregationMap[uniqueKey] = {
            architect_id: extractedId || 'N/A',
            architect_name: extractedName,
            total_sheets: 0,
            raw_commission: 0,
            latestRowStatus: '',
            skuBreakdown: []
          };
        }

        // Accumulate running values into the grouped object
        aggregationMap[uniqueKey].total_sheets += sheets;
        aggregationMap[uniqueKey].raw_commission += payout;
        if (rowStatus) {
          aggregationMap[uniqueKey].latestRowStatus = rowStatus;
        }

        aggregationMap[uniqueKey].skuBreakdown.push({ rawProductSku, payout, sheets });
      });

      // Pass 2: Verify eligibility rules and map data components
      const compiledArchitects = Object.values(aggregationMap).map(arch => {
        // Same default as Architect Accounts: eligible unless explicitly
        // marked ineligible (on the ledger row itself or via the shared
        // localStorage override).
        const overrideStatus = eligibilityOverrides[arch.architect_id];
        const isEligible = (overrideStatus || arch.latestRowStatus) !== 'ineligible';

        const finalCommission = isEligible ? arch.raw_commission : 0;
        const finalSheets = isEligible ? arch.total_sheets : 0;

        if (isEligible) {
          arch.skuBreakdown.forEach(({ rawProductSku, payout, sheets }) => {
            if (rawProductSku) {
              skuPayoutMap[rawProductSku] = (skuPayoutMap[rawProductSku] || 0) + payout;
              skuSheetsMap[rawProductSku] = (skuSheetsMap[rawProductSku] || 0) + sheets;
              skuPayoutSumMap[rawProductSku] = (skuPayoutSumMap[rawProductSku] || 0) + payout;

              if (/decorative/i.test(rawProductSku)) {
                categoryPayoutMap['Decorative'] += payout;
              } else if (rawProductSku.toUpperCase().startsWith('PW')) {
                categoryPayoutMap['PW'] += payout;
              } else if (rawProductSku.toUpperCase().startsWith('BB')) {
                categoryPayoutMap['BB'] += payout;
              } else if (rawProductSku.toUpperCase().startsWith('FD')) {
                categoryPayoutMap['FD'] += payout;
              }
            }
          });
        }

        return {
          architect_id: arch.architect_id,
          architect_name: arch.architect_name,
          total_sheets: finalSheets,
          commission_earned: finalCommission, 
          isEligible: isEligible
        };
      });
      
      compiledArchitects.sort((a, b) => b.commission_earned - a.commission_earned);
      setArchitectsList(compiledArchitects);

      setCategoryBusinessData(
        Object.entries(categoryPayoutMap).map(([name, value]) => ({ name, value }))
      );

      const compiledSkus = Object.keys(skuSheetsMap).map(sku => ({
        skuName: sku,
        totalSheets: skuSheetsMap[sku],
        businessValue: skuSheetsMap[sku] * 2500,
        totalPayoutSum: skuPayoutSumMap[sku] || 0 
      })).sort((a, b) => b.totalSheets - a.totalSheets);
      
      setAllSkuExcelData(compiledSkus);

      setSkuBusinessData(
        Object.entries(skuPayoutMap)
          .map(([name, value]) => ({ name, value }))
          .sort((a, b) => b.value - a.value)
      );

      // Pass 3: Process the Global KPI state object values
      const totalArchs = compiledArchitects.length;
      const eligibleCount = compiledArchitects.filter(a => a.isEligible).length;
      const ineligibleCount = compiledArchitects.filter(a => !a.isEligible).length; 

      const aggregateCommission = compiledArchitects.reduce((sum, a) => sum + a.commission_earned, 0);
      const aggregateSheets = compiledArchitects.reduce((sum, a) => sum + a.total_sheets, 0);
      const aggregateBusiness = aggregateSheets * 2500;

      setKpi({
        totalArchitects: totalArchs,
        eligibleCount: eligibleCount,
        ineligibleCount: ineligibleCount, 
        totalBusiness: aggregateBusiness,
        totalCommission: aggregateCommission,
        avgBusinessPerArchitect: eligibleCount > 0 ? aggregateBusiness / eligibleCount : 0
      });

    } catch (err) {
      console.error('Calculation Runtime Error:', err.message);
    } finally {
      setLoading(false);
    }
  }, [rawLedgerRows, linkedLeadIds, startDate, endDate]);

  useEffect(() => {
    syncDashboardMetrics();
  }, [syncDashboardMetrics]);

  const downloadExcelReport = (exportType) => {
    const now = new Date();
    const dateString = now.toISOString().slice(0, 10); 
    let hours = now.getHours();
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12; 
    const timestamp = `${dateString}_${String(hours).padStart(2, '0')}-${minutes}_${ampm}`;

    let filename = `SaaS_Report_${exportType}_${timestamp}.csv`;
    let csvContent = "data:text/csv;charset=utf-8,";

    if (exportType === 'leaderboard' || exportType === 'summary') {
      csvContent += `Report Generated On:,${now.toLocaleDateString()} ${now.toLocaleTimeString()}\n\n`;
      csvContent += "Rank,Architect ID,Architect Name,Total Sheets,Estimated Business (INR),Commission Earned (INR),Status\n";
      architectsList.forEach((row, i) => {
        const structuralName = row?.architect_name ? row.architect_name.replace(/"/g, '""') : 'Unknown Architect';
        csvContent += `${i + 1},${row?.architect_id || 'N/A'},"${structuralName}",${(row?.total_sheets || 0).toFixed(1)},${(row?.total_sheets || 0) * 2500},${row?.commission_earned || 0},${row?.isEligible ? 'Active Eligible' : 'Ineligible'}\n`;
      });
    } else if (exportType === 'category') {
      csvContent += `Category Report Generated On:,${now.toLocaleDateString()} ${now.toLocaleTimeString()}\n\n`;
      csvContent += "Product Segment Group,Total Payout Volume Sum (INR)\n";
      categoryBusinessData.forEach(c => {
        csvContent += `"${c?.name || 'Unknown'}",${c?.value || 0}\n`;
      });
    } else if (exportType === 'product_sku') {
      csvContent += `Product SKU Report Generated On:,${now.toLocaleDateString()} ${now.toLocaleTimeString()}\n\n`;
      csvContent += "Product SKU Code,Total Sheets Sold,Corresponding Turnover Value (INR),Total Commission Payout (INR)\n";
      allSkuExcelData.forEach(item => {
        const skuLabelClean = String(item?.skuName || '').replace(/"/g, '""');
        csvContent += `"${skuLabelClean}",${(item?.totalSheets || 0).toFixed(1)},${item?.businessValue || 0},${item?.totalPayoutSum || 0}\n`;
      });
    } else {
      csvContent += `Master Report Summary Generated On:,${now.toLocaleDateString()} ${now.toLocaleTimeString()}\n\n`;
      csvContent += "Metric Profile Indicator,Calculated Value Metric\n";
      csvContent += `Total Monitored Accounts,${kpi.totalArchitects}\n`;
      csvContent += `Active Eligible Accounts,${kpi.eligibleCount}\n`;
      csvContent += `Total Ineligible Accounts,${kpi.ineligibleCount}\n`;
      csvContent += `Gross Turnaround Volume Business,${kpi.totalBusiness}\n`;
      csvContent += `Net Cumulative Commission Ledger Pool,${kpi.totalCommission}\n`;
    }

    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", encodeURI(csvContent));
    downloadAnchor.setAttribute("download", filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    document.body.removeChild(downloadAnchor);
  };

  const downloadTopWiseSkuReport = () => {
    const now = new Date();
    const dateString = now.toISOString().slice(0, 10);
    const filename = `Top_${skuLimit}_SKU_Performance_Report_${dateString}.csv`;
    let csvContent = "data:text/csv;charset=utf-8,";
    
    csvContent += `Top ${skuLimit} Product SKU Performance Report\n`;
    csvContent += `Generated On:,${now.toLocaleDateString()} ${now.toLocaleTimeString()}\n`;
    csvContent += "Rank,Product SKU Code,Total Payout Volume Share (INR)\n";
    
    skuBusinessData.slice(0, skuLimit).forEach((item, index) => {
      const cleanSkuName = String(item?.name || '').replace(/"/g, '""');
      csvContent += `${index + 1},"${cleanSkuName}",${item?.value || 0}\n`;
    });

    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", encodeURI(csvContent));
    downloadAnchor.setAttribute("download", filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    document.body.removeChild(downloadAnchor);
  };

  const eligibleArchitectsOnly = architectsList.filter(arch => arch?.isEligible);
  const topTenEarners = eligibleArchitectsOnly.slice(0, 10);
  const PIE_COLORS = ['#d3201f', '#1d1919', '#c9a46a', '#8fa99a'];

  const displayedSkuData = skuBusinessData.slice(0, skuLimit);

  // Ventura totals follow the same From/To range, applied to Product Delivery Date.
  const venturaStart = startDate ? toLocalDate(startDate) : null;
  const venturaEnd = endDate ? toLocalDate(endDate) : null;
  const venturaInRange = venturaRows.filter((row) => {
    if (!venturaStart && !venturaEnd) return true;
    const deliveryDate = toLocalDate(row.product_delivery_date);
    if (!deliveryDate) return false;
    if (venturaStart && deliveryDate < venturaStart) return false;
    if (venturaEnd && deliveryDate > venturaEnd) return false;
    return true;
  });
  const venturaBusiness = venturaInRange.reduce((sum, r) => sum + (Number(r.business_contribution) || 0), 0);
  const venturaCommission = venturaInRange.reduce((sum, r) => sum + (Number(r.payout_amount) || 0), 0);
  const combinedBusiness = kpi.totalBusiness + venturaBusiness;
  const combinedCommission = kpi.totalCommission + venturaCommission;

  return (
    <div className="page active" id="page-dashboard" style={{ background: 'transparent', minHeight: '100vh', color: '#334155', fontFamily: 'inherit', padding: '24px' }}>
      
      {/* Action toolbar */}
      <div className="pm-toolbar">
        <div className="pm-tb-left">
          <button className="pm-tb-btn" onClick={syncDashboardMetrics}>
            <RefreshCw size={15} strokeWidth={1.9} className={loading ? 'animate-spin' : ''} /> Refresh Ledger
          </button>

          <div className={`pm-range ${(startDate || endDate) ? 'pm-range-on' : ''}`}>
            <Calendar size={16} strokeWidth={1.8} className="pm-range-ic" />
            <label className="pm-range-field">
              <span>From</span>
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </label>
            <i className="pm-range-sep" />
            <label className="pm-range-field">
              <span>To</span>
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </label>
            {(startDate || endDate) && (
              <button
                type="button"
                className="pm-range-clear"
                onClick={() => { setStartDate(''); setEndDate(''); }}
                title="Clear date range"
                aria-label="Clear date range"
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="pm-tb-right">
          <button className="pm-tb-btn" onClick={() => downloadExcelReport('summary')}>
            <Download size={15} strokeWidth={1.9} /> Summary CSV
          </button>
          <button className="pm-tb-btn" onClick={() => downloadExcelReport('category')}>
            <FileSpreadsheet size={15} strokeWidth={1.9} /> Category Payouts
          </button>
          <button className="pm-tb-btn pm-tb-soft" onClick={() => downloadExcelReport('product_sku')}>
            <Download size={15} strokeWidth={1.9} /> Export SKU Report
          </button>
          <button className="pm-tb-btn pm-tb-dark" onClick={() => downloadExcelReport('full')}>
            <Download size={15} strokeWidth={1.9} /> Export Master Report
          </button>
        </div>
      </div>

      {(startDate || endDate) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '14px', fontSize: '12.5px', color: '#b81a1a', fontWeight: 600 }}>
          <Calendar size={13} />
          Showing data claimed from {startDate ? formatShortDate(startDate) : 'the beginning'} to {endDate ? formatShortDate(endDate) : 'today'}
        </div>
      )}

      {/* KPI Dashboard Grid */}
      <div className="pm-row pm-row-top">

        {/* Estimated Business Done */}
        <div className="pm-card pm-biz">
          <div className="pm-ring-art" aria-hidden="true" />
          <div className="pm-eyebrow"><Layers size={15} strokeWidth={1.8} /> Estimated Business Done</div>
          <div className="pm-biz-val">{loading ? '—' : `₹${combinedBusiness.toLocaleString('en-IN')}`}</div>
          {loading ? (
            <div className="pm-note">Gross Value Turnover</div>
          ) : (
            <>
              <div className="pm-bar" aria-hidden="true">
                <span className="pm-bar-a" style={{ width: `${combinedBusiness ? (kpi.totalBusiness / combinedBusiness) * 100 : 50}%` }} />
              </div>
              <div className="pm-legend">
                <div className="pm-legend-item">
                  <i className="pm-dot pm-dot-a" />
                  <span>Duroply</span>
                  <b>₹{kpi.totalBusiness.toLocaleString('en-IN')}</b>
                </div>
                <div className="pm-legend-item">
                  <i className="pm-dot pm-dot-b" />
                  <span>Ventura</span>
                  <b>₹{venturaBusiness.toLocaleString('en-IN')}</b>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Architects */}
        <div className="pm-card pm-arch">
          <div className="pm-eyebrow"><Users size={15} strokeWidth={1.8} /> Total Architects</div>
          <div className="pm-arch-body">
            <div className="pm-ring-wrap">
              <svg viewBox="0 0 80 80" className="pm-ring" aria-hidden="true">
                <circle cx="40" cy="40" r="34" className="pm-ring-bg" />
                <circle
                  cx="40" cy="40" r="34" className="pm-ring-fg"
                  strokeDasharray={`${loading || !kpi.totalArchitects ? 0 : Math.min(1, kpi.eligibleCount / kpi.totalArchitects) * 213.63} 213.63`}
                  transform="rotate(-90 40 40)"
                />
              </svg>
              <div className="pm-ring-center">
                <div className="pm-ring-num">{loading ? '—' : kpi.totalArchitects}</div>
                <div className="pm-ring-cap">Registered Portals</div>
              </div>
            </div>
            <div className="pm-arch-list">
              <div className="pm-arch-item">
                <i className="pm-dot pm-dot-ok" />
                <div>
                  <div className="pm-arch-num pm-ok">{loading ? '—' : kpi.eligibleCount}</div>
                  <div className="pm-arch-lbl"><CheckCircle size={13} strokeWidth={2} /> Active Eligible</div>
                  <div className="pm-note">Approved Statuses</div>
                </div>
              </div>
              <div className="pm-arch-item">
                <i className="pm-dot pm-dot-bad" />
                <div>
                  <div className="pm-arch-num pm-bad">{loading ? '—' : kpi.ineligibleCount}</div>
                  <div className="pm-arch-lbl"><XCircle size={13} strokeWidth={2} /> Total Ineligible</div>
                  <div className="pm-note">Blocked Portals</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="pm-row pm-row-stats">
        <div className="pm-card pm-stat">
          <div className="pm-stat-ic"><Coins size={18} strokeWidth={1.8} /></div>
          <div className="pm-eyebrow">Duroply Total Commission</div>
          <div className="pm-stat-val">{loading ? '—' : `₹${kpi.totalCommission.toLocaleString('en-IN')}`}</div>
          <div className="pm-note">Cumulative Payout Pool</div>
        </div>
        <div className="pm-card pm-stat">
          <div className="pm-stat-ic"><Coins size={18} strokeWidth={1.8} /></div>
          <div className="pm-eyebrow">Ventura Total Commission</div>
          <div className="pm-stat-val">{loading ? '—' : `₹${venturaCommission.toLocaleString('en-IN')}`}</div>
          <div className="pm-note">Ventura Paid Remittance</div>
        </div>
        <div className="pm-card pm-stat pm-stat-key">
          <div className="pm-stat-ic"><Coins size={18} strokeWidth={1.8} /></div>
          <div className="pm-eyebrow">Duroply + Ventura Commission</div>
          <div className="pm-stat-val">{loading ? '—' : `₹${combinedCommission.toLocaleString('en-IN')}`}</div>
          <div className="pm-note">Combined Payout Pool</div>
        </div>
        <div className="pm-card pm-stat">
          <div className="pm-stat-ic"><TrendingUp size={18} strokeWidth={1.8} /></div>
          <div className="pm-eyebrow">Avg Business</div>
          <div className="pm-stat-val">{loading ? '—' : `₹${Math.round(kpi.avgBusinessPerArchitect).toLocaleString('en-IN')}`}</div>
          <div className="pm-note">Per Active Partner</div>
        </div>
      </div>

      {/* Visual Analytics Charts Block */}
      <div className="pm-row pm-row-charts">

        {/* Pie Graph Container */}
        <div className="pm-card pm-chart">
          <div className="pm-ch-head">
            <div>
              <div className="pm-ch-title">Commission Split by Product Segment</div>
              <div className="pm-ch-sub">Interactive payout breakdown share (Active Accounts)</div>
            </div>
          </div>

          <div className="pm-ch-body pm-ch-center">
            {loading ? (
              <div className="pm-empty">Compiling segments...</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={categoryBusinessData} cx="50%" cy="45%" innerRadius={72} outerRadius={102} paddingAngle={3} cornerRadius={6} stroke="#fff" strokeWidth={2} dataKey="value">
                    {categoryBusinessData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} style={{ outline: 'none' }} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => `₹${value.toLocaleString('en-IN')}`} contentStyle={{ background: '#1d1919', color: '#fff', borderRadius: '10px', fontSize: '12px', border: 'none', boxShadow: '0 8px 24px rgba(0,0,0,.2)' }} itemStyle={{ color: '#fff' }} />
                  <Legend verticalAlign="bottom" height={36} iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '12px', color: '#4d4747' }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Bar Graph Container */}
        <div className="pm-card pm-chart">
          <div className="pm-ch-head">
            <div>
              <div className="pm-ch-title">Top {skuLimit} Product Item SKUs Performance</div>
              <div className="pm-ch-sub">Total payouts grouped from eligible partner rows</div>
            </div>
            <div className="pm-ch-tools">
              <select
                className="pm-select"
                value={skuLimit}
                onChange={(e) => setSkuLimit(Number(e.target.value))}
              >
                <option value={6}>Top 6</option>
                <option value={10}>Top 10</option>
                <option value={20}>Top 20</option>
              </select>
              <button className="pm-btn-soft" onClick={downloadTopWiseSkuReport}>
                <Download size={13} /> Export Top {skuLimit}
              </button>
            </div>
          </div>

          <div className="pm-ch-body">
            {loading ? (
              <div className="pm-empty">Mapping metric clusters...</div>
            ) : displayedSkuData.length === 0 ? (
              <div className="pm-empty">No active item SKU codes found</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={displayedSkuData} margin={{ top: 10, right: 10, left: 10, bottom: 25 }}>
                  <defs>
                    <linearGradient id="pmBar" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#d3201f" stopOpacity={0.95} />
                      <stop offset="100%" stopColor="#f08782" stopOpacity={0.55} />
                    </linearGradient>
                    <linearGradient id="pmBarTop" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#951616" />
                      <stop offset="100%" stopColor="#d3201f" stopOpacity={0.85} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="2 6" vertical={false} stroke="#e8e3e3" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#6b6363', fontSize: 11, fontFamily: 'monospace' }} angle={-15} textAnchor="end" interval={0} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: '#8d8282', fontSize: 11 }} tickFormatter={(val) => `₹${val / 1000}k`} />
                  <Tooltip cursor={{ fill: 'rgba(211,32,31,.05)' }} formatter={(value) => `₹${value.toLocaleString('en-IN')}`} contentStyle={{ background: '#1d1919', color: '#fff', borderRadius: '10px', border: 'none', fontSize: '12px', boxShadow: '0 8px 24px rgba(0,0,0,.2)' }} itemStyle={{ color: '#fff' }} labelStyle={{ fontFamily: 'monospace', color: '#f0e9e9' }} />
                  <Bar dataKey="value" fill="url(#pmBar)" radius={[8, 8, 0, 0]} maxBarSize={38}>
                    {displayedSkuData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={index === 0 ? 'url(#pmBarTop)' : 'url(#pmBar)'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

      </div>

      {/* Top Performance Leaders Grid Cards */}
      <div className="pm-card pm-leaders">
        <div className="pm-ch-title">Top 10 Performance Leaders</div>
        <div className="pm-ch-sub">Highest commission earners (Ineligible profiles excluded completely)</div>

        <div className="pm-leader-grid">
          {loading ? (
            <div className="pm-empty" style={{ gridColumn: '1/-1' }}>Organizing active ranks...</div>
          ) : topTenEarners.length === 0 ? (
            <div className="pm-empty" style={{ gridColumn: '1/-1' }}>No calculated partner loops</div>
          ) : (
            topTenEarners.map((arch, index) => (
              <div key={index} className="pm-leader">
                <div className={`pm-rank ${index < 3 ? `pm-rank-${index + 1}` : ''}`}>{index + 1}</div>
                <div className="pm-leader-main">
                  <div className="pm-leader-name">{arch?.architect_name}</div>
                  <div className="pm-leader-id">ID: {arch?.architect_id}</div>
                </div>
                <div className="pm-leader-amt">₹{(arch?.commission_earned || 0).toLocaleString('en-IN')}</div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Table Matrix Component */}
      <div className="pm-card pm-table-card">
        <div className="pm-table-head">
          <div className="pm-table-head-l">
            <div className="pm-stat-ic"><Award size={18} strokeWidth={1.8} /></div>
            <div>
              <div className="pm-ch-title">Architect Leaderboard Matrix</div>
              <div className="pm-ch-sub" style={{ marginBottom: 0 }}>Design Partner+ Program Aggregated Rank Ledger</div>
            </div>
          </div>
          <button className="pm-btn-dark" onClick={() => downloadExcelReport('leaderboard')}>
            <FileSpreadsheet size={14} /> Export Table Data
          </button>
        </div>

        <div className="pm-table-wrap">
          {loading ? (
            <div className="pm-empty" style={{ padding: '56px' }}>⏳ Querying live database loops...</div>
          ) : (
            <table className="pm-table">
              <thead>
                <tr>
                  <th style={{ width: '80px', textAlign: 'center' }}>Rank</th>
                  <th>Architect Profile Name</th>
                  <th style={{ width: '120px', textAlign: 'center' }}>Architect Account Number</th>
                  <th style={{ textAlign: 'right', width: '140px' }}>Sheets Volume</th>
                  <th style={{ textAlign: 'right', width: '180px' }}>Calculated Turnover</th>
                  <th style={{ textAlign: 'right', width: '160px' }}>Commission Pool</th>
                </tr>
              </thead>
              <tbody>
                {architectsList.map((row, index) => {
                  if (!row) return null;
                  return (
                    <tr key={index} className={row.isEligible ? '' : 'pm-row-bad'}>
                      <td className="pm-td-rank">{index + 1}</td>
                      <td className="pm-td-name">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          {row.architect_name}
                          {!row.isEligible && (
                            <span className="pm-badge-bad">Blocked (Ineligible)</span>
                          )}
                        </div>
                      </td>
                      <td className="pm-td-id">{row.architect_id}</td>
                      <td className="pm-td-num">{(row.total_sheets || 0).toFixed(1)}</td>
                      <td className="pm-td-num pm-td-soft">₹{((row.total_sheets || 0) * 2500).toLocaleString('en-IN')}</td>
                      <td className="pm-td-amt">₹{(row.commission_earned || 0).toLocaleString('en-IN')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

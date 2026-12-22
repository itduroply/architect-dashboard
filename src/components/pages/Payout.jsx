import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supbase';
import { 
  User, 
  AlertCircle, 
  Loader2,
  Plus,
  X,
  CheckCircle,
  Trash2,
  Calendar,
  Download,
  FileSpreadsheet,
  Upload
} from 'lucide-react';
import * as XLSX from 'xlsx';

const NO_BRANCH = '__none__';
const accountKey = (value) => String(value ?? '').trim();

export default function PayoutRequestsTable() {
  const [payouts, setPayouts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeFilter, setActiveFilter] = useState('Pending');

  // Pending Settlements: architect branch (master_architect.dealer, matched on account number)
  const [branchByAccount, setBranchByAccount] = useState({});
  const [pendingBranch, setPendingBranch] = useState('all'); // 'all', a branch, or NO_BRANCH

  // Date Filtering States for 'Paid' Tab
  const [dateFilterPreset] = useState('all'); // 'all', '3months', '6months', '12months', 'custom'
  const [selectedMonth] = useState('');
  
  // Ventura Paid Remittance tab
  const [venturaRows, setVenturaRows] = useState([]);
  const [venturaLoading, setVenturaLoading] = useState(false);
  const [venturaError, setVenturaError] = useState(null);
  const [venturaUploading, setVenturaUploading] = useState(false);
  const [venturaMonth, setVenturaMonth] = useState('all'); // 'all' or 'YYYY-MM'

  // Influencer Scheme paid lines (Paid Remittances tab), stored in archtect_paid_remitance
  const [influencerRows, setInfluencerRows] = useState([]);
  const [influencerLoading, setInfluencerLoading] = useState(false);
  const [influencerError, setInfluencerError] = useState(null);
  const [influencerUploading, setInfluencerUploading] = useState(false);
  const [influencerBranch, setInfluencerBranch] = useState('all'); // 'all' or a branch (sheet STATE)

  // Selection States for Batch Actions
  const [selectedIds, setSelectedIds] = useState([]);
  const [isBulkMode, setIsBulkMode] = useState(false);

  // Modal & Form States
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formData, setFormData] = useState({
    id: '',
    architect: '',
    accountIdentity: '',
    amount: '',
    generatingDate: '',
    paymentMode: 'NEFT',
    remark: ''
  });

  // Custom Popup Modals State
  const [deleteModal, setDeleteModal] = useState({ isOpen: false, targetId: null });
  const [warningModal, setWarningModal] = useState({ isOpen: false, title: '', message: '' });

  // Notification State
  const [snackbar, setSnackbar] = useState({ show: false, message: '' });

  // Consolidated function to fetch payouts and cross-reference via transaction_id
  const fetchPayoutRequests = async () => {
    try {
      setLoading(true);
      setSelectedIds([]); 
      
      // 1. Fetch payout requests
      const { data: requestData, error: requestError } = await supabase
        .from('payout_request')
        .select('id, account_identity, architect_name, payout_amount, created_at, status, mobile_no')
        .order('created_at', { ascending: false });

      if (requestError) throw requestError;

      // 2. Fetch corresponding remittances
      const { data: remittanceData, error: remittanceError } = await supabase
        .from('remittances')
        .select('id, transaction_id, architect_name, status, done_payment_date, created_payment_date');

      if (remittanceError) throw remittanceError;

      // 3. Create Lookup Map matching remittances.transaction_id to payout_request.id
      const remittanceMap = new Map();
      (remittanceData || []).forEach(rem => {
        if (rem.transaction_id !== null && rem.transaction_id !== undefined) {
          remittanceMap.set(Number(rem.transaction_id), rem);
        }
      });

      // 4. Map payout requests using shared transaction_id
      const structuredPayouts = (requestData || []).map(row => {
        const linkedRemittance = remittanceMap.get(Number(row.id));

        // Status priority check
        const finalStatus = linkedRemittance 
          ? (linkedRemittance.status === 'Paid' ? 'Paid' : 'Made') 
          : (row.status === 'Made' ? 'Made' : 'Queue');

        const donePaymentDate = linkedRemittance?.done_payment_date || linkedRemittance?.created_payment_date;

        return {
          ...row,
          done_payment_date: donePaymentDate,
          status: finalStatus
        };
      });

      // Sort 'Made' items below 'Queue', with 'Paid' available for Paid view
      structuredPayouts.sort((a, b) => {
        if (a.status === 'Made' && b.status !== 'Made') return 1;
        if (a.status !== 'Made' && b.status === 'Made') return -1;
        return 0;
      });

      setPayouts(structuredPayouts);
      fetchArchitectBranches(structuredPayouts);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Looks up each architect's branch (master_architect.dealer) by account number.
  // Runs on its own: if it fails, the payout list still works and the branch shows as N/A.
  const fetchArchitectBranches = async (rows) => {
    try {
      const accounts = [...new Set(rows.map(r => accountKey(r.account_identity)).filter(Boolean))];
      const map = {};
      const chunk = 200;
      for (let i = 0; i < accounts.length; i += chunk) {
        const { data, error: branchError } = await supabase
          .from('master_architect')
          .select('account_number, dealer')
          .in('account_number', accounts.slice(i, i + chunk));
        if (branchError) throw branchError;
        (data || []).forEach(m => {
          const key = accountKey(m.account_number);
          const branch = String(m.dealer || '').trim();
          if (key && branch && !map[key]) map[key] = branch;
        });
      }
      setBranchByAccount(map);
    } catch (err) {
      console.error('Failed to load architect branches:', err.message);
    }
  };

  const branchOfPayout = (row) => branchByAccount[accountKey(row.account_identity)] || '';

  // Ventura paid remittances live in their own table and are loaded only when that tab opens
  const fetchVenturaRows = async () => {
    try {
      setVenturaLoading(true);
      setVenturaError(null);
      const { data, error: venturaFetchError } = await supabase
        .from('ventura_paid_remittances')
        .select('id, invoice_generated_by, architect_name, product_delivery_date, payment_date, business_contribution, payout_amount, payout_percent')
        .order('product_delivery_date', { ascending: true })
        .order('id', { ascending: true });
      if (venturaFetchError) throw venturaFetchError;
      setVenturaRows(data || []);
    } catch (err) {
      setVenturaError(err.message);
    } finally {
      setVenturaLoading(false);
    }
  };

  // Excel date cell: serial number or text like "24-Aug-26" -> "YYYY-MM-DD"
  const toIsoDate = (value) => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') {
      return new Date(Math.round((value - 25569) * 86400000)).toISOString().slice(0, 10);
    }
    const text = String(value).trim();
    const m = text.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{2}|\d{4})$/);
    if (m) {
      const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
      const mi = months.indexOf(m[2].toLowerCase());
      if (mi >= 0) {
        const yr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        return `${yr}-${String(mi + 1).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
      }
    }
    const parsed = new Date(text);
    return isNaN(parsed) ? null : parsed.toISOString().slice(0, 10);
  };

  const toNumber = (value) => {
    if (typeof value === 'number') return value;
    const n = Number(String(value ?? '').replace(/,/g, '').trim());
    return isNaN(n) ? null : n;
  };

  // Reads the Ventura annexure ("Incentive Detail") sheet and inserts new lines. Lines whose VCH No already exists are skipped.
  const handleVenturaUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      setVenturaUploading(true);
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const norm = (v) => String(v).toLowerCase().replace(/\s+/g, ' ').trim();

      // Every sheet with a "Particular" header row is a candidate. If some of them are marked "Pending"
      // (in the tab name or the title line), only those are read; the other tabs are skipped.
      const candidates = [];
      for (const sheetName of workbook.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: '' });
        const idx = rows.findIndex(r => r.some(c => norm(c).startsWith('particular')));
        if (idx < 0) continue;
        const titleText = rows.slice(0, idx).flat().map(norm).join(' ');
        candidates.push({ sheetName, rows, idx, isPending: norm(sheetName).includes('pending') || titleText.includes('pending') });
      }
      if (candidates.length === 0) {
        throw new Error(`Header row not found in any sheet (sheets: ${workbook.SheetNames.join(', ')}). The sheet needs Particular, Sale Value and Commission Amount columns.`);
      }
      const pendingSheets = candidates.filter(c => c.isPending);
      const sheetsToRead = pendingSheets.length > 0 ? pendingSheets : candidates;

      const parsed = [];
      for (const { sheetName, rows: grid, idx: headerIdx } of sheetsToRead) {
        const header = grid[headerIdx].map(norm);
        const col = (pred) => header.findIndex(pred);
        const cSno = col(h => h.startsWith('s. no') || h === 's.no' || h === 'sno');
        const cDate = col(h => h === 'date');
        const cVch = col(h => h.startsWith('vch'));
        const cName = col(h => h.startsWith('particular'));
        const cSale = col(h => h.startsWith('sale value'));
        const cComm = col(h => h.startsWith('commission'));
        if ([cName, cSale, cComm].some(i => i < 0)) {
          throw new Error(`Missing column in sheet "${sheetName}". Need Particular, Sale Value (Rs) and Commission Amount (Rs).`);
        }

        for (const r of grid.slice(headerIdx + 1)) {
          const name = String(r[cName] ?? '').trim();
          const sale = toNumber(r[cSale]);
          const comm = toNumber(r[cComm]);
          const hasSno = cSno < 0 || (toNumber(r[cSno]) !== null && r[cSno] !== '');
          if (!name || norm(name) === 'total' || sale === null || comm === null || !hasSno) continue;
          parsed.push({
            architect_name: name,
            product_delivery_date: cDate >= 0 ? toIsoDate(r[cDate]) : null,
            business_contribution: sale,
            payout_amount: comm,
            vch_no: cVch >= 0 && r[cVch] !== '' ? String(r[cVch]).trim() : null
          });
        }
      }
      if (parsed.length === 0) throw new Error('No data rows found in the file.');

      const { data: existing, error: existingError } = await supabase
        .from('ventura_paid_remittances')
        .select('vch_no')
        .not('vch_no', 'is', null);
      if (existingError) throw existingError;
      const seen = new Set((existing || []).map(x => x.vch_no));

      const fresh = [];
      parsed.forEach(p => {
        if (p.vch_no && seen.has(p.vch_no)) return;
        if (p.vch_no) seen.add(p.vch_no);
        fresh.push(p);
      });

      if (fresh.length > 0) {
        const { error: insertError } = await supabase.from('ventura_paid_remittances').insert(fresh);
        if (insertError) throw insertError;
      }

      const skipped = parsed.length - fresh.length;
      setSnackbar({
        show: true,
        message: `Uploaded ${fresh.length} Ventura lines${skipped ? `, skipped ${skipped} already uploaded` : ''}.`
      });
      setTimeout(() => setSnackbar({ show: false, message: '' }), 4000);
      await fetchVenturaRows();
    } catch (err) {
      setWarningModal({ isOpen: true, title: 'Ventura Upload Failed', message: err.message });
    } finally {
      setVenturaUploading(false);
    }
  };

  const fetchInfluencerRows = async () => {
    try {
      setInfluencerLoading(true);
      setInfluencerError(null);
      const { data, error: influencerFetchError } = await supabase
        .from('archtect_paid_remitance')
        .select('id, sr_no, state, location, name_as_per_pan, pan_card, mobile_no, net_payable, dealer_name, kyc_verification, scheme_period')
        .order('id', { ascending: true });
      if (influencerFetchError) throw influencerFetchError;
      setInfluencerRows(data || []);
    } catch (err) {
      setInfluencerError(err.message);
    } finally {
      setInfluencerLoading(false);
    }
  };

  // Reads the "INFLUENCERS SCHEME" sheet. STATE is the branch; REMARK is ignored.
  // Lines already uploaded (same scheme period, PAN, name, dealer and net payable) are skipped.
  const handleInfluencerUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      setInfluencerUploading(true);
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const norm = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
      const clean = (v) => {
        const text = String(v ?? '').replace(/\s+/g, ' ').trim();
        return text === '' || text.toUpperCase() === '#N/A' ? null : text;
      };

      const parsed = [];
      for (const sheetName of workbook.SheetNames) {
        const grid = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: '' });
        const headerIdx = grid.findIndex(r => r.some(c => norm(c).startsWith('name as per pan')));
        if (headerIdx < 0) continue;

        // Title line, e.g. "INFLUENCERS SCHEME | April to Aug| 2026-27" -> "April to Aug | 2026-27"
        const titleCell = grid.slice(0, headerIdx).flat().find(c => norm(c).includes('scheme'));
        const schemePeriod = titleCell
          ? String(titleCell).split('|').slice(1).map(s => s.trim()).filter(Boolean).join(' | ') || String(titleCell).trim()
          : null;

        const header = grid[headerIdx].map(norm);
        const col = (pred) => header.findIndex(pred);
        const cSr = col(h => h.startsWith('sr'));
        const cState = col(h => h.startsWith('state') || h.startsWith('branch'));
        const cLocation = col(h => h.startsWith('location'));
        const cName = col(h => h.startsWith('name as per pan'));
        const cPan = col(h => h.startsWith('pan'));
        const cMobile = col(h => h.startsWith('mobile'));
        const cNet = col(h => h.startsWith('net payable'));
        const cDealer = col(h => h.startsWith('dealer'));
        const cKyc = col(h => h.startsWith('kyc'));
        if (cNet < 0) {
          throw new Error(`Missing NET PAYABLE column in sheet "${sheetName}".`);
        }

        for (const r of grid.slice(headerIdx + 1)) {
          const name = clean(r[cName]);
          const net = toNumber(r[cNet]);
          if (!name || norm(name) === 'total' || net === null || r[cNet] === '') continue;
          parsed.push({
            sr_no: cSr >= 0 ? (toNumber(r[cSr]) ?? null) : null,
            state: cState >= 0 ? clean(r[cState]) : null,
            location: cLocation >= 0 ? clean(r[cLocation]) : null,
            name_as_per_pan: name,
            pan_card: cPan >= 0 ? (clean(r[cPan]) || '').toUpperCase() || null : null,
            mobile_no: cMobile >= 0 ? clean(r[cMobile]) : null,
            net_payable: net,
            dealer_name: cDealer >= 0 ? clean(r[cDealer]) : null,
            kyc_verification: cKyc >= 0 ? clean(r[cKyc]) : null,
            scheme_period: schemePeriod
          });
        }
      }
      if (parsed.length === 0) {
        throw new Error(`No data rows found. The sheet needs a header row with NAME AS PER PAN and NET PAYABLE (sheets: ${workbook.SheetNames.join(', ')}).`);
      }

      const lineKey = (x) => [x.scheme_period, x.pan_card, x.name_as_per_pan, x.dealer_name, Number(x.net_payable)]
        .map(v => String(v ?? '').toLowerCase()).join('|');

      const { data: existing, error: existingError } = await supabase
        .from('archtect_paid_remitance')
        .select('scheme_period, pan_card, name_as_per_pan, dealer_name, net_payable');
      if (existingError) throw existingError;
      const seen = new Set((existing || []).map(lineKey));

      const fresh = [];
      parsed.forEach(p => {
        const key = lineKey(p);
        if (seen.has(key)) return;
        seen.add(key);
        fresh.push(p);
      });

      if (fresh.length > 0) {
        const { error: insertError } = await supabase.from('archtect_paid_remitance').insert(fresh);
        if (insertError) throw insertError;
      }

      const skipped = parsed.length - fresh.length;
      setSnackbar({
        show: true,
        message: `Uploaded ${fresh.length} influencer lines${skipped ? `, skipped ${skipped} already uploaded` : ''}.`
      });
      setTimeout(() => setSnackbar({ show: false, message: '' }), 4000);
      await fetchInfluencerRows();
    } catch (err) {
      setWarningModal({ isOpen: true, title: 'Influencer Upload Failed', message: err.message });
    } finally {
      setInfluencerUploading(false);
    }
  };

  useEffect(() => {
    fetchPayoutRequests();
  }, []);

  useEffect(() => {
    if (activeFilter === 'Ventura') fetchVenturaRows();
    if (activeFilter === 'Paid') fetchInfluencerRows();
  }, [activeFilter]);

  // Clear checked rows when the tab or branch changes, so a bulk ledger never includes hidden rows
  useEffect(() => {
    setSelectedIds([]);
  }, [activeFilter, pendingBranch]);

  const formatDate = (dateString) => {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  };

  const formatTime = (dateString) => {
    if (!dateString) return '';
    const date = new Date(dateString);
    return date.toLocaleString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  };

  const formatAmount = (amount) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0
    }).format(amount || 0);
  };

  // Dynamic filter logic supporting presets (3m, 6m, 12m) & custom month
  const filteredPayouts = payouts.filter(row => {
    const isRowPaid = row.status.toLowerCase() === 'paid';
    const matchesTab = activeFilter === 'Paid' ? isRowPaid : !isRowPaid;

    if (!matchesTab) return false;

    if (activeFilter === 'Pending' && pendingBranch !== 'all') {
      const branch = branchOfPayout(row);
      if (pendingBranch === NO_BRANCH ? branch !== '' : branch !== pendingBranch) return false;
    }

    if (activeFilter === 'Paid') {
      const dateToUse = row.done_payment_date || row.created_at;
      if (!dateToUse) return false;

      const rowDate = new Date(dateToUse);
      const now = new Date();

      if (dateFilterPreset === '3months') {
        const cutoff = new Date();
        cutoff.setMonth(now.getMonth() - 3);
        if (rowDate < cutoff) return false;
      } else if (dateFilterPreset === '6months') {
        const cutoff = new Date();
        cutoff.setMonth(now.getMonth() - 6);
        if (rowDate < cutoff) return false;
      } else if (dateFilterPreset === '12months') {
        const cutoff = new Date();
        cutoff.setMonth(now.getMonth() - 12);
        if (rowDate < cutoff) return false;
      } else if (dateFilterPreset === 'custom' && selectedMonth) {
        const rowMonth = rowDate.toISOString().slice(0, 7);
        if (rowMonth !== selectedMonth) return false;
      }
    }

    return true;
  });

  // Month filter works on Product Delivery Date. Months come from the uploaded data, oldest first.
  const venturaMonthKeys = [...new Set(
    venturaRows.map(r => (r.product_delivery_date || '').slice(0, 7)).filter(Boolean)
  )].sort();
  const venturaMonthLabel = (key) =>
    new Date(`${key}-01`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const venturaVisibleRows = venturaMonth === 'all'
    ? venturaRows
    : venturaRows.filter(r => (r.product_delivery_date || '').slice(0, 7) === venturaMonth);

  const venturaTotalContribution = venturaVisibleRows.reduce((sum, r) => sum + (Number(r.business_contribution) || 0), 0);
  const venturaTotalPayout = venturaVisibleRows.reduce((sum, r) => sum + (Number(r.payout_amount) || 0), 0);
  const venturaTotalPercent = venturaTotalContribution > 0
    ? (venturaTotalPayout / venturaTotalContribution) * 100
    : null;

  // Branch options for Pending Settlements, from the pending rows only
  const pendingRows = payouts.filter(p => p.status.toLowerCase() !== 'paid');
  const pendingBranches = [...new Set(pendingRows.map(branchOfPayout).filter(Boolean))].sort();
  const pendingHasNoBranch = pendingRows.some(r => !branchOfPayout(r));

  // Influencer Scheme: branch = sheet STATE column. Default shows all branches.
  const influencerBranches = [...new Set(influencerRows.map(r => r.state).filter(Boolean))].sort();
  const influencerVisibleRows = influencerBranch === 'all'
    ? influencerRows
    : influencerRows.filter(r => r.state === influencerBranch);
  const influencerTotalPayable = influencerVisibleRows.reduce((sum, r) => sum + (Number(r.net_payable) || 0), 0);

  // KPI Calculations
  const aggregateTransferred = payouts
    .filter(p => p.status.toLowerCase() === 'paid')
    .reduce((sum, item) => sum + (Number(item.payout_amount) || 0), 0);

  const pendingAllocation = payouts
    .filter(p => p.status.toLowerCase() !== 'paid')
    .reduce((sum, item) => sum + (Number(item.payout_amount) || 0), 0);

  const filteredTotalAllocation = filteredPayouts.reduce(
    (sum, item) => sum + (Number(item.payout_amount) || 0), 
    0
  );

  // CSV/Excel Export Utility
  const exportToCSV = (dataList, filename, includeAggregatedSummary = true) => {
    if (!dataList || dataList.length === 0) {
      setWarningModal({
        isOpen: true,
        title: "Export Empty",
        message: "No records found matching the selected export criteria."
      });
      return;
    }

    const headers = [
      "Sr. No",
      "Architect Name",
      "Account Number",
      "Branch",
      "Amount (INR)",
      "Status",
      "Payout Request Date",
      "Mobile Number",
      "Bank Name",
      "Bank Account Number",
      "IFSC Code",
      "PAN Number",
      "Recipient Name",
      "Relation",
      "Payment Date"
    ];

    const rows = dataList.map((row, index) => [
      index + 1,
      `"${(row.architect_name || '').replace(/"/g, '""')}"`,
      `"${(row.account_identity || '').replace(/"/g, '""')}"`,
      `"${(branchOfPayout(row) || 'N/A').replace(/"/g, '""')}"`,
      row.payout_amount || 0,
      `"${row.status || ''}"`,
      `"${formatDate(row.created_at)}"`,
      `"${row.mobile_no || ''}"`,
      // Bank details are not stored in the database yet: blank columns to fill in Excel
      '""', '""', '""', '""', '""', '""',
      // Payment date only once the remittance is Paid
      `"${row.status === 'Paid' && row.done_payment_date ? formatDate(row.done_payment_date) : ''}"`
    ]);

    if (includeAggregatedSummary) {
      const totalAmount = dataList.reduce((sum, item) => sum + (Number(item.payout_amount) || 0), 0);
      rows.push([]); // Empty row space
      rows.push([
        '"SUMMARY"',
        '"AGGREGATED TRANSFER TOTAL"',
        '""',
        '""',
        totalAmount,
        '""',
        '""',
        '""'
      ]);
    }

    const csvContent = "\uFEFF" + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `${filename}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Handle Export Option Selection from Dropdown
  const handleExportOptionSelect = (e) => {
    const selectedOption = e.target.value;
    if (!selectedOption) return;

    const now = new Date();
    let exportData = [];
    let filename = 'payout_ledger';

    if (selectedOption === 'current') {
      exportData = filteredPayouts;
      filename = `payouts_${activeFilter.toLowerCase()}_view_${new Date().toISOString().slice(0, 10)}`;
    } else if (selectedOption === 'last3m') {
      const cutoff = new Date();
      cutoff.setMonth(now.getMonth() - 3);
      exportData = payouts.filter(p => p.status.toLowerCase() === 'paid' && new Date(p.done_payment_date || p.created_at) >= cutoff);
      filename = `paid_remittances_last_3_months_${new Date().toISOString().slice(0, 10)}`;
    } else if (selectedOption === 'last6m') {
      const cutoff = new Date();
      cutoff.setMonth(now.getMonth() - 6);
      exportData = payouts.filter(p => p.status.toLowerCase() === 'paid' && new Date(p.done_payment_date || p.created_at) >= cutoff);
      filename = `paid_remittances_last_6_months_${new Date().toISOString().slice(0, 10)}`;
    } else if (selectedOption === 'last12m') {
      const cutoff = new Date();
      cutoff.setMonth(now.getMonth() - 12);
      exportData = payouts.filter(p => p.status.toLowerCase() === 'paid' && new Date(p.done_payment_date || p.created_at) >= cutoff);
      filename = `paid_remittances_last_12_months_${new Date().toISOString().slice(0, 10)}`;
    } else if (selectedOption === 'all_paid') {
      exportData = payouts.filter(p => p.status.toLowerCase() === 'paid');
      filename = `all_paid_remittances_${new Date().toISOString().slice(0, 10)}`;
    } else if (selectedOption === 'all') {
      exportData = payouts;
      filename = `complete_payout_history_${new Date().toISOString().slice(0, 10)}`;
    }

    exportToCSV(exportData, filename, true);
    e.target.value = ''; // Reset dropdown after selection
  };

  const handleSelectAllToggle = () => {
    if (selectedIds.length === filteredPayouts.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredPayouts.map(row => row.id));
    }
  };

  const handleRowSelectToggle = (id) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleOpenLedgerModal = (row) => {
    if (row.status === 'Made') {
      setWarningModal({
        isOpen: true,
        title: "Action Blocked",
        message: "This specific ledger has already been created. Operation is permanently terminated to prevent double allocation."
      });
      return;
    }

    setIsBulkMode(false);
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const formattedCurrentDate = `${yyyy}-${mm}-${dd}`; 

    setFormData({
      id: row.id || '',
      architect: `${row.account_identity || ''} | ${row.architect_name || ''}`,
      accountIdentity: row.account_identity || '',
      amount: row.payout_amount || '',
      generatingDate: formattedCurrentDate,
      paymentMode: 'NEFT',
      remark: ''
    });
    setIsModalOpen(true);
  };

  const handleOpenBulkLedgerModal = () => {
    const selectedRows = payouts.filter(p => selectedIds.includes(p.id));
    const containsMade = selectedRows.some(row => row.status === 'Made');
    
    if (containsMade) {
      setWarningModal({
        isOpen: true,
        title: "Ledger Group Blocked",
        message: "One or more of your checked items have already had their ledgers generated."
      });
      return;
    }

    setIsBulkMode(true);
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const formattedCurrentDate = `${yyyy}-${mm}-${dd}`;

    const cumulativeSum = selectedRows.reduce((sum, item) => sum + (Number(item.payout_amount) || 0), 0);
    setFormData({
      id: 'BULK_SELECTION',
      architect: `Multiple Records (${selectedIds.length} Rows Highlighted)`,
      accountIdentity: 'Batch Multi-Routing Active',
      amount: cumulativeSum,
      generatingDate: formattedCurrentDate,
      paymentMode: 'NEFT',
      remark: ''
    });
    setIsModalOpen(true);
  };

  const handleCreateLedgerSubmit = async (e) => {
    e.preventDefault();
    
    if (isBulkMode) {
      const selectedRows = payouts.filter(p => selectedIds.includes(p.id));
      if (selectedRows.some(row => row.status === 'Made')) {
        setIsModalOpen(false);
        setWarningModal({
          isOpen: true,
          title: "Critical Security Refusal",
          message: "Transaction Aborted! Duplicate ledger generation detected for processed rows."
        });
        return;
      }
    } else {
      const currentBlock = payouts.find(p => p.id === formData.id);
      if (currentBlock && currentBlock.status === 'Made') {
        setIsModalOpen(false);
        setWarningModal({
          isOpen: true,
          title: "Transaction Refused",
          message: "This payout item is already linked to an existing ledger profile."
        });
        return;
      }
    }

    try {
      setSubmitting(true);
      let recordsToInsert = [];
      let idsToUpdate = [];

      if (isBulkMode) {
        const selectedRows = payouts.filter(p => selectedIds.includes(p.id));
        recordsToInsert = selectedRows.map(row => ({
          transaction_id: row.id,
          architect_name: `${row.account_identity || ''} | ${row.architect_name || ''}`,
          account_number: row.account_identity,
          amount: Number(row.payout_amount),
          created_payment_date: formData.generatingDate,
          status: 'Pending',
          payment_mode: formData.paymentMode,
          remark: formData.remark
        }));
        idsToUpdate = selectedRows.map(row => row.id);
      } else {
        recordsToInsert = [
          {
            transaction_id: formData.id,
            architect_name: formData.architect,
            account_number: formData.accountIdentity,
            amount: Number(formData.amount),
            created_payment_date: formData.generatingDate,
            status: 'Pending', 
            payment_mode: formData.paymentMode,
            remark: formData.remark
          }
        ];
        idsToUpdate = [formData.id];
      }

      const { error: remittanceError } = await supabase
        .from('remittances')
        .insert(recordsToInsert);
      if (remittanceError) throw remittanceError;

      const { error: updateError } = await supabase
        .from('payout_request')
        .update({ status: 'Made' })
        .in('id', idsToUpdate);
      if (updateError) throw updateError;

      setIsModalOpen(false);
      setSnackbar({ 
        show: true, 
        message: isBulkMode 
          ? `Successfully generated ledger records for ${selectedIds.length} items!` 
          : 'Ledger creation completed and status updated to Made!' 
      });
      setSelectedIds([]);
      await fetchPayoutRequests();

      setTimeout(() => {
        setSnackbar({ show: false, message: '' });
      }, 4000);
    } catch (err) {
      setWarningModal({
        isOpen: true,
        title: "Database Action Failed",
        message: err.message
      });
    } finally {
      setSubmitting(false);
    }
  };

  const triggerDeletePayout = (id) => {
    setDeleteModal({ isOpen: true, targetId: id });
  };

  const handleConfirmDeletePayout = async () => {
    const id = deleteModal.targetId;
    setDeleteModal({ isOpen: false, targetId: null });

    try {
      setLoading(true);
      const { error: deleteError } = await supabase
        .from('payout_request')
        .delete()
        .eq('id', id);

      if (deleteError) throw deleteError;

      setSnackbar({ show: true, message: 'Record successfully deleted from database!' });
      setSelectedIds(prev => prev.filter(item => item !== id));
      await fetchPayoutRequests();

      setTimeout(() => {
        setSnackbar({ show: false, message: '' });
      }, 4000);
    } catch (err) {
      setWarningModal({
        isOpen: true,
        title: "Database Deletion Error",
        message: err.message
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="centered-ledger-wrapper">
      <style>{`
        .centered-ledger-wrapper {
          width: 100%;
          max-width: 1150px;
          margin: 2rem auto;
          padding: 0 1.5rem;
          box-sizing: border-box;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .ledger-content-box {
          background: #f3f0ed;
          border: 1px solid #eaddcc;
          border-radius: 16px;
          padding: 2.25rem;
          box-shadow: 0 4px 24px rgba(58, 35, 18, 0.04);
        }
        .ledger-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          padding-bottom: 1.5rem;
          margin-bottom: 2rem;
          border-bottom: 1px solid #f2ebd9;
        }
        .header-main h1 {
          font-size: 1.6rem;
          font-weight: 700;
          color: #2a1a0f;
          margin: 0 0 0.35rem 0;
          letter-spacing: -0.01em;
        }
        .header-main p {
          font-size: 0.875rem;
          color: #8c7662;
          margin: 0;
        }
        .live-pulse-badge {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          font-size: 0.75rem;
          font-weight: 700;
          color: #8a683e;
          padding: 0.4rem 0.8rem;
          border-radius: 8px;
          background: #fdfaf5;
          border: 1px solid #eaddcc;
        }
        .pulse-core {
          height: 7px;
          width: 7px;
          background: #f59e0b;
          border-radius: 50%;
        }
        .table-controls-bar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 1.5rem;
          border-bottom: 2px solid #eaddcc;
          padding-bottom: 0.6rem;
          gap: 1rem;
          flex-wrap: wrap;
        }
        .controls-left-group {
          display: flex;
          align-items: center;
          gap: 1rem;
          flex-wrap: wrap;
        }
        .filter-tabs-container {
          display: flex;
          gap: 0.5rem;
        }
        .filter-tab-btn {
          background: none;
          border: none;
          padding: 0.55rem 1.35rem;
          font-size: 0.85rem;
          font-weight: 700;
          color: #8c7662;
          cursor: pointer;
          border-radius: 6px;
          transition: all 0.2s ease-in-out;
        }
        .filter-tab-btn:hover {
          background: #eaddcc;
          color: #2a1a0f;
        }
        .filter-tab-btn.active {
          background: #8a683e;
          color: #ffffff;
        }
        .date-filter-group {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          background: #fdfaf5;
          padding: 0.35rem 0.75rem;
          border-radius: 8px;
          border: 1px solid #eaddcc;
        }
        .filter-select-element {
          border: 1px solid #eaddcc;
          border-radius: 6px;
          padding: 0.3rem 0.6rem;
          font-size: 0.8rem;
          font-weight: 600;
          color: #2a1a0f;
          outline: none;
          background: #ffffff;
          cursor: pointer;
          font-family: inherit;
        }
        .month-input-element {
          border: 1px solid #eaddcc;
          border-radius: 6px;
          padding: 0.25rem 0.5rem;
          font-size: 0.8rem;
          color: #2a1a0f;
          outline: none;
          background: #ffffff;
          font-family: inherit;
        }
        .excel-dropdown-wrapper {
          position: relative;
          display: flex;
          align-items: center;
          background: #2a1a0f;
          border-radius: 6px;
          padding: 0 0.5rem;
        }
        .excel-dropdown-wrapper select {
          background: #2a1a0f;
          color: #fdfaf5;
          border: none;
          padding: 0.5rem 0.75rem;
          font-size: 0.8rem;
          font-weight: 700;
          cursor: pointer;
          outline: none;
          font-family: inherit;
          appearance: none;
          -webkit-appearance: none;
          padding-right: 1.8rem;
        }
        .excel-dropdown-icon {
          position: absolute;
          right: 0.6rem;
          pointer-events: none;
          color: #fdfaf5;
        }
        .btn-bulk-execute {
          background: #8a683e;
          color: #ffffff;
          border: 1px solid #735430;
          padding: 0.5rem 1.1rem;
          font-size: 0.8rem;
          font-weight: 700;
          border-radius: 6px;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 0.5rem;
          transition: all 0.2s ease-in-out;
        }
        .btn-bulk-execute:hover {
          background: #735430;
          box-shadow: 0 4px 12px rgba(42, 26, 15, 0.15);
        }
        .quick-metrics {
          display: flex;
          gap: 3.5rem;
          margin-bottom: 2.5rem;
        }
        .metric-tile {
          display: flex;
          flex-direction: column;
        }
        .metric-title {
          font-size: 0.75rem;
          font-weight: 700;
          color: #a68b72;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          margin: 0 0 0.4rem 0;
        }
        .metric-stat {
          font-size: 1.85rem;
          font-weight: 800;
          color: #2a1a0f;
          margin: 0;
        }
        .table-view-scroller {
          overflow-x: auto;
          width: 100%;
          border-radius: 8px;
        }
        .influencer-section {
          margin-top: 0.5rem;
        }
        .influencer-section-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          gap: 1rem;
          flex-wrap: wrap;
          margin-bottom: 1rem;
        }
        .influencer-section-title {
          font-size: 1.15rem;
          font-weight: 700;
          color: #2a1a0f;
          margin: 0 0 0.3rem 0;
        }
        .influencer-section-sub {
          font-size: 0.8rem;
          font-weight: 600;
          color: #8c7662;
          margin: 0;
        }
        .influencer-scroller {
          max-height: 560px;
          overflow-y: auto;
          border: 1px solid #eaddcc;
        }
        .influencer-scroller thead th {
          position: sticky;
          top: 0;
          z-index: 1;
          background: #f3f0ed;
        }
        .influencer-scroller .influencer-total-row td {
          position: sticky;
          bottom: 0;
          background: #fdfaf5;
          border-top: 2px solid #eaddcc;
        }
        table.clean-ledger-table {
          width: 100%;
          border-collapse: collapse;
          text-align: left;
          font-size: 0.875rem;
          min-width: 950px;
        }
        .clean-ledger-table th {
          padding: 0.75rem 1rem;
          font-size: 0.75rem;
          font-weight: 700;
          color: #b8956c;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          border-bottom: 2px solid #f2ebd9;
        }
        .clean-ledger-table td {
          padding: 1.1rem 1rem;
          border-bottom: 1px solid #faf7f2;
          color: #4a311d;
          vertical-align: middle;
        }
        .clean-ledger-table tr:hover td {
          background: #fdfbf7;
        }
        .ledger-checkbox-input {
          cursor: pointer;
          accent-color: #8a683e;
          width: 15px;
          height: 15px;
          vertical-align: middle;
        }
        .architect-profile {
          display: flex;
          align-items: center;
          gap: 0.65rem;
          font-weight: 600;
          color: #2a1a0f;
        }
        .identity-badge {
          font-family: ui-monospace, monospace;
          background: #fbf9f5;
          border: 1px solid #eaddcc;
          color: #5c4632;
          padding: 0.25rem 0.5rem;
          border-radius: 6px;
          font-size: 0.75rem;
        }
        .amount-display {
          font-weight: 700;
          font-size: 1rem;
          color: #2a1a0f;
        }
        .timestamp-group {
          display: flex;
          flex-direction: column;
        }
        .timestamp-time {
          font-size: 0.75rem;
          color: #a68b72;
          margin-top: 0.15rem;
        }
        .status-badge-chip {
          display: inline-flex;
          align-items: center;
          padding: 0.25rem 0.6rem;
          border-radius: 6px;
          font-size: 0.72rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.03em;
        }
        .status-badge-chip.pending {
          background: #fef3c7;
          color: #d97706;
          border: 1px solid #fcd34d;
        }
        .status-badge-chip.paid {
          background: #d1fae5;
          color: #059669;
          border: 1px solid #6ee7b7;
        }
        .btn-action-trigger {
          background: #fdfaf5;
          border: 1px solid #eaddcc;
          color: #8a683e;
          padding: 0.45rem 0.8rem;
          border-radius: 6px;
          font-size: 0.75rem;
          font-weight: 700;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 0.4rem;
          transition: all 0.2s ease-in-out;
        }
        .btn-action-trigger:hover {
          background: #8a683e;
          color: #ffffff;
          border-color: #8a683e;
        }
        .popup-modal-overlay {
          position: fixed;
          top: 0; left: 0; right: 0; bottom: 0;
          background: rgba(42, 26, 15, 0.45);
          backdrop-filter: blur(4px);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1000;
          padding: 1rem;
        }
        .popup-modal-box {
          background: #fdfaf5;
          border: 1px solid #eaddcc;
          border-radius: 14px;
          width: 100%;
          max-width: 520px;
          max-height: 90vh;
          overflow-y: auto;
          box-shadow: 0 12px 36px rgba(58, 35, 18, 0.16);
        }
        .modal-header-section {
          position: sticky; top: 0; z-index: 10;
          display: flex; justify-content: space-between; align-items: center;
          padding: 1rem 1.25rem;
          background: #f3f0ed;
          border-bottom: 1px solid #eaddcc;
        }
        .modal-header-section h2 {
          font-size: 1.1rem;
          font-weight: 700;
          color: #2a1a0f;
          margin: 0;
        }
        .modal-close-icon {
          background: none; border: none; color: #8c7662; cursor: pointer; padding: 0.25rem; display: flex; border-radius: 4px;
        }
        .modal-body-form { padding: 1.25rem; }
        .modal-grid-form { display: flex; flex-direction: column; gap: 0.9rem; }
        .input-block { display: flex; flex-direction: column; gap: 0.25rem; }
        .input-block label { font-size: 0.72rem; font-weight: 700; color: #8c7662; text-transform: uppercase; letter-spacing: 0.04em; }
        .input-field-element { padding: 0.55rem 0.75rem; border: 1px solid #eaddcc; border-radius: 6px; background: #ffffff; color: #2a1a0f; font-size: 0.85rem; font-family: inherit; width: 100%; box-sizing: border-box; }
        .input-field-element:read-only { background: #f5f1ec; color: #7a6552; cursor: not-allowed; border-color: #e3d3c1; }
        .form-footer-actions { display: flex; justify-content: flex-end; gap: 0.75rem; margin-top: 0.4rem; padding-top: 0.5rem; }
        .action-button { padding: 0.55rem 1.15rem; border-radius: 6px; font-size: 0.85rem; font-weight: 600; cursor: pointer; }
        .action-button-cancel { background: #f3f0ed; border: 1px solid #eaddcc; color: #5c4632; }
        .action-button-save { background: #8a683e; border: 1px solid #735430; color: #ffffff; display: inline-flex; align-items: center; gap: 0.5rem; }
        .toast-snackbar { position: fixed; bottom: 2rem; right: 2rem; background: #2a1a0f; color: #fdfaf5; padding: 0.85rem 1.35rem; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,0.18); display: flex; align-items: center; gap: 0.75rem; font-size: 0.875rem; font-weight: 500; z-index: 1100; }
        .status-center { padding: 5rem 2rem; text-align: center; color: #8c7662; }
        .error-toast { border: 1px solid #fecaca; background: #fef2f2; color: #dc2626; padding: 1rem; border-radius: 8px; margin-bottom: 1.5rem; display: flex; align-items: center; gap: 0.75rem; font-size: 0.875rem; }
        .spin-icon { animation: rotateLoop 1s linear infinite; }
        @keyframes rotateLoop { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .btn-delete-trigger { background: none; border: none; color: #dc2626; padding: 0.45rem; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
        .btn-delete-trigger:hover { background: #fef2f2; color: #991b1b; }
        .actions-cell-wrapper { display: inline-flex; align-items: center; gap: 0.75rem; justify-content: flex-end; }
        .modal-warning-header { background: #fef2f2 !important; border-bottom: 1px solid #fee2e2 !important; }
        .modal-warning-title { color: #991b1b !important; }
        .btn-action-danger { background: #dc2626 !important; border: 1px solid #dc2626 !important; color: #ffffff !important; }
      `}</style>

      <div className="ledger-content-box">
        <header className="ledger-header">
          <div className="header-main">
            <h1>Payout Requests</h1>
            <p>Real-time accounting clearance data overview ledger stream.</p>
          </div>
          <div className="live-pulse-badge">
            <span className="pulse-core" /> Live Connection
          </div>
        </header>

        {error && (
          <div className="error-toast">
            <AlertCircle size={18} />
            <span><strong>Sync Error:</strong> {error}</span>
          </div>
        )}

        {!loading && !error && activeFilter === 'Pending' && (
          <section className="quick-metrics">
            {activeFilter !== 'Paid' && (
              <div className="metric-tile">
                <p className="metric-title">Aggregate Transferred</p>
                <h3 className="metric-stat" style={{ color: '#059669' }}>
                  {formatAmount(aggregateTransferred)}
                </h3>
              </div>
            )}

            <div className="metric-tile">
              <p className="metric-title">
                {activeFilter === 'Paid' 
                  ? (dateFilterPreset !== 'all' ? `Total Paid (${dateFilterPreset.replace('months', ' Months')})` : 'Total Paid Allocation') 
                  : 'Total Pending Allocation'}
              </p>
              <h3 className="metric-stat" style={{ color: activeFilter === 'Paid' ? '#059669' : '#2a1a0f' }}>
                {formatAmount(activeFilter === 'Paid' || pendingBranch !== 'all' ? filteredTotalAllocation : pendingAllocation)}
              </h3>
            </div>

            <div className="metric-tile">
              <p className="metric-title">
                {activeFilter === 'Paid' ? 'Paid Remittances' : 'Pending Requests'}
              </p>
              <h3 className="metric-stat">{filteredPayouts.length}</h3>
            </div>
          </section>
        )}

        {!loading && !error && (
          <div className="table-controls-bar">
            <div className="controls-left-group">
              <div className="filter-tabs-container">
                <button 
                  className={`filter-tab-btn ${activeFilter === 'Pending' ? 'active' : ''}`} 
                  onClick={() => setActiveFilter('Pending')}
                >
                  Pending Settlements
                </button>
                <button 
                  className={`filter-tab-btn ${activeFilter === 'Paid' ? 'active' : ''}`} 
                  onClick={() => setActiveFilter('Paid')}
                >
                  Paid Remittances
                </button>
                <button
                  className={`filter-tab-btn ${activeFilter === 'Ventura' ? 'active' : ''}`}
                  onClick={() => setActiveFilter('Ventura')}
                >
                  Ventura Paid Remittance
                </button>
              </div>
            </div>

            <div className="controls-right-group" style={{ display: activeFilter === 'Pending' ? 'flex' : 'none', alignItems: 'center', gap: '0.75rem' }}>
              <div className="date-filter-group">
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#8c7662', textTransform: 'uppercase' }}>Branch:</span>
                <select
                  value={pendingBranch}
                  onChange={(e) => setPendingBranch(e.target.value)}
                  className="filter-select-element"
                >
                  <option value="all">All Branches</option>
                  {pendingBranches.map(b => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                  {pendingHasNoBranch && <option value={NO_BRANCH}>No branch</option>}
                </select>
              </div>

              {/* Unified Excel Export Dropdown */}
              <div className="excel-dropdown-wrapper">
                <FileSpreadsheet size={15} style={{ color: '#fdfaf5', marginLeft: '0.2rem' }} />
                <select onChange={handleExportOptionSelect} defaultValue="">
                  <option value="" disabled>Export to Excel...</option>
                  <option value="current">Current Filtered View</option>
                  <option value="last3m">Last 3 Months Paid</option>
                  <option value="last6m">Last 6 Months Paid</option>
                  <option value="last12m">Last 12 Months Paid</option>
                  <option value="all_paid">Download All Paid Remittances</option>
                  <option value="all">Download All Records (Pending & Paid)</option>
                </select>
                <Download size={13} className="excel-dropdown-icon" />
              </div>

              {activeFilter === 'Pending' && selectedIds.length > 0 && (
                <button className="btn-bulk-execute" onClick={handleOpenBulkLedgerModal}>
                  <Plus size={14} />
                  Bulk Create Ledger ({selectedIds.length} Selected)
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && activeFilter === 'Ventura' && (
          <>
            {venturaError && (
              <div className="error-toast">
                <AlertCircle size={18} />
                <span><strong>Sync Error:</strong> {venturaError}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', gap: '1rem', flexWrap: 'wrap' }}>
              <div className="date-filter-group">
                <Calendar size={15} style={{ color: '#8a683e' }} />
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#8c7662', textTransform: 'uppercase' }}>Month:</span>
                <select
                  value={venturaMonth}
                  onChange={(e) => setVenturaMonth(e.target.value)}
                  className="filter-select-element"
                >
                  <option value="all">All Months</option>
                  {venturaMonthKeys.map(key => (
                    <option key={key} value={key}>{venturaMonthLabel(key)}</option>
                  ))}
                </select>
              </div>
              <label
                className="btn-bulk-execute"
                style={{ opacity: venturaUploading ? 0.6 : 1, pointerEvents: venturaUploading ? 'none' : 'auto' }}
              >
                {venturaUploading ? <Loader2 size={14} className="spin-icon" /> : <Upload size={14} />}
                {venturaUploading ? 'Uploading...' : 'Upload Ventura Excel'}
                <input type="file" accept=".xlsx,.xls,.csv" onChange={handleVenturaUpload} style={{ display: 'none' }} />
              </label>
            </div>
            {venturaLoading ? (
              <div className="status-center">
                <Loader2 className="spin-icon" size={24} style={{ marginBottom: '0.5rem' }} />
                <div style={{ fontSize: '0.875rem', fontWeight: 500 }}>Syncing with upstream database...</div>
              </div>
            ) : (
              <div className="table-view-scroller">
                <table className="clean-ledger-table">
                  <thead>
                    <tr>
                      <th>Invoices Generated By</th>
                      <th>Architect Name</th>
                      <th>Product Delivery Date</th>
                      <th>Payment Date</th>
                      <th style={{ textAlign: 'right' }}>Business Contribution</th>
                      <th style={{ textAlign: 'right' }}>Payout Rs</th>
                      <th style={{ textAlign: 'right' }}>Payout %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {venturaVisibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="status-center">
                          No Ventura paid remittance records found.
                        </td>
                      </tr>
                    ) : (
                      <>
                        {venturaVisibleRows.map(row => (
                          <tr key={row.id}>
                            <td>{row.invoice_generated_by || 'Ventura'}</td>
                            <td>
                              <div className="architect-profile">
                                <User size={15} style={{ opacity: 0.5, color: '#8c7662' }} />
                                <span>{row.architect_name}</span>
                              </div>
                            </td>
                            <td>{formatDate(row.product_delivery_date)}</td>
                            <td>{formatDate(row.payment_date)}</td>
                            <td style={{ textAlign: 'right' }}>{formatAmount(row.business_contribution)}</td>
                            <td style={{ textAlign: 'right' }}>
                              <span className="amount-display" style={{ color: '#059669' }}>{formatAmount(row.payout_amount)}</span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {row.payout_percent === null || row.payout_percent === undefined
                                ? 'N/A'
                                : `${Number(row.payout_percent).toFixed(1)}%`}
                            </td>
                          </tr>
                        ))}
                        <tr>
                          <td colSpan={4} style={{ fontWeight: 800, color: '#2a1a0f' }}>Total</td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#2a1a0f' }}>{formatAmount(venturaTotalContribution)}</td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#059669' }}>{formatAmount(venturaTotalPayout)}</td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#2a1a0f' }}>
                            {venturaTotalPercent === null ? 'N/A' : `${venturaTotalPercent.toFixed(1)}%`}
                          </td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {activeFilter !== 'Pending' ? null : loading ? (
          <div className="status-center">
            <Loader2 className="spin-icon" size={24} style={{ marginBottom: '0.5rem' }} />
            <div style={{ fontSize: '0.875rem', fontWeight: 500 }}>Syncing with upstream database...</div>
          </div>
        ) : !error && (
          <div className="table-view-scroller">
            <table className="clean-ledger-table">
              <thead>
                <tr>
                  {activeFilter === 'Pending' && (
                    <th style={{ width: '4%', textAlign: 'center' }}>
                      <input 
                        type="checkbox" 
                        className="ledger-checkbox-input" 
                        checked={filteredPayouts.length > 0 && selectedIds.length === filteredPayouts.length} 
                        onChange={handleSelectAllToggle} 
                      />
                    </th>
                  )}
                  {activeFilter === 'Pending' && <th style={{ width: '5%', textAlign: 'center' }}>Sr. No</th>}
                  <th style={{ width: '16%' }}>Architect Name</th>
                  {activeFilter === 'Pending' && <th style={{ width: '10%' }}>Branch</th>}
                  <th style={{ width: '14%' }}>Account Number</th>
                  <th style={{ width: '15%' }}>
                    {activeFilter === 'Paid' ? 'Transferred Amount' : 'Amount'}
                  </th>
                  <th style={{ width: '15%' }}>
                    {activeFilter === 'Paid' ? 'Payment Done Date' : 'Payout Request Date'}
                  </th>
                  <th style={{ width: '11%' }}>Status</th>
                  <th style={{ width: '11%' }}>Mobile Number</th>
                  <th style={{ width: '11%', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPayouts.length === 0 ? (
                  <tr>
                    <td colSpan={activeFilter === 'Pending' ? 10 : 7} className="status-center">
                      No matching {activeFilter.toLowerCase()} settlement records found in the ledger system.
                    </td>
                  </tr>
                ) : (
                  filteredPayouts.map((row, index) => {
                    const displayDate = activeFilter === 'Paid' 
                      ? (row.done_payment_date || row.created_at) 
                      : row.created_at;

                    return (
                      <tr key={row.id || index}>
                        {activeFilter === 'Pending' && (
                          <td style={{ textAlign: 'center' }}>
                            <input 
                              type="checkbox" 
                              className="ledger-checkbox-input" 
                              checked={selectedIds.includes(row.id)} 
                              onChange={() => handleRowSelectToggle(row.id)} 
                            />
                          </td>
                        )}
                        {activeFilter === 'Pending' && (
                          <td style={{ textAlign: 'center' }}>{index + 1}</td>
                        )}
                        <td>
                          <div className="architect-profile">
                            <User size={15} style={{ opacity: 0.5, color: '#8c7662' }} />
                            <span>{row.architect_name || 'System Unassigned'}</span>
                          </div>
                        </td>
                        {activeFilter === 'Pending' && (
                          <td>{branchOfPayout(row) || 'N/A'}</td>
                        )}
                        <td>
                          <span className="identity-badge">{row.account_identity}</span>
                        </td>
                        <td>
                          <span className="amount-display" style={{ color: activeFilter === 'Paid' ? '#059669' : '#2a1a0f' }}>
                            {formatAmount(row.payout_amount)}
                          </span>
                        </td>
                        <td>
                          <div className="timestamp-group">
                            <span>{formatDate(displayDate)}</span>
                            {activeFilter !== 'Paid' && (
                              <span className="timestamp-time">{formatTime(displayDate)}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <span className={`status-badge-chip ${row.status.toLowerCase() === 'paid' ? 'paid' : 'pending'}`}>
                            {row.status}
                          </span>
                        </td>
                        <td>
                          <span className="mobile-number">{row.mobile_no || 'N/A'}</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="actions-cell-wrapper">
                            {activeFilter === 'Pending' && (
                              row.status === 'Made' ? (
                                <span style={{ fontSize: '0.8rem', color: '#8c7662', fontWeight: 600 }}>
                                  Ledger Generated
                                </span>
                              ) : (
                                <button className="btn-action-trigger" onClick={() => handleOpenLedgerModal(row)}>
                                  <Plus size={14} />
                                  Create Ledger
                                </button>
                              )
                            )}
                            <button 
                              className="btn-delete-trigger"
                              onClick={() => triggerDeletePayout(row.id)}
                              title="Delete Record"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {!loading && !error && activeFilter === 'Paid' && (
          <div className="influencer-section">
            <div className="influencer-section-head">
              <div>
                <h3 className="influencer-section-title">Influencer Scheme Payouts</h3>
                <p className="influencer-section-sub">
                  {influencerVisibleRows.length} lines · Net Payable {formatAmount(influencerTotalPayable)}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div className="date-filter-group">
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#8c7662', textTransform: 'uppercase' }}>Branch:</span>
                  <select
                    value={influencerBranch}
                    onChange={(e) => setInfluencerBranch(e.target.value)}
                    className="filter-select-element"
                  >
                    <option value="all">All Branches</option>
                    {influencerBranches.map(b => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </div>
                <label
                  className="btn-bulk-execute"
                  style={{ opacity: influencerUploading ? 0.6 : 1, pointerEvents: influencerUploading ? 'none' : 'auto' }}
                >
                  {influencerUploading ? <Loader2 size={14} className="spin-icon" /> : <Upload size={14} />}
                  {influencerUploading ? 'Uploading...' : 'Upload Influencer Excel'}
                  <input type="file" accept=".xlsx,.xls,.csv" onChange={handleInfluencerUpload} style={{ display: 'none' }} />
                </label>
              </div>
            </div>

            {influencerError && (
              <div className="error-toast">
                <AlertCircle size={18} />
                <span><strong>Sync Error:</strong> {influencerError}</span>
              </div>
            )}

            {influencerLoading ? (
              <div className="status-center">
                <Loader2 className="spin-icon" size={24} style={{ marginBottom: '0.5rem' }} />
                <div style={{ fontSize: '0.875rem', fontWeight: 500 }}>Syncing with upstream database...</div>
              </div>
            ) : (
              <div className="table-view-scroller influencer-scroller">
                <table className="clean-ledger-table" style={{ minWidth: '1250px' }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'center' }}>Sr. No</th>
                      <th>Branch</th>
                      <th>Location</th>
                      <th>Name as per PAN</th>
                      <th>PAN Card</th>
                      <th>Mobile No</th>
                      <th style={{ textAlign: 'right' }}>Net Payable</th>
                      <th>Dealer Name</th>
                      <th>KYC Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {influencerVisibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="status-center">
                          No influencer scheme records found.
                        </td>
                      </tr>
                    ) : (
                      <>
                        {influencerVisibleRows.map((row, i) => (
                          <tr key={row.id}>
                            <td style={{ textAlign: 'center' }}>{row.sr_no ?? i + 1}</td>
                            <td>{row.state || 'N/A'}</td>
                            <td>{row.location || 'N/A'}</td>
                            <td>
                              <div className="architect-profile">
                                <User size={15} style={{ opacity: 0.5, color: '#8c7662' }} />
                                <span>{row.name_as_per_pan}</span>
                              </div>
                            </td>
                            <td><span className="identity-badge">{row.pan_card || 'N/A'}</span></td>
                            <td><span className="mobile-number">{row.mobile_no || 'N/A'}</span></td>
                            <td style={{ textAlign: 'right' }}>
                              <span className="amount-display" style={{ color: '#059669' }}>{formatAmount(row.net_payable)}</span>
                            </td>
                            <td>{row.dealer_name || 'N/A'}</td>
                            <td>{row.kyc_verification || 'N/A'}</td>
                          </tr>
                        ))}
                        <tr className="influencer-total-row">
                          <td colSpan={6} style={{ fontWeight: 800, color: '#2a1a0f' }}>Total</td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: '#059669' }}>{formatAmount(influencerTotalPayable)}</td>
                          <td colSpan={2}></td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Single / Bulk Ledger Creation Modal */}
      {isModalOpen && (
        <div className="popup-modal-overlay">
          <div className="popup-modal-box">
            <div className="modal-header-section">
              <h2>{isBulkMode ? "Generate Bulk Remittance Records" : "Compile Single Remittance Profile"}</h2>
              <button className="modal-close-icon" onClick={() => setIsModalOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body-form">
              <form onSubmit={handleCreateLedgerSubmit} className="modal-grid-form">
                <div className="input-block">
                  <label>Architect Profile Target</label>
                  <input type="text" className="input-field-element" value={formData.architect} readOnly />
                </div>
                <div className="input-block">
                  <label>Destination Account Assignment</label>
                  <input type="text" className="input-field-element" value={formData.accountIdentity} readOnly />
                </div>
                <div className="input-block">
                  <label>Consolidated Allocation Sum (INR)</label>
                  <input type="text" className="input-field-element" value={formData.amount} readOnly />
                </div>
                <div className="input-block">
                  <label>Remittance Clearance Date</label>
                  <input type="date" className="input-field-element" value={formData.generatingDate} onChange={(e) => setFormData({ ...formData, generatingDate: e.target.value })} required />
                </div>
                <div className="input-block">
                  <label>Payment Routing Mode</label>
                  <select className="input-field-element" style={{ cursor: 'pointer' }} value={formData.paymentMode} onChange={(e) => setFormData({ ...formData, paymentMode: e.target.value })}>
                    <option value="NEFT">NEFT Clearance Routing</option>
                    <option value="RTGS">RTGS Immediate Routing</option>
                    <option value="IMPS">IMPS Instant Core Settlement</option>
                    <option value="UPI">UPI Mobile Routing Gateway</option>
                  </select>
                </div>
                <div className="input-block">
                  <label>Internal Audit Remarks / Logs</label>
                  <textarea rows="2" className="input-field-element" style={{ resize: 'vertical' }} value={formData.remark} onChange={(e) => setFormData({ ...formData, remark: e.target.value })} placeholder="Enter transaction logs remark info..." />
                </div>
                <div className="form-footer-actions">
                  <button type="button" className="action-button action-button-cancel" onClick={() => setIsModalOpen(false)}>Cancel</button>
                  <button type="submit" className="action-button action-button-save" disabled={submitting}>
                    {submitting ? <><Loader2 size={16} className="spin-icon" /> Processing...</> : 'Confirm & Save'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteModal.isOpen && (
        <div className="popup-modal-overlay">
          <div className="popup-modal-box" style={{ maxWidth: '440px' }}>
            <div className="modal-header-section modal-warning-header">
              <h2 className="modal-warning-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <AlertCircle size={18} /> Permanent Deletion
              </h2>
              <button className="modal-close-icon" onClick={() => setDeleteModal({ isOpen: false, targetId: null })}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body-form" style={{ padding: '1.5rem' }}>
              <p style={{ margin: '0 0 1.5rem 0', color: '#4a311d', fontSize: '0.9rem', lineHeight: '1.5' }}>
                Are you absolutely sure you want to permanently delete this payout request record from the database?
              </p>
              <div className="form-footer-actions" style={{ margin: 0, paddingTop: 0 }}>
                <button type="button" className="action-button action-button-cancel" onClick={() => setDeleteModal({ isOpen: false, targetId: null })}>Cancel</button>
                <button type="button" className="action-button btn-action-danger" onClick={handleConfirmDeletePayout}>Confirm & Delete</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Warning Modal */}
      {warningModal.isOpen && (
        <div className="popup-modal-overlay">
          <div className="popup-modal-box" style={{ maxWidth: '460px' }}>
            <div className="modal-header-section" style={{ background: '#fffbeb', borderBottom: '1px solid #fef3c7' }}>
              <h2 style={{ color: '#b45309', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1.05rem' }}>
                <AlertCircle size={18} /> {warningModal.title}
              </h2>
              <button className="modal-close-icon" onClick={() => setWarningModal({ isOpen: false, title: '', message: '' })}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body-form" style={{ padding: '1.5rem' }}>
              <p style={{ margin: '0 0 1.5rem 0', color: '#78350f', fontSize: '0.9rem', lineHeight: '1.5', fontWeight: 500 }}>
                {warningModal.message}
              </p>
              <div className="form-footer-actions" style={{ margin: 0, paddingTop: 0 }}>
                <button 
                  type="button" 
                  className="action-button" 
                  style={{ background: '#b45309', color: '#ffffff', border: '1px solid #b45309' }}
                  onClick={() => setWarningModal({ isOpen: false, title: '', message: '' })}
                >
                  Understood
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Global Snackbar */}
      {snackbar.show && (
        <div className="toast-snackbar">
          <CheckCircle size={18} style={{ color: '#34d399' }} />
          <span>{snackbar.message}</span>
        </div>
      )}
    </div>
  );
}
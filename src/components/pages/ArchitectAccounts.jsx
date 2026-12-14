import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../../lib/supbase';
import * as XLSX from 'xlsx';
import { Calendar } from 'lucide-react';
import { isCutoffBranch, isCutoffExempt, CLAIM_CUTOFF_DATE, CLAIM_CUTOFF_LABEL } from '../../utils/claimCutoff';

// Module-level helpers (pure), so hooks that use them need no dependencies.
const extractArchitectId = (fullName) => {
  if (!fullName) return 'UNKNOWN';
  const str = String(fullName);
  return str.includes('|') ? str.split('|')[0].trim() : str.trim();
};

// A lead can carry more than one architect tag, e.g. "2504004363 | Name, 2512000769 | Name".
// Each tag starts with a digit run followed by "|", so split only before those.
const architectTagsOf = (fullName) => String(fullName || '')
  .split(/,\s*(?=\d+\s*\|)/)
  .map(tag => tag.trim())
  .filter(Boolean);

// A product line on the lead, as the detail view groups it: one line per SKU per lead,
// except converted Nature's Signature rows, which get one line per claim.
const lineKeyOf = (row) => {
  const lead = String(row.lead_id || '').trim();
  const sku = row.product_sku || 'UNKNOWN';
  const converted = row.payout_status === 'Converted Nature Signature Target' ||
    (/NATURESIGNATURE/i.test(sku) && !/NATURES[\s_]+SIGNATURE/i.test(sku));
  return converted ? `${lead}|${sku}|${row.claim_no || ''}` : `${lead}|${sku}`;
};

// Leads pinned to one architect on this page until the database is cleaned up.
// Their sheets show only under the pinned architect, and the other tag is ignored here.
const PRIMARY_ARCHITECT_BY_LEAD = { LD2608000057: '2512000769' };

// Returns the single tag to use for a lead: the pinned tag if the lead has one,
// otherwise the name as stored.
const pinnedArchitectName = (leadId, rawName) => {
  const primary = PRIMARY_ARCHITECT_BY_LEAD[String(leadId || '').trim()];
  if (!primary) return rawName;
  const tag = architectTagsOf(rawName).find(t => extractArchitectId(t) === primary);
  return tag || rawName;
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

// Approved status date shown against each sheet line, e.g. "21 Aug 2026".
const formatStatusDate = (value) => {
  const date = toLocalDate(value);
  return date ? date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
};  

const ArchitectAccounts = () => {
  const location = useLocation();
  const [filters, setFilters] = useState({
    search: '', tier: '', eligibility: '',status: '',natureSignature: '',branch: '',
    startDate: '',endDate: '',});
  const [loading, setLoading] = useState(true);
  const [rawLedgerData, setRawLedgerData] = useState([]);
  const [rawRemittanceData, setRawRemittanceData] = useState([]);
  const [architectsList, setArchitectsList] = useState([]);
  const [accountTab, setAccountTab] = useState('active');
  const [transferredOutRows, setTransferredOutRows] = useState([]);
  // Leads whose Lead Master link carries two or more architect tags.
  const [multiTagLeads, setMultiTagLeads] = useState([]);
  const [decorativeMasterList, setDecorativeMasterList] = useState([]);
  const [conversionTab, setConversionTab] = useState('7%');
  const [modal, setModal] = useState({ show: false, targetStatus: null, displayLabel: '' });
  const [detailsModal, setDetailsModal] = useState({
    show: false,
    loading: false,
    architectName: '',
    summaryData: []
  });
  // Which Lead ID cards are expanded (showing their product table) in the summary modal
  const [expandedLeadIds, setExpandedLeadIds] = useState(new Set());
  const toggleLeadExpanded = (leadId) => {
    setExpandedLeadIds(prev => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId); else next.add(leadId);
      return next;
    });
  };

  // SKU Transfer State (Nature's Signature to Other Decorative)
  const [transferState, setTransferState] = useState({
    show: false,
    loading: false,
    sourceSku: '',
    maxQty: 0,
    targetSku: '',
    transferQty: '',
    reconversionReason: '',
    sourceClaimNo: '',
    sourceLeadId: '',
  });

  // A converted Nature's Signature target may be converted again only after a
  // reason is recorded for audit purposes.
  const [reconversionModal, setReconversionModal] = useState({
    show: false,
    sourceSku: '',
    maxQty: 0,
    reason: '',
    sourceClaimNo: '',
    sourceLeadId: '',
  });

  // Searchable Dropdown State for Target SKU
  const [targetSkuSearch, setTargetSkuSearch] = useState('');
  const [targetDropdownOpen, setTargetDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  // Floating Notification Snackbar State
  const [toast, setToast] = useState({ show: false, message: '', type: 'info' });

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setTargetDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Helper utility to fire notifications
  const showToast = (message, type = 'info', autoDismiss = true) => {
    setToast({ show: true, message, type });
    if (autoDismiss && type !== 'loading') {
      setTimeout(() => {
        setToast((prev) => ({ ...prev, show: false }));
      }, 3000);
    }
  };

  // Local eligibility memory cache
  const [eligibilityMap, setEligibilityMap] = useState(() => {
    const saved = localStorage.getItem('architect_eligibility_registry_v2');
    return saved ? JSON.parse(saved) : {};
  });

  // Helper utility to safely parse out unique ID
  // Keep the full value for ledger lookups, but show only the architect's name in the table.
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

    // Imported names are sometimes fully joined in lowercase (for example, "Rajusharma").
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

  // Telemetry Logging Engine
  const logTelemetry = async (actionType, description) => {
    try {
      const activeId = localStorage.getItem('auth_uid');
      const activeRole = localStorage.getItem('user_role') || 'User';

      const { error } = await supabase.from('user_activity_logs').insert({
        user_id: activeId, 
        user_role: activeRole,
        action_type: actionType,
        description: description
      });
      if (error) console.error("❌ Telemetry Log Failed:", error.message);
    } catch (err) {
      console.error("Telemetry error:", err.message);
    }
  };

  // Login Operator Detection
  const resolveOperatorName = async () => {
    let currentUserName = location.state?.userProfile?.name;
    if (!currentUserName) {
      currentUserName = localStorage.getItem('user_name');
    }

    const activeId = localStorage.getItem("auth_uid");
    if (!currentUserName && activeId) {
      try {
        const { data: userProfile, error: userError } = await supabase
          .from("users")
          .select("name")
          .eq("id", activeId)
          .maybeSingle();
        if (!userError && userProfile?.name) {
          currentUserName = userProfile.name;
        }
      } catch (err) {
        console.error("Error fetching operator profile name fallback:", err.message);
      }
    }

    return currentUserName || localStorage.getItem("user_role") || "Admin";
  };

  // Fetch Master Decorative Products
  const fetchMasterDecorativeProducts = async () => {
    try {
      // Supabase caps a single request at 1000 rows — decorative products alone
      // have crossed that, so page through with .range() or newer percentage
      // tiers (added with the highest ids) silently disappear from this list.
      let data = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data: pageData, error } = await supabase
          .from('product_sku_master')
          .select('sku, size, price, percentage')
          .ilike('code', '%ecorative%')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1);

        if (error) throw error;
        data = data.concat(pageData || []);
        if (!pageData || pageData.length < pageSize) break;
      }

      setDecorativeMasterList(data);
    } catch (err) {
      console.error("Failed to load decorative master list:", err.message);
    }
  };

  useEffect(() => {
    fetchMasterDecorativeProducts();
  }, []);

  // Helper to test if a product SKU item matches the active conversion tab percentage
  const matchesConversionTab = (item, tab) => {
    const percStr = String(item.percentage || '');
    const skuStr = (item.sku || '').toUpperCase();
    const sizeStr = (item.size || '').toUpperCase();

    const isTagged10 = percStr.includes('10') || skuStr.includes('10%') || skuStr.includes('10 %') || sizeStr.includes('10%');
    const isTagged5 = percStr.includes('5') || skuStr.includes('5%') || skuStr.includes('5 %') || sizeStr.includes('5%');

    if (tab === '10%') {
      return isTagged10;
    } else if (tab === '5%') {
      return isTagged5;
    } else {
      return percStr.includes('7') || skuStr.includes('7%') || skuStr.includes('7 %') || sizeStr.includes('7%') || (!isTagged10 && !isTagged5);
    }
  };

  // leads_master.lead_created_by is stored as "LOGINID | Name" — the DGO's
  // human name is the part after the pipe.
  const getDgoNameFromLeadCreatedBy = (value) => {
    const parts = String(value ?? '').split('|');
    return (parts[1] || parts[0] || '').trim();
  };

  // Architect Detail Summary Fetch & Grouping — one card per Lead ID, each
  // listing every product sold under that lead (matching the DGO app's lead
  // detail view: Lead #, DGO/mobile, address, region/district/state/pincode,
  // then a Product SKU / Eligible Sheets / Unit Price / Total Payout table).
  // view 'active': the architect's leads, including leads transferred in from
  // another architect. view 'transferred': leads that moved away to someone else.
  const fetchArchitectSummary = async (architectName, view = 'active') => {
    setExpandedLeadIds(new Set());
    setDetailsModal({ show: true, loading: true, architectName, summaryData: [] });

    try {
      const ledgerColumns = 'claim_no, architect_name, product_sku, total_eligible_sheets, matrix_rate, total_payout_amount, payout_status, lead_id, lead_created_by, lead_created_by_mobile, status_date, claim_date, branch_name';
      // Matched on the account number prefix: the name on a table row can come from
      // the Lead Master (transferred-in claims), where the spacing may differ from the ledger's.
      // Name match finds rows whose name lists this account, even when another tag comes first.
      // Pinned leads are also read by lead id, because their stored name may not list this account.
      const thisId = extractArchitectId(architectName);
      const pinnedLeadIds = Object.keys(PRIMARY_ARCHITECT_BY_LEAD).filter(k => PRIMARY_ARCHITECT_BY_LEAD[k] === thisId);
      const [prefixRes, pinnedRes] = await Promise.all([
        supabase.from('commission_ledger').select(ledgerColumns).ilike('architect_name', `%${thisId}%`).order('claim_no'),
        pinnedLeadIds.length
          ? supabase.from('commission_ledger').select(ledgerColumns).in('lead_id', pinnedLeadIds).order('claim_no')
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (prefixRes.error) throw prefixRes.error;
      if (pinnedRes.error) throw pinnedRes.error;
      const seenLedgerKeys = new Set();
      const data = [...(prefixRes.data || []), ...(pinnedRes.data || [])].filter(row => {
        const key = `${row.claim_no}|${row.product_sku}|${row.lead_id}|${row.architect_name}`;
        if (seenLedgerKeys.has(key)) return false;
        seenLedgerKeys.add(key);
        return pinnedLeadIds.includes(String(row.lead_id || '').trim())
          || architectTagsOf(row.architect_name).some(tag => extractArchitectId(tag) === thisId);
      });

      // Reconversion reasons live in the activity log, tagged with the claim
      // number of the row they created. Page through, as the log can pass the
      // 1,000-row request cap.
      const reconversionByClaimNo = {};
      const logPageSize = 1000;
      for (let from = 0; ; from += logPageSize) {
        const { data: logRows, error: logError } = await supabase
          .from('user_activity_logs')
          .select('description, created_at')
          .eq('action_type', 'RECONVERT_NATURE_SIGNATURE')
          .like('description', '%[Claim: %')
          .order('created_at', { ascending: false })
          .range(from, from + logPageSize - 1);
        if (logError) {
          console.error('Failed to load reconversion reasons:', logError.message);
          break;
        }
        (logRows || []).forEach(logRow => {
          const text = String(logRow.description || '');
          const claimMatch = text.match(/\[Claim: ([^\]]+)\]\s*$/);
          if (!claimMatch || reconversionByClaimNo[claimMatch[1]]) return;
          const reasonMatch = text.match(/Reason: ([\s\S]*?) \[Claim: [^\]]+\]\s*$/);
          const fromMatch = text.match(/^Reconverted '([^']*)'/);
          reconversionByClaimNo[claimMatch[1]] = {
            reason: reasonMatch ? reasonMatch[1] : '',
            fromSku: fromMatch ? fromMatch[1] : '',
            at: logRow.created_at,
          };
        });
        if (!logRows || logRows.length < logPageSize) break;
      }

      const thisAccountId = extractArchitectId(architectName);
      const leadColumns = 'lead_id, address, landmark, city, district, state, pincode, linked_architect, lead_status, lead_created_by';
      const leadKey = (row) => String(row.lead_id || '').trim();
      const ownLeadIds = [...new Set((data || []).map(leadKey).filter(Boolean))];

      // Lead Master rows by lead id; a row that names an architect wins over one that does not.
      const leadAddressMap = {};
      const addLeadRows = (rows) => (rows || []).forEach(row => {
        const key = leadKey(row);
        const existing = leadAddressMap[key];
        if (!existing || (!String(existing.linked_architect || '').trim() && String(row.linked_architect || '').trim())) {
          leadAddressMap[key] = row;
        }
      });
      for (let i = 0; i < ownLeadIds.length; i += 200) {
        const { data: leadRows, error: leadError } = await supabase
          .from('leads_master')
          .select(leadColumns)
          .in('lead_id', ownLeadIds.slice(i, i + 200));
        if (leadError) throw leadError;
        addLeadRows(leadRows);
      }

      // Leads the Lead Master now links to this architect, whose claims sit under
      // another architect on the ledger (transferred in).
      let ledgerRows = data || [];
      // Leads the Lead Master links to this architect right now. Kept so leads
      // without any counted claim can still be listed below.
      let currentlyLinkedLeadRows = [];
      if (view === 'active') {
        const { data: linkedLeadRows, error: linkedError } = await supabase
          .from('leads_master')
          .select(leadColumns)
          .like('linked_architect', `${thisAccountId}%`);
        if (linkedError) throw linkedError;
        const receivedLeadIds = [...new Set(
          (linkedLeadRows || [])
            .filter(row => extractArchitectId(String(row.linked_architect || '').trim()) === thisAccountId)
            .map(leadKey)
            .filter(Boolean)
        )];
        addLeadRows(linkedLeadRows);
        currentlyLinkedLeadRows = (linkedLeadRows || [])
          .filter(row => extractArchitectId(String(row.linked_architect || '').trim()) === thisAccountId);
        for (let i = 0; i < receivedLeadIds.length; i += 200) {
          const { data: receivedRows, error: receivedError } = await supabase
            .from('commission_ledger')
            .select(ledgerColumns)
            .in('lead_id', receivedLeadIds.slice(i, i + 200))
            .order('claim_no');
          if (receivedError) throw receivedError;
          ledgerRows = ledgerRows.concat(
            (receivedRows || []).filter(row => extractArchitectId(row.architect_name) !== thisAccountId)
          );
        }
      }
      const leadIds = [...new Set(ledgerRows.map(leadKey).filter(Boolean))];

      // Transfer date per lead, from the log written by the Lead Master upload.
      // A failed lookup (or a table not created yet) only hides the date.
      const transferDateByLeadId = {};
      if (leadIds.length > 0) {
        try {
          for (let i = 0; i < leadIds.length; i += 200) {
            const { data: transferRows, error: transferError } = await supabase
              .from('lead_architect_transfers')
              .select('lead_id, transferred_at')
              .eq(view === 'active' ? 'to_architect_id' : 'from_architect_id', thisAccountId)
              .in('lead_id', leadIds.slice(i, i + 200));
            if (transferError) throw transferError;
            (transferRows || []).forEach(t => {
              const key = String(t.lead_id || '').trim();
              if (!transferDateByLeadId[key] || t.transferred_at > transferDateByLeadId[key]) {
                transferDateByLeadId[key] = t.transferred_at;
              }
            });
          }
        } catch (transferLoadError) {
          console.error('Failed to load lead transfer dates:', transferLoadError.message);
        }
      }

      // Cutoff branches show a product line only if its Last Approved Date is on or after the
      // cutoff, the same rule as the summary. Exempt accounts see everything.
      const cutoffLineLatest = (() => {
        if (isCutoffExempt(thisAccountId)) return null;
        const latest = {};
        ledgerRows.forEach(r => {
          if (!isCutoffBranch(r.branch_name)) return;
          const key = lineKeyOf(r);
          const d = String(r.status_date || '').slice(0, 10);
          if (!latest[key] || d > latest[key]) latest[key] = d;
        });
        return latest;
      })();
      const grouped = ledgerRows.reduce((acc, row) => {
        const sheetsCount = parseFloat(row.total_eligible_sheets || 0);
        if (sheetsCount === 0) return acc;
        if (cutoffLineLatest && isCutoffBranch(row.branch_name)
          && (cutoffLineLatest[lineKeyOf(row)] || '') < CLAIM_CUTOFF_DATE) return acc;
        // Same rule as the accounts table: a lead no longer linked to an
        // architect in the Lead Master is not counted. A lead linked to someone
        // else belongs to that architect now; it only shows here, under the
        // old architect, in the transferred view.
        const rowLeadKey = String(row.lead_id || '').trim();
        // A pinned lead belongs only to its pinned architect on this page.
        if (PRIMARY_ARCHITECT_BY_LEAD[rowLeadKey] && PRIMARY_ARCHITECT_BY_LEAD[rowLeadKey] !== thisAccountId) return acc;
        const currentLinked = pinnedArchitectName(
          rowLeadKey,
          String((leadAddressMap[rowLeadKey] || {}).linked_architect || '').trim()
        );
        if (!currentLinked) return acc;
        const linkedToThis = extractArchitectId(currentLinked) === thisAccountId;
        if (view === 'active' ? !linkedToThis : (linkedToThis || extractArchitectId(row.architect_name) !== thisAccountId)) return acc;

        const sku = row.product_sku || 'UNKNOWN';
        const leadId = String(row.lead_id || '').trim() || 'UNKNOWN';
        const payoutAmount = parseFloat(row.total_payout_amount || 0);

        if (!acc[leadId]) {
          const addressInfo = leadAddressMap[leadId] || {};
          acc[leadId] = {
            leadId,
            transferredTo: view === 'transferred' ? getArchitectDisplayName(currentLinked) : '',
            transferredAt: view === 'transferred' ? transferDateByLeadId[leadId] || '' : '',
            receivedFrom: [],
            receivedAt: view === 'active' ? transferDateByLeadId[leadId] || '' : '',
            dgoName: getDgoNameFromLeadCreatedBy(row.lead_created_by),
            dgoMobile: row.lead_created_by_mobile || '',
            address: addressInfo.address || '',
            landmark: addressInfo.landmark || '',
            city: addressInfo.city || '',
            district: addressInfo.district || '',
            state: addressInfo.state || '',
            pincode: addressInfo.pincode || '',
            totalPayout: 0,
            totalSheets: 0,
            products: {},
          };
        }

        const lead = acc[leadId];
        if (extractArchitectId(row.architect_name) !== thisAccountId) {
          const fromName = getArchitectDisplayName(row.architect_name);
          if (!lead.receivedFrom.includes(fromName)) lead.receivedFrom.push(fromName);
        }
        lead.totalSheets += sheetsCount;
        lead.totalPayout += payoutAmount;

        const rowIsConverted = row.payout_status === 'Converted Nature Signature Target' ||
          (/NATURESIGNATURE/i.test(sku) && !/NATURES[\s_]+SIGNATURE/i.test(sku));
        // Each converted row is one conversion or reconversion, so it gets its
        // own line instead of being summed with other rows of the same SKU.
        const claimNo = String(row.claim_no || '').trim();
        const productKey = rowIsConverted && claimNo ? `${sku}::${claimNo}` : sku;

        if (!lead.products[productKey]) {
          lead.products[productKey] = {
            key: productKey,
            sku,
            sheets: 0,
            rate: 0,
            payout: 0,
            statusDate: '',
            isConverted: false,
            claimNo: rowIsConverted ? claimNo : '',
            reconversion: rowIsConverted ? reconversionByClaimNo[claimNo] || null : null,
          };
        }
        const product = lead.products[productKey];
        product.sheets += sheetsCount;
        product.payout += payoutAmount;
        product.rate = parseFloat(row.matrix_rate || 0) || product.rate;
        product.isConverted = product.isConverted || rowIsConverted;
        // A line can sum several claims; keep the latest approved status date.
        const rowStatusDate = String(row.status_date || '').slice(0, 10);
        if (rowStatusDate > product.statusDate) product.statusDate = rowStatusDate;

        return acc;
      }, {});

      const leadsList = Object.values(grouped)
        .map(lead => ({ ...lead, products: Object.values(lead.products) }))
        .sort((a, b) => b.totalPayout - a.totalPayout);

      // A lead linked to this architect with no counted sheets is still listed,
      // at 0 sheets, so every linked lead shows. The label says why it has none.
      const ledgerLeadIdSet = new Set(ledgerRows.map(leadKey).filter(Boolean));
      const listedLeadIds = new Set(leadsList.map(lead => lead.leadId));
      currentlyLinkedLeadRows.forEach(row => {
        const leadId = leadKey(row);
        if (!leadId || listedLeadIds.has(leadId)) return;
        if (PRIMARY_ARCHITECT_BY_LEAD[leadId] && PRIMARY_ARCHITECT_BY_LEAD[leadId] !== thisAccountId) return;
        listedLeadIds.add(leadId);
        const addressInfo = leadAddressMap[leadId] || row;
        leadsList.push({
          leadId,
          transferredTo: '',
          transferredAt: '',
          receivedFrom: [],
          receivedAt: '',
          dgoName: getDgoNameFromLeadCreatedBy(row.lead_created_by),
          dgoMobile: '',
          address: addressInfo.address || '',
          landmark: addressInfo.landmark || '',
          city: addressInfo.city || '',
          district: addressInfo.district || '',
          state: addressInfo.state || '',
          pincode: addressInfo.pincode || '',
          totalPayout: 0,
          totalSheets: 0,
          products: [],
          leadStatus: String(row.lead_status || '').trim(),
          noSheetsReason: ledgerLeadIdSet.has(leadId)
            ? 'Claims not counted (before cutoff or 0 sheets)'
            : 'No approved claim yet',
        });
      });

      // Mapped ISR comes from the Master Architect upload, matched on the
      // account number that prefixes architect_name ("2604000311 | Name").
      // A failed lookup only hides the ISR line; the summary still opens.
      let mappedIsr = '';
      const accountNumber = String(architectName || '').split('|')[0].trim();
      if (accountNumber) {
        const { data: masterRow, error: masterError } = await supabase
          .from('master_architect')
          .select('mapped_isr')
          .eq('account_number', accountNumber)
          .limit(1)
          .maybeSingle();
        if (masterError) {
          console.error('Failed to load mapped ISR:', masterError.message);
        } else {
          mappedIsr = String(masterRow?.mapped_isr || '').trim();
        }
      }

      setDetailsModal({ show: true, loading: false, architectName, mappedIsr, summaryData: leadsList });

    } catch (err) {
      console.error("Failed to fetch architect summary:", err.message);
      showToast(`❌ Failed to load details: ${err.message}`, 'error');
      setDetailsModal(prev => ({ ...prev, loading: false, show: false }));
    }
  };

  // sourceClaimNo pins the conversion to one ledger row. Every conversion is
  // stored as its own row, so a reconversion must draw from that row only.
  // sourceLeadId pins it to the lead the user clicked: the same SKU can sit on
  // several leads, and a first conversion has no claim number to pin to.
  const openTransferModal = (sourceSku, maxQty, reconversionReason = '', sourceClaimNo = '', sourceLeadId = '') => {
    setTransferState({
      show: true,
      loading: false,
      sourceSku,
      maxQty,
      targetSku: '',
      transferQty: maxQty.toString(),
      reconversionReason,
      sourceClaimNo,
      sourceLeadId,
    });
    // Conversion offers only 7% and 10% for every architect; 7% is the default.
    setConversionTab('7%');
    setTargetSkuSearch('');
    setTargetDropdownOpen(false);
  };

 // Transfer Nature's Signature Logic with Percentage persistence
  const handleTransferSubmit = async () => {
    const qtyToTransfer = parseFloat(transferState.transferQty);
    if (!qtyToTransfer || qtyToTransfer <= 0) {
      return showToast("❌ Please enter a valid quantity.", "error");
    }
    if (qtyToTransfer > transferState.maxQty) {
      return showToast("❌ Please give correct quantity. Cannot exceed available sheets.", "error");
    }
    if (!transferState.targetSku) {
      return showToast("❌ Please select a target product.", "error");
    }

    setTransferState(prev => ({ ...prev, loading: true }));
    showToast("⏳ Processing database bifurcation...", "loading", false);

    try {
      const superNormalize = (sku) => {
        if (!sku) return '';
        let str = String(sku).toUpperCase();
        str = str.split('(')[0]; 
        str = str.replace(/ALLTHICKNESS/g, ''); 
        str = str.replace(/[^A-Z0-9]/g, ''); 
        return str;
      };

      const formatSkuForDB = (dropdownVal) => {
        let str = String(dropdownVal).toUpperCase().split('(')[0];
        str = str.replace(/ALLTHICKNESS/g, '').trim();
        str = str.replace(/^DECORATIVE-/, 'DECORATIVE_'); 
        str = str.replace(/-/g, ' ').trim(); 
        str = str.replace(/DUROTEAK/g, 'DURO TEAK'); 
        if (!str.endsWith('_')) str += '_'; 
        return str;
      };

      const sourceSkuNormalized = superNormalize(transferState.sourceSku);
      const sourceIsNaturesSignature = /NATURE'?S?[\s_]*SIGNATURE/i.test(transferState.sourceSku || '');

      // Match target master product filtering by BOTH normalized SKU AND active conversion tab (10% vs 7%)
      const targetMasterProduct = decorativeMasterList.find(p => 
        superNormalize(p.sku) === superNormalize(transferState.targetSku) && matchesConversionTab(p, conversionTab)
      ) || decorativeMasterList.find(p => superNormalize(p.sku) === superNormalize(transferState.targetSku));

      // Extract target rate & percentage
      const targetRate = targetMasterProduct ? parseFloat(targetMasterProduct.price || 0) : 0;
      const targetPercentage = targetMasterProduct?.percentage || conversionTab; // e.g., '7%', '5%' or '10%'
      
      const exactTargetSku = formatSkuForDB(transferState.targetSku);

      const { data: allRows, error: fetchError } = await supabase
        .from('commission_ledger')
        .select('*')
        .eq('architect_name', detailsModal.architectName);

      if (fetchError) throw fetchError;

      // Only rows of the clicked lead that still hold sheets. Without the lead
      // filter, the first matching row of any lead was used, so the converted
      // row landed on another lead and sheets were deducted from there. Rows
      // already at 0 are conversion markers and must not act as the template.
      const matchingRows = (allRows || [])
        .filter(row =>
          superNormalize(row.product_sku) === sourceSkuNormalized &&
          (!transferState.sourceClaimNo || row.claim_no === transferState.sourceClaimNo) &&
          (!transferState.sourceLeadId || String(row.lead_id || '').trim() === transferState.sourceLeadId) &&
          parseFloat(row.total_eligible_sheets || 0) > 0
        )
        .sort((a, b) => String(a.claim_no || '').localeCompare(String(b.claim_no || '')));

      const availableSheets = matchingRows.reduce((sum, row) => sum + parseFloat(row.total_eligible_sheets || 0), 0);
      if (qtyToTransfer > availableSheets) {
        throw new Error(`Only ${availableSheets} sheets are available on this lead. Please refresh and try again.`);
      }

      if (matchingRows.length === 0) {
        throw new Error("No matching source product SKU records found for this architect.");
      }

      // Every conversion and reconversion is stored as its own row, even when
      // the architect already holds the target SKU, so each one keeps its own
      // history. Topping up an existing row merged them into one line.
      let bifurcatedClaimNo = '';
      {
        const templateRow = matchingRows[0];
        const rawClaimNo = templateRow.claim_no || "CLAIM";
        
        const claimParts = rawClaimNo.split('-');
        const rootClaimNo = claimParts[0]; 
        const currentSuffix = claimParts[1] || "1";

        // A conversion target such as a Masterpiece SKU has no "Nature
        // Signature" in its name, but its reconversion follows the same claim
        // numbering.
        const isNaturesSig = sourceIsNaturesSignature ||
          templateRow.payout_status === 'Converted Nature Signature Target';

        if (isNaturesSig) {
          const targetBasePattern = `${rootClaimNo}-${currentSuffix}-1`;

          const existingSubCount = (allRows || []).filter(row =>
            row.claim_no && row.claim_no.startsWith(targetBasePattern + '.')
          ).length;

          // Each conversion now adds a row, so skip any number already taken.
          const takenClaimNos = new Set((allRows || []).map(row => row.claim_no));
          let subNumber = existingSubCount + 1;
          while (takenClaimNos.has(`${targetBasePattern}.${subNumber}`)) subNumber += 1;
          bifurcatedClaimNo = `${targetBasePattern}.${subNumber}`;
        } else {
          const existingSuffixCount = (allRows || []).filter(row => 
            row.claim_no && row.claim_no.startsWith(rootClaimNo + '-')
          ).length;
          
          bifurcatedClaimNo = `${rootClaimNo}-${existingSuffixCount + 1}`;
        }

        const newTargetPayout = qtyToTransfer * targetRate;

        // 2. INSERT new row into commission_ledger including percentage
        const newRow = {
          ...templateRow, 
          claim_no: bifurcatedClaimNo, 
          product_sku: exactTargetSku, 
          total_eligible_sheets: qtyToTransfer,
          matrix_rate: targetRate,
          total_payout_amount: newTargetPayout,
          percentage: targetPercentage, // 👈 Added percentage column insert
          payout_status: 'Converted Nature Signature Target'
        };
        
        delete newRow.id; 
        delete newRow.created_at;
        delete newRow.transcation_timestamp;
        delete newRow.updated_at;

        const { error: insertTargetErr } = await supabase
          .from('commission_ledger')
          .insert([newRow]);

        if (insertTargetErr) throw insertTargetErr;
      }

      let remainingToDeduct = qtyToTransfer;

      for (const row of matchingRows) {
        if (remainingToDeduct <= 0) break;

        const currentSheets = parseFloat(row.total_eligible_sheets || 0);
        if (currentSheets <= 0) continue;

        const deduct = Math.min(currentSheets, remainingToDeduct);
        const newSheets = currentSheets - deduct;
        remainingToDeduct -= deduct;

        if (newSheets <= 0) {
          // Preserve the original claim at zero rather than deleting it. This is
          // the durable conversion marker used by the upload processor to avoid
          // recreating this source SKU when the same Excel data is uploaded again.
          const { error: updateSourceErr } = await supabase
            .from('commission_ledger')
            .update({
              total_eligible_sheets: 0,
              total_payout_amount: 0,
              payout_status: 'Converted to Decorative SKU'
            })
            .eq('architect_name', detailsModal.architectName)
            .eq('product_sku', row.product_sku)
            .eq('claim_no', row.claim_no);

          if (updateSourceErr) throw updateSourceErr;
        } else {
          const sourceRate = parseFloat(row.matrix_rate || 0);
          const newPayout = newSheets * sourceRate;

          const { error: updateSourceErr } = await supabase
            .from('commission_ledger')
            .update({
              total_eligible_sheets: newSheets,
              total_payout_amount: newPayout
            })
            .eq('architect_name', detailsModal.architectName)
            .eq('product_sku', row.product_sku)
            .eq('claim_no', row.claim_no);

          if (updateSourceErr) throw updateSourceErr;
        }
      }

      showToast(`✅ Successfully transferred ${qtyToTransfer} sheets with ${targetPercentage} commission!`, "success");
      if (transferState.reconversionReason.trim()) {
        await logTelemetry(
          'RECONVERT_NATURE_SIGNATURE',
          // The [Claim: ...] tag links this reason to the new ledger row, so the
          // architect summary can show it under that reconverted sheet.
          `Reconverted '${transferState.sourceSku}' (${qtyToTransfer} sheets) to '${transferState.targetSku}' at ${targetPercentage}. Reason: ${transferState.reconversionReason.trim()} [Claim: ${bifurcatedClaimNo}]`
        );
      }
      setTransferState(prev => ({ ...prev, show: false, transferQty: '', targetSku: '', loading: false }));
      
      if (typeof fetchArchitectSummary === 'function') {
        await fetchArchitectSummary(detailsModal.architectName);
      }
      await fetchLedgerData();

    } catch (err) {
      console.error("Transfer failed:", err.message);
      showToast(`❌ Transfer Failed: ${err.message}`, "error");
      setTransferState(prev => ({ ...prev, loading: false }));
    }
  };

  const fetchLedgerData = useCallback(async () => {
    setLoading(true);
    try {
      // Supabase caps a single request at 1,000 rows. commission_ledger has
      // crossed that, so a plain select silently drops every row past the
      // first 1,000 - page through with .range() the same way the decorative
      // product master is read above, or sheets past that row vanish from
      // every architect's total.
      const fetchAllLedgerRows = async () => {
        let data = [];
        const pageSize = 1000;
        for (let from = 0; ; from += pageSize) {
          const { data: pageData, error } = await supabase
            .from('commission_ledger')
            .select('*')
            .order('claim_no')
            .range(from, from + pageSize - 1);

          if (error) throw error;
          data = data.concat(pageData || []);
          if (!pageData || pageData.length < pageSize) break;
        }
        return data;
      };

      const [ledgerData, remittanceRes] = await Promise.all([
        fetchAllLedgerRows(),
        supabase.from('remittances').select('*')
      ]);

      if (remittanceRes.error) throw remittanceRes.error;

      // The ledger is written once per claim and never refreshed, so a lead
      // whose architect was later removed in the Lead Master still has its
      // sheets here. Re-check the current linked_architect and keep only
      // ledger rows whose lead is still linked to an architect.
      const ledgerLeadIds = [...new Set(
        ledgerData.map(row => String(row.lead_id || '').trim()).filter(Boolean)
      )];
      const leadIdChunks = [];
      for (let i = 0; i < ledgerLeadIds.length; i += 200) {
        leadIdChunks.push(ledgerLeadIds.slice(i, i + 200));
      }
      const leadChunkResults = await Promise.all(leadIdChunks.map(chunk =>
        supabase.from('leads_master').select('lead_id, linked_architect').in('lead_id', chunk)
      ));
      // lead_id -> architect the Lead Master links the lead to right now.
      const linkedArchitectByLeadId = new Map();
      leadChunkResults.forEach(({ data: leadRows, error: leadError }) => {
        if (leadError) throw leadError;
        (leadRows || []).forEach(lead => {
          const linked = String(lead.linked_architect || '').trim();
          const key = String(lead.lead_id || '').trim();
          if (linked && !linkedArchitectByLeadId.has(key)) linkedArchitectByLeadId.set(key, linked);
        });
      });

      // Marking an architect eligible updates all of their ledger rows, but
      // claims uploaded later arrive without that status. So one 'eligible'
      // row is enough to keep the architect eligible; otherwise the newest
      // claim would flip them back to blocked until "All Eligible" is re-run.
      const serverStatusMap = {};
      ledgerData.forEach(row => {
        const name = row.architect_name || row.architectName || '';
        const archId = extractArchitectId(name);
        const currentStatus = String(row.status || row.eligibilityStatus || '').toLowerCase();

        if (currentStatus && archId && serverStatusMap[archId] !== 'eligible') {
          serverStatusMap[archId] = currentStatus;
        }
      });
      
      setEligibilityMap(prev => {
        const merged = { ...prev, ...serverStatusMap };
        localStorage.setItem('architect_eligibility_registry_v2', JSON.stringify(merged));
        return merged;
      });

      // Conversion source rows are retained at zero only as an upload safeguard.
      // They must not appear anywhere in account/product UI summaries.
      // A lead now linked to a different architect than the one on the ledger
      // row was transferred. Its sheets count for the new architect; the old
      // architect keeps a record in the Transferred tab instead.
      const keptRows = [];
      const transferredOut = [];
      ledgerData.forEach(row => {
        if (Number(row.total_eligible_sheets || row.totalSheets || 0) <= 0) return;
        const leadKeyStr = String(row.lead_id || '').trim();
        const linkedRaw = linkedArchitectByLeadId.get(leadKeyStr);
        if (!linkedRaw) return;
        // A pinned lead counts only under its pinned architect, not as a transfer.
        if (PRIMARY_ARCHITECT_BY_LEAD[leadKeyStr]) {
          keptRows.push({ ...row, architect_name: pinnedArchitectName(leadKeyStr, linkedRaw) });
          return;
        }
        const linked = linkedRaw;
        const rowArchitectId = extractArchitectId(row.architect_name);
        if (extractArchitectId(linked) === rowArchitectId) {
          keptRows.push(row);
          return;
        }
        transferredOut.push({ ...row, transferred_to: linked });
        // The old architect's mobile stays with the old architect.
        keptRows.push({ ...row, architect_name: linked, architect_mobile: '', transferred_from: row.architect_name });
      });
      // Every lead whose Lead Master link has two or more architect tags, with its sheets.
      const multiTagMap = {};
      linkedArchitectByLeadId.forEach((raw, leadKeyStr) => {
        const tags = architectTagsOf(raw);
        if (tags.length < 2) return;
        multiTagMap[leadKeyStr] = {
          leadId: leadKeyStr,
          tags: tags.map(tag => ({ id: extractArchitectId(tag), name: getArchitectDisplayName(tag) })),
          primaryId: PRIMARY_ARCHITECT_BY_LEAD[leadKeyStr] || '',
          sheets: 0,
          payout: 0,
        };
      });
      ledgerData.forEach(row => {
        const entry = multiTagMap[String(row.lead_id || '').trim()];
        if (!entry) return;
        entry.sheets += parseFloat(row.total_eligible_sheets || 0) || 0;
        entry.payout += parseFloat(row.total_payout_amount || 0) || 0;
      });
      setMultiTagLeads(Object.values(multiTagMap));

      setRawLedgerData(keptRows);
      setTransferredOutRows(transferredOut);
      setRawRemittanceData(remittanceRes.data || []);
    } catch (err) {
      console.error('Error compiling database rows from ledger datasets:', err.message);
      showToast(`❌ Database Fetch Error: ${err.message}`, 'error', false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLedgerData();
  }, [fetchLedgerData]);

  useEffect(() => {
    const aggregationMap = {};

    rawLedgerData.forEach((row) => {
      const rawName = row.architect_name || row.architectName || 'Unmapped Architect';
      const archId = extractArchitectId(rawName);
      
      const sheets = parseFloat(row.total_eligible_sheets || row.totalSheets || 0);
      const payout = parseFloat(row.total_payout_amount || row.payoutAmount || row.amount || 0);

      if (!aggregationMap[archId]) {
         aggregationMap[archId] = {
          uniqueKey: archId,
          architect_id: archId,
          architect_name: rawName,
          state: row.state || 'Unknown',
          branchSheetTotals: {},
          ledgerRows: [],
          total_sheets: 0,
           raw_pool_payout: 0,
           credited_amount: 0,
           hasNaturesSignature: false,
           hadNaturesSignature: false,
           associatedNames: new Set(),
           leadIds: new Set(),
           architectMobiles: new Set(),
        };
      }

      const branchName = String(row.branch_name || '').trim() || 'Unmapped Branch';
      aggregationMap[archId].branchSheetTotals[branchName] =
        (aggregationMap[archId].branchSheetTotals[branchName] || 0) + sheets;
      // Kept so the branch and claim-date filters can re-sum sheets for a
      // narrower slice without re-fetching from Supabase.
      aggregationMap[archId].ledgerRows.push({
        branch: branchName, claimDate: row.claim_date, sheets, payout,
        lineKey: lineKeyOf(row), statusDate: String(row.status_date || '').slice(0, 10),
      });

      aggregationMap[archId].total_sheets += sheets;
       aggregationMap[archId].raw_pool_payout += payout;
       aggregationMap[archId].associatedNames.add(rawName);

       const leadId = String(row.lead_id || '').trim();
       const architectMobile = String(row.architect_mobile || row.mobile_no || '').trim();
       if (leadId) aggregationMap[archId].leadIds.add(leadId);
       if (architectMobile) aggregationMap[archId].architectMobiles.add(architectMobile);

      const upperSku = (row.product_sku || '').toUpperCase();
      if ((upperSku.includes('NATURES SIGNATURE') || upperSku.includes('NATURE SIGNATURE')) && sheets > 0) {
        aggregationMap[archId].hasNaturesSignature = true;
      }
      // A fully converted source row drops to 0 sheets and is filtered out, so
      // the conversion's target row is what shows the architect had it.
      if (row.payout_status === 'Converted Nature Signature Target') {
        aggregationMap[archId].hadNaturesSignature = true;
      }
    });

    rawRemittanceData.forEach((row) => {
      const rawName = row.architect_name || row.architectName || 'Unmapped Architect';
      const archId = extractArchitectId(rawName);
      const amount = parseFloat(row.amount || row.remittance_amount || row.total_payout_amount || 0);
      const rowStatus = row.status || '';

      if (aggregationMap[archId] && rowStatus?.toLowerCase() === 'paid') {
        aggregationMap[archId].credited_amount += amount;
      }
    });

    const compiledRows = Object.keys(aggregationMap).map((key) => {
      const record = aggregationMap[key];
      const isEligible = eligibilityMap[record.uniqueKey] !== 'ineligible';
      const actualPayoutAllowed = isEligible ? record.raw_pool_payout : 0;
      const calculatedOutstanding = Math.max(0, actualPayoutAllowed - record.credited_amount);

      return {
        ...record,
        branches: Object.keys(record.branchSheetTotals).sort(),
        leadIds: Array.from(record.leadIds).sort(),
        architectMobiles: Array.from(record.architectMobiles).sort(),
        isEligible,
        actualPayoutAllowed,
        balance_due: calculatedOutstanding,
      };
    });

    compiledRows.sort((a, b) => b.actualPayoutAllowed - a.actualPayoutAllowed);

    setArchitectsList(compiledRows);
  }, [rawLedgerData, rawRemittanceData, eligibilityMap]);

  const handleFilterChange = (key, value) => {
    setFilters((prev) => {
      const next = { ...prev, [key]: value };
      // Picking one of the cutoff branches starts the date range at the
      // cutoff, so this screen shows the same claims the architect sees.
      // A date the user already chose is kept.
      if (key === 'branch' && isCutoffBranch(value) && !prev.startDate) {
        next.startDate = CLAIM_CUTOFF_DATE;
      }
      return next;
    });
  };

  // With a branch and/or claim-date range selected, sheet counts and pool
  // payout show only the volume claimed through that branch / within that
  // window. Paid and balance stay at architect level (lifetime), because
  // remittances are recorded against the architect as a whole, not against a
  // branch or date.
  const sumLedgerSlice = (row, field) => {
    const hasBranchFilter = Boolean(filters.branch);
    const hasDateFilter = Boolean(filters.startDate || filters.endDate);
    const entries = row.ledgerRows || [];
    const exempt = isCutoffExempt(row.architect_id);
    // Cutoff branches count a product line only if its Last Approved Date (latest claim on
    // that line) is on or after the cutoff. Exempt accounts and other branches are not affected.
    const lineLatest = {};
    if (!exempt) {
      entries.forEach(entry => {
        if (!isCutoffBranch(entry.branch)) return;
        if (!lineLatest[entry.lineKey] || entry.statusDate > lineLatest[entry.lineKey]) {
          lineLatest[entry.lineKey] = entry.statusDate;
        }
      });
    }
    const lineIncluded = (entry) => exempt || !isCutoffBranch(entry.branch)
      || (lineLatest[entry.lineKey] || '') >= CLAIM_CUTOFF_DATE;

    if (!hasBranchFilter && !hasDateFilter) {
      // No filter: cutoff-branch lines before the cutoff date stay hidden,
      // the same as on the architect dashboard. Other rows keep lifetime totals.
      if (exempt || !entries.some(entry => isCutoffBranch(entry.branch))) return null;
      return entries.reduce((sum, entry) => (
        lineIncluded(entry) ? sum + (entry[field] || 0) : sum
      ), 0);
    }

    // Exempt architects show their actual data: the cutoff start date that
    // the branch filter sets automatically does not apply to them.
    const skipCutoffStart = exempt && filters.startDate === CLAIM_CUTOFF_DATE;
    const start = filters.startDate && !skipCutoffStart ? toLocalDate(filters.startDate) : null;
    const end = filters.endDate ? toLocalDate(filters.endDate) : null;

    return entries.reduce((sum, entry) => {
      if (hasBranchFilter && entry.branch !== filters.branch) return sum;
      if (!lineIncluded(entry)) return sum;
      if (hasDateFilter) {
        const claimDate = toLocalDate(entry.claimDate);
        // The automatic cutoff start is applied to whole product lines (above), not to each claim.
        const cutoffLineStart = !exempt && isCutoffBranch(entry.branch) && filters.startDate === CLAIM_CUTOFF_DATE;
        if (!cutoffLineStart && (!claimDate || (start && claimDate < start))) return sum;
        if (end && (!claimDate || claimDate > end)) return sum;
      }
      return sum + (entry[field] || 0);
    }, 0);
  };

  const getBranchSheets = (row) => {
    const sliced = sumLedgerSlice(row, 'sheets');
    return sliced === null ? (row.total_sheets || 0) : sliced;
  };

  const getBranchPayout = (row) => {
    if (!row.isEligible) return 0;
    const sliced = sumLedgerSlice(row, 'payout');
    return sliced === null ? (row.actualPayoutAllowed || 0) : sliced;
  };

  const handleEligibilitySelect = async (rowItem, targetStatus) => {
    const operatorName = await resolveOperatorName();
    const displayLabel = `Architect ID: ${rowItem.architect_id}`;
    
    showToast(`⏳ Updating status for ${displayLabel}...`, 'loading', false);
    const updatedMap = { ...eligibilityMap, [rowItem.uniqueKey]: targetStatus };
    setEligibilityMap(updatedMap);
    localStorage.setItem('architect_eligibility_registry_v2', JSON.stringify(updatedMap));
    try {
      const nameTargetsArray = Array.from(rowItem.associatedNames);
      const { error } = await supabase
        .from('commission_ledger')
        .update({ status: targetStatus })
        .in('architect_name', nameTargetsArray);
      if (error) throw error;

      await logTelemetry(
        "UPDATE_ARCHITECT_ELIGIBILITY", 
        `${operatorName} changed status of ${displayLabel} to ${targetStatus}.`
      );
      showToast(`✅ ${displayLabel} marked as ${targetStatus} successfully!`, 'success');
    } catch (err) {
      console.error(`Failed updating status database row for code ${rowItem.uniqueKey}:`, err.message);
      showToast(`❌ Update failed: ${err.message}`, 'error');
    }
  };

  const triggerBulkConfirmationModal = (statusType) => {
    const label = statusType === 'yes' ? 'ELIGIBLE' : 'INELIGIBLE';
    setModal({
      show: true,
      targetStatus: statusType,
      displayLabel: label
    });
  };

  const handleConfirmedBulkEligibility = async () => {
    const operatorName = await resolveOperatorName();
    const stringLabel = modal.targetStatus === 'yes' ? 'eligible' : 'ineligible';
    const traceActionTag = modal.targetStatus === 'yes' ? 'BULK_SET_ELIGIBLE' : 'BULK_SET_INELIGIBLE';
    setModal({ show: false, targetStatus: null, displayLabel: '' });
    showToast('⏳ Performing batch database updates...', 'loading', false);

    // Only architects in the open tab are updated (Active = eligible, Blocked =
    // blocked). With a branch selected, only architects who have claims in
    // that branch are updated. Eligibility is per architect, so all of their
    // rows change.
    const selectedBranch = filters.branch;
    const tabArchitectsList = architectsList.filter(row => (accountTab === 'blocked') === !row.isEligible);
    const targetArchitects = selectedBranch
      ? tabArchitectsList.filter(row => (row.branches || []).some(branch => branch.toLowerCase() === selectedBranch.toLowerCase()))
      : tabArchitectsList;

    const updatedMap = { ...eligibilityMap };
    const globalNamesArray = [];

    targetArchitects.forEach((row) => {
      updatedMap[row.uniqueKey] = stringLabel;
      row.associatedNames.forEach(name => {
        globalNamesArray.push(name);
      });
    });
    setEligibilityMap(updatedMap);
    localStorage.setItem('architect_eligibility_registry_v2', JSON.stringify(updatedMap));

    try {
      if (globalNamesArray.length > 0) {
        const { error } = await supabase
          .from('commission_ledger')
          .update({ status: stringLabel })
          .in('architect_name', globalNamesArray);
        if (error) throw error;
      }

      await logTelemetry(
        traceActionTag, 
        selectedBranch
          ? `${operatorName} set ${targetArchitects.length} unique codes in branch '${selectedBranch}' to ${stringLabel} via unified text prefix mapping.`
          : `${operatorName} set ${targetArchitects.length} ${accountTab} unique codes to ${stringLabel} via unified text prefix mapping.`
      );
      await fetchLedgerData();
      showToast(
        selectedBranch
          ? `✅ ${targetArchitects.length} architects of ${selectedBranch} marked ${stringLabel}!`
          : `✅ ${targetArchitects.length} ${accountTab} architects marked ${stringLabel}!`,
        'success'
      );
    } catch (err) {
      console.error('Failed executing backend ledger update batch operation:', err.message);
      showToast(`❌ Bulk operation failed: ${err.message}`, 'error');
    }
  };

  const handleExportExcel = async () => {
    if (filteredArchitects.length === 0) {
      showToast('No architects match the active filters to export.', 'error');
      return;
    }

    const getProductCategory = (sku) => {
      const upperSku = String(sku || '').toUpperCase();
      if (upperSku.startsWith('PW')) return 'Plywood (PW)';
      if (upperSku.startsWith('BB')) return 'Blockboard (BB)';
      if (upperSku.startsWith('FD')) return 'Flush Door (FD)';
      if (upperSku.includes('DEC') || upperSku.includes('DECORATIVE') || upperSku.includes('NATURES SIGNATURE') || upperSku.includes('NATURE SIGNATURE')) return 'Decorative';
      return 'Other';
    };

    // Match against the same filtered rows rendered in the table, so every active UI filter is retained.
    const selectedArchitectsById = new Map(filteredArchitects.map((architect) => [architect.architect_id, architect]));
    // This is the same SKU-wise grouping shown after clicking an architect name in the UI.
    // Multiple ledger/claim rows for one SKU are combined into its total sold sheets.
    const productSummary = rawLedgerData.reduce((result, ledgerRow) => {
      const architectId = extractArchitectId(ledgerRow.architect_name || ledgerRow.architectName);
      const architect = selectedArchitectsById.get(architectId);
      const sheets = Number(ledgerRow.total_eligible_sheets || ledgerRow.totalSheets || 0);
      if (!architect || sheets === 0) return result;
      const ledgerBranch = String(ledgerRow.branch_name || '').trim() || 'Unmapped Branch';
      if (filters.branch && ledgerBranch !== filters.branch) return result;
      if (filters.startDate || filters.endDate) {
        const claimDate = toLocalDate(ledgerRow.claim_date);
        if (!claimDate) return result;
        if (filters.startDate && claimDate < toLocalDate(filters.startDate)) return result;
        if (filters.endDate && claimDate > toLocalDate(filters.endDate)) return result;
      }

      const sku = ledgerRow.product_sku || 'UNKNOWN';
      const key = `${architectId}__${sku}`;
      if (!result[key]) {
        result[key] = {
          'Architect Name': getArchitectDisplayName(architect.architect_name),
          'Account ID': architect.architect_id,
          Branch: ledgerBranch,
          Eligibility: architect.isEligible ? 'Eligible' : 'Ineligible',
          'Product Category': getProductCategory(sku),
          'Product SKU': sku,
          'Total Sheets Sold': 0,
          'Total Product Payout': 0,
        };
      }
      result[key]['Total Sheets Sold'] += sheets;
      result[key]['Total Product Payout'] += Number(ledgerRow.total_payout_amount || ledgerRow.payoutAmount || ledgerRow.amount || 0);
      return result;
    }, {});
    // One row per architect + lead + SKU, so the export shows which product
    // was sold against which lead. Uses the same filters as productSummary.
    const leadProductSummary = rawLedgerData.reduce((result, ledgerRow) => {
      const architectId = extractArchitectId(ledgerRow.architect_name || ledgerRow.architectName);
      const architect = selectedArchitectsById.get(architectId);
      const sheets = Number(ledgerRow.total_eligible_sheets || ledgerRow.totalSheets || 0);
      if (!architect || sheets === 0) return result;
      const ledgerBranch = String(ledgerRow.branch_name || '').trim() || 'Unmapped Branch';
      if (filters.branch && ledgerBranch !== filters.branch) return result;
      if (filters.startDate || filters.endDate) {
        const claimDate = toLocalDate(ledgerRow.claim_date);
        if (!claimDate) return result;
        if (filters.startDate && claimDate < toLocalDate(filters.startDate)) return result;
        if (filters.endDate && claimDate > toLocalDate(filters.endDate)) return result;
      }

      const leadId = String(ledgerRow.lead_id || '').trim() || '—';
      const sku = ledgerRow.product_sku || 'UNKNOWN';
      const key = `${architectId}__${leadId}__${sku}`;
      if (!result[key]) {
        result[key] = {
          'Architect Name': getArchitectDisplayName(architect.architect_name),
          'Account Number': architect.architect_id,
          'Lead ID': leadId,
          Branch: ledgerBranch,
          'Product Category': getProductCategory(sku),
          'Product SKU': sku,
          Sheets: 0,
          Payout: 0,
          'Eligibility Status': architect.isEligible ? 'Eligible' : 'Ineligible',
        };
      }
      result[key].Sheets += sheets;
      result[key].Payout += Number(ledgerRow.total_payout_amount || ledgerRow.payoutAmount || ledgerRow.amount || 0);
      return result;
    }, {});
    const leadProductRows = Object.values(leadProductSummary)
      .sort((a, b) =>
        a['Architect Name'].localeCompare(b['Architect Name']) ||
        a['Lead ID'].localeCompare(b['Lead ID']) ||
        a['Product SKU'].localeCompare(b['Product SKU']))
      .map(row => ({ ...row, Sheets: Number(row.Sheets.toFixed(1)), Payout: Number(row.Payout.toFixed(1)) }));

    // Site address per lead, from the Lead Master (same source as the summary modal).
    // If this lookup fails the export still runs, with the Address column left blank.
    const leadAddressById = {};
    try {
      const exportLeadIds = [...new Set(leadProductRows.map(row => row['Lead ID']).filter(id => id && id !== '—'))];
      for (let i = 0; i < exportLeadIds.length; i += 200) {
        const { data: leadRows, error: leadError } = await supabase
          .from('leads_master')
          .select('lead_id, address, landmark')
          .in('lead_id', exportLeadIds.slice(i, i + 200));
        if (leadError) throw leadError;
        (leadRows || []).forEach(lead => {
          // Same text the summary modal shows: address (already holds area, city, pincode) plus landmark.
          leadAddressById[String(lead.lead_id || '').trim()] = [lead.address, lead.landmark]
            .map(part => String(part || '').trim())
            .filter(Boolean)
            .join(', ');
        });
      }
    } catch (addressError) {
      console.error('Could not load lead addresses for Excel export:', addressError.message);
    }
    // Rebuild each row so Address sits right after Lead ID.
    const leadProductRowsWithAddress = leadProductRows.map(row => ({
      'Architect Name': row['Architect Name'],
      'Account Number': row['Account Number'],
      'Lead ID': row['Lead ID'],
      Address: leadAddressById[row['Lead ID']] || '',
      Branch: row.Branch,
      'Product Category': row['Product Category'],
      'Product SKU': row['Product SKU'],
      Sheets: row.Sheets,
      Payout: row.Payout,
      'Eligibility Status': row['Eligibility Status'],
    }));

    const productRows = Object.values(productSummary)
      .sort((a, b) => a['Architect Name'].localeCompare(b['Architect Name']) || a['Product SKU'].localeCompare(b['Product SKU']));

    const productDetailsByAccount = productRows.reduce((result, product) => {
      const accountId = product['Account ID'];
      const category = product['Product Category'];
      if (!result[accountId]) result[accountId] = {};
      if (!result[accountId][category]) result[accountId][category] = [];
      result[accountId][category].push(`${product['Product SKU']} - ${product['Total Sheets Sold'].toFixed(1)} Sheets`);
      return result;
    }, {});

    const summaryRows = filteredArchitects.map((architect, index) => ({
      Rank: index + 1,
       'Architect Name': getArchitectDisplayName(architect.architect_name),
       'Account Number': architect.architect_id,
       'Mobile Number': architect.architectMobiles.join(', ') || '—',
       'Lead IDs': architect.leadIds.join(', ') || '—',
       Sheets: Number(getBranchSheets(architect)),
      'Pool Payout': Number(getBranchPayout(architect)),
      Paid: Number(architect.credited_amount || 0),
      Branch: filters.branch || (architect.branches || []).join(', ') || 'Unmapped Branch',
      Balance: Number(architect.balance_due || 0),
      'Eligibility Status': architect.isEligible ? 'Eligible' : 'Ineligible',
      // Same category and SKU totals shown in the architect-name click modal.
      'Product Details': Object.entries(productDetailsByAccount[architect.architect_id] || {})
        .map(([category, products]) => `${category}:\n${products.join('\n')}`)
        .join('\n\n') || 'No eligible sheets',
    }));

    const workbook = XLSX.utils.book_new();
    const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
    summarySheet['!autofilter'] = { ref: summarySheet['!ref'] || 'A1' };
    summarySheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    summarySheet['!cols'] = [{ wch: 8 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 35 }, { wch: 12 }, { wch: 16 }, { wch: 14 }, { wch: 20 }, { wch: 16 }, { wch: 20 }, { wch: 55 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Architect Accounts');

    // Two blank rows between architects so each architect's block is easy to see.
    const leadProductRowsWithGaps = leadProductRowsWithAddress.flatMap((row, index) => {
      const previous = leadProductRowsWithAddress[index - 1];
      return previous && previous['Account Number'] !== row['Account Number'] ? [{}, {}, row] : [row];
    });
    const leadProductSheet = XLSX.utils.json_to_sheet(leadProductRowsWithGaps, { header: Object.keys(leadProductRowsWithAddress[0] || {}) });
    leadProductSheet['!autofilter'] = { ref: leadProductSheet['!ref'] || 'A1' };
    leadProductSheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    leadProductSheet['!cols'] = [{ wch: 30 }, { wch: 18 }, { wch: 16 }, { wch: 50 }, { wch: 20 }, { wch: 18 }, { wch: 32 }, { wch: 10 }, { wch: 12 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(workbook, leadProductSheet, 'Lead-wise Products');
    XLSX.writeFile(workbook, `Architect_Accounts_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);

    logTelemetry('EXPORT_EXCEL_REPORT', `Exported ${summaryRows.length} filtered architect account rows with product details.`);
    showToast(`Exported ${summaryRows.length} architect rows with product details.`, 'success');
    return;

    /* Legacy CSV export retained below temporarily for reference.
    const globalSummary = {};
    
    rawLedgerData.forEach(row => {
      const archName = row.architect_name || row.architectName || 'UNKNOWN';
      const sku = row.product_sku || 'UNKNOWN';
      const sheetsCount = parseFloat(row.total_eligible_sheets || 0);
      if (sheetsCount === 0) return;

      let category = 'Other';
      const upperSku = sku.toUpperCase();
      if (upperSku.startsWith('PW')) category = 'Plywood (PW)';
      else if (upperSku.startsWith('BB')) category = 'Blockboard (BB)';
      else if (upperSku.startsWith('FD')) category = 'Flush Door (FD)';
      else if (upperSku.includes('DEC') || upperSku.includes('DECORATIVE') || upperSku.includes('NATURES SIGNATURE') || upperSku.includes('NATURE SIGNATURE')) {
        category = 'Decorative';
      }

      if (!globalSummary[archName]) globalSummary[archName] = {};
      if (!globalSummary[archName][category]) globalSummary[archName][category] = 0;
      globalSummary[archName][category] += sheetsCount;
    });

    let csvContent = "Architect Name,Account ID,Plywood (PW) Sheets,Blockboard (BB) Sheets,Flush Door (FD) Sheets,Decorative Sheets,Total Sheets,Allowed Payout,Balance Due\n";
    
    architectsList.forEach(arch => {
      const name = arch.architect_name;
      const cats = globalSummary[name] || {};
      const pw = (cats['Plywood (PW)'] || 0).toFixed(1);
      const bb = (cats['Blockboard (BB)'] || 0).toFixed(1);
      const fd = (cats['Flush Door (FD)'] || 0).toFixed(1);
      const dec = (cats['Decorative'] || 0).toFixed(1);
      const totalSheets = arch.total_sheets.toFixed(1);
      const payout = arch.actualPayoutAllowed.toFixed(0);
      const balance = arch.balance_due.toFixed(0);
      
      const safeName = name.includes(',') ? `"${name}"` : name;
      csvContent += `${safeName},${arch.architect_id},${pw},${bb},${fd},${dec},${totalSheets},₹${payout},₹${balance}\n`;
    });

    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "Architects_Sales_Summary_Report.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    logTelemetry("EXPORT_EXCEL_REPORT", "Generated comprehensive sales summary matrix report for Excel.");
    */
  };

  const filteredArchitects = architectsList.filter((row) => {
    const searchString = filters.search?.toLowerCase() || '';
    const nameMatch = (row.architect_name?.toLowerCase() || '').includes(searchString);
    const idMatch = (row.architect_id?.toLowerCase() || '').includes(searchString);
    const mobileMatch = row.architectMobiles?.some((mobile) => mobile.toLowerCase().includes(searchString));
    const leadIdMatch = row.leadIds?.some((leadId) => leadId.toLowerCase().includes(searchString));
    const matchesSearch = nameMatch || idMatch || mobileMatch || leadIdMatch;

    const matchesElig =
      filters.eligibility === '' ||
      (filters.eligibility === 'eligible' && row.isEligible) ||
      (filters.eligibility === 'ineligible' && !row.isEligible);
    
    const matchesStatus =
      filters.status === '' ||
      (filters.status === 'balance' && row.balance_due > 0) ||
      (filters.status === 'cleared' && row.balance_due === 0);

    const matchesPencil =
      filters.natureSignature === '' ||
      (filters.natureSignature === 'all' && (row.hasNaturesSignature || row.hadNaturesSignature)) ||
      (filters.natureSignature === 'pending' && row.hasNaturesSignature) ||
      (filters.natureSignature === 'converted' && row.hadNaturesSignature && !row.hasNaturesSignature);
    const matchesBranch =
      filters.branch === '' ||
      (row.branches || []).some((branch) => branch.toLowerCase() === filters.branch.toLowerCase());

    return matchesSearch && matchesElig && matchesStatus && matchesPencil && matchesBranch;
  });

  // With no branch or date filter, the only gap between an architect's ledger
  // sheets and the sheets shown is the cutoff-branch rule (product lines last
  // approved before the cutoff stay hidden, as on the architect dashboard).
  const noSliceFilter = !filters.branch && !filters.startDate && !filters.endDate;

  const kpi = filteredArchitects.reduce((acc, row) => {
    acc.totalArchitects++;
    if (noSliceFilter) {
      acc.cutoffHiddenSheets += Math.max(0, (row.total_sheets || 0) - getBranchSheets(row));
    }
    if (row.isEligible) {
      acc.eligible++;
      acc.totalSheets += getBranchSheets(row);
    } else {
      acc.notEligible++;
      // Blocked sheets are kept out of Total Sheets but shown in their own
      // card, so Total + Blocked still adds up to the ledger.
      acc.blockedSheets += getBranchSheets(row);
    }

    acc.commissionPool += getBranchPayout(row);
    acc.totalCredited += row.credited_amount || 0;
    acc.balanceDue += row.balance_due || 0;
    return acc;
  }, {
    totalArchitects: 0,
    eligible: 0,
    notEligible: 0,
    commissionPool: 0,
    totalCredited: 0,
    balanceDue: 0,
    totalSheets: 0,
    blockedSheets: 0,
    cutoffHiddenSheets: 0,
  });

  // KPIs above stay across both tabs; the table shows only the open tab.
  const tabArchitects = filteredArchitects.filter(row => (accountTab === 'blocked') === !row.isEligible);

  // Architects whose leads moved to another architect. "Removed" when nothing is
  // left under them in the Active/Blocked lists, otherwise only part moved.
  const transferredArchitects = (() => {
    const byArchitect = {};
    transferredOutRows.forEach((row) => {
      const architectId = extractArchitectId(row.architect_name);
      if (!byArchitect[architectId]) {
        byArchitect[architectId] = { uniqueKey: architectId, architect_id: architectId, architect_name: row.architect_name, sheets: 0, payout: 0, leads: new Set(), destinations: new Set() };
      }
      const entry = byArchitect[architectId];
      entry.sheets += parseFloat(row.total_eligible_sheets || 0);
      entry.payout += parseFloat(row.total_payout_amount || 0);
      entry.leads.add(String(row.lead_id || '').trim());
      entry.destinations.add(getArchitectDisplayName(row.transferred_to));
    });
    const remainingIds = new Set(architectsList.map(row => row.architect_id));
    const searchString = filters.search?.toLowerCase() || '';
    return Object.values(byArchitect)
      .map(entry => ({ ...entry, removed: !remainingIds.has(entry.architect_id) }))
      .filter(entry =>
        (entry.architect_name || '').toLowerCase().includes(searchString) ||
        (entry.architect_id || '').toLowerCase().includes(searchString))
      .sort((a, b) => b.sheets - a.sheets);
  })();

  const uniqueBranches = [...new Set(architectsList.flatMap(item => item.branches || []))].sort();

  // Target SKUs filtered for Searchable Dropdown & Selected Rate Percentage Tab
  const filteredTargetSkus = decorativeMasterList
    .filter(item => {
      const upper = item.sku.toUpperCase();
      return !upper.includes('NATURES SIGNATURE') && !upper.includes('NATURE SIGNATURE');
    })
    .filter(item => matchesConversionTab(item, conversionTab))
    .filter(item => {
      if (!targetSkuSearch) return true;
      const search = targetSkuSearch.toLowerCase();
      const skuMatch = item.sku.toLowerCase().includes(search);
      const sizeMatch = item.size ? item.size.toLowerCase().includes(search) : false;
      return skuMatch || sizeMatch;
    });

  // Display-only label for the conversion picker. The original SKU stays intact
  // for search, selection, and every backend/ledger operation.
  const getTargetSkuDisplayLabel = (sku) => String(sku || '')
    .replace(/\b(32|40)\s*mm\b/gi, (_, size) => `${size} sq ft.`);

  // Selected Target Product Rate (matches both SKU and active conversion tab percentage)
  const selectedTargetProduct = decorativeMasterList.find(p => 
    p.sku === transferState.targetSku && matchesConversionTab(p, conversionTab)
  ) || decorativeMasterList.find(p => p.sku === transferState.targetSku);

  const selectedRate = selectedTargetProduct ? parseFloat(selectedTargetProduct.price || 0) : 0;
  const estimatedPayout = (parseFloat(transferState.transferQty || 0) * selectedRate);

  const getToastStyles = () => {
    switch (toast.type) {
      case 'success': return { bg: '#10b981', color: '#fff' };
      case 'error': return { bg: '#ef4444', color: '#fff' };
      case 'loading': return { bg: '#1f2937', color: '#fff' };
      default: return { bg: '#2563eb', color: '#fff' };
    }
  };

  return (
    <div className="page" id="page-accounts" style={{ fontFamily: 'Inter, sans-serif', padding: '16px', maxWidth: '100%', boxSizing: 'border-box', overflowX: 'hidden', position: 'relative' }}>
      
      {/* ── REACT MODAL CONFIRMATION OVERLAY ── */}
      {modal.show && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(15, 23, 42, 0.6)', backdropFilter: 'blur(4px)',
          display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 10000,
        }}>
          <div style={{
            background: '#fff', borderRadius: '12px', width: '440px', maxWidth: '90%',
            padding: '24px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)', boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
              <div style={{
                fontSize: '24px', padding: '8px', borderRadius: '50%',
                background: modal.targetStatus === 'yes' ? '#fef3c7' : '#fee2e2',
                color: modal.targetStatus === 'yes' ? '#d97706' : '#dc2626',
                display: 'flex', alignItems: 'center', justifyContent: 'center'
              }}>⚠</div>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 600, color: '#111827' }}>
                Confirm Bulk Database Rewrite
              </h3>
            </div>
            
            <p style={{ margin: '0 0 20px 0', fontSize: '13.5px', color: '#4b5563', lineHeight: '1.5' }}>
              Are you sure you want to change the active setup profiles?
              This action will overwrite the status column to <strong style={{ color: modal.targetStatus === 'yes' ? '#d97706' : '#dc2626' }}>{modal.displayLabel}</strong> based on matching name prefixes across the remote database ledger.
              {filters.branch && (
                <> Only architects of branch <strong>{filters.branch}</strong> will be updated.</>
              )}
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button onClick={() => setModal({ show: false, targetStatus: null, displayLabel: '' })} style={{ background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db', borderRadius: '6px', padding: '8px 16px', fontSize: '13px', fontWeight: '500', cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={handleConfirmedBulkEligibility} style={{ background: modal.targetStatus === 'yes' ? '#d97706' : '#dc2626', color: '#fff', border: 'none', borderRadius: '6px', padding: '8px 16px', fontSize: '13px', fontWeight: '500', cursor: 'pointer', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
                Yes, Update All
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 🌟 ENHANCED WIDE ARCHITECT DETAILS SUMMARY MODAL ── */}
      {detailsModal.show && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(5px)',
          display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 10005,
        }}>
          <div style={{
            background: '#ffffff', borderRadius: '16px', width: '780px', maxWidth: '92vw', maxHeight: '85vh',
            padding: '24px 28px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)', boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid #e2e8f0', paddingBottom: '16px', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '19px', fontWeight: 700, color: '#0f172a' }}>Sales Summary Breakdown</h3>
                <p style={{ margin: '4px 0 0 0', fontSize: '13.5px', color: '#64748b' }}>{detailsModal.architectName}</p>
                {!detailsModal.loading && (
                  <p style={{ margin: '6px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                    <strong style={{ color: '#475569' }}>Mapped By:</strong>{' '}
                    <span style={{ color: detailsModal.mappedIsr ? '#0f172a' : '#94a3b8', fontWeight: detailsModal.mappedIsr ? 600 : 400 }}>
                      {detailsModal.mappedIsr || 'No ISR mapped'}
                    </span>
                  </p>
                )}
              </div>
              <button 
                onClick={() => setDetailsModal({ show: false, loading: false, architectName: '', summaryData: [] })}
                style={{ background: '#f1f5f9', border: 'none', borderRadius: '50%', width: '32px', height: '32px', fontSize: '16px', cursor: 'pointer', color: '#64748b', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >✕</button>
            </div>

            <div style={{ overflowY: 'auto', flexGrow: 1, paddingRight: '6px' }}>
              {detailsModal.loading ? (
                <div style={{ padding: '40px', textAlign: 'center', color: '#64748b', fontSize: '14px' }}>⏳ Calculating SKU summaries...</div>
              ) : detailsModal.summaryData.length === 0 ? (
                <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>No eligible sheets found for this architect.</div>
              ) : (
                detailsModal.summaryData.map((lead) => {
                  const isExpanded = expandedLeadIds.has(lead.leadId);
                  const addressLine = [lead.address, lead.landmark].filter(Boolean).join(', ');
                  // Same Nature's Signature test the expanded product rows use, so the
                  // badge flags exactly the leads whose View shows a Nature's Signature row.
                  const natureSignatureSheets = (lead.products || [])
                    .filter(p => /NATURE'?S?[\s_]*SIGNATURE/i.test(p.sku || ''))
                    .reduce((sum, p) => sum + (Number(p.sheets) || 0), 0);
                  const hasNatureSignature = (lead.products || []).some(p => /NATURE'?S?[\s_]*SIGNATURE/i.test(p.sku || ''));
                  // Pending = Nature's Signature sheets still held as Nature's Signature (not converted),
                  // shown against the badge total above.
                  const nsPendingSheets = (lead.products || [])
                    .filter(p => !p.isConverted && /NATURE'?S?[\s_]*SIGNATURE/i.test(p.sku || ''))
                    .reduce((sum, p) => sum + (Number(p.sheets) || 0), 0);
                  // Keeps the Nature's Signature heading and pending pill on the lead even
                  // after every Nature's Signature sheet is converted (the converted target
                  // row stays on the lead), so the lead's history never disappears.
                  const hadNatureSignatureConversion = (lead.products || [])
                    .some(p => p.isConverted && p.sheets > 0 && !/NATURE'?S?[\s_]*SIGNATURE/i.test(p.sku || ''));
                  const showNsStatus = hasNatureSignature || hadNatureSignatureConversion;

                  return (
                    <div key={lead.leadId} style={{ marginBottom: '18px', border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden', background: '#ffffff' }}>
                      <div style={{ padding: '16px 18px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' }}>
                          <div style={{ minWidth: '220px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                              <div style={{ fontSize: '15px', fontWeight: 700, color: '#0f172a' }}>Lead #{lead.leadId}</div>
                              {lead.noSheetsReason && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#f1f5f9', border: '1px solid #cbd5e1', color: '#475569', borderRadius: '999px', padding: '3px 10px', fontSize: '11px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                  {lead.noSheetsReason}{lead.leadStatus ? ` · ${lead.leadStatus}` : ''}
                                </span>
                              )}
                              {showNsStatus && (
                                <span
                                  title="This site has Nature's Signature sheets"
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '5px',
                                    background: 'linear-gradient(135deg, #fbf3d5 0%, #f1d98a 100%)',
                                    border: '1px solid #c49e38', color: '#7a5c0a',
                                    borderRadius: '999px', padding: '3px 10px',
                                    fontSize: '11px', fontWeight: 700, letterSpacing: '.02em', whiteSpace: 'nowrap',
                                    boxShadow: '0 1px 3px rgba(154, 120, 8, 0.18)'
                                  }}
                                >
                                  <span style={{ fontSize: '12px' }}>🌿</span>
                                  Nature's Signature
                                  {natureSignatureSheets > 0 && (
                                    <span style={{ fontWeight: 600, color: '#8a5215' }}>· {natureSignatureSheets.toFixed(1)} sheets</span>
                                  )}
                                </span>
                              )}
                            </div>

                            {/* Nature's Signature sheets still pending out of the total above */}
                            {showNsStatus && (
                              <div style={{ marginTop: '8px' }}>
                                <span
                                  title={nsPendingSheets > 0 ? "Nature's Signature sheets not yet converted to another SKU" : "All Nature's Signature sheets on this lead are converted"}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '5px', borderRadius: '8px', padding: '3px 10px', fontSize: '11.5px', fontWeight: 700,
                                    background: nsPendingSheets > 0 ? '#fef2f2' : '#ecfdf5',
                                    border: nsPendingSheets > 0 ? '1px solid #dc2626' : '1px solid #16a34a',
                                    color: nsPendingSheets > 0 ? '#dc2626' : '#15803d'
                                  }}
                                >
                                  ⏳ Pending Sheet: {Number(nsPendingSheets.toFixed(1))}
                                </span>
                              </div>
                            )}

                            {/* DGO name + mobile for the lead */}
                            <div style={{ display: 'flex', gap: '16px', marginTop: '6px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '12.5px', color: '#475569' }}>
                                <strong style={{ color: '#64748b', fontWeight: 600 }}>DGO:</strong> {lead.dgoName || '—'}
                              </span>
                              <span style={{ fontSize: '12.5px', color: '#475569' }}>
                                <strong style={{ color: '#64748b', fontWeight: 600 }}>Mob:</strong> {lead.dgoMobile || '—'}
                              </span>
                            </div>

                            {/* Site address */}
                            {addressLine && (
                              <div style={{ display: 'flex', gap: '6px', marginTop: '8px', fontSize: '12.5px', color: '#64748b', maxWidth: '420px' }}>
                                <span>🏠</span>
                                <span>{addressLine}</span>
                              </div>
                            )}
                            {/* Lead moved in from another architect in the Lead Master */}
                            {lead.receivedFrom && lead.receivedFrom.length > 0 && (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '8px', marginRight: '6px', padding: '4px 10px', borderRadius: '999px', background: '#f0fdf4', border: '1px solid #86efac', color: '#166534', fontSize: '12px', fontWeight: 600 }}>
                                <span>⇄</span>
                                <span>
                                  Transferred from {lead.receivedFrom.join(', ')}
                                  {lead.receivedAt ? ` on ${new Date(lead.receivedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}
                                </span>
                              </div>
                            )}
                            {/* Lead moved to another architect in the Lead Master */}
                            {lead.transferredTo && (
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '8px', padding: '4px 10px', borderRadius: '999px', background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', fontSize: '12px', fontWeight: 600 }}>
                                <span>⇄</span>
                                <span>
                                  Transferred to {lead.transferredTo}
                                  {lead.transferredAt ? ` on ${new Date(lead.transferredAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}
                                </span>
                              </div>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#d97706', letterSpacing: '.05em', textTransform: 'uppercase' }}>Aggregated Value</div>
                              <div style={{ fontSize: '19px', fontWeight: 700, color: '#0f172a' }}>
                                ₹{lead.totalPayout.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </div>
                            </div>
                            {!lead.noSheetsReason && <button
                              onClick={() => toggleLeadExpanded(lead.leadId)}
                              style={{
                                background: '#0f172a', color: '#ffffff', border: 'none', borderRadius: '20px',
                                padding: '8px 16px', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer',
                                display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap'
                              }}
                            >
                              {isExpanded ? 'Hide' : 'View'} <span style={{ fontSize: '10px' }}>{isExpanded ? '▲' : '▼'}</span>
                            </button>}
                          </div>
                        </div>

                        {/* Region / District / State / Pincode */}
                        {/* {locationLine && (
                          <div style={{
                            marginTop: '14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderLeft: '3px solid #0f172a',
                            borderRadius: '8px', padding: '10px 14px'
                          }}>
                            <div style={{ fontSize: '10px', fontWeight: 700, color: '#d97706', letterSpacing: '.05em', textTransform: 'uppercase' }}>
                              📍 Region / District / State / Pincode
                            </div>
                            <div style={{ fontSize: '13px', color: '#1e293b', marginTop: '3px' }}>{locationLine}</div>
                          </div>
                        )} */}
                      </div>

                      {/* Products sold under this lead */}
                      {isExpanded && (
                        <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', borderTop: '1px solid #e2e8f0' }}>
                          <thead>
                            <tr style={{ background: '#f8fafc' }}>
                              <th style={{ textAlign: 'left', padding: '10px 18px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>Product SKU</th>
                              <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>Eligible Sheets</th>
                              <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>Last Approved Date</th>
                              <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>Unit Price</th>
                              <th style={{ textAlign: 'right', padding: '10px 18px', fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>Total Payout</th>
                              <th style={{ width: '1%' }}></th>
                            </tr>
                          </thead>
                          <tbody>
                            {lead.products.map((product) => {
                              const isNaturesSignature = /NATURE'?S?[\s_]*SIGNATURE/i.test(product.sku || '');

                              // Nature's Signature keeps the original Convert/Reconvert card exactly as
                              // it worked before — same Lead ID/DGO/Mob/Sheets badges and button, unchanged.
                              // A converted row keeps this card even when its target SKU (for
                              // example Masterpiece) has no Nature Signature in its name, so it
                              // can still be reconverted.
                              if (isNaturesSignature || product.isConverted) {
                                return (
                                  <tr key={product.key} style={{ borderTop: '1px solid #f1f5f9' }}>
                                    <td colSpan={6} style={{ padding: '12px 18px' }}>
                                      <div title={product.sku} style={{ color: '#0f172a', fontWeight: 600, fontSize: '13.5px', wordBreak: 'break-word', overflowWrap: 'anywhere', marginBottom: '8px' }}>
                                        {product.sku}
                                      </div>
                                      {product.reconversion && (
                                        <div
                                          style={{
                                            display: 'flex', flexDirection: 'column', gap: '3px', marginBottom: '8px',
                                            background: '#fffbeb', border: '1px solid #fde68a', borderLeft: '3px solid #d97706',
                                            borderRadius: '8px', padding: '8px 12px'
                                          }}
                                        >
                                          <span style={{ fontSize: '10.5px', fontWeight: 700, color: '#b45309', letterSpacing: '.04em', textTransform: 'uppercase' }}>
                                            ↻ Reconverted sheet
                                            {product.reconversion.at && (
                                              <span style={{ fontWeight: 500, color: '#92400e', textTransform: 'none', letterSpacing: 0 }}>
                                                {' · '}{new Date(product.reconversion.at).toLocaleString('en-IN')}
                                              </span>
                                            )}
                                          </span>
                                          {product.reconversion.fromSku && (
                                            <span style={{ fontSize: '12px', color: '#78350f', wordBreak: 'break-word' }}>
                                              <strong>From:</strong> {product.reconversion.fromSku}
                                            </span>
                                          )}
                                          <span style={{ fontSize: '12.5px', color: '#451a03', wordBreak: 'break-word' }}>
                                            <strong>Reason:</strong> {product.reconversion.reason || '—'}
                                          </span>
                                        </div>
                                      )}
                                      <div
                                        style={{
                                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '14px', flexWrap: 'wrap',
                                          background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '9px', padding: '10px 14px'
                                        }}
                                      >
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '130px' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#0284c7', letterSpacing: '.04em', textTransform: 'uppercase' }}>Lead ID</span>
                                          <span style={{ fontSize: '13px', fontWeight: 600, color: '#0f172a' }}>{lead.leadId}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 150px' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>DGO</span>
                                          <span style={{ fontSize: '13px', color: '#1e293b' }}>{lead.dgoName || '—'}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 130px' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>Mob</span>
                                          <span style={{ fontSize: '13px', color: '#1e293b' }}>{lead.dgoMobile || '—'}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>Approved Date</span>
                                          <span style={{ fontSize: '13px', color: '#1e293b', whiteSpace: 'nowrap' }}>{formatStatusDate(product.statusDate)}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>Sheets</span>
                                          <span style={{ fontSize: '13.5px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>{product.sheets.toFixed(1)}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>Unit Price</span>
                                          <span style={{ fontSize: '13px', color: '#1e293b', whiteSpace: 'nowrap' }}>₹{product.rate.toFixed(2)}</span>
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', letterSpacing: '.04em', textTransform: 'uppercase' }}>Total Payout</span>
                                          <span style={{ fontSize: '13.5px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>₹{product.payout.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                        </div>

                                        <button
                                          onClick={() => {
                                            if (product.isConverted) {
                                              setReconversionModal({ show: true, sourceSku: product.sku, maxQty: product.sheets, reason: '', sourceClaimNo: product.claimNo, sourceLeadId: lead.leadId });
                                              return;
                                            }
                                            openTransferModal(product.sku, product.sheets, '', product.claimNo, lead.leadId);
                                          }}
                                          style={{
                                            background: product.isConverted ? '#d97706' : '#0284c7', color: '#ffffff', border: 'none',
                                            borderRadius: '6px', padding: '7px 14px', fontSize: '12px', cursor: 'pointer',
                                            fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '5px', flexShrink: 0,
                                            boxShadow: product.isConverted ? '0 2px 4px rgba(217, 119, 6, 0.2)' : '0 2px 4px rgba(2, 132, 199, 0.2)'
                                          }}
                                        >
                                          {product.isConverted ? '↻ Reconvert' : '✏️ Convert Product'}
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              }

                              return (
                                <tr key={product.key} style={{ borderTop: '1px solid #f1f5f9' }}>
                                  <td title={product.sku} style={{ padding: '10px 18px', color: '#0f172a', fontWeight: 500, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
                                    {product.sku}
                                  </td>
                                  <td style={{ padding: '10px 18px', textAlign: 'right', color: '#334155' }}>{product.sheets.toFixed(1)}</td>
                                  <td style={{ padding: '10px 18px', textAlign: 'right', color: '#334155', whiteSpace: 'nowrap' }}>{formatStatusDate(product.statusDate)}</td>
                                  <td style={{ padding: '10px 18px', textAlign: 'right', color: '#334155' }}>₹{product.rate.toFixed(2)}</td>
                                  <td style={{ padding: '10px 18px', textAlign: 'right', fontWeight: 700, color: '#0f172a' }}>
                                    ₹{product.payout.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                  </td>
                                  <td></td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reason is mandatory before an already converted SKU can be converted again. */}
      {reconversionModal.show && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10025 }}>
          <div style={{ width: '460px', maxWidth: '92vw', background: '#ffffff', borderRadius: '14px', padding: '24px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.3)' }}>
            <h3 style={{ margin: 0, color: '#0f172a', fontSize: '18px' }}>Already Converted Product</h3>
            <p style={{ margin: '10px 0 16px', color: '#475569', fontSize: '13.5px', lineHeight: 1.5 }}>
              This sheet has already been converted. Please enter the reason for converting it again.
            </p>
            <textarea
              value={reconversionModal.reason}
              onChange={(event) => setReconversionModal(prev => ({ ...prev, reason: event.target.value }))}
              placeholder="Enter reconversion reason..."
              rows={4}
              style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '10px', fontSize: '13px', outline: 'none' }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '18px' }}>
              <button onClick={() => setReconversionModal({ show: false, sourceSku: '', maxQty: 0, reason: '', sourceClaimNo: '', sourceLeadId: '' })} style={{ border: '1px solid #cbd5e1', background: '#ffffff', color: '#475569', borderRadius: '7px', padding: '9px 14px', cursor: 'pointer', fontWeight: 600 }}>
                Cancel
              </button>
              <button
                disabled={!reconversionModal.reason.trim()}
                onClick={() => {
                  openTransferModal(reconversionModal.sourceSku, reconversionModal.maxQty, reconversionModal.reason.trim(), reconversionModal.sourceClaimNo, reconversionModal.sourceLeadId);
                  setReconversionModal({ show: false, sourceSku: '', maxQty: 0, reason: '', sourceClaimNo: '', sourceLeadId: '' });
                }}
                style={{ border: 'none', background: reconversionModal.reason.trim() ? '#d97706' : '#cbd5e1', color: '#ffffff', borderRadius: '7px', padding: '9px 14px', cursor: reconversionModal.reason.trim() ? 'pointer' : 'not-allowed', fontWeight: 600 }}
              >
                Continue to Reconvert
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── DEDICATED HIGH-CAPACITY NATURE'S SIGNATURE CONVERSION MODAL ── */}
      {transferState.show && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          backgroundColor: 'rgba(15, 23, 42, 0.75)', backdropFilter: 'blur(6px)',
          display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 10020,
        }}>
          <div style={{
            background: '#ffffff', borderRadius: '16px', width: '700px', maxWidth: '92%',
            padding: '28px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)', boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column', gap: '20px'
          }}>
            
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#e0f2fe', color: '#0284c7', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '20px' }}>
                  🔄
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#0f172a' }}>
                    Convert Nature's Signature SKU
                  </h3>
                  <p style={{ margin: '2px 0 0 0', fontSize: '13px', color: '#64748b' }}>
                    Select target decorative product and sheet volume to update ledger.
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setTransferState(prev => ({ ...prev, show: false }))}
                style={{ background: '#f1f5f9', border: 'none', borderRadius: '50%', width: '32px', height: '32px', fontSize: '16px', cursor: 'pointer', color: '#64748b', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >✕</button>
            </div>

            {/* Source Product Banner */}
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Source Product</span>
                <div style={{ fontSize: '14px', fontWeight: 600, color: '#0f172a', marginTop: '2px', wordBreak: 'break-word' }}>
                  {transferState.sourceSku}
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Available Volume</span>
                <div style={{ fontSize: '15px', fontWeight: 700, color: '#0284c7', marginTop: '2px' }}>
                  {transferState.maxQty.toFixed(1)} Sheets
                </div>
              </div>
            </div>

            {/* Percentage Type Switcher Tabs (7% Payout vs 10% Payout) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                Conversion Rate Type <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setConversionTab('7%');
                    setTransferState(prev => ({ ...prev, targetSku: '' }));
                    setTargetSkuSearch('');
                  }}
                  style={{
                    flex: 1,
                    padding: '8px 14px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1.5px solid',
                    borderColor: conversionTab === '7%' ? '#0284c7' : '#cbd5e1',
                    background: conversionTab === '7%' ? '#e0f2fe' : '#ffffff',
                    color: conversionTab === '7%' ? '#0369a1' : '#64748b',
                    transition: 'all 0.15s ease'
                  }}
                >
                  7% Payout
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConversionTab('10%');
                    setTransferState(prev => ({ ...prev, targetSku: '' }));
                    setTargetSkuSearch('');
                  }}
                  style={{
                    flex: 1,
                    padding: '8px 14px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: '1.5px solid',
                    borderColor: conversionTab === '10%' ? '#d97706' : '#cbd5e1',
                    background: conversionTab === '10%' ? '#fef3c7' : '#ffffff',
                    color: conversionTab === '10%' ? '#b45309' : '#64748b',
                    transition: 'all 0.15s ease'
                  }}
                >
                10% Payout
                </button>
              </div>
            </div>

            {/* Target SKU Selection with Searchable Combobox */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', position: 'relative' }} ref={dropdownRef}>
              <label style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                Search & Select Target Decorative SKU ({conversionTab === '10%' ? '10% Payout' : '7% Payout'}) <span style={{ color: '#ef4444' }}>*</span>
              </label>

              {/* Text Search Bar Input */}
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  placeholder="🔍 Type product name"
                  value={targetSkuSearch || getTargetSkuDisplayLabel(transferState.targetSku)}
                  onFocus={() => setTargetDropdownOpen(true)}
                  onChange={(e) => {
                    setTargetSkuSearch(e.target.value);
                    setTransferState(prev => ({ ...prev, targetSku: '' }));
                    setTargetDropdownOpen(true);
                  }}
                  style={{
                    width: '100%',
                    padding: '11px 14px',
                    borderRadius: '8px',
                    border: '1.5px solid',
                    borderColor: transferState.targetSku ? '#0284c7' : '#cbd5e1',
                    fontSize: '13.5px',
                    color: '#0f172a',
                    outline: 'none',
                    boxSizing: 'border-box',
                    background: transferState.targetSku ? '#f0f9ff' : '#ffffff'
                  }}
                />
                {transferState.targetSku && (
                  <button
                    onClick={() => {
                      setTransferState(prev => ({ ...prev, targetSku: '' }));
                      setTargetSkuSearch('');
                      setTargetDropdownOpen(true);
                    }}
                    style={{
                      position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)',
                      background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '14px'
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Dynamic Filtered Dropdown Results List */}
              {targetDropdownOpen && (
                <div style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  marginTop: '4px',
                  maxHeight: '220px',
                  overflowY: 'auto',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: '10px',
                  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.15)',
                  zIndex: 10030
                }}>
                  {filteredTargetSkus.length === 0 ? (
                    <div style={{ padding: '14px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>
                      No matching decorative products found for {conversionTab}.
                    </div>
                  ) : (
                    filteredTargetSkus.map((item) => (
                      <div
                        key={`${item.sku}-${item.percentage || ''}`}
                        onClick={() => {
                          setTransferState(prev => ({ ...prev, targetSku: item.sku }));
                          // Keep the raw SKU in transferState for backend operations;
                          // leaving search empty makes the input show its UI-only label.
                          setTargetSkuSearch('');
                          setTargetDropdownOpen(false);
                        }}
                        style={{
                          padding: '10px 14px',
                          cursor: 'pointer',
                          borderBottom: '1px solid #f1f5f9',
                          display: 'flex',
                          justify: 'space-between',
                          alignItems: 'center',
                          fontSize: '13px',
                          background: transferState.targetSku === item.sku ? '#e0f2fe' : '#ffffff'
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0, paddingRight: '10px', wordBreak: 'break-word' }}>
                          <span style={{ fontWeight: 600, color: '#0f172a' }}>{getTargetSkuDisplayLabel(item.sku)}</span>
                        </div>
                        <span style={{ fontWeight: 600, color: '#059669', fontSize: '12.5px', flexShrink: 0 }}>
                          ₹{parseFloat(item.price || 0).toLocaleString('en-IN')}/sheet
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Quantity Input & Quick Fill */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                    Sheets Quantity to Transfer <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <button
                    onClick={() => setTransferState(prev => ({ ...prev, transferQty: prev.maxQty.toString() }))}
                    style={{ background: '#e0f2fe', color: '#0369a1', border: 'none', borderRadius: '4px', padding: '2px 8px', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                  >
                    Max
                  </button>
                </div>
                <input
                  type="number"
                  placeholder={`Max ${transferState.maxQty}`}
                  max={transferState.maxQty}
                  min="0.1"
                  step="0.1"
                  value={transferState.transferQty}
                  onChange={(e) => setTransferState(prev => ({ ...prev, transferQty: e.target.value }))}
                  style={{
                    padding: '11px 14px',
                    borderRadius: '8px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '13.5px',
                    color: '#0f172a',
                    outline: 'none'
                  }}
                />
              </div>

              {/* Live Payout Summary Banner */}
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px 14px', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <span style={{ fontSize: '11px', fontWeight: 600, color: '#166534', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                  Target Rate & Estimated Payout ({conversionTab})
                </span>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: '4px' }}>
                  <span style={{ fontSize: '12px', color: '#15803d' }}>
                    Rate: ₹{selectedRate}/sheet
                  </span>
                  <span style={{ fontSize: '16px', fontWeight: 700, color: '#166534' }}>
                    ₹{estimatedPayout.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </span>
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', borderTop: '1px solid #f1f5f9', paddingTop: '16px', marginTop: '4px' }}>
              <button
                onClick={() => setTransferState(prev => ({ ...prev, show: false }))}
                style={{
                  background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1',
                  borderRadius: '8px', padding: '10px 20px', fontSize: '13px', fontWeight: 600, cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleTransferSubmit}
                disabled={transferState.loading || !transferState.targetSku || !transferState.transferQty}
                style={{
                  background: transferState.loading || !transferState.targetSku || !transferState.transferQty ? '#94a3b8' : '#0284c7',
                  color: '#ffffff', border: 'none', borderRadius: '8px',
                  padding: '10px 24px', fontSize: '13px', fontWeight: 600,
                  cursor: transferState.loading || !transferState.targetSku || !transferState.transferQty ? 'not-allowed' : 'pointer',
                  boxShadow: '0 4px 6px -1px rgba(2, 132, 199, 0.3)'
                }}
              >
                {transferState.loading ? '⏳ Processing Transfer...' : 'Confirm Transfer & Update Ledger'}
              </button>
            </div>

          </div>
        </div>
      )}

      {/* ── FLOATING TOAST SNACKBAR ── */}
      {toast.show && (
        <div style={{
          position: 'fixed', bottom: '24px', right: '24px', 
          padding: '12px 20px', borderRadius: '8px',
          backgroundColor: getToastStyles().bg, color: getToastStyles().color, fontSize: '13px', fontWeight: '500',
          boxShadow: '0 4px 12px rgba(0,0,0,0.15)', 
          zIndex: 20050, 
          display: 'flex', alignItems: 'center', gap: '8px', transition: 'all 0.2s ease-in-out',
        }}>
          {toast.message}
          {toast.type !== 'loading' && (
            <span style={{ cursor: 'pointer', marginLeft: '10px', opacity: 0.7 }} 
            onClick={() => setToast(t => ({ ...t, show: false }))}>✕</span>
          )}
        </div>
      )}

      {/* ── ACTION PANEL Ribbon ── */}
      <div className="dl-strip" style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '14px' }}>
        <span style={{ fontSize: '13px', color: '#6b7280', marginRight: '4px' }}>Actions:</span>
        <button className="btn-dl" style={{ fontSize: '12px', padding: '6px 12px', cursor: 'pointer', fontWeight: 500 }} onClick={fetchLedgerData}>🔄 Refresh Ledger Accounts</button>
        <button 
          className="btn-dl" 
          style={{ fontSize: '12px', padding: '6px 12px', cursor: 'pointer', fontWeight: 600, background: '#10b981', color: '#fff', border: 'none', borderRadius: '4px', display: 'flex', alignItems: 'center', gap: '4px' }} 
          onClick={handleExportExcel}
        >
          📊 Export Excel Report
        </button>
      </div>

      {/* ── RESPONSIVE COMPACT KPI COUNTERS ── */}
      <div className="kpi-row" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '20px', maxWidth: '100%' }}>
        <div className="kpi" style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #e5e7eb', padding: '12px 14px', borderRadius: '6px', background: '#fff' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#6b7280', textTransform: 'uppercase', fontWeight: 500 }}>Unique Architects Listed</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, margin: '4px 0', color: '#111827' }}>{kpi.totalArchitects}</div>
        </div>

        <div className="kpi" style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #a8dcc0', padding: '12px 14px', borderRadius: '6px', background: '#f0fdf4' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#166534', textTransform: 'uppercase', fontWeight: 500 }}>✅ Eligible</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#16a34a', margin: '4px 0' }}>{kpi.eligible}</div>
        </div>

        <div className="kpi" style={{ flex: '0.7 1 90px', minWidth: 0, border: '1px solid #e8b0b0', padding: '12px 14px', borderRadius: '6px', background: '#fef2f2' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#991b1b', textTransform: 'uppercase', fontWeight: 500 }}>❌ Not Eligible</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight:'700', color: '#dc2626', margin: '4px 0' }}>{kpi.notEligible}</div>
        </div>

        <div className="kpi" style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #e5e7eb', padding: '12px 14px', borderRadius: '6px', background: '#fff' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#6b7280', textTransform: 'uppercase', fontWeight: 500 }}>Total Sheets</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#111827', margin: '4px 0' }}>
            {kpi.totalSheets?.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
          </div>
        </div>

        <div className="kpi" style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #e8b0b0', padding: '12px 14px', borderRadius: '6px', background: '#fef2f2' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#991b1b', textTransform: 'uppercase', fontWeight: 500 }}>Blocked Sheets</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#dc2626', margin: '4px 0' }}>
            {kpi.blockedSheets.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
          </div>
        </div>

        <div className="kpi" title={`Cutoff branches: product lines last approved before ${CLAIM_CUTOFF_LABEL} are hidden, as on the architect dashboard. Shown only with no branch or date filter.`} style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #f3d19c', padding: '12px 14px', borderRadius: '6px', background: '#fffbeb' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#92400e', textTransform: 'uppercase', fontWeight: 500 }}>Before Cutoff (Hidden)</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#b45309', margin: '4px 0' }}>
            {noSliceFilter ? kpi.cutoffHiddenSheets.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : '—'}
          </div>
        </div>

        {/* Same formula as the Dashboard card: eligible sheets × ₹2,500 per sheet.
            Wider than the other cards so the full rupee amount fits on one line. */}
        <div className="kpi" style={{ flex: '1.6 1 170px', border: '1px solid #e5e7eb', padding: '12px 14px', borderRadius: '6px', background: '#fff' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#6b7280', textTransform: 'uppercase', fontWeight: 500 }}>Estimated Business Done</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#111827', margin: '4px 0', whiteSpace: 'nowrap' }}>
            ₹{Math.round((kpi.totalSheets || 0) * 2500).toLocaleString('en-IN')}
          </div>
        </div>

        <div className="kpi" style={{ flex: '1 1 170px', minWidth: 0, border: '1px solid #e5e7eb', padding: '12px 14px', borderRadius: '6px', background: '#fff' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#6b7280', textTransform: 'uppercase', fontWeight: 500 }}>Commission Pool</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#059669', margin: '4px 0' }}>₹{kpi.commissionPool.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
        </div>

        <div className="kpi" style={{ flex: '1 1 110px', minWidth: 0, border: '1px solid #e5e7eb', padding: '12px 14px', borderRadius: '6px', background: '#fff' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#6b7280', textTransform: 'uppercase', fontWeight: 500 }}>Total Paid</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#2563eb', margin: '4px 0' }}>₹{kpi.totalCredited.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
        </div>

        <div className="kpi" style={{ flex: '0 1 150px', minWidth: 0, border: '1px solid #fca5a5', padding: '12px 14px', borderRadius: '6px', background: '#fff5f5' }}>
          <div className="kpi-lbl" style={{ fontSize: '11px', color: '#b91c1c', textTransform: 'uppercase', fontWeight: 'bold' }}>Balance Due</div>
          <div className="kpi-val" style={{ fontSize: '18px', fontWeight: 700, color: '#b91c1c', margin: '4px 0' }}>₹{kpi.balanceDue.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
        </div>
      </div>

      {/* ── SELECTION CONTROL UTILITY STRIP BANNER ── */}
      <div className="card mt16" style={{ border: '1px solid #e5e7eb', borderRadius: '8px', background: '#fff', marginBottom: '14px', maxWidth: '100%' }}>
        <div className="card-hd" style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <div style={{ fontSize: '18px' }}>⚖️</div>
            <div className="card-title" style={{ fontWeight: 600, fontSize: '14px' }}>Scheme Eligibility — Code Prefix Database Control Registry</div>
          </div>
          <div style={{ display: accountTab === 'transferred' || accountTab === 'multitag' ? 'none' : 'flex', gap: '8px' }}>
            <button className="btn btn-gold" onClick={() => triggerBulkConfirmationModal('yes')} style={{ fontSize: '12px', background: '#d97706', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontWeight: 500 }}>
               ✅ {accountTab === 'blocked'
                 ? (filters.branch ? `${filters.branch} Blocked → All Eligible` : 'Blocked → All Eligible')
                 : (filters.branch ? `${filters.branch} All Eligible` : 'Database All Eligible')}
            </button>
            {accountTab === 'active' && (
              <button className="btn btn-red" onClick={() => triggerBulkConfirmationModal('no')} style={{ fontSize: '12px', background: '#dc2626', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer', fontWeight: 500 }}>
                ❌ {filters.branch ? `${filters.branch} All Ineligible` : 'Database All Ineligible'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── LEADERBOARD ACCOUNTS GRID ── */}
      <div className="card mt16" style={{ border: '1px solid #e5e7eb', borderRadius: '8px', background: '#fff', maxWidth: '100%', overflow: 'hidden' }}>
        <div className="card-hd" style={{ padding: '14px 16px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <div style={{ fontSize: '18px' }}>👛</div>
            <div className="card-title" style={{ fontWeight: 600, fontSize: '14px' }}>Architect Ledger Leaderboard</div>
            <div style={{ display: 'flex', gap: '4px', padding: '4px', background: '#f1f5f9', borderRadius: '10px', marginLeft: '8px' }}>
              {[
                { key: 'active', label: 'Active', count: filteredArchitects.filter(row => row.isEligible).length, badgeBg: '#fef3c7', badgeColor: '#b45309' },
                { key: 'blocked', label: 'Blocked', count: filteredArchitects.filter(row => !row.isEligible).length, badgeBg: '#fee2e2', badgeColor: '#b91c1c' },
                { key: 'transferred', label: 'Transferred', count: transferredArchitects.length, badgeBg: '#e0e7ff', badgeColor: '#3730a3' },
                { key: 'multitag', label: 'Multi-Tag', count: multiTagLeads.length, badgeBg: '#ede9fe', badgeColor: '#6d28d9' },
              ].map(tab => {
                const isOpen = accountTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setAccountTab(tab.key)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '6px',
                      padding: '6px 14px', border: 'none', borderRadius: '7px', cursor: 'pointer',
                      fontSize: '13px', fontWeight: isOpen ? 600 : 500,
                      background: isOpen ? '#ffffff' : 'transparent',
                      color: isOpen ? '#0f172a' : '#64748b',
                      boxShadow: isOpen ? '0 1px 3px rgba(15,23,42,0.12)' : 'none',
                      transition: 'all 0.2s ease'
                    }}
                  >
                    {tab.label}
                    <span style={{ fontSize: '11px', fontWeight: 700, padding: '1px 7px', borderRadius: '999px', background: tab.badgeBg, color: tab.badgeColor }}>
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          
          <div className="card-hd-right" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              className="inp"
              placeholder="Search Name or Code ID..."
              style={{ width: '180px', padding: '6px 10px', fontSize: '12px', border: '1px solid #d1d5db', borderRadius: '4px' }}
              value={filters.search}
              onChange={(e) => handleFilterChange('search', e.target.value)}
            />
            <select
              className="sel"
              style={{ width: '130px', padding: '6px', fontSize: '12px', border: '1px solid #d1d5db', borderRadius: '4px' }}
              value={filters.eligibility}
              onChange={(e) => handleFilterChange('eligibility', e.target.value)}
            >
              <option value="">All Eligibility</option>
              <option value="eligible">✅ Eligible Only</option>
              <option value="ineligible">❌ Not Eligible</option>
            </select>
            <select
              value={filters.branch}
              onChange={(e) => handleFilterChange('branch', e.target.value)}
              style={{ padding: '8px', borderRadius: '6px', border: '1px solid #d1d5db', fontSize: '13px' }}
            >
              <option value="">All Branches</option>
              {uniqueBranches.map((branch, index) => (
                <option key={index} value={branch}>{branch}</option>
              ))}
            </select>
            {isCutoffBranch(filters.branch) && (
              <span
                title="Architects of this branch see claims from 01 Sep 2026 on their own dashboard"
                style={{ fontSize: '11px', fontWeight: 600, color: '#8a6d1f', background: '#fbf3dc', border: '1px solid #e6d29a', borderRadius: '999px', padding: '4px 10px', whiteSpace: 'nowrap' }}
              >
                Architect view: {CLAIM_CUTOFF_LABEL} to today
              </span>
            )}

            <div style={{
              display: 'flex', alignItems: 'center', gap: '8px',
              border: `1px solid ${(filters.startDate || filters.endDate) ? '#93c5fd' : '#d1d5db'}`,
              background: (filters.startDate || filters.endDate) ? '#eff6ff' : '#fff',
              borderRadius: '6px', padding: '5px 10px', transition: 'all 0.2s ease'
            }}>
              <Calendar size={13} color={(filters.startDate || filters.endDate) ? '#2563eb' : '#6b7280'} />
              <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1, gap: '1px' }}>
                <span style={{ fontSize: '9px', fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', color: '#94a3b8' }}>From</span>
                <input
                  type="date"
                  value={filters.startDate}
                  onChange={(e) => handleFilterChange('startDate', e.target.value)}
                  style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: '12px', fontWeight: 600, color: '#1e293b', fontFamily: 'inherit', cursor: 'pointer', padding: 0 }}
                />
              </div>
              <div style={{ width: '1px', height: '20px', background: '#e2e8f0' }} />
              <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1, gap: '1px' }}>
                <span style={{ fontSize: '9px', fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', color: '#94a3b8' }}>To</span>
                <input
                  type="date"
                  value={filters.endDate}
                  onChange={(e) => handleFilterChange('endDate', e.target.value)}
                  style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: '12px', fontWeight: 600, color: '#1e293b', fontFamily: 'inherit', cursor: 'pointer', padding: 0 }}
                />
              </div>
              {(filters.startDate || filters.endDate) && (
                <button
                  type="button"
                  onClick={() => { handleFilterChange('startDate', ''); handleFilterChange('endDate', ''); }}
                  title="Clear date range"
                  style={{ border: 'none', background: '#dbeafe', color: '#2563eb', width: '16px', height: '16px', borderRadius: '50%', cursor: 'pointer', fontSize: '11px', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                >
                  ×
                </button>
              )}
            </div>

            <select
              className="sel"
              style={{ width: '120px', padding: '6px', fontSize: '12px', border: '1px solid #d1d5db', borderRadius: '4px' }}
              value={filters.status}
              onChange={(e) => handleFilterChange('status', e.target.value)}
            >
              <option value="">All Status</option>
              <option value="balance">With Balance</option>
              <option value="cleared">Fully Paid</option>
            </select>
          </div>

          <select
            value={filters.natureSignature}
            onChange={(e) => handleFilterChange('natureSignature', e.target.value)}
            style={{
              fontSize: '12px',
              padding: '6px 12px',
              cursor: 'pointer',
              fontWeight: 500,
              borderRadius: '4px',
              border: '1px solid',
              borderColor: filters.natureSignature ? '#2563eb' : '#d1d5db',
              background: filters.natureSignature ? '#eff6ff' : '#fff',
              color: filters.natureSignature ? '#2563eb' : '#374151',
              transition: 'all 0.2s ease'
            }}
          >
            <option value="">All Sheet</option>
            <option value="all">All Nature Signature</option>
            <option value="pending">✏️ Pending conversion</option>
            <option value="converted">✅ Fully converted</option>
          </select>
        </div>

        {/* Dynamic Table Content Renderer */}
        <div style={{ padding: '0px', maxWidth: '100%', overflowX: 'auto' }}>
          {loading ? (
            <div style={{ padding: '30px', textAlign: 'center', color: '#6b7280', fontSize: '13px' }}>⏳ Fetching records...</div>
          ) : accountTab === 'multitag' ? (
            multiTagLeads.length === 0 ? (
              <div style={{ padding: '30px', textAlign: 'center', color: '#9ca3af', fontSize: '13px' }}>No leads with more than one architect tag.</div>
            ) : (
              <div>
                <div style={{ padding: '12px 16px', fontSize: '13px', color: '#4c1d95', background: '#f5f3ff', borderBottom: '1px solid #ddd6fe' }}>
                  {new Set(multiTagLeads.flatMap(lead => lead.tags.map(tag => tag.id))).size} architect IDs are tagged across {multiTagLeads.length} lead(s).
                </div>
                <table style={{ width: '100%', minWidth: '1000px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left', tableLayout: 'fixed' }}>
                  <thead>
                    <tr style={{ background: '#f3f4f6', borderBottom: '2px solid #e5e7eb' }}>
                      <th style={{ padding: '10px 12px', width: '50px', textAlign: 'center' }}>#</th>
                      <th style={{ padding: '10px 12px', width: '13%' }}>Lead ID</th>
                      <th style={{ padding: '10px 12px' }}>Architect Tags</th>
                      <th style={{ padding: '10px 12px', width: '22%' }}>Shown On This Page</th>
                      <th style={{ padding: '10px 12px', width: '9%', textAlign: 'right' }}>Sheets</th>
                      <th style={{ padding: '10px 12px', width: '12%', textAlign: 'right' }}>Payout</th>
                    </tr>
                  </thead>
                  <tbody>
                    {multiTagLeads.map((lead, index) => (
                      <tr key={lead.leadId} style={{ borderBottom: '1px solid #e5e7eb' }}>
                        <td style={{ padding: '10px 12px', textAlign: 'center', color: '#4b5563', fontWeight: 600 }}>{index + 1}</td>
                        <td style={{ padding: '10px 12px', fontWeight: 600, color: '#111827' }}>{lead.leadId}</td>
                        <td style={{ padding: '10px 12px', color: '#374151', overflowWrap: 'anywhere' }}>
                          {lead.tags.map(tag => (
                            <div key={tag.id}>{tag.id} · {tag.name}</div>
                          ))}
                        </td>
                        <td style={{ padding: '10px 12px', color: lead.primaryId ? '#166534' : '#92400e', fontSize: '12.5px' }}>
                          {lead.primaryId
                            ? `Pinned to ${lead.primaryId} only`
                            : 'Not pinned: counted under the first tag only'}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{lead.sheets.toFixed(1)}</td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151', whiteSpace: 'nowrap' }}>₹{lead.payout.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : accountTab === 'transferred' ? (
            transferredArchitects.length === 0 ? (
              <div style={{ padding: '30px', textAlign: 'center', color: '#9ca3af', fontSize: '13px' }}>No transferred leads found.</div>
            ) : (
              <table style={{ width: '100%', minWidth: '1000px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left', tableLayout: 'fixed' }}>
                <thead>
                  <tr style={{ background: '#f3f4f6', borderBottom: '2px solid #e5e7eb' }}>
                    <th style={{ padding: '10px 12px', width: '50px', textAlign: 'center' }}>#</th>
                    <th style={{ padding: '10px 12px', width: '17%' }}>Architect Name</th>
                    <th style={{ padding: '10px 12px', width: '11%' }}>Account Number</th>
                    <th style={{ padding: '10px 12px', width: '8%', textAlign: 'right' }}>Leads</th>
                    <th style={{ padding: '10px 12px', width: '9%', textAlign: 'right' }}>Sheets Moved</th>
                    <th style={{ padding: '10px 12px', width: '10%', textAlign: 'right' }}>Pool Payout Moved</th>
                    <th style={{ padding: '10px 12px', width: '15%' }}>Transferred To</th>
                    <th style={{ padding: '10px 12px' }}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {transferredArchitects.map((row, index) => (
                    <tr
                      key={row.uniqueKey}
                      onClick={() => fetchArchitectSummary(row.architect_name, 'transferred')}
                      style={{ borderBottom: '1px solid #e5e7eb', cursor: 'pointer' }}
                      className="hover-row"
                    >
                      <td style={{ padding: '10px 12px', textAlign: 'center', color: '#4b5563', fontWeight: 600 }}>{index + 1}</td>
                      <td style={{ padding: '10px 12px', fontWeight: 600, color: '#111827' }}>{getArchitectDisplayName(row.architect_name)}</td>
                      <td style={{ padding: '10px 12px', color: '#4b5563', fontWeight: 500, fontSize: '12.5px' }}>{row.architect_id}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{row.leads.size}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{row.sheets.toFixed(1)}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151', whiteSpace: 'nowrap' }}>₹{row.payout.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
                      <td style={{ padding: '10px 12px', color: '#4b5563', overflowWrap: 'anywhere' }}>{Array.from(row.destinations).join(', ')}</td>
                      <td style={{ padding: '10px 12px', color: row.removed ? '#b91c1c' : '#92400e', fontSize: '12.5px' }}>
                        {row.removed
                          ? `Removed from the list: all sheets (${row.sheets.toFixed(1)}) moved with ${row.leads.size} lead(s) to another architect in the Lead Master.`
                          : `Still listed: ${row.sheets.toFixed(1)} sheets from ${row.leads.size} lead(s) moved to another architect.`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : tabArchitects.length === 0 ? (
            <div style={{ padding: '30px', textAlign: 'center', color: '#9ca3af', fontSize: '13px' }}>No matches found.</div>
          ) : (
            <table style={{ width: '100%', minWidth: '1200px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left', tableLayout: 'fixed' }}>
              <thead>
                <tr style={{ background: '#f3f4f6', borderBottom: '2px solid #e5e7eb' }}>
                  <th style={{ padding: '10px 12px', width: '50px', textAlign: 'center' }}>Rank</th>
                  <th style={{ padding: '10px 12px', width: '19%' }}>Architect Name</th>
                  <th style={{ padding: '10px 12px', width: '11%' }}>Account Number</th>
                  <th style={{ padding: '10px 12px', width: '11%' }}>Mobile Number</th>
                  {/* <th style={{ padding: '10px 12px', width: '13%' }}>Lead ID</th> */}
                  <th style={{ padding: '10px 12px', width: '7%', textAlign: 'right' }}>
                    Sheets{(filters.startDate || filters.endDate) && (
                      <div style={{ fontSize: '9px', fontWeight: 500, color: '#2563eb', textTransform: 'none' }}>in period</div>
                    )}
                  </th>
                  <th style={{ padding: '10px 12px', width: '10%', textAlign: 'right' }}>
                    Pool Payout{(filters.startDate || filters.endDate) && (
                      <div style={{ fontSize: '9px', fontWeight: 500, color: '#2563eb', textTransform: 'none' }}>in period</div>
                    )}
                  </th>
                  <th style={{ padding: '10px 12px', width: '9%', textAlign: 'right' }}>Paid</th>
                  <th style={{ padding: '10px 12px', textAlign: 'left', width: '9%' }}>Branch</th>
                  <th style={{ padding: '10px 12px', width: '10%', textAlign: 'right' }}>Balance</th>
                  <th style={{ padding: '10px 12px', width: '12%', textAlign: 'center' }}>Eligibility Status</th>
                </tr>
              </thead>
              <tbody>
                {tabArchitects.map((row, index) => (
                  <tr 
                    key={row.uniqueKey} 
                    onClick={() => fetchArchitectSummary(row.architect_name)}
                    style={{ 
                      borderBottom: '1px solid #e5e7eb', 
                      background: row.isEligible ? 'transparent' : '#fff5f5',
                      cursor: 'pointer'
                    }}
                    className="hover-row"
                  >
                    <td style={{ padding: '10px 12px', fontWeight: 600, textAlign: 'center', color: index === 0 ? '#d97706' : '#4b5563' }}>
                      {index + 1}
                    </td>
                    
                    <td 
                      style={{ 
                        padding: '10px 12px', 
                        fontWeight: 600, 
                        whiteSpace: 'nowrap', 
                        overflow: 'hidden', 
                        textOverflow: 'ellipsis', 
                        color: '#111827',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }} 
                      title={`View sales summary for ${getArchitectDisplayName(row.architect_name)}`}
                    >
                      {row.hasNaturesSignature && (
                        <span 
                          style={{ 
                            color: '#2563eb', 
                            fontSize: '13px', 
                            background: '#eff6ff', 
                            padding: '2px 5px', 
                            borderRadius: '4px',
                            border: '1px solid #bfdbfe',
                            display: 'inline-flex',
                            alignItems: 'center'
                          }}
                          title="Contains active Nature's Signature products eligible for conversion"
                        >
                          ✏️
                        </span>
                      )}
                      {!row.hasNaturesSignature && row.hadNaturesSignature && (
                        <span
                          style={{
                            color: '#15803d',
                            fontSize: '13px',
                            background: '#f0fdf4',
                            padding: '2px 5px',
                            borderRadius: '4px',
                            border: '1px solid #bbf7d0',
                            display: 'inline-flex',
                            alignItems: 'center'
                          }}
                          title="Nature's Signature sheets fully converted"
                        >
                          ✅
                        </span>
                      )}
                      <span>{getArchitectDisplayName(row.architect_name)}</span>
                    </td>
                    
                    <td style={{ padding: '10px 12px', color: '#4b5563', fontWeight: '500', fontSize: '12.5px' }}>
                      {row.architect_id}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#4b5563', fontSize: '12px', overflowWrap: 'anywhere' }} title={row.architectMobiles.join(', ')}>
                      {row.architectMobiles.join(', ') || '—'}
                    </td>
                    {/* <td style={{ padding: '10px 12px', color: '#4b5563', fontSize: '12px', overflowWrap: 'anywhere' }} title={row.leadIds.join(', ')}>
                      {row.leadIds.join(', ') || '—'}
                    </td> */}
                    <td style={{ padding: '10px 12px', textAlign: 'right', color: '#374151' }}>{getBranchSheets(row).toFixed(1)}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 600, color: row.isEligible ? '#059669' : '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      ₹{getBranchPayout(row).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                    </td>
                    
                    <td style={{ padding: '10px 12px', textAlign: 'right', color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 500 }}>
                      ₹{row.credited_amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#4b5563', fontSize: '13px', overflowWrap: 'anywhere' }} title={(row.branches || []).join(', ')}>
                      {filters.branch || (row.branches || []).join(', ') || '—'}
                    </td>
                    <td style={{ 
                      padding: '10px 12px', textAlign: 'right', fontWeight: 600, color: row.balance_due > 0 ? '#b91c1c' : '#059669', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      ₹{row.balance_due.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      <select
                        value={row.isEligible ? 'eligible' : 'ineligible'}
                        onChange={(e) => handleEligibilitySelect(row, e.target.value)}
                        onClick={(e) => e.stopPropagation()} 
                        style={{
                          padding: '4px 6px', fontSize: '12px', fontWeight: 500, borderRadius: '4px', cursor: 'pointer',
                          border: '1px solid', borderColor: row.isEligible ? '#10b981' : '#ef4444',
                          background: row.isEligible ? '#ecfdf5' : '#fef2f2', color: row.isEligible ? '#047857' : '#b91c1c', maxWidth: '100%'
                        }}
                      >
                        <option value="eligible">Eligible</option>
                        <option value="ineligible">Blocked</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};

export default ArchitectAccounts;

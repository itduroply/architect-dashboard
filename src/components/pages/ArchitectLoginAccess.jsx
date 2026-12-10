import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../../lib/supbase';

// Every architect is blocked from login until an admin marks them eligible here.
// The flag lives in master_architect.login_eligible (default false). The branch of an
// architect is master_architect.dealer, the same field the Pan Architect screen shows.
const NO_BRANCH = '__none__';
const PAGE_SIZE = 100;
const WRITE_CHUNK = 200;

const COLUMNS = 'id, influencer_name, account_number, mobile_number, dealer, market_city, last_login, login_eligible';

const branchOf = (row) => String(row.dealer || '').trim() || NO_BRANCH;
const branchLabel = (key) => (key === NO_BRANCH ? 'No branch' : key);

const formatLastLogin = (value) => {
  if (!value) return 'Never';
  const text = String(value).replace(' ', 'T');
  const date = new Date(text.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

export default function ArchitectLoginAccess() {
  const location = useLocation();

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [columnMissing, setColumnMissing] = useState(false);
  const [notInMaster, setNotInMaster] = useState(0);
  const [accountsTotal, setAccountsTotal] = useState(0);

  const [branch, setBranch] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new Set());

  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null); // { ids, makeEligible, scopeLabel }
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });

  const showToast = (message, type = 'success') => {
    setToast({ show: true, message, type });
    setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 3500);
  };

  const fetchRows = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    setColumnMissing(false);
    try {
      // Supabase returns at most 1000 rows per request, so page through every read.
      const step = 1000;

      // 1. Architects Eligible on the Architect Accounts screen: the ledger holds an 'eligible' row with sheets.
      //    Ledger names look like "2604000311 | Name"; the number before the pipe is the account number.
      const accountIds = new Set();
      const ledgerIds = new Set();
      for (let from = 0; ; from += step) {
        const { data, error } = await supabase
          .from('commission_ledger')
          .select('architect_name, status, total_eligible_sheets')
          .order('claim_no')
          .range(from, from + step - 1);
        if (error) throw error;
        (data || []).forEach((r) => {
          if (Number(r.total_eligible_sheets || 0) <= 0) return;
          // One ledger name can carry several tags: "2504004363 | A, 2512000769 | B".
          // Each tag's account number counts, not only the first.
          String(r.architect_name || '')
            .split(/,\s*(?=\d+\s*\|)/)
            .map((tag) => tag.split('|')[0].trim())
            .filter(Boolean)
            .forEach((id) => {
              ledgerIds.add(id);
              if (String(r.status || '').toLowerCase() === 'eligible') accountIds.add(id);
            });
        });
        if (!data || data.length < step) break;
      }

      // 2. Their master_architect rows (this is where the login flag lives).
      let all = [];
      for (let from = 0; ; from += step) {
        const { data, error } = await supabase
          .from('master_architect')
          .select(COLUMNS)
          .order('id', { ascending: true })
          .range(from, from + step - 1);
        if (error) throw error;
        all = all.concat(data || []);
        if (!data || data.length < step) break;
      }
      const masterIds = new Set(all.map((r) => String(r.account_number || '').trim()));
      setNotInMaster(Array.from(accountIds).filter((id) => !masterIds.has(id)).length);
      setAccountsTotal(ledgerIds.size);
      setRows(
        all
          .filter((r) => accountIds.has(String(r.account_number || '').trim()))
          .map((r) => ({ ...r, login_eligible: r.login_eligible === true }))
      );
    } catch (err) {
      if (/login_eligible/i.test(err.message || '')) setColumnMissing(true);
      else setLoadError(err.message || 'Could not load architects.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchRows(); }, [fetchRows]);

  // Branch dropdown options with architect and eligible counts
  const branchStats = useMemo(() => {
    const map = {};
    rows.forEach((r) => {
      const key = branchOf(r);
      if (!map[key]) map[key] = { key, total: 0, eligible: 0 };
      map[key].total += 1;
      if (r.login_eligible) map[key].eligible += 1;
    });
    return Object.values(map).sort((a, b) => {
      if (a.key === NO_BRANCH) return 1;
      if (b.key === NO_BRANCH) return -1;
      return a.key.localeCompare(b.key);
    });
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (branch && branchOf(r) !== branch) return false;
      if (status === 'eligible' && !r.login_eligible) return false;
      if (status === 'blocked' && r.login_eligible) return false;
      if (!q) return true;
      return [r.influencer_name, r.account_number, r.mobile_number, r.market_city]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }, [rows, branch, status, search]);

  useEffect(() => { setPage(1); }, [branch, status, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const kpi = useMemo(() => {
    const eligible = rows.filter((r) => r.login_eligible).length;
    return { total: rows.length, eligible, blocked: rows.length - eligible };
  }, [rows]);

  const viewEligible = filtered.filter((r) => r.login_eligible).length;
  const pageAllSelected = pageRows.length > 0 && pageRows.every((r) => selected.has(r.id));

  const toggleSelect = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const togglePageSelect = () => setSelected((prev) => {
    const next = new Set(prev);
    if (pageAllSelected) pageRows.forEach((r) => next.delete(r.id));
    else pageRows.forEach((r) => next.add(r.id));
    return next;
  });

  const resolveOperatorName = () =>
    location.state?.userProfile?.name || localStorage.getItem('user_name') || localStorage.getItem('user_role') || 'Admin';

  const applyChange = async ({ ids, makeEligible, scopeLabel }) => {
    if (ids.length === 0) return;
    setSaving(true);
    const operator = resolveOperatorName();
    const stamp = new Date().toISOString();
    try {
      for (let i = 0; i < ids.length; i += WRITE_CHUNK) {
        const { error } = await supabase
          .from('master_architect')
          .update({ login_eligible: makeEligible, login_eligible_by: operator, login_eligible_at: stamp })
          .in('id', ids.slice(i, i + WRITE_CHUNK));
        if (error) throw error;
      }
      const idSet = new Set(ids);
      setRows((prev) => prev.map((r) => (idSet.has(r.id) ? { ...r, login_eligible: makeEligible } : r)));
      setSelected(new Set());

      const word = makeEligible ? 'eligible' : 'blocked';
      showToast(`${ids.length} architect${ids.length === 1 ? '' : 's'} marked ${word} for login.`);
      try {
        await supabase.from('user_activity_logs').insert({
          user_id: localStorage.getItem('auth_uid'),
          user_role: localStorage.getItem('user_role') || 'User',
          action_type: makeEligible ? 'ARCHITECT_LOGIN_ELIGIBLE' : 'ARCHITECT_LOGIN_BLOCKED',
          description: `${operator} marked ${ids.length} architect(s) ${word} for login (${scopeLabel}).`,
        });
      } catch (logErr) {
        console.error('Activity log failed:', logErr.message);
      }
    } catch (err) {
      // Reload so the table shows what the database actually holds after a partial save.
      showToast(`Update failed: ${err.message}`, 'error');
      fetchRows();
    } finally {
      setSaving(false);
      setConfirm(null);
    }
  };

  const toggleOne = (row) => applyChange({
    ids: [row.id],
    makeEligible: !row.login_eligible,
    scopeLabel: `${row.account_number || row.id}`,
  });

  const askBulk = (ids, makeEligible, scopeLabel) => {
    if (ids.length === 0) return;
    setConfirm({ ids, makeEligible, scopeLabel });
  };

  const viewScopeLabel = `${branch ? branchLabel(branch) : 'All branches'}${status ? `, ${status}` : ''}${search.trim() ? `, search "${search.trim()}"` : ''}`;
  const selectedIds = Array.from(selected);

  return (
    <div className="ala-page">
      <style>{`
        .ala-page { color: #1a1510; max-width: 1400px; }
        .ala-hero { background: linear-gradient(135deg, #2f1e11 0%, #3a2614 100%); border-radius: 16px; padding: 22px 30px; display: flex; flex-wrap: wrap; gap: 24px; align-items: center; justify-content: space-between; box-shadow: 0 8px 24px rgba(47,30,17,.22); border-bottom: 3px solid #b89018; }
        .ala-hero h1 { margin: 0; font-size: 24px; font-weight: 700; color: #f5ead2; letter-spacing: .01em; }
        .ala-hero p { margin: 0; font-size: 13px; color: #cdb98f; max-width: 520px; line-height: 1.5; }
        .ala-hero-num { text-align: right; }
        .ala-hero-num b { display: block; font-size: 40px; line-height: 1; color: #d9b877; font-variant-numeric: tabular-nums; }
        .ala-hero-num span { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #cdb98f; }
        .ala-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; margin: 16px 0; }
        .ala-kpi { background: #fff; border: 1px solid #e0d8c5; border-left: 4px solid var(--accent, #9a7808); border-radius: 14px; padding: 14px 18px; box-shadow: 0 2px 10px rgba(80,60,10,.07); }
        .ala-kpi small { display: block; margin-bottom: 4px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: #8a8070; }
        .ala-kpi strong { font-size: 26px; line-height: 1.1; font-variant-numeric: tabular-nums; }
        .ala-bar { background: #fff; border: 1px solid #e0d8c5; border-radius: 14px; padding: 14px 16px; display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; box-shadow: 0 2px 10px rgba(80,60,10,.06); }
        .ala-field { display: flex; flex-direction: column; gap: 5px; }
        .ala-field label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: #8a8070; }
        .ala-field select, .ala-field input { height: 38px; border: 1px solid #c8b880; border-radius: 9px; padding: 0 12px; background: #fbf8f2; color: #1a1510; font-size: 13px; min-width: 190px; }
        .ala-field input { min-width: 240px; }
        .ala-field select:focus, .ala-field input:focus { outline: 2px solid rgba(154,120,8,.35); }
        .ala-actions { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; padding-top: 12px; margin-top: 2px; border-top: 1px dashed #e0d8c5; }
        .ala-btn { height: 38px; padding: 0 16px; border-radius: 9px; border: 1px solid #c8b880; background: #fff; color: #5a430a; font-size: 12.5px; font-weight: 600; cursor: pointer; }
        .ala-btn:hover:not(:disabled) { background: #fbf4e0; }
        .ala-btn.primary { background: linear-gradient(135deg, #b89018, #9a7808); border-color: #9a7808; color: #fff; }
        .ala-btn.primary:hover:not(:disabled) { background: linear-gradient(135deg, #c49e38, #a98410); }
        .ala-btn.danger { border-color: #e2b4b4; color: #b82020; }
        .ala-btn.danger:hover:not(:disabled) { background: #fdf0f0; }
        .ala-btn:disabled { opacity: .5; cursor: not-allowed; }
        .ala-note { font-size: 12px; color: #8a8070; margin: 10px 2px 8px; }
        .ala-tablebox { background: #fff; border: 1px solid #e0d8c5; border-radius: 14px; overflow: auto; max-height: 62vh; box-shadow: 0 2px 10px rgba(80,60,10,.06); }
        .ala-table { width: 100%; min-width: 980px; border-collapse: separate; border-spacing: 0 6px; padding: 0 10px; }
        .ala-table th { position: sticky; top: 0; z-index: 2; background: #f5efe0; text-align: left; padding: 12px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: #5a430a; white-space: nowrap; border-bottom: 2px solid #d9b877; }
        .ala-table td { padding: 11px 12px; font-size: 13px; background: #fbf8f2; border-top: 1px solid #efe8d6; border-bottom: 1px solid #efe8d6; white-space: nowrap; }
        .ala-table td:first-child { border-left: 1px solid #efe8d6; border-radius: 10px 0 0 10px; }
        .ala-table td:last-child { border-right: 1px solid #efe8d6; border-radius: 0 10px 10px 0; }
        .ala-table tr.row:hover td { background: #f5eed9; }
        .ala-mono { font-variant-numeric: tabular-nums; }
        .ala-pill { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 700; }
        .ala-pill.on { background: #e6f4ea; color: #1a7a44; }
        .ala-pill.off { background: #fce8e6; color: #b82020; }
        .ala-switch { width: 42px; height: 24px; border-radius: 999px; border: none; background: #cfc6b0; position: relative; cursor: pointer; transition: background .2s; }
        .ala-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform .2s; box-shadow: 0 1px 3px rgba(0,0,0,.25); }
        .ala-switch.on { background: #1a7a44; }
        .ala-switch.on::after { transform: translateX(18px); }
        .ala-switch:disabled { opacity: .5; cursor: not-allowed; }
        .ala-pager { display: flex; gap: 10px; align-items: center; justify-content: flex-end; margin-top: 12px; font-size: 12.5px; color: #4a4030; }
        .ala-empty { padding: 40px; text-align: center; color: #8a8070; font-size: 14px; }
        .ala-banner { background: #fff7e0; border: 1px solid #e6cf85; border-radius: 12px; padding: 16px 18px; margin: 16px 0; font-size: 13.5px; line-height: 1.55; color: #5a430a; }
        .ala-banner.err { background: #fdf0f0; border-color: #e2b4b4; color: #8a1c1c; }
        .ala-overlay { position: fixed; inset: 0; background: rgba(26,21,16,.55); display: grid; place-items: center; z-index: 9998; }
        .ala-modal { background: #fff; border-radius: 16px; padding: 24px 26px; width: min(460px, 92vw); box-shadow: 0 24px 60px rgba(0,0,0,.35); }
        .ala-modal h3 { margin: 0 0 10px; font-size: 17px; }
        .ala-modal p { margin: 0 0 18px; font-size: 13.5px; color: #4a4030; line-height: 1.55; }
        .ala-modal-btns { display: flex; gap: 10px; justify-content: flex-end; }
        .ala-toast { position: fixed; top: 24px; right: 24px; z-index: 9999; padding: 13px 18px; border-radius: 10px; font-size: 13px; font-weight: 500; color: #fff; box-shadow: 0 12px 30px rgba(0,0,0,.3); transition: all .3s; }
        .ala-toast.success { background: #1a7a44; }
        .ala-toast.error { background: #b82020; }
      `}</style>

      <div className={`ala-toast ${toast.type}`} style={{ opacity: toast.show ? 1 : 0, transform: toast.show ? 'translateY(0)' : 'translateY(-80px)', pointerEvents: 'none' }}>
        {toast.message}
      </div>

      {columnMissing && (
        <div className="ala-banner">
          The login access column is not in the database yet. Run
          {' '}<b>supabase/migrations/20261130_add_master_architect_login_eligible.sql</b>{' '}
          in the Supabase SQL editor, then reload this page.
        </div>
      )}
      {loadError && <div className="ala-banner err">Could not load architects: {loadError}</div>}

      {!columnMissing && !loadError && (
        <>
          <div className="ala-kpis">
            <div className="ala-kpi" style={{ '--accent': '#9a7808' }}><div><small>Accounts-eligible architects</small><strong>{kpi.total}</strong></div></div>
            <div className="ala-kpi" style={{ '--accent': '#1a7a44' }}><div><small>Eligible to log in</small><strong style={{ color: '#1a7a44' }}>{kpi.eligible}</strong></div></div>
            <div className="ala-kpi" style={{ '--accent': '#b82020' }}><div><small>Blocked</small><strong style={{ color: '#b82020' }}>{kpi.blocked}</strong></div></div>
            <div className="ala-kpi" style={{ '--accent': '#5a430a' }}><div><small>Branches</small><strong>{branchStats.filter((b) => b.key !== NO_BRANCH).length}</strong></div></div>
          </div>

          <div className="ala-bar">
            <div className="ala-field">
              <label htmlFor="ala-branch">Branch</label>
              <select id="ala-branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">All branches ({rows.length})</option>
                {branchStats.map((b) => (
                  <option key={b.key} value={b.key}>{branchLabel(b.key)} — {b.eligible}/{b.total} eligible</option>
                ))}
              </select>
            </div>
            <div className="ala-field">
              <label htmlFor="ala-status">Login status</label>
              <select id="ala-status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="eligible">Eligible</option>
                <option value="blocked">Blocked</option>
              </select>
            </div>
            <div className="ala-field">
              <label htmlFor="ala-search">Search</label>
              <input id="ala-search" placeholder="Name, account number, mobile, city" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="ala-actions">
              <button className="ala-btn primary" disabled={saving || selectedIds.length === 0}
                onClick={() => askBulk(selectedIds, true, `${selectedIds.length} selected`)}>
                Make selected eligible ({selectedIds.length})
              </button>
              <button className="ala-btn danger" disabled={saving || selectedIds.length === 0}
                onClick={() => askBulk(selectedIds, false, `${selectedIds.length} selected`)}>
                Block selected
              </button>
              <button className="ala-btn primary" disabled={saving || filtered.length === 0 || viewEligible === filtered.length}
                onClick={() => askBulk(filtered.filter((r) => !r.login_eligible).map((r) => r.id), true, viewScopeLabel)}>
                Make all {branch ? branchLabel(branch) : 'listed'} eligible
              </button>
              <button className="ala-btn danger" disabled={saving || viewEligible === 0}
                onClick={() => askBulk(filtered.filter((r) => r.login_eligible).map((r) => r.id), false, viewScopeLabel)}>
                Block all {branch ? branchLabel(branch) : 'listed'}
              </button>
            </div>
          </div>

          {notInMaster > 0 && (
            <div className="ala-note">
              {notInMaster} architect{notInMaster === 1 ? '' : 's'} eligible on Accounts {notInMaster === 1 ? 'is' : 'are'} not in Master Architect, so {notInMaster === 1 ? 'it' : 'they'} cannot be listed here. Accounts has {accountsTotal} architects with sheets in total.
            </div>
          )}
          <div className="ala-note">
            Showing {filtered.length} architect{filtered.length === 1 ? '' : 's'} · {viewEligible} eligible, {filtered.length - viewEligible} blocked
          </div>

          <div className="ala-tablebox">
            {loading ? (
              <div className="ala-empty">Loading architects…</div>
            ) : pageRows.length === 0 ? (
              <div className="ala-empty">No architects match these filters.</div>
            ) : (
              <table className="ala-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}><input type="checkbox" checked={pageAllSelected} onChange={togglePageSelect} aria-label="Select this page" /></th>
                    <th>Account No.</th>
                    <th>Architect</th>
                    <th>Branch</th>
                    <th>City</th>
                    <th>Mobile</th>
                    <th>Last login</th>
                    <th>Login</th>
                    <th>Eligible</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => (
                    <tr className="row" key={r.id}>
                      <td><input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleSelect(r.id)} aria-label={`Select ${r.influencer_name}`} /></td>
                      <td className="ala-mono">{r.account_number || '—'}</td>
                      <td style={{ fontWeight: 600 }}>{r.influencer_name || '—'}</td>
                      <td>{branchLabel(branchOf(r))}</td>
                      <td>{r.market_city || '—'}</td>
                      <td className="ala-mono">{r.mobile_number || '—'}</td>
                      <td>{formatLastLogin(r.last_login)}</td>
                      <td><span className={`ala-pill ${r.login_eligible ? 'on' : 'off'}`}>{r.login_eligible ? 'Eligible' : 'Blocked'}</span></td>
                      <td>
                        <button className={`ala-switch ${r.login_eligible ? 'on' : ''}`} disabled={saving}
                          onClick={() => toggleOne(r)} aria-label={r.login_eligible ? 'Block login' : 'Make eligible for login'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="ala-pager">
            <button className="ala-btn" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span>Page {page} of {totalPages}</span>
            <button className="ala-btn" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        </>
      )}

      {confirm && (
        <div className="ala-overlay" onClick={() => !saving && setConfirm(null)}>
          <div className="ala-modal" onClick={(e) => e.stopPropagation()}>
            <h3>{confirm.makeEligible ? 'Make eligible for login?' : 'Block login?'}</h3>
            <p>
              {confirm.ids.length} architect{confirm.ids.length === 1 ? '' : 's'} ({confirm.scopeLabel}) will be
              {confirm.makeEligible ? ' able to log in.' : ' blocked from login.'}
            </p>
            <div className="ala-modal-btns">
              <button className="ala-btn" disabled={saving} onClick={() => setConfirm(null)}>Cancel</button>
              <button className={`ala-btn ${confirm.makeEligible ? 'primary' : 'danger'}`} disabled={saving} onClick={() => applyChange(confirm)}>
                {saving ? 'Saving…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

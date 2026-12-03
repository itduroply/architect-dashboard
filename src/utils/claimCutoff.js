// Architects of these branches see only claims made on or after the cutoff
// date on their own dashboard. Keep this list the same as the architect
// dashboard (duroply-architect-dashboard/src/utils/claimCutoff.js).
export const CLAIM_CUTOFF_DATE = '2026-09-01';
export const CLAIM_CUTOFF_LABEL = '01 Sep 2026';

const normalizeBranch = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const CUTOFF_BRANCHES = new Set(
  ['Tamilnadu', 'North Karnataka', 'Central UP', 'East UP', 'Telangana', 'Punjab'].map(normalizeBranch)
);

export const isCutoffBranch = (branchName) => CUTOFF_BRANCHES.has(normalizeBranch(branchName));

// Architects who always see their actual data. Keep the same as the
// architect dashboard: Vinod Sharma and Shubham Gupta (Central U.P.).
export const CUTOFF_EXEMPT_ACCOUNTS = ['2512002042', '2601000583'];
export const isCutoffExempt = (accountNumber) =>
  CUTOFF_EXEMPT_ACCOUNTS.includes(String(accountNumber || '').trim());

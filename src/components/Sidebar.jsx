// Sidebar.jsx

import React, { useMemo, useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supbase'; // Ensure this matches your supabase client instance path
import {
  LayoutDashboard, Users, Database, History, FileSearch, CircleHelp, KeyRound,
  Wallet, Building2, Globe, HandCoins, CreditCard, Link2, TriangleAlert, Coins, Receipt, Lock
} from 'lucide-react';

export default function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();

  // State to hold the dynamic database profile records
  const [profileData, setProfileData] = useState({
    name: 'Loading...',
    role: 'Please wait...',
    username: '',
    mobile: '',
    branch: '',
    status: '',
    allowed_permissions: []
  });

  // Fetch complete profile context details from Supabase on mount
  useEffect(() => {
    async function fetchSidebarProfile() {
      try {
        const publicUserId = localStorage.getItem('public_user_id');
        if (!publicUserId) return;

        const { data, error } = await supabase
          .from('users_profile')
          .select('id, name, role, username, mobile, branch, status, allowed_permissions')
          .eq('id', publicUserId)
          .maybeSingle();

        if (error) throw error;
        if (data) {
          setProfileData({
            ...data,
            allowed_permissions: data.allowed_permissions || []
          });
        }
      } catch (err) {
        console.error('Error loading sidebar profile metadata:', err.message);
        setProfileData(prev => ({
          ...prev,
          name: 'System User',
          role: localStorage.getItem('user_role') || 'User',
          allowed_permissions: []
        }));
      }
    }

    fetchSidebarProfile();
  }, []);

  // 🔐 Role & Permission Checking
  const userRole = (profileData.role || '').toLowerCase();
  const isAdmin = userRole === 'admin' || userRole === 'administrator';
  const isViewer = userRole === 'viewer'; 

  // Helper function to check if a menu item should be visible
  const hasAccess = (itemKey) => {
    if (isAdmin) return true; // Admins always see everything
    return Array.isArray(profileData.allowed_permissions) && profileData.allowed_permissions.includes(itemKey);
  };

  const activeTab = useMemo(() => {
    const p = location.pathname;
    if (p.includes('/dashboard')) return 'dashboard';
    if (p.includes('/users')) return 'users';
    if (p.includes('/master')) return 'master';
    if (p.includes('/payment-history')) return 'payment-history';
    if (p.includes('/history')) return 'history';
    if (p.includes('/accounts')) return 'accounts';
    if (p.includes('/no-influencer')) return 'no-influencer';
    if (p.includes('/remittance')) return 'remittance';
    if (p.includes('/claims')) return 'claims';
    if (p.includes('/sheet-gap')) return 'sheet-gap';
    if (p.includes('/pan-architect')) return 'pan-architect';
    if (p.includes('/login-access')) return 'login-access';
    if (p.includes('/commission')) return 'commission'; 
    if (p.includes('/payout')) return 'payout'; 
    if (p.includes('/profile')) return 'profile';
    if (p.includes('/full')) return 'full';
    if (p.includes('/query')) return 'query';
    return 'dashboard';
  }, [location.pathname]);

  const handleNavigation = (viewId) => {
    const map = {
      dashboard: '/app/dashboard',
      users: '/app/users',
      history: '/app/history',
      accounts: '/app/accounts',
      'no-influencer': '/app/no-influencer',
      remittance: '/app/remittance',
      claims: '/app/claims',
      'sheet-gap': '/app/sheet-gap',
      'pan-architect': '/app/pan-architect',
      'login-access': '/app/login-access',
      profile: '/app/profile',
      master: '/app/master',
      payout: '/app/payout',
      commission: '/app/commission',
      'payment-history': '/app/payment-history',
      full: '/app/full',
      query: '/app/query'
    };

    const path = map[viewId] || '/app/dashboard';

    navigate(path, { 
      state: { 
        userProfile: profileData 
      } 
    });
  };

  const getNavItemClass = (viewId) => {
    return `sb-item ${activeTab === viewId ? 'active' : ''}`;
  };

  // Menu structure: one group per sidebar section, each item gated by hasAccess
  const NAV_GROUPS = [
    { id: 'main', label: 'Main', items: [
      { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
    ] },
    { id: 'admin', label: 'Admin Panel', items: [
      { id: 'users', label: 'User Management', Icon: Users },
      { id: 'master', label: 'Master Config', Icon: Database },
      { id: 'history', label: 'Upload History', Icon: History },
      { id: 'full', label: 'Complete Data Access', Icon: FileSearch },
    ] },
    { id: 'query', label: 'Query Section', items: [
      { id: 'query', label: 'Get Query', Icon: CircleHelp },
    ] },
    { id: 'login', label: 'Architect Login', items: [
      { id: 'login-access', label: 'Architect Login Access', Icon: KeyRound },
    ] },
    { id: 'accounts', label: 'Accounts', items: [
      { id: 'accounts', label: 'Architect Accounts', Icon: Wallet },
      { id: 'no-influencer', label: 'Architect-Only Sites', Icon: Building2 },
      { id: 'pan-architect', label: 'Pan Architect', Icon: Globe },
      { id: 'payout', label: 'Payout Request', Icon: HandCoins },
      { id: 'remittance', label: 'Remittance Entry', Icon: CreditCard },
      { id: 'claims', label: 'Claim Processor', Icon: Link2 },
      { id: 'sheet-gap', label: 'Architect Uncounted Sheets', Icon: TriangleAlert },
      { id: 'commission', label: 'Qualified Architect Split', Icon: Coins },
      { id: 'payment-history', label: 'Payment History', Icon: Receipt },
    ] },
  ];

  return (
    <nav id="sidebar">

      {/* BRANDING LOGO */}
      <div className="sb-logo">
        <div className="sb-wordmark">DUROPLY<sup>®</sup></div>
      </div>

      {/* NAVIGATION SCROLLER */}
      <div className="sb-nav-scroller">
        {NAV_GROUPS.map((group) => {
          const visible = group.items.filter((item) => hasAccess(item.id));
          if (visible.length === 0) return null;
          return (
            <React.Fragment key={group.id}>
              <div className="sb-section">{group.label}</div>
              {visible.map(({ id, label, Icon }) => (
                <div
                  key={id}
                  className={getNavItemClass(id)}
                  id={`nav-${id}`}
                  onClick={() => handleNavigation(id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleNavigation(id); } }}
                  role="button"
                  tabIndex={0}
                >
                  <Icon className="sb-icon" size={18} strokeWidth={1.8} />
                  <span className="sb-label">{label}</span>
                </div>
              ))}
            </React.Fragment>
          );
        })}

        {/* VIEWER NOTICE SECTION */}
        {isViewer && (
          <div className="sb-note">
            <Lock size={12} strokeWidth={2} /> Custom permissions active
          </div>
        )}
      </div>
    </nav>
  );
}

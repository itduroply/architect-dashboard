import React, { useState, useEffect, useRef } from 'react';

import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supbase';
import { Menu, Search, Bell, ChevronDown, UserRound, LogOut } from 'lucide-react';

export default function Topbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [profile, setProfile] = useState({ name: '', role: '' });
  const menuRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();

  // Load the signed-in user's name and role for the profile icon
  useEffect(() => {
    async function fetchProfile() {
      try {
        const publicUserId = localStorage.getItem('public_user_id');
        if (!publicUserId) return;
        const { data, error } = await supabase
          .from('users_profile')
          .select('name, role')
          .eq('id', publicUserId)
          .maybeSingle();
        if (error) throw error;
        if (data) setProfile({ name: data.name || '', role: data.role || '' });
      } catch (err) {
        console.error('Error loading topbar profile:', err.message);
        setProfile({ name: 'System User', role: localStorage.getItem('user_role') || 'User' });
      }
    }
    fetchProfile();
  }, []);

  // Close the profile menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const handleLogout = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (err) {
      console.error('Logout Exception:', err.message);
    } finally {
      localStorage.removeItem('user_role');
      localStorage.removeItem('public_user_id');
      localStorage.removeItem('auth_uid');
      navigate('/', { replace: true });
    }
  };

  const title = (() => {
    const p = location.pathname;
    if (p.includes('/dashboard')) return 'Dashboard';
    if (p.includes('/users')) return 'User Management';
    if (p.includes('/master')) return 'Master Config';
    if (p.includes('/payment-history')) return 'Payment History';
    if (p.includes('/history')) return 'Upload History';
    if (p.includes('/accounts')) return 'Architect Accounts';
    if (p.includes('/no-influencer')) return 'Architect-Only Sites';
    if (p.includes('/login-access')) return 'Architect Login Access';
    if (p.includes('/remittance')) return 'Remittance Entry';
    if (p.includes('/claims')) return 'Claim Processor';
    if (p.includes('/payout')) return 'Payout Request';
    if (p.includes('/profile')) return 'My Profile';
    return 'Dashboard';
  })();

  const avatarLetter = (profile.name || 'U').trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('');

  return (
    <header id="topbar">
      <button
        type="button"
        className="tb-toggle"
        title="Toggle sidebar"
        aria-label="Toggle sidebar"
        onClick={() => document.body.classList.toggle('sb-collapsed')}
      >
        <Menu size={20} strokeWidth={2} />
      </button>
      <div className="tb-divider" />
      <div id="topbarTitle">{title}</div>

      {/* Search and bell are visual only for now */}
      <label className="tb-search">
        <Search size={18} strokeWidth={1.8} />
        <input type="text" placeholder="Search here..." aria-label="Search" />
      </label>
      <button type="button" className="tb-bell" title="Notifications" aria-label="Notifications">
        <Bell size={21} strokeWidth={1.8} />
      </button>

      {/* PROFILE + MENU */}
      <div className="tb-profile" ref={menuRef}>
        <button
          type="button"
          className="tb-user"
          title={profile.name || 'Profile'}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          <span className="tb-avatar">{avatarLetter}</span>
          <span className="tb-user-name">{profile.name || 'User'}</span>
          <ChevronDown className="tb-chevron" size={18} strokeWidth={2} />
        </button>

        {menuOpen && (
          <div className="tb-menu" role="menu">
            <div className="tb-menu-head">
              <div className="tb-menu-name">{profile.name || 'User'}</div>
              <div className="tb-menu-role">{profile.role}</div>
            </div>
            <button
              type="button"
              className="tb-menu-item"
              role="menuitem"
              onClick={() => { setMenuOpen(false); navigate('/app/profile'); }}
            >
              <UserRound size={16} strokeWidth={1.8} /> My Profile
            </button>
            <button
              type="button"
              className="tb-menu-item tb-menu-logout"
              role="menuitem"
              onClick={handleLogout}
            >
              <LogOut size={16} strokeWidth={1.8} /> Sign Out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

import React, { createContext, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import TopNav from './TopNav';
import { lichessPilotEnabled, ONLINE_PATH } from '../online/lichessPilot';
import WorkspaceIcon from './WorkspaceIcon';
import logo from '../assets/chessdrillslogo.png';
import './WorkspaceShell.css';

export const WorkspaceContext = createContext(null);

const navigation = [
  { label: 'Home', icon: 'home', to: '/home' },
  { label: 'Game Review', icon: 'review', to: '/my-games', mode: 'review' },
  { label: 'Training', icon: 'puzzles', to: '/training' },
  { label: 'Openings', icon: 'openings', to: '/openings/library' },
  { label: 'Notation Practice', icon: 'notation', to: '/practice' },
  { label: 'Play vs Computer', icon: 'computer', to: '/my-games?mode=play', mode: 'play', secondary: true },
  { label: 'Leaderboards', icon: 'trophy', to: '/leaderboards' },
];

export default function WorkspaceShell({ children }) {
  const location = useLocation();
  const pathname = location.pathname.replace(/\/+$/, '') || '/';
  const { user, membershipActive, hasPaidMembership } = useAuth();
  const [expanded, setExpanded] = useState(() => {
    try { return localStorage.getItem('chessdrills.sidebar.expanded') !== 'false'; } catch (_) { return true; }
  });
  const [mobile, setMobile] = useState(() => window.innerWidth < 1024);
  const [open, setOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState('review');
  const drawer = useRef(null);
  const toggle = useRef(null);
  const landing = pathname === '/';
  const viewingMembership = pathname === '/about' || (pathname === '/profile' && location.hash === '#membership');
  const reviewing = ['/my-games', '/review'].includes(pathname);
  const trainingMode = pathname === '/training' ? new URLSearchParams(location.search).get('mode') : null;
  const training = trainingMode === 'patterns' || trainingMode === 'vision' || (trainingMode === 'mistakes' && Boolean(user && membershipActive));
  const pilot = lichessPilotEnabled();
  const onlinePlaying = pilot && pathname === ONLINE_PATH;
  const computerPlaying = pilot && reviewing && new URLSearchParams(location.search).get('mode') === 'play';
  const boardWorkspace = onlinePlaying || reviewing || training || pathname === '/practice' || pathname === '/openings' || pathname === '/demo';
  const activeMode = reviewMode;
  const items = pilot ? navigation.map(item => item.mode === 'play'
    ? { ...item, label: 'Play Chess', to: ONLINE_PATH, mode: undefined } : item) : navigation;

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)');
    const update = () => { setMobile(media.matches); setOpen(false); };
    media.addListener(update);
    const updateMode = (event) => setReviewMode(event.detail);
    window.addEventListener('chessdrills:review-mode', updateMode);
    return () => { media.removeListener(update); window.removeEventListener('chessdrills:review-mode', updateMode); };
  }, []);

  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);

  useEffect(() => {
    if (!boardWorkspace || window.innerWidth < 1101) return undefined;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [boardWorkspace, pathname, trainingMode]);

  useEffect(() => {
    // Existing trainers listen for resize; recalculate after the rail changes width.
    const frame = window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => window.cancelAnimationFrame(frame);
  }, [expanded]);

  useEffect(() => {
    if (!open || !mobile) return undefined;
    const previous = document.activeElement;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = () => Array.from(drawer.current.querySelectorAll('a, button'));
    focusable()[0].focus();
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = oldOverflow;
      document.removeEventListener('keydown', onKey);
      if (previous && previous.focus) previous.focus({ preventScroll: true });
    };
  }, [open, mobile]);

  const selected = (item) => pilot && item.to === ONLINE_PATH ? onlinePlaying || computerPlaying
    : computerPlaying ? false : item.mode
    ? reviewing && activeMode === item.mode
    : item.to === '/openings/library' ? pathname.startsWith('/openings') || pathname === '/demo'
      : pathname === item.to;
  const toggleExpanded = () => {
    setExpanded((value) => {
      try { localStorage.setItem('chessdrills.sidebar.expanded', String(!value)); } catch (_) {}
      return !value;
    });
  };

  return (
    <WorkspaceContext.Provider value={{ toggle, openMenu: () => setOpen(true) }}>
      <div className={`workspace-shell ${expanded ? 'is-expanded' : 'is-collapsed'} ${landing ? 'is-landing' : ''} ${boardWorkspace ? 'is-board-workspace' : ''}`}>
        <a className="workspace-skip" href="#workspace-content">Skip to content</a>
        {open && mobile && <button className="workspace-scrim" tabIndex={-1} aria-label="Close navigation" onClick={() => setOpen(false)} />}
        {!landing && (!mobile || open) && <aside ref={drawer} className={`workspace-rail ${open ? 'is-open' : ''}`} role={mobile ? 'dialog' : undefined} aria-modal={mobile ? 'true' : undefined} aria-label="Main navigation">
          <div className="workspace-brand">
            <Link to={user ? '/home' : '/'} aria-label="ChessDrills home" title="ChessDrills home"><img src={logo} alt="ChessDrills" /></Link>
            {mobile && <button type="button" className="workspace-icon-button" aria-label="Close menu" onClick={() => setOpen(false)}><WorkspaceIcon name="close" /></button>}
          </div>
          <nav aria-label="Training">
            {items.map((item) => <Link key={item.label} to={item.to} className={`workspace-nav-link ${selected(item) ? 'is-active' : ''} ${item.secondary ? 'starts-group' : ''}`} aria-current={selected(item) ? 'page' : undefined} title={item.label} onClick={() => setOpen(false)}>
              <WorkspaceIcon name={item.icon} /><span>{item.label}</span>
            </Link>)}
            <a className="workspace-nav-link" href="/guides/" title="Guides"><WorkspaceIcon name="guide" /><span>Guides</span></a>
          </nav>
          <div className="workspace-rail-bottom">
            <Link to={user ? '/profile' : '/signup'} className={`workspace-nav-link ${pathname === '/profile' && !viewingMembership ? 'is-active' : ''}`} title={user ? 'Profile' : 'Create account'}><WorkspaceIcon name="profile" /><span>{user ? 'Profile' : 'Create account'}</span></Link>
            <Link to={hasPaidMembership ? '/profile#membership' : '/about'} className={`workspace-nav-link ${viewingMembership ? 'is-active' : ''}`} aria-current={viewingMembership ? 'page' : undefined} title="Membership" onClick={() => setOpen(false)}><WorkspaceIcon name="info" /><span>Membership</span></Link>
            {!mobile && <button type="button" className="workspace-nav-link workspace-collapse" title={expanded ? 'Collapse sidebar' : 'Expand sidebar'} aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'} aria-expanded={expanded} onClick={toggleExpanded}><WorkspaceIcon name="collapse" /><span>Collapse</span></button>}
          </div>
        </aside>}
        <div className="workspace-main">
          {!landing && <header className="workspace-header"><TopNav shellHeader hideHero /></header>}
          <main id="workspace-content" tabIndex={-1}>{children}</main>
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

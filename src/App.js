import React, { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Redirect, Route, useLocation } from 'react-router-dom';
import './App.css';
import PublicHome from './auth/PublicHome';
import { RouteSEO } from './components/SEO';
import StreakModal from './components/StreakModal';
import ProgressionFeedback from './components/ProgressionFeedback';

import { AuthProvider, useAuth } from './auth/AuthProvider';
import ProtectedRoute from './auth/ProtectedRoute';
import ReviewWorkspace from './components/ReviewWorkspace';
import PilotWorkspaceRoute from './components/PilotWorkspaceRoute';
import WorkspaceShell from './components/WorkspaceShell';
import SignupDiscoveryProvider from './components/SignupDiscoveryProvider';

import { schedulePagePreloads } from './utils/preloadPages';
import { publicProfileUrl } from './utils/publicProfileUrl';
import { lichessPilotEnabled, ONLINE_PATH, clearForeignPilotState, readPilotActivity, canNavigateDuringPilotCancellation } from './online/lichessPilot';
import { installProgressionClock, installProgressionDisplay } from './training/progressionClient';
import { installRecommendationDiscoverySync } from './training/recommendationSync';
import { installWeaknessCloudSync } from './review/weaknessCloudSync';
import { installCloudSync } from './utils/cloudSync';
import { trackDay2Return, trackDiscoveryEntry, trackFirstVisit, trackMembershipMilestones, trackEvent } from './utils/trackEvent';
import { getRecoverableCheckout, installPurchaseRecovery } from './utils/purchaseRecovery';
import { installRegisteredActivityTracking } from './utils/trainingActivity';

const Home = lazy(() => import('./components/Home'));
const About = lazy(() => import('./components/About'));
const Practice = lazy(() => import('./components/Practice'));
const OpeningTrainer = lazy(() => import('./components/OpeningTrainer'));
const Login = lazy(() => import('./components/Login'));
const Signup = lazy(() => import('./components/Signup'));
const SignupDiscoveryPreview = process.env.NODE_ENV !== 'production'
  ? lazy(() => import('./components/SignupDiscoveryPreview')) : null;
const Profile = lazy(() => import('./components/Profile'));
const Leaderboards = lazy(() => import('./components/Leaderboards'));
const DiscordCallback = lazy(() => import('./components/DiscordCallback'));
const InstallAppPage = lazy(() => import('./components/InstallAppPage'));
const PaymentReturn = lazy(() => import('./components/PaymentReturn'));
const TrainingPage = lazy(() => import('./components/TrainingPage'));
const LichessPilot = lazy(() => import('./components/LichessPilot'));
const PublicProfile = lazy(() => import('./components/PublicProfile'));

// Only warm main navigation routes; puzzle data and engine startup remain on demand.
const mainPageLoaders = [
  () => import('./components/Home'),
  () => import('./components/TrainingPage'),
  () => import('./components/GameReview'),
  () => import('./components/OpeningTrainer'),
  () => import('./components/Practice'),
  () => import('./components/Leaderboards'),
  () => import('./components/Profile'),
  () => import('./components/About'),
];

function PagePreloadInstaller() {
  useEffect(() => schedulePagePreloads(mainPageLoaders), []);
  return null;
}

function CloudSyncInstaller() {
  const { user, syncing } = useAuth();

  useEffect(() => {
    const off = installCloudSync(() => user);
    return () => {
      if (off) off();
    };
  }, [user]);

  const userId = user?.uid;
  useEffect(() => installWeaknessCloudSync(userId), [userId]);
  useEffect(() => installRecommendationDiscoverySync(userId), [userId]);
  useEffect(() => installProgressionDisplay(userId), [userId]);
  useEffect(() => { if (!syncing) return installProgressionClock(userId); }, [userId, syncing]);

  return null;
}

function AnalyticsInstaller() {
  const { user, userDoc } = useAuth();
  const location = useLocation();
  const checkout = getRecoverableCheckout(user, userDoc);
  const subscriptionId = checkout?.subscriptionId;
  const startedAt = checkout?.startedAt;
  const onPaymentReturn = location.pathname.startsWith("/payment/");

  useEffect(() => {
    if (!onPaymentReturn && subscriptionId && startedAt) {
      return installPurchaseRecovery(user, subscriptionId, startedAt);
    }
  }, [user, subscriptionId, startedAt, onPaymentReturn]);

  useEffect(() => {
    trackDiscoveryEntry(user);
    trackFirstVisit(user);
    const onReturn = () => {
      if (document.visibilityState !== 'hidden') trackDay2Return(user);
    };
    onReturn();
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [user]);

  useEffect(() => installRegisteredActivityTracking(user, trackEvent), [user]);

  useEffect(() => {
    trackMembershipMilestones(user, userDoc);
  }, [user, userDoc]);

  return null;
}

function PilotAccessGuard({ children }) {
  const { user, authLoading } = useAuth();
  const location = useLocation();
  const enabled = lichessPilotEnabled();
  const uid = user?.uid;
  useEffect(() => {
    if (enabled && !authLoading) clearForeignPilotState(uid);
  }, [enabled, authLoading, uid]);
  // On a full reload during a pilot game, do not mount training or engine pages.
  if (enabled && authLoading) return null;
  if (enabled && readPilotActivity(uid) && !canNavigateDuringPilotCancellation(uid) && location.pathname !== ONLINE_PATH) return <Redirect to={ONLINE_PATH} />;
  return children;
}

class StartupErrorBoundary extends React.Component {
  state = { failed: false, recovering: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    if (typeof window.chessdrillsRecoverStartup === 'function' && window.chessdrillsRecoverStartup(error, true)) {
      this.setState({ recovering: true });
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alert" data-startup-retry="" style={{ padding: 24, fontFamily: 'Arial, sans-serif', lineHeight: 1.5 }}>
          <p>{this.state.recovering ? 'Reopening ChessDrills…' : 'ChessDrills could not finish loading. Please try again.'}</p>
          {!this.state.recovering && <button type="button" onClick={() => window.location.reload()}>Try again</button>}
        </div>
      );
    }
    return this.props.children;
  }
}

class App extends React.Component {
  render () {
    // Only the local development server can mount this isolated UI preview.
    // It deliberately bypasses authentication, account sync and Analytics.
    if (process.env.NODE_ENV !== 'production' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) &&
        window.location.pathname.replace(/\/+$/, '') === '/admin/preview/signup-survey') {
      return (
        <StartupErrorBoundary>
          <Suspense fallback={<p role="status">Loading preview…</p>}>
            <SignupDiscoveryPreview />
          </Suspense>
        </StartupErrorBoundary>
      );
    }

    return (
      <StartupErrorBoundary>
      <div className="board-container">
        <BrowserRouter>
          <AuthProvider>
            <SignupDiscoveryProvider>
            <RouteSEO />
            <CloudSyncInstaller />
            <AnalyticsInstaller />
            <PagePreloadInstaller />
            <StreakModal />
            <ProgressionFeedback />

            <PilotAccessGuard>
            <WorkspaceShell>
            <Suspense fallback={<p className="workspace-review-loading" role="status">Loading page…</p>}>
              <Route exact path='/' component={PublicHome} />
              <Route exact path='/home' component={Home} />
              <Route exact path='/openings/library' component={Home} />
              <Route path='/practice' component={Practice} />
              <Route exact path='/training' component={TrainingPage} />
              <Route
                exact
                path='/demo'
                render={(props) => (
                  <OpeningTrainer
                    {...props}
                    location={{
                      ...props.location,
                      search: props.location.search || '?opening=london&demo=1'
                    }}
                  />
                )}
              />
              <Route exact path='/openings' component={OpeningTrainer} />
              <Route path='/about' component={About} />
              <Route path='/leaderboards' component={Leaderboards} />
              <Route path='/install' component={InstallAppPage} />
              <Route exact path='/payment/success' component={PaymentReturn} />
              <Route exact path='/payment/cancel' component={PaymentReturn} />

              <Route path='/discord' component={DiscordCallback} />

              <Route path='/login' component={Login} />
              <Route path='/signup' component={Signup} />

              <Route
                exact
                path='/u'
                render={({ location }) => <PublicProfile key={location.search} />}
              />
              <Route
                exact
                path={['/u/:username', '/profile/u/:username']}
                render={({ match }) => <Redirect to={publicProfileUrl(match.params.username)} />}
              />

              {/* Private profile must be exact so it doesn't swallow /profile/u/:username */}
              <ProtectedRoute exact path='/profile' component={Profile} />
              {lichessPilotEnabled() && <PilotWorkspaceRoute component={LichessPilot} />}
            </Suspense>
            <ReviewWorkspace />
            </WorkspaceShell>
            </PilotAccessGuard>
            </SignupDiscoveryProvider>
          </AuthProvider>
        </BrowserRouter>
      </div>
      </StartupErrorBoundary>
    );
  }
}

export default App;
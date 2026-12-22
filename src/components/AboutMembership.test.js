import React from 'react';
import { fireEvent, render, wait } from '@testing-library/react';
import { MemoryRouter, Route, Switch } from 'react-router-dom';
import About from './About';
import { useAuth } from '../auth/AuthProvider';
import { httpsCallable } from 'firebase/functions';
import { runTransaction } from 'firebase/firestore';
import { trackEvent } from '../utils/trackEvent';

jest.mock('../auth/AuthProvider', () => ({ useAuth: jest.fn() }));
jest.mock('../firebase', () => ({ db: {}, functions: {}, serverTimestamp: jest.fn() }));
jest.mock('firebase/firestore', () => ({ doc: jest.fn(), runTransaction: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../utils/trackEvent', () => ({ trackEvent: jest.fn(), trackOncePerUser: jest.fn() }));
jest.mock('./TopNav', () => () => null);
jest.mock('./SEO', () => () => null);

beforeEach(() => {
  jest.clearAllMocks();
  useAuth.mockReturnValue({ user: { uid: 'member-test' }, trialEligible: true });
});

test('guest can start signup for a trial even when auth eligibility is unset', () => {
  useAuth.mockReturnValue({ user: null, trialEligible: false });
  const screen = render(<About />);
  expect(screen.getByRole('button', { name: 'Start free trial' }).disabled).toBe(false);
  expect(screen.queryByText('Trial already used')).toBeNull();
});

test('expired trial offers paid plans without a dead trial button', () => {
  useAuth.mockReturnValue({ user: { uid: 'expired' }, trialEligible: false, trialExpired: true });
  const screen = render(<About />);
  expect(screen.getByText('Your free trial has ended')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Start free trial' })).toBeNull();
  expect(screen.getByText('$39')).toBeTruthy();
});

test('selected monthly plan and card method reach the existing checkout function', async () => {
  const checkout = jest.fn().mockResolvedValue({ data: { alreadyActive: true } });
  httpsCallable.mockReturnValue(checkout);
  const history = { replace: jest.fn() };
  const screen = render(<About history={history} location={{ state: { from: '/practice' } }} />);
  fireEvent.click(screen.getByRole('button', { name: /Monthly.*5.99/ }));
  expect(screen.getByText('Continue with monthly membership')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Continue with Card/ }));
  await wait(() => expect(checkout).toHaveBeenCalledWith({ plan: 'monthly', method: 'card' }));
  expect(httpsCallable).toHaveBeenCalledWith({}, 'createPaypalCheckout');
  expect(history.replace).toHaveBeenCalledWith('/practice');
});

function renderMembershipRoute() {
  return render(
    <MemoryRouter initialEntries={['/about']}>
      <Switch>
        <Route path="/about" component={About} />
        <Route path="/profile" render={({ location }) => <div>Profile {location.hash}</div>} />
      </Switch>
    </MemoryRouter>
  );
}

test.each(['monthly', 'yearly', 'lifetime'])('%s members land at Profile membership controls', (plan) => {
  useAuth.mockReturnValue({
    user: { uid: 'paid' },
    hasPaidMembership: true,
    membershipTier: plan === 'lifetime' ? 'lifetime' : 'member',
    userDoc: { membershipPlan: plan }
  });
  const screen = renderMembershipRoute();
  expect(screen.getByText('Profile #membership')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Continue with Card/ })).toBeNull();
});

test('account loading does not flash a checkout offer before redirecting a paid member', () => {
  useAuth.mockReturnValue({ user: { uid: 'paid' }, userDocLoading: true });
  const screen = renderMembershipRoute();
  expect(screen.getByRole('status').textContent).toContain('Loading membership');
  expect(screen.queryByRole('button', { name: 'Start free trial' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Continue with Card/ })).toBeNull();
});

test.each([
  ['guest', { user: null }],
  ['eligible member', { user: { uid: 'eligible' }, trialEligible: true }],
  ['active trial', { user: { uid: 'trial' }, trialActive: true }],
  ['expired trial', { user: { uid: 'expired' }, trialEligible: false }],
])('%s sees free review access and separate Premium benefits', (_, auth) => {
  useAuth.mockReturnValue(auth);
  const screen = render(<About />);
  expect(screen.getByText(/review unlimited games and practice puzzles from each game without an account/i)).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Pattern Recognition' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Personalized Training' })).toBeTruthy();
  expect(screen.getByText(/combine mistakes from several games into a mistake pack/i)).toBeTruthy();
  expect(screen.queryByText(/one (?:game review preview|game with puzzles)|additional game reviews/i)).toBeNull();
});

test('eligible accounts can try Premium for 3 days without a card', () => {
  const screen = render(<About />);
  expect(screen.getByRole('heading', { name: 'Try Premium free for 3 days' })).toBeTruthy();
  expect(screen.getByText(/try every premium feature\. no card required/i)).toBeTruthy();
});

test('trial click and successful activation are separate events', async () => {
  runTransaction.mockResolvedValue(undefined);
  const history = { replace: jest.fn() };
  const screen = render(<About history={history} location={{ state: { from: '/practice' } }} />);
  expect(trackEvent).toHaveBeenCalledWith('premium_page_view', expect.objectContaining({ auth_state: 'signed_in' }), expect.anything(), { persist: false });
  fireEvent.click(screen.getByRole('button', { name: 'Start free trial' }));
  await wait(() => expect(trackEvent).toHaveBeenCalledWith('trial_activated', expect.anything(), expect.anything(), { persist: false }));
  expect(trackEvent).toHaveBeenCalledWith('trial_start_click', expect.anything(), expect.anything(), { persist: false });
  expect(history.replace).toHaveBeenCalledWith('/practice');
});

test('failed checkout reports failure without reporting redirect or purchase', async () => {
  httpsCallable.mockReturnValue(jest.fn().mockRejectedValue(new Error('request failed')));
  const screen = render(<About />);
  fireEvent.click(screen.getByRole('button', { name: /Continue with Card/ }));
  await wait(() => expect(trackEvent).toHaveBeenCalledWith('checkout_failed', expect.objectContaining({ failure_reason: 'checkout_request' }), expect.anything(), { persist: false }));
  expect(trackEvent.mock.calls.map(args => args[0])).toEqual(expect.arrayContaining(['checkout_cta_click', 'checkout_start']));
  expect(trackEvent.mock.calls.map(args => args[0])).not.toContain('checkout_redirect');
  expect(trackEvent.mock.calls.map(args => args[0])).not.toContain('purchase');
});

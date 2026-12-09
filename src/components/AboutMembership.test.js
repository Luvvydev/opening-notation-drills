import React from 'react';
import { fireEvent, render, wait } from '@testing-library/react';
import About from './About';
import { useAuth } from '../auth/AuthProvider';
import { httpsCallable } from 'firebase/functions';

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

test.each(['monthly', 'yearly'])('%s members can open training or find subscription management', (membershipPlan) => {
  useAuth.mockReturnValue({ user: { uid: 'paid' }, hasPaidMembership: true, userDoc: { membershipPlan } });
  const screen = render(<About />);
  expect(screen.getByRole('button', { name: 'Continue training' })).toBeTruthy();
  expect(screen.getByText(membershipPlan === 'yearly' ? 'Yearly subscription' : 'Monthly subscription')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Manage or cancel subscription' }).getAttribute('href')).toBe('/profile#membership');
  expect(screen.queryByRole('heading', { name: 'Know what to practice next.' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Continue with Card/ })).toBeNull();
});


test('lifetime members see their status and no cancellation link', () => {
  useAuth.mockReturnValue({ user: { uid: 'lifetime' }, hasPaidMembership: true, membershipTier: 'lifetime' });
  const screen = render(<About />);
  expect(screen.getByText('Lifetime Member')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Manage or cancel subscription' })).toBeNull();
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

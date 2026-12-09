import React, { useState } from 'react';
import WorkspaceIcon from './WorkspaceIcon';
import TopNav from './TopNav';
import SEO from './SEO';
import './About.css';
import '../App.css';

import { doc, runTransaction } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions, serverTimestamp } from "../firebase";
import { useAuth } from "../auth/AuthProvider";
import { trackEvent, trackOncePerUser } from "../utils/trackEvent";


const GUIDE_MEDIA = (process.env.PUBLIC_URL || "") + "/media/pattern-recognition-guide";

const MEMBER_TRAINING = [
  { path: "/training?mode=patterns", icon: "puzzles", title: "Pattern Recognition", detail: "Spot common tactics faster." },
  { path: "/training?mode=mistakes", icon: "review", title: "Personalized Training", detail: "Practice mistakes from your own games." },
  { path: "/openings", icon: "openings", title: "Opening Training", detail: "Learn and drill your repertoire." }
];

const PAYMENT_METHODS = [
  { key: "paypal", label: "Continue with PayPal", detail: "Open secure PayPal checkout" },
  { key: "card", label: "Continue with Card", detail: "Pay by card through PayPal" }
];

export default function About(props) {
  const { user, userDoc, membershipTier, hasPaidMembership, trialActive, trialEligible } = useAuth();
  const lifetime = membershipTier === "lifetime";
  const membershipPlan = userDoc?.membershipPlan;
  const subscriptionLabel = membershipPlan === "yearly" ? "Yearly subscription" : membershipPlan === "monthly" ? "Monthly subscription" : "Premium subscription";
  const [trialBusy, setTrialBusy] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [selectedPlan, setSelectedPlan] = useState("yearly");

  const fromState = props && props.location && props.location.state ? props.location.state : null;
  const reason = fromState && fromState.reason ? String(fromState.reason) : "";

  const showLockedNote =
    reason === "membership_required" || reason === "member_opening" || reason === "membership_requires_account";

  const go = (url) => {
    if (!url) return;
    try {
      window.location.href = url;
    } catch (_) {}
  };

  const goToSignup = () => {
    try {
      const from = `${window.location.pathname || "/about"}${window.location.search || ""}` || "/about";
      window.location.href = `/signup?source=membership&from=${encodeURIComponent(from)}&reason=membership_requires_account`;
    } catch (_) {}
  };

  const goBack = (fallback = "/openings") => {
    const rawFrom = fromState && typeof fromState.from === "string" ? fromState.from : "";
    const from = rawFrom.indexOf("#/") === 0 ? rawFrom.slice(1) : rawFrom;

    if (props && props.history && typeof props.history.replace === "function" && from && from.charAt(0) === "/") {
      props.history.replace(from);
      return;
    }

    try {
      window.location.href = from && from.charAt(0) === "/" ? from : fallback;
    } catch (_) {}
  };

  const startFreeTrial = async () => {
    if (!user) {
      goToSignup();
      return;
    }

    if (hasPaidMembership || trialActive) {
      goBack();
      return;
    }

    if (!trialEligible) {
      alert("This account has already used its free trial.");
      return;
    }

    setTrialBusy(true);
    try {
      const ref = doc(db, "users", user.uid);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists() ? (snap.data() || {}) : {};
        const membershipTier = data.membershipTier || "free";
        const hasActiveMembership = !!data.membershipActive && (membershipTier === "member" || membershipTier === "lifetime");

        if (hasActiveMembership || data.trialUsed || data.trialStartedAt) {
          throw new Error("trial_unavailable");
        }

        tx.set(ref, {
          trialUsed: true,
          trialStartedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }, { merge: true });
      });

      trackOncePerUser(user, "trial_start", { source: "about_free_trial", plan: "free_trial" });
      goBack();
    } catch (_) {
      alert("Could not start the free trial. Please try again.");
    } finally {
      setTrialBusy(false);
    }
  };

  const paymentOptions = PAYMENT_METHODS;

  const openPaymentLink = async (method) => {
    if (!user) {
      goToSignup();
      return;
    }

    if (hasPaidMembership) {
      goBack();
      return;
    }

    setCheckoutBusy(true);
    setCheckoutError("");

    try {
      trackEvent("checkout_start", { source: "about", plan: selectedPlan, method: method.key }, user);

      const createPaypalCheckout = httpsCallable(functions, "createPaypalCheckout");
      const result = await createPaypalCheckout({
        plan: selectedPlan,
        method: method.key
      });

      const data = (result && result.data) || {};
      const approvalUrl = data.approvalUrl || data.url || "";

      if (data.alreadyActive) {
        goBack();
        return;
      }

      if (!approvalUrl) {
        throw new Error("missing_approval_url");
      }

      go(approvalUrl);
    } catch (err) {
      setCheckoutBusy(false);
      const message = err && err.message ? String(err.message) : "Could not start checkout.";
      setCheckoutError(message.indexOf("PAYPAL_") >= 0
        ? "Payment setup is missing on the server. Check the PayPal function environment variables."
        : "Could not start checkout. Please try again.");
    }
  };

  const selectPlan = (plan) => {
    if (plan !== "monthly" && plan !== "yearly") return;
    setSelectedPlan(plan);
  };

  return (
    <div className="about-page membership-page">
      <SEO title="ChessDrills Premium | ChessDrills" description="Train Pattern Recognition, practice mistakes from your own games, and unlock full opening training with ChessDrills Premium." canonical="https://chessdrills.net/about" image="https://chessdrills.net/logo512.png" />
      <TopNav active="about" title="Chess Opening Drills" />
      <div className="membership-wrap">
        {hasPaidMembership ? (
          <section className="membership-trial membership-active" aria-labelledby="membership-heading">
            <WorkspaceIcon name="info" />
            <div>
              <h1 id="membership-heading">Your Premium membership is active</h1>
              <p className="membership-active-details">
                <span>{lifetime ? "Lifetime Member" : subscriptionLabel}</span>
                {!lifetime && <a className="membership-profile-link" href="/profile#membership">Manage or cancel subscription</a>}
              </p>
            </div>
            <button type="button" className="membership-primary" onClick={() => goBack("/training")}>Continue training</button>
          </section>
        ) : <>
          <section className="membership-hero" aria-labelledby="membership-heading">
            <div>
              <p className="membership-eyebrow">CHESSDRILLS PREMIUM</p>
              <h1 id="membership-heading">Know what to practice next.</h1>
              <p className="membership-lead">Spot tactics faster with Pattern Recognition and practice saved mistakes from your own games.</p>
              <p className="membership-free">Unlimited Game Review and practice from each reviewed game are free.</p>
            </div>
            <MembershipPreview />
          </section>

          {showLockedNote && !trialActive && <div className="about-note"><div className="about-note-title">That feature is included with Premium.</div><div className="about-note-sub">Choose a membership below{!user || trialEligible ? ', or start your free trial.' : '.'}</div></div>}

          <section className="membership-trial" aria-label="Membership access">
            <WorkspaceIcon name="info" />
            <div>
              <h2>{trialActive ? 'Your free trial is active' : !user || trialEligible ? 'Try Premium free for 3 days' : 'Your free trial has ended'}</h2>
              <p>{trialActive ? 'You have full access to Premium training until your trial ends automatically.' : !user || trialEligible ? 'Try every Premium feature. No card required.' : 'Choose a plan below to continue your Premium training.'}</p>
            </div>
            {(trialActive || !user || trialEligible) && <button type="button" className="membership-primary" onClick={trialActive ? () => goBack("/training") : startFreeTrial} disabled={trialBusy || checkoutBusy}>{trialBusy ? 'Starting trial...' : trialActive ? 'Continue training' : 'Start free trial'}</button>}
          </section>
        </>}

        {!hasPaidMembership && <section className="membership-pricing" aria-labelledby="membership-pricing-heading">
          <h2 id="membership-pricing-heading">One membership. All your training.</h2>
          <div className="membership-plans" aria-label="Membership plans">
            <button type="button" className={'membership-plan ' + (selectedPlan === 'yearly' ? 'is-selected' : '')} aria-pressed={selectedPlan === 'yearly'} onClick={() => selectPlan('yearly')} disabled={checkoutBusy || trialBusy}>
              <span className="membership-value">BEST VALUE</span><span className="membership-plan-name">Yearly</span><span className="membership-selector" aria-hidden="true" />
              <span className="membership-price">$39 <small>/ year</small></span><span className="membership-plan-detail">$3.25 per month, billed annually.</span><span className="membership-savings">Save 46% compared with monthly.</span>
            </button>
            <button type="button" className={'membership-plan ' + (selectedPlan === 'monthly' ? 'is-selected' : '')} aria-pressed={selectedPlan === 'monthly'} onClick={() => selectPlan('monthly')} disabled={checkoutBusy || trialBusy}>
              <span className="membership-plan-name">Monthly</span><span className="membership-selector" aria-hidden="true" />
              <span className="membership-price">$5.99 <small>/ month</small></span><span className="membership-plan-detail">Billed monthly. Cancel anytime.</span>
            </button>
          </div>
          <div className="membership-checkout">
            <p className="membership-checkout-heading">Continue with {selectedPlan} membership</p>
            <p className="membership-payment-prompt">Choose your payment method</p>
            <div className="membership-methods" aria-label="Payment methods">{paymentOptions.map((method) => <button key={method.key} className={'membership-method ' + (method.key === 'card' ? 'membership-primary' : '')} type="button" onClick={() => openPaymentLink(method)} disabled={trialBusy || checkoutBusy}><span>{checkoutBusy ? 'Opening checkout...' : method.label}</span><small>{method.detail}</small></button>)}</div>
            <p className="membership-renewal">Paid subscriptions renew automatically at the selected rate until canceled. Checkout is processed by PayPal.</p>
            {checkoutError && <div className="about-inline-note warning" role="alert"><div className="about-inline-note-title">Checkout could not start</div><div className="about-inline-note-sub">{checkoutError}</div></div>}
          </div>
        </section>}

        {hasPaidMembership && <section className="membership-training" aria-labelledby="member-training-heading">
          <h2 id="member-training-heading">Your Premium training</h2>
          <div className="membership-training-links">
            {MEMBER_TRAINING.map(({ path, icon, title, detail }) => (
              <a className="membership-training-link" href={path} key={path}>
                <WorkspaceIcon name={icon} />
                <div><strong>{title}</strong><p>{detail}</p></div>
                <span aria-hidden="true">→</span>
              </a>
            ))}
          </div>
        </section>}

        {!hasPaidMembership && <section className="membership-benefits" aria-label="Included with Premium">
          <div><WorkspaceIcon name="puzzles" /><div><h2>Pattern Recognition</h2><p>Repeat easy tactics across different positions so the same ideas stand out in your games.</p></div></div>
          <div><WorkspaceIcon name="review" /><div><h2>Personalized Training</h2><p>Revisit your saved mistakes in short sessions or combine mistakes from several games into a Mistake Pack.</p></div></div>
          <div><WorkspaceIcon name="openings" /><div><h2>Full opening training</h2><p>Practice and drill your repertoire with hints, spaced repetition, and saved progress.</p></div></div>
        </section>}
        <section className="membership-faq" aria-label="Membership questions">
          <h2>Questions about membership?</h2>
          {!hasPaidMembership && <details><summary>How does the free trial work?</summary><p>Eligible accounts get 3 days of full Premium access. No card is required. The trial ends automatically. A paid subscription starts only if you choose one.</p></details>}
          <details><summary>What is included with Premium?</summary><p>Pattern Recognition, personalized training with saved mistakes and review history, Mistake Packs from multiple games, and full opening training.</p></details>
          {!lifetime && <details><summary>How am I billed?</summary><p>The yearly plan is $39 billed once per year. The monthly plan is $5.99 billed each month. Paid subscriptions renew automatically until canceled. Card and PayPal payments are processed through PayPal.</p></details>}
          {!hasPaidMembership && <details><summary>Do I need an account?</summary><p>Anyone can review unlimited games and practice puzzles from each game without an account. Create an account to start a Premium trial, subscribe, or sync your training progress.</p></details>}
        </section>
      </div>
    </div>
  );
}

function MembershipPreview() {
  return (
    <a className="membership-preview" href="/training?mode=patterns">
      <picture>
        <source media="(prefers-reduced-motion: reduce)" srcSet={GUIDE_MEDIA + "-poster.jpg"} />
        <img src={GUIDE_MEDIA + "-preview.webp"} width="800" height="450" alt="" />
      </picture>
      <span>See how Pattern Recognition works <span aria-hidden="true">→</span></span>
    </a>
  );
}

/**
 * DUALAI - Apple Liquid Glass Payment Method Selector & Trust Badges
 * Provides a calm, high-trust checkout confirmation experience wired 100% to
 * authoritative Paddle Billing transactions and catalog Product/Price IDs.
 * Routes Express Wallets (Google Pay, Apple Pay, PayPal) to the native system
 * browser so OS/browser wallets render natively, while keeping Card checkout
 * instant in-app with seamless auto-reconciliation on return.
 */

import React, { useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  Zap
} from 'lucide-react'
import { BillingPlan } from '../../../../types/account'

export type PreferredPaymentMethod = 'google_pay' | 'apple_pay' | 'paypal' | 'card'

export function getDefaultPaymentMethod(): PreferredPaymentMethod {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || ''
    if (/Mac/i.test(ua) && !/Windows/i.test(ua)) {
      return 'apple_pay'
    }
  }
  return 'google_pay'
}

export const GooglePayMark: React.FC<{ className?: string }> = ({ className = 'h-4' }) => (
  <span className={`inline-flex items-center gap-1 select-none ${className}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
    <span className="text-[11px] font-semibold tracking-tight text-white/95">Pay</span>
  </span>
)

export const ApplePayMark: React.FC<{ className?: string }> = ({ className = 'h-4' }) => (
  <span className={`inline-flex items-center gap-0.5 select-none ${className}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0 fill-white">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
    <span className="text-[11px] font-semibold tracking-tight text-white/95">Pay</span>
  </span>
)

export const PayPalMark: React.FC<{ className?: string }> = ({ className = 'h-4' }) => (
  <span className={`inline-flex items-center gap-1 select-none ${className}`} aria-hidden="true">
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0">
      <path
        fill="#0070BA"
        d="M7.076 21.337H2.47a.641.641 0 0 1-.633-.74L4.944.901C5.026.382 5.474 0 5.998 0h7.46c2.57 0 4.578.543 5.69 1.81 1.01 1.15 1.304 2.42 1.012 4.287-.023.143-.047.288-.077.437-.983 5.05-4.349 6.797-8.647 6.797h-2.19c-.524 0-.968.382-1.05.9l-1.12 7.106z"
      />
      <path
        fill="#009CDE"
        d="M20.067 6.534c-.024.143-.05.288-.078.437-.983 5.05-4.349 6.797-8.647 6.797h-2.19c-.524 0-.968.382-1.05.9l-1.39 8.814a.56.56 0 0 0 .553.647h3.882c.46 0 .85-.334.922-.788l.038-.198.732-4.636.047-.256a.933.933 0 0 1 .922-.788h.58c3.76 0 6.705-1.528 7.565-5.946.36-1.847.174-3.388-.777-4.47a3.69 3.69 0 0 0-1.109-.513z"
      />
    </svg>
    <span className="text-[11px] font-semibold tracking-tight text-white/95">PayPal</span>
  </span>
)

export const CardMark: React.FC<{ className?: string }> = ({ className = 'h-4' }) => (
  <span className={`inline-flex items-center gap-1 select-none ${className}`} aria-hidden="true">
    <CreditCard className="h-3.5 w-3.5 shrink-0 text-white/80" strokeWidth={1.85} />
    <span className="text-[11px] font-semibold tracking-tight text-white/95">Card</span>
  </span>
)

/**
 * Compact Apple Liquid Glass trust bar displayed directly in the Plans view
 * so users immediately see Google Pay, Apple Pay, PayPal, and Card support.
 */
export const PaymentTrustStrip: React.FC = () => (
  <div
    className="glass-grouped-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5"
    aria-label="Accepted payment methods"
  >
    <div className="flex items-center gap-2 text-[11px] text-white/70">
      <ShieldCheck className="h-4 w-4 shrink-0 text-accent-emerald" strokeWidth={2} />
      <span>
        <span className="font-medium text-white/90">Fast, encrypted checkout</span>
        <span className="mx-1.5 text-white/30">·</span>
        <span>Cancel anytime in 1 click</span>
      </span>
    </div>

    <div className="flex flex-wrap items-center gap-1.5">
      <span className="inline-flex h-6 items-center rounded-full border border-white/[0.11] bg-white/[0.06] px-2.5">
        <GooglePayMark />
      </span>
      <span className="inline-flex h-6 items-center rounded-full border border-white/[0.11] bg-white/[0.06] px-2.5">
        <ApplePayMark />
      </span>
      <span className="inline-flex h-6 items-center rounded-full border border-white/[0.11] bg-white/[0.06] px-2.5">
        <PayPalMark />
      </span>
      <span className="inline-flex h-6 items-center rounded-full border border-white/[0.11] bg-white/[0.06] px-2.5">
        <CardMark />
      </span>
    </div>
  </div>
)

interface PaymentMethodOption {
  id: PreferredPaymentMethod
  label: string
  subtitle: string
  badge?: string
  mark: React.ReactNode
}

const PAYMENT_OPTIONS: PaymentMethodOption[] = [
  {
    id: 'google_pay',
    label: 'Google Pay',
    subtitle: '1-click express checkout via your browser wallet',
    badge: 'Express',
    mark: <GooglePayMark />
  },
  {
    id: 'apple_pay',
    label: 'Apple Pay',
    subtitle: 'Pay with Touch ID or Apple Wallet in Safari',
    badge: 'Express',
    mark: <ApplePayMark />
  },
  {
    id: 'paypal',
    label: 'PayPal',
    subtitle: 'Pay securely with your PayPal balance or bank',
    badge: 'Trusted',
    mark: <PayPalMark />
  },
  {
    id: 'card',
    label: 'Credit or Debit Card',
    subtitle: 'Visa, Mastercard, Amex — instant in-app checkout',
    mark: <CardMark />
  }
]

export interface CheckoutPaymentStepProps {
  plan: BillingPlan
  cleanPlanName: string
  userEmail: string
  isInPlaceUpgrade: boolean
  selectedMethod: PreferredPaymentMethod
  onSelectMethod: (method: PreferredPaymentMethod) => void
  isLoading: boolean
  checkoutError: string | null
  checkoutNotice: string | null
  onBack: () => void
  onConfirmCheckout: (options?: { forceBrowser?: boolean }) => void
  onRefreshBalance: () => void
}

export const CheckoutPaymentStep: React.FC<CheckoutPaymentStepProps> = ({
  plan,
  cleanPlanName,
  userEmail,
  isInPlaceUpgrade,
  selectedMethod,
  onSelectMethod,
  isLoading,
  checkoutError,
  checkoutNotice,
  onBack,
  onConfirmCheckout,
  onRefreshBalance
}) => {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const hours = Math.round(plan.includedSeconds / 3600)
  const priceLabel = `$${plan.monthlyPriceUsd.toFixed(2)}`
  const isExpressWallet = selectedMethod !== 'card'

  const handleRadioKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (isLoading) return
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % PAYMENT_OPTIONS.length
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + PAYMENT_OPTIONS.length) % PAYMENT_OPTIONS.length
    }
    if (nextIdx !== null) {
      e.preventDefault()
      onSelectMethod(PAYMENT_OPTIONS[nextIdx].id)
      optionRefs.current[nextIdx]?.focus()
    }
  }

  const ctaLabel = isInPlaceUpgrade
    ? `Upgrade Now — ${priceLabel}/mo`
    : selectedMethod === 'google_pay'
      ? `Continue with Google Pay — ${priceLabel}/mo`
      : selectedMethod === 'apple_pay'
        ? `Continue with Apple Pay — ${priceLabel}/mo`
        : selectedMethod === 'paypal'
          ? `Continue with PayPal — ${priceLabel}/mo`
          : `Continue with Card — ${priceLabel}/mo`

  return (
    <div className="animate-glass-modal space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={isLoading}
          className="glass-control-hover inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-white/80 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/80 disabled:opacity-50"
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
          <span>Back to Plans</span>
        </button>

        <div className="inline-flex items-center gap-1.5 rounded-full border border-accent-emerald/30 bg-accent-emerald/10 px-3 py-1 text-[11px] font-medium text-accent-emerald">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={2.1} />
          <span>256-bit SSL Encrypted Checkout</span>
        </div>
      </div>

      {/* Main Two-Column Checkout Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        {/* Left Column: Order Summary */}
        <div className="min-w-0 md:col-span-5">
          <div className="glass-grouped-card flex h-full flex-col justify-between rounded-[22px] p-5 space-y-4">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-white/45">
                  Order Summary
                </span>
                {plan.id === 'pro_plus_70h' && (
                  <span className="rounded-full bg-accent-steel px-2 py-0.5 text-[10px] font-semibold text-white">
                    Popular
                  </span>
                )}
              </div>

              <div className="space-y-1">
                <h3 className="text-lg font-semibold tracking-tight text-white">
                  DualAI {cleanPlanName}
                </h3>
                <div className="flex items-baseline gap-1">
                  <span className="text-3xl font-bold tracking-tight tabular-nums text-white">
                    {priceLabel}
                  </span>
                  <span className="text-xs text-white/45">/ month</span>
                </div>
              </div>

              <div className="h-px w-full bg-white/[0.08]" />

              <ul className="space-y-2.5 text-xs text-white/75">
                <li className="flex items-center gap-2">
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent-emerald" strokeWidth={2.2} />
                  <span className="font-medium text-white">
                    {plan.isUnlimitedFairUse ? 'Unlimited monthly hours*' : `${hours} hours / month`}
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent-emerald" strokeWidth={2.2} />
                  <span>Instant hour activation upon payment</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent-emerald" strokeWidth={2.2} />
                  <span>60+ languages, speaker detection & HUD</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent-emerald" strokeWidth={2.2} />
                  <span>Cancel anytime in 1 click from Account</span>
                </li>
              </ul>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 space-y-1">
              <p className="text-[10px] font-medium uppercase tracking-wider text-white/40">
                Activated for account
              </p>
              <p className="truncate text-xs font-medium text-white/90">{userEmail}</p>
            </div>
          </div>
        </div>

        {/* Right Column: Payment Method Selection */}
        <div className="md:col-span-7 flex flex-col justify-between space-y-4">
          {isInPlaceUpgrade ? (
            <div className="glass-grouped-card animate-glass-pop rounded-[22px] border border-accent-steel/40 bg-accent-steel/10 p-5 space-y-3">
              <div className="flex items-center gap-2 text-white">
                <Sparkles className="h-4 w-4 text-accent-steel" />
                <h4 className="text-sm font-semibold">Instant Prorated Upgrade</h4>
              </div>
              <p className="text-xs leading-relaxed text-white/70">
                You already have an active subscription. Confirming below will upgrade your plan
                immediately using your saved payment method and charge only the prorated difference
                for the rest of this billing cycle.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-0.5">
                <h4 className="text-sm font-semibold text-white">Choose how you want to pay</h4>
                <p className="text-[11px] text-white/50">
                  Select your preferred method — no extra fees, instant activation.
                </p>
              </div>

              <div
                role="radiogroup"
                aria-label="Payment method"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                {PAYMENT_OPTIONS.map((option, idx) => {
                  const isSelected = selectedMethod === option.id
                  return (
                    <button
                      key={option.id}
                      ref={(el) => {
                        optionRefs.current[idx] = el
                      }}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      tabIndex={isSelected ? 0 : -1}
                      disabled={isLoading}
                      onClick={() => onSelectMethod(option.id)}
                      onKeyDown={(e) => handleRadioKeyDown(e, idx)}
                      className={`glass-control-hover group relative flex flex-col justify-between rounded-2xl border p-3.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/80 disabled:opacity-55 ${
                        isSelected
                          ? 'border-accent-steel/75 bg-accent-steel/14 shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.2),0_10px_28px_-10px_rgba(10,132,255,0.4)]'
                          : 'border-white/[0.09] bg-white/[0.04] hover:border-white/[0.18] hover:bg-white/[0.075]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="inline-flex h-7 items-center rounded-full border border-white/[0.12] bg-white/[0.07] px-2.5">
                          {option.mark}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {option.badge && (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                isSelected
                                  ? 'bg-accent-steel/30 text-white'
                                  : 'bg-white/[0.07] text-white/55'
                              }`}
                            >
                              {option.badge}
                            </span>
                          )}
                          <span
                            className={`flex h-4 w-4 items-center justify-center rounded-full border transition-all duration-200 ${
                              isSelected
                                ? 'border-accent-steel bg-accent-steel text-white scale-100'
                                : 'border-white/25 bg-transparent scale-95'
                            }`}
                          >
                            {isSelected && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 space-y-0.5">
                        <p className="text-xs font-semibold text-white">{option.label}</p>
                        <p className="text-[11px] leading-snug text-white/55">{option.subtitle}</p>
                      </div>
                    </button>
                  )
                })}
              </div>

              {/* Contextual Guidance Pill */}
              <div
                key={selectedMethod}
                className="animate-glass-pop flex items-start gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.035] px-3.5 py-2.5 text-[11px] leading-relaxed text-white/65"
              >
                <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-steel" />
                <span>
                  {isExpressWallet
                    ? 'Opens secure checkout in your browser so your saved Google Pay, Apple Pay, or PayPal wallet appears automatically. Your hours activate as soon as you return.'
                    : 'Opens encrypted checkout right inside DualAI for fast card entry. All major credit and debit cards are accepted.'}
                </span>
              </div>
            </div>
          )}

          {/* Feedback Banners */}
          {checkoutNotice && (
            <div
              role="status"
              className="animate-glass-pop flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-accent-emerald/40 bg-accent-emerald/12 px-4 py-3 text-xs text-accent-emerald"
            >
              <span>{checkoutNotice}</span>
              <button
                type="button"
                onClick={onRefreshBalance}
                className="glass-control-hover rounded-full bg-white/[0.12] px-3 py-1 text-[11px] font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/80"
              >
                Refresh Balance
              </button>
            </div>
          )}

          {checkoutError && (
            <p
              role="alert"
              className="animate-glass-pop rounded-2xl border border-accent-crimson/40 bg-accent-crimson/12 px-4 py-3 text-xs text-accent-crimson"
            >
              {checkoutError}
            </p>
          )}

          {/* Primary Action + Security Footer */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => onConfirmCheckout()}
              className="glass-cta-start flex min-h-11 w-full items-center justify-center gap-2 rounded-full px-4 py-2 text-center text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/80 disabled:opacity-50"
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  <span>Preparing secure checkout...</span>
                </>
              ) : (
                <>
                  <span>{ctaLabel}</span>
                  {isExpressWallet && !isInPlaceUpgrade ? (
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  ) : (
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  )}
                </>
              )}
            </button>

            {!isInPlaceUpgrade && selectedMethod === 'card' && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => onConfirmCheckout({ forceBrowser: true })}
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium text-white/45 hover:text-white/85 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/80 disabled:opacity-50"
                >
                  Prefer to open checkout in your web browser?
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1 text-[11px] text-white/40">
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3 w-3" />
                <span>Encrypted payment</span>
              </span>
              <span className="opacity-40">·</span>
              <span>No card details stored by DualAI</span>
              <span className="opacity-40">·</span>
              <span>Cancel anytime</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

import React from 'react'
import { User } from 'lucide-react'
import { useSession } from '../../context/SessionContext'
import { useI18n } from '../../i18n'
import { GlassTooltip } from '../UI/GlassTooltip'
import { isWindows } from '../../utils/platform'

function getInitials(email?: string): string {
  if (!email) return ''
  const namePart = email.split('@')[0] || ''
  const segments = namePart.split(/[._-]+/).filter(Boolean)
  if (segments.length >= 2) {
    return `${segments[0][0]}${segments[1][0]}`.toUpperCase()
  }
  return namePart.slice(0, 2).toUpperCase()
}

/**
 * Apple-style Account Avatar with Circular Quota Progress Ring.
 * Displays remaining hours elegantly without visual clutter.
 */
export const QuotaGauge: React.FC = () => {
  const { t } = useI18n()
  const {
    accountQuota,
    quotaRemainingHours,
    quotaTotalHours,
    isGatewayAuthenticated,
    isQuotaExhausted,
    isAuthHydrating,
    authDisplayHint,
    authSession,
    openAccountModal
  } = useSession()

  const displayEmail = authSession?.user?.email ?? (isAuthHydrating ? authDisplayHint?.email : undefined)
  const hasDisplayIdentity = isGatewayAuthenticated || Boolean(isAuthHydrating && authDisplayHint)
  const isPendingUnknownSession = isAuthHydrating && !hasDisplayIdentity
  const isHydratingQuota = hasDisplayIdentity && !accountQuota
  const showQuotaExhausted = hasDisplayIdentity && isQuotaExhausted

  const safeTotal = Math.max(0.01, quotaTotalHours)
  const percentage = isHydratingQuota
    ? 0
    : Math.min(100, Math.max(0, Math.round((quotaRemainingHours / safeTotal) * 100)))
  const totalMinutes = Math.max(0, Math.round(quotaRemainingHours * 60))
  const wholeHours = Math.floor(totalMinutes / 60)
  const remainingMinutes = totalMinutes % 60

  const labelText = !hasDisplayIdentity
    ? t('header.signIn')
    : isHydratingQuota
      ? '--'
      : isQuotaExhausted
        ? '0m'
        : wholeHours > 0
          ? `${wholeHours}h ${remainingMinutes}m`
          : `${remainingMinutes}m`

  const initials = getInitials(displayEmail)
  const radius = 11
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference - (percentage / 100) * circumference

  const tooltipLabel = isPendingUnknownSession
    ? t('header.account')
    : hasDisplayIdentity
      ? t('header.accountHours')
      : t('header.signIn')

  const remainingLabel = t('header.remaining', { time: labelText })

  const tooltipDescription = isPendingUnknownSession
    ? t('status.restoringSession')
    : hasDisplayIdentity
      ? displayEmail
        ? `${displayEmail} · ${remainingLabel}`
        : remainingLabel
      : t('header.signInTrialDesc')

  const ariaLabel = isPendingUnknownSession
    ? t('status.restoringSession')
    : hasDisplayIdentity
      ? displayEmail
        ? `${t('header.account')} ${displayEmail}, ${remainingLabel}`
        : `${t('header.account')}, ${remainingLabel}`
      : t('header.signInTrialDesc')

  return (
    <div data-tour-id="account" className="inline-flex">
      <GlassTooltip label={tooltipLabel} description={tooltipDescription} align="right">
        <button
          type="button"
          data-toolbar-item="true"
          onClick={openAccountModal}
          aria-busy={isPendingUnknownSession || isHydratingQuota ? true : undefined}
          aria-label={ariaLabel}
          className={`glass-control-hover flex h-7 items-center rounded-full pl-1 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-steel/70 ${
            isWindows
              ? 'pr-1 xl:space-x-1.5 xl:pr-2'
              : 'pr-1 min-[920px]:space-x-1.5 min-[920px]:pr-2'
          } ${
            showQuotaExhausted
              ? 'text-accent-crimson'
              : isPendingUnknownSession
                ? 'text-zinc-400 hover:text-zinc-200'
                : 'text-white/85 hover:text-white'
          }`}
        >
          {/* Circular Avatar with Live SVG Quota Progress Ring */}
          <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
            <svg className="absolute inset-0 h-6 w-6 -rotate-90" viewBox="0 0 26 26" aria-hidden="true">
              <circle
                cx="13"
                cy="13"
                r={radius}
                fill="none"
                stroke={isPendingUnknownSession ? 'rgba(161,161,170,0.22)' : 'rgba(255,255,255,0.12)'}
                strokeWidth="1.75"
              />
              {hasDisplayIdentity && (
                <circle
                  cx="13"
                  cy="13"
                  r={radius}
                  fill="none"
                  stroke={showQuotaExhausted ? '#ff453a' : '#0a84ff'}
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  style={{ transition: 'stroke-dashoffset 400ms var(--ease-apple-spring)' }}
                />
              )}
            </svg>
            {isPendingUnknownSession ? (
              <span
                aria-hidden="true"
                className="flex h-[18px] w-[18px] rounded-full bg-zinc-700/70 animate-pulse"
              />
            ) : (
              <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white/[0.12] text-[9px] font-semibold tracking-tight text-white">
                {hasDisplayIdentity && initials ? (
                  initials
                ) : (
                  <User className="h-3 w-3 text-white/75" strokeWidth={1.75} />
                )}
              </span>
            )}
          </span>

          {isPendingUnknownSession ? (
            <span
              aria-hidden="true"
              className={`${
                isWindows ? 'hidden xl:inline-block' : 'hidden min-[920px]:inline-block'
              } h-2.5 w-10 rounded-full bg-zinc-700/70 animate-pulse`}
            />
          ) : (
            <span
              className={`${
                isWindows ? 'hidden xl:inline' : 'hidden min-[920px]:inline'
              } tabular-nums text-[11px] whitespace-nowrap max-w-[96px] truncate`}
            >
              {labelText}
            </span>
          )}
        </button>
      </GlassTooltip>
    </div>
  )
}

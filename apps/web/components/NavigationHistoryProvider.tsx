'use client'

import React, {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  getRouteLabel,
  isSafeInternalHref,
  normalizePathname,
  ROUTE_PARENTS,
} from '@/lib/routes'

export interface NavStackEntry {
  href: string
  pathname: string
  label: string
}

export interface BackTarget {
  href: string
  label: string
  source: 'from_param' | 'stack' | 'parent'
}

interface NavigationHistoryValue {
  stack: NavStackEntry[]
  backTarget: BackTarget | null
  goBack: () => void
}

const STORAGE_KEY = 'setukavach_nav_stack_v1'
const MAX_STACK_ENTRIES = 20

const NavigationHistoryContext = createContext<NavigationHistoryValue>({
  stack: [],
  backTarget: null,
  goBack: () => {},
})

function readStoredStack(): NavStackEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is NavStackEntry =>
        Boolean(item) &&
        typeof item.href === 'string' &&
        typeof item.pathname === 'string' &&
        typeof item.label === 'string' &&
        isSafeInternalHref(item.href)
    )
  } catch {
    return []
  }
}

function writeStoredStack(stack: NavStackEntry[]): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stack.slice(-MAX_STACK_ENTRIES)))
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function NavStackTracker({
  onRouteChange,
}: {
  onRouteChange: (pathname: string, href: string, fromParam: string | null) => void
}) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const search = searchParams.toString()
  const fromParam = searchParams.get('from')

  useEffect(() => {
    const href = search ? `${pathname}?${search}` : pathname
    onRouteChange(normalizePathname(pathname), href, fromParam)
  }, [pathname, search, fromParam, onRouteChange])

  return null
}

export function NavigationHistoryProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = normalizePathname(usePathname() || '/')
  const [stack, setStack] = useState<NavStackEntry[]>([])
  const [fromParam, setFromParam] = useState<string | null>(null)
  const initializedRef = useRef(false)
  const poppingToRef = useRef<string | null>(null)

  const handleRouteChange = useCallback(
    (nextPath: string, nextHref: string, nextFrom: string | null) => {
      setFromParam(isSafeInternalHref(nextFrom) ? nextFrom.trim() : null)

      setStack((prev) => {
        const base = initializedRef.current ? prev : readStoredStack()
        initializedRef.current = true

        // If this route change came from goBack(), pop without re-pushing.
        if (poppingToRef.current && normalizePathname(poppingToRef.current) === nextPath) {
          poppingToRef.current = null
          const idx = base.map((e) => e.pathname).lastIndexOf(nextPath)
          const popped = idx >= 0 ? base.slice(0, idx + 1) : [{ href: nextHref, pathname: nextPath, label: getRouteLabel(nextPath) }]
          writeStoredStack(popped)
          return popped
        }
        poppingToRef.current = null

        const entry: NavStackEntry = {
          href: nextHref,
          pathname: nextPath,
          label: getRouteLabel(nextPath),
        }

        if (base.length === 0) {
          const initial = [entry]
          writeStoredStack(initial)
          return initial
        }

        const top = base[base.length - 1]
        // Collapse same-pathname query updates in place (e.g., /agents?agent=payments -> ?agent=risk_fraud).
        if (top.pathname === nextPath) {
          if (top.href === nextHref) return base
          const replaced = [...base.slice(0, -1), entry]
          writeStoredStack(replaced)
          return replaced
        }

        // Align stack if the user used browser Back to return to the previous entry.
        if (base.length >= 2 && base[base.length - 2].pathname === nextPath) {
          const trimmed = [...base.slice(0, -2), entry]
          writeStoredStack(trimmed)
          return trimmed
        }

        const next = [...base, entry].slice(-MAX_STACK_ENTRIES)
        writeStoredStack(next)
        return next
      })
    },
    []
  )

  const backTarget = useMemo<BackTarget | null>(() => {
    if (pathname === '/') return null

    // 1. Explicit drill-down return target (?from=/ops)
    if (isSafeInternalHref(fromParam) && normalizePathname(fromParam) !== pathname) {
      return {
        href: fromParam,
        label: getRouteLabel(fromParam),
        source: 'from_param',
      }
    }

    // 2. Previous entry in the in-app navigation stack
    if (stack.length >= 2) {
      const prev = stack[stack.length - 2]
      if (prev && prev.pathname !== pathname) {
        return {
          href: prev.href,
          label: prev.label,
          source: 'stack',
        }
      }
    }

    // 3. Fallback parent only for non-top-level routes on direct URL loads
    const parentHref = ROUTE_PARENTS[pathname]
    if (parentHref && parentHref !== pathname) {
      return {
        href: parentHref,
        label: getRouteLabel(parentHref),
        source: 'parent',
      }
    }

    return null
  }, [pathname, fromParam, stack])

  const goBack = useCallback(() => {
    if (!backTarget) return
    if (backTarget.source === 'stack' && stack.length >= 2) {
      poppingToRef.current = backTarget.href
      const next = stack.slice(0, -1)
      setStack(next)
      writeStoredStack(next)
    } else if (backTarget.source === 'from_param') {
      poppingToRef.current = backTarget.href
    }
    router.push(backTarget.href)
  }, [backTarget, router, stack])

  const value = useMemo<NavigationHistoryValue>(
    () => ({ stack, backTarget, goBack }),
    [stack, backTarget, goBack]
  )

  return (
    <NavigationHistoryContext.Provider value={value}>
      <Suspense fallback={null}>
        <NavStackTracker onRouteChange={handleRouteChange} />
      </Suspense>
      {children}
    </NavigationHistoryContext.Provider>
  )
}

export function useNavigationHistory(): NavigationHistoryValue {
  return useContext(NavigationHistoryContext)
}

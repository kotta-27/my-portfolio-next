'use client'

import { useOptimistic, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import type { Lang } from '@/types'

const LANGS: Lang[] = ['en', 'ja']

/** 言語を cookie に保存する（kotap.dev 上では www と blog で共有）。画面の更新は呼んだ側で行う。街の札からも呼ぶ */
export function saveLang(target: Lang) {
  const domain = location.hostname.endsWith('kotap.dev') ? '; domain=.kotap.dev' : ''
  document.cookie = `lang=${target}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax${domain}`
}

type Props = {
  lang: Lang
  /** 両方の言語をすでに持っている画面（街）用。渡すと、保存と画面の切り替えはこの関数に任せる */
  onSwitch?: (target: Lang) => void
}

/** EN / JA segmented switch; the teal pill slides to the active language. */
export function LangToggle({ lang, onSwitch }: Props) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  // サーバーの返事を待たずに、ボタンの印だけ先に動かす
  const [shown, setShown] = useOptimistic(lang)

  // 言語は URL に載せず cookie に保存する。kotap.dev 上では www と blog で共有する
  function switchTo(target: Lang) {
    if (target === lang) return
    if (onSwitch) {
      onSwitch(target)
      return
    }
    saveLang(target)
    startTransition(() => {
      setShown(target)
      router.refresh()
    })
  }

  return (
    <div
      role="group"
      aria-label="Language"
      className={`plate plate--tile flex items-center gap-[2px] bg-tile p-[3px] text-[11px] font-bold transition-opacity duration-200 ${
        isPending ? 'animate-pulse' : ''
      }`}
    >
      {LANGS.map((target) => {
        const active = target === shown
        return (
          <button
            key={target}
            type="button"
            onClick={() => switchTo(target)}
            disabled={isPending}
            aria-pressed={active}
            className={`relative rounded-[2px] px-[10px] py-[5px] uppercase tracking-[.06em] transition-colors duration-150 ${
              active ? 'text-paper' : 'text-mute hover:text-ink'
            }`}
          >
            {active && (
              <motion.span
                layoutId="lang-pill"
                className="absolute inset-0 rounded-[2px] bg-teal shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.6)]"
                transition={{ type: 'spring', stiffness: 420, damping: 36 }}
              />
            )}
            <span className="relative z-10 inline-block">{target}</span>
          </button>
        )
      })}
    </div>
  )
}

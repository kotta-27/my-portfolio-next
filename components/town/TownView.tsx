'use client'

import { startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { FaGithub, FaXTwitter } from 'react-icons/fa6'
import { SiZenn } from 'react-icons/si'
import { PiArrowRightBold, PiArrowsHorizontalBold, PiEnvelopeSimpleBold, PiXBold } from 'react-icons/pi'
import type { IconType } from 'react-icons'
import type { Lang } from '@/types'
import { town, townLinks, type TownLink } from '@/data/town'
import { SECTIONS, isSection, type Section } from '@/lib/town/sections'
import { DOT } from '@/components/town/dots'
import type { TownBench } from '@/lib/town/scene'
import type { PanelContent } from '@/components/town/Panels'
import { LangToggle, saveLang } from '@/components/LangToggle'
import { useRouter } from 'next/navigation'
import { ThemeToggle, toggleTheme } from '@/components/ThemeToggle'

type Props = {
  /** 最初の言語。そのあとの切り替えは TownView が持つ */
  lang: Lang
  panels: Record<Lang, Record<Section, PanelContent>>
  workImages: string[]
  careerLogos: string[]
}

/** 手前の歩道の看板のアイコン。3D の板に描くため、隠した DOM に描いて SVG を読み取る */
const LINK_ICONS: Record<TownLink['id'], IconType> = { x: FaXTwitter, github: FaGithub, zenn: SiZenn, mail: PiEnvelopeSimpleBold }

/** 吹き出しのキーの絵。キーボードと同じ並び（W が上の段の真ん中、A S D が下の段） */
const WALK_KEYS: { key: string; at: string }[] = [
  { key: 'W', at: 'col-start-2' },
  { key: 'A', at: 'col-start-1' },
  { key: 'S', at: 'col-start-2' },
  { key: 'D', at: 'col-start-3' },
]


/** スマホで下から出るパネルの高さの上限（画面の高さに対する割合）。下の max-h の値とそろえる。中身が短ければ、その高さまで縮む */
const SHEET = { full: 0.86, peek: 0.4 }

/** WebGL が使えないとき、街の代わりに出すリンク */
const FALLBACK: { id: Section; href: string }[] = [
  { id: 'works', href: '/works' },
  { id: 'career', href: '/career' },
  { id: 'output', href: '/output' },
  { id: 'contact', href: 'mailto:mizukou27@gmail.com' },
]

/**
 * トップの「レゴの街」。画面いっぱいに街を描き、建物（左上のボタンでも）を選ぶと人形が歩いていき、着くと中身のパネルが開く。
 * URL の #at-works などで、その建物から始まる（下の一覧の #projects などのアンカーとぶつからないよう、at- を付ける）。
 * three は大きいので、ここが描かれてから読み込む。WebGL が使えないときは、街の代わりに各ページ（/works など）へのリンクを並べる。
 */
export function TownView({ lang: initialLang, panels, workImages, careerLogos }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const aside = useRef<HTMLElement>(null)
  const icons = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const [lang, setLang] = useState(initialLang)
  // 言語を切り替えても街は作り直さない（人形の位置や開いているパネルを保つ）。札から切り替えるときに今の言語を読むための控え
  const langRef = useRef(lang)
  langRef.current = lang
  const bench = useRef<TownBench | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')
  const [open, setOpen] = useState<Section | null>(null)
  const [shown, setShown] = useState<Section | null>(null)
  const [target, setTarget] = useState<Section | null>(null)
  // スマホ: 人形に一番近い建物（下の地図で今いる場所を示す）と、下から出るパネルの高さ（少しだけ / 全部）
  const [near, setNear] = useState<Section>('about')
  const [sheetFull, setSheetFull] = useState(true)
  const sheetDrag = useRef<{ y: number } | null>(null)
  const stick = useRef<HTMLDivElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const t = town[lang]

  /** 文言は日英とも手元にあるので、すぐ切り替える。サーバーの取り直しは裏で行う（戻る・進むで古い言語のページを出さないため） */
  const switchLang = useCallback((target: Lang) => {
    saveLang(target)
    setLang(target)
    document.documentElement.lang = target
    startTransition(() => router.refresh())
  }, [router])

  const go = useCallback((id: Section) => {
    setTarget(id)
    if (location.hash !== `#at-${id}`) history.replaceState(null, '', `#at-${id}`)
    bench.current?.goTo(id)
  }, [])
  const close = useCallback(() => {
    // ✕ はパネルと一緒に消えるので、フォーカスを街へ戻す
    host.current?.focus({ preventScroll: true })
    setOpen(null)
    setTarget(null)
    if (location.hash.startsWith('#at-')) history.replaceState(null, '', location.pathname + location.search)
  }, [])

  useEffect(() => {
    const el = host.current
    if (!el) return
    let cancelled = false
    const probe = document.createElement('canvas')
    if (!(probe.getContext('webgl2') ?? probe.getContext('webgl'))) {
      setState('none')
      return
    }
    // 看板の文字を正しい書体で書くため、Web フォントを待ってから組む
    Promise.all([import('@/lib/town/scene'), document.fonts.ready]).then(([{ mountTown }]) => {
      if (cancelled) return
      bench.current = mountTown(el, {
        labels: t.buildings,
        links: townLinks.map((l) => ({ ...l, icon: icons.current?.querySelector(`[data-icon="${l.id}"]`)?.innerHTML ?? '' })),
        dark: document.documentElement.classList.contains('dark'),
        onToggleTheme: toggleTheme,
        lang,
        onToggleLang: () => switchLang(langRef.current === 'ja' ? 'en' : 'ja'),
        onLink: (href) => {
          if (href.startsWith('mailto:')) location.href = href
          else window.open(href, '_blank', 'noopener,noreferrer')
        },
        workImages,
        careerLogos,
        focusDim: true,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        onArrive: (id) => setOpen(id),
        onNear: (id) => setNear(id),
        stick: stick.current,
        bubble: bubble.current,
        onLeave: (toStreet) => {
          setOpen(null)
          // 通りに出たら、どの建物も選んでいない状態に戻す
          if (toStreet) {
            setTarget(null)
            if (location.hash.startsWith('#at-')) history.replaceState(null, '', location.pathname + location.search)
          }
        },
        onReady: () => setState('ready'),
      })
      const first = location.hash.replace(/^#at-/, '')
      // URL で建物を指定されていればそこへ入る。なければ ABOUT の家の前まで歩いてきて、パネルは開かずに家を弾ませる
      window.setTimeout(() => bench.current?.goTo(isSection(first) ? first : 'about', { open: isSection(first) }), 500)
      if (isSection(first)) setTarget(first)
    })
    const onHash = () => {
      const id = location.hash.replace(/^#at-/, '')
      if (isSection(id)) {
        setTarget(id)
        bench.current?.goTo(id)
      }
    }
    window.addEventListener('hashchange', onHash)
    // 上のボタンでライト / ダークを切り替えたら、街のレバーも倒す
    const themeWatch = new MutationObserver(() => bench.current?.setDark(document.documentElement.classList.contains('dark')))
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => {
      cancelled = true
      window.removeEventListener('hashchange', onHash)
      themeWatch.disconnect()
      bench.current?.dispose()
      bench.current = null
    }
    // 街は 1 度だけ組む。言語が変わっても作り直さず、札の向きだけ合わせる（下の effect）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 上のボタンで言語を切り替えたときも、街の札を回す
  useEffect(() => {
    bench.current?.setLang(lang)
  }, [lang])

  // カメラは、パネルが実際に覆う高さに合わせる（scrollHeight = 中身の高さ）
  useEffect(() => {
    const el = aside.current
    const limit = sheetFull ? SHEET.full : SHEET.peek
    const sheet = el?.parentElement ? Math.min(limit, el.scrollHeight / el.parentElement.clientHeight) : limit
    bench.current?.setPanelOpen(open !== null, el?.offsetWidth, sheet)
  }, [open, sheetFull, lang])

  // 閉じるときは、下へ隠れきるまで中身を残す（先に消すと、パネルが急に縮んで見える）
  useEffect(() => {
    if (open) {
      setShown(open)
      return
    }
    const timer = window.setTimeout(() => setShown(null), 500)
    return () => window.clearTimeout(timer)
  }, [open])

  // 建物に着いたら、パネルは上まで開いた状態から（つまみを下へ引くと縮む）
  useEffect(() => {
    // 閉じるときに戻すと、隠れながら伸びて見えるので、開いたときだけ
    if (open) setSheetFull(true)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  const section = open ?? shown
  const panel = section ? panels[lang][section] : null

  return (
    <section aria-label={t.label} className="relative h-[100svh] min-h-[560px] overflow-hidden bg-gradient-to-b from-tile/60 to-soft">
      {/* 街の描画先。← → で歩けるよう、フォーカスを受けられるようにする */}
      <div ref={host} tabIndex={0} aria-label={t.hint} className="absolute inset-0 outline-none" />

      {/* 看板のアイコンの元（見えない）。three の板に描くときに SVG を読み取る */}
      <div ref={icons} aria-hidden className="hidden">
        {townLinks.map((l) => {
          const Icon = LINK_ICONS[l.id]
          return (
            <span key={l.id} data-icon={l.id}>
              <Icon />
            </span>
          )
        })}
      </div>

      <nav aria-label="Main" className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-2 p-3 sm:p-5">
        <a href="/" className="flex items-center gap-[10px] rounded-[12px] bg-tile/90 px-[13px] py-[13px] text-[16px] font-extrabold sm:px-[14px] sm:py-[10px] dark:ring-1 dark:ring-inset dark:ring-ink/20 tracking-[-0.02em] text-ink no-underline shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.12)]">
          <span aria-hidden className="mini-brick mt-[3px] h-[10px] w-[17px] rounded-[3px]" />
          <span className="sr-only sm:not-sr-only">Kota Mizuno</span>
        </a>
        {SECTIONS.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => go(id)}
            aria-current={target === id ? 'true' : undefined}
            className={`hidden rounded-[10px] px-[11px] py-[10px] font-mono sm:inline-block text-[11.5px] font-extrabold tracking-[.06em] shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.14)] transition-colors duration-150 active:translate-y-[2px] active:shadow-[0_1px_0_rgb(var(--shadow-rgb)/0.14)] sm:px-[13px] sm:text-[12px] ${
              target === id ? 'bg-ink text-paper' : 'bg-tile/90 text-ink hover:bg-tile dark:ring-1 dark:ring-inset dark:ring-ink/20 dark:hover:ring-ink/40'
            }`}
          >
            {t.buildings[id].title}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle />
          <LangToggle lang={lang} onSwitch={switchLang} />
        </div>
      </nav>

      {state === 'none' && (
        <div className="absolute inset-0 grid place-items-center p-6 text-center">
          <div className="flex flex-col items-center gap-5">
            <span className="text-[44px] font-extrabold tracking-[-0.04em] sm:text-[72px]">Kota Mizuno</span>
            <ul className="flex flex-wrap justify-center gap-x-6 gap-y-2">
              {FALLBACK.map((l) => (
                <li key={l.href}>
                  <a href={l.href} className="inline-flex items-center gap-[6px] text-[15px] font-bold text-teal no-underline">
                    {t.buildings[l.id].sub}
                    <PiArrowRightBold className="text-[12px]" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}


      {/* 人形の頭の右横の吹き出し。PC は W A S D のキーの絵、タッチの端末（data-touch=true）は左右の矢印と「スワイプで歩けるよ！」。
          位置と出し入れ（data-state: off / on / gone）・data-touch は街が合わせる（lib/town/scene.ts）。
          出すときは少し間をおいてから、歩き始めたら（gone）ゆっくり浮きながら消える。白い壁や道に溶けないよう、濃い地（ink）に白いキー。
          狭い画面では小さく（人形の右の空きに収める） */}
      <div ref={bubble} aria-hidden data-state="off" data-touch="false" className="group pointer-events-none absolute z-[5] -translate-y-1/2 pl-[10px] sm:pl-[14px]">
        <div className="relative flex translate-y-1 items-center gap-[9px] whitespace-nowrap rounded-[12px] bg-ink px-[11px] py-[8px] text-[13px] font-bold leading-[1.35] text-paper opacity-0 shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.22),0_8px_20px_rgb(var(--shadow-rgb)/0.18)] transition-[opacity,transform] duration-300 group-data-[state=gone]:-translate-y-3 group-data-[state=on]:translate-y-0 group-data-[state=gone]:duration-1000 group-data-[state=on]:opacity-100 group-data-[state=on]:delay-300 motion-reduce:!transform-none sm:gap-[14px] sm:rounded-[16px] sm:px-[18px] sm:py-[13px] sm:text-[17px]">
          <span className="grid shrink-0 grid-cols-3 gap-[2px] group-data-[touch=true]:hidden sm:gap-[3px]">
            {WALK_KEYS.map(({ key, at }) => (
              <kbd key={key} className={`grid h-[19px] w-[19px] place-items-center rounded-[4px] bg-paper font-mono text-[10.5px] font-extrabold leading-none text-ink shadow-[0_1.5px_0_rgb(var(--shadow-rgb)/0.45)] sm:h-[26px] sm:w-[26px] sm:rounded-[6px] sm:text-[13px] ${at}`}>
                {key}
              </kbd>
            ))}
          </span>
          <span className="group-data-[touch=true]:hidden">{t.walkBubble}</span>
          <PiArrowsHorizontalBold className="hidden shrink-0 text-[20px] group-data-[touch=true]:block sm:text-[26px]" />
          <span className="hidden group-data-[touch=true]:block">
            {t.walkBubbleTouch[0]}
            <br />
            {t.walkBubbleTouch[1]}
          </span>
          <span aria-hidden className="absolute right-full top-1/2 -mr-[6px] -mt-[6px] h-3 w-3 rotate-45 rounded-[2px] bg-ink sm:-mr-2 sm:-mt-2 sm:h-4 sm:w-4 sm:rounded-[3px]" />
        </div>
      </div>

      {/* タッチの端末: 押した場所に出るスティック（ぷにコン）。位置とつまみの傾きは街が合わせる（lib/town/scene.ts） */}
      <div
        ref={stick}
        aria-hidden
        data-on="false"
        className="pointer-events-none absolute z-[6] -ml-12 -mt-12 h-24 w-24 rounded-full bg-tile/45 shadow-[inset_0_0_0_2px_rgb(var(--ink)/0.22),0_2px_10px_rgb(var(--shadow-rgb)/0.15)] backdrop-blur-[2px] transition-opacity duration-150 data-[on=false]:opacity-0"
      >
        <span className="absolute left-1/2 top-1/2 -ml-[22px] -mt-[22px] grid h-11 w-11 place-items-center rounded-full bg-tile shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.2)]">
          <span className="h-5 w-5 rounded-full bg-teal" />
        </span>
      </div>

      {/* スマホ: 下の街の地図。今いる場所を濃くし、押すとその建物へ歩く。横に指を滑らせても歩ける */}
      <nav
        aria-label={t.mapLabel}
        className={`absolute inset-x-0 bottom-3 z-10 flex justify-center px-3 transition-opacity duration-300 sm:hidden ${open ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
      >
        <ol className="flex items-end gap-[2px] rounded-[14px] bg-tile/90 p-[5px] shadow-[0_3px_0_rgb(var(--shadow-rgb)/0.12)] backdrop-blur-sm dark:ring-1 dark:ring-inset dark:ring-ink/20">
          {SECTIONS.map((id) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => go(id)}
                aria-current={near === id ? 'location' : undefined}
                className={`flex flex-col items-center gap-[5px] rounded-[10px] px-[9px] pb-[6px] pt-[7px] font-mono text-[9.5px] font-extrabold tracking-[.04em] transition-colors duration-200 ${
                  near === id ? 'bg-ink text-paper' : 'text-mute'
                }`}
              >
                <span aria-hidden className={`h-[7px] w-[12px] rounded-[2px] ${DOT[id]} ${near === id ? 'ring-[1.5px] ring-paper/80' : 'opacity-60'}`} />
                {t.buildings[id].title}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <aside
        ref={aside}
        aria-live="polite"
        aria-hidden={!open}
        className={`absolute z-20 flex flex-col gap-[14px] overflow-y-auto overflow-x-hidden rounded-[20px] bg-tile px-4 pb-[26px] sm:px-6 pt-[22px] text-ink shadow-[0_6px_0_rgb(var(--shadow-rgb)/0.1),0_20px_50px_rgb(var(--shadow-rgb)/0.12)] transition-transform duration-[450ms] ease-[cubic-bezier(.2,.8,.2,1)] inset-x-[4px] bottom-[4px] ${sheetFull ? 'max-h-[86%]' : 'max-h-[40%]'} transition-[transform,max-height] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-[84px] sm:max-h-none sm:w-[min(600px,54%)] ${
          open ? 'translate-x-0 translate-y-0' : 'translate-y-[calc(100%+20px)] sm:translate-x-[calc(100%+30px)] sm:translate-y-0'
        }`}
      >
        {panel && section && (
          <>
            {/* スマホ: つまみ。上へ引くと全部、下へ引くと少しだけ（少しだけのときは閉じる）。タップで切り替え */}
            <button
              type="button"
              aria-label={sheetFull ? t.sheetLess : t.sheetMore}
              onPointerDown={(e) => {
                sheetDrag.current = { y: e.clientY }
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerUp={(e) => {
                const dy = sheetDrag.current ? e.clientY - sheetDrag.current.y : 0
                sheetDrag.current = null
                if (dy < -24) setSheetFull(true)
                else if (dy > 24) {
                  // 中身が短くて縮める余地がほとんどなければ、そのまま閉じる
                  const el = aside.current
                  const canShrink = !!el?.parentElement && el.scrollHeight > el.parentElement.clientHeight * (SHEET.peek + 0.1)
                  if (sheetFull && canShrink) setSheetFull(false)
                  else close()
                } else setSheetFull((v) => !v)
              }}
              className="-mx-4 -mt-[14px] mb-[-6px] flex touch-none justify-center py-2 sm:hidden"
            >
              <span aria-hidden className="h-[5px] w-[44px] rounded-full bg-ink/20" />
            </button>
            <header className="flex items-center gap-[10px]">
              <span aria-hidden className={`h-[14px] w-[14px] rounded-[3px] shadow-[0_2px_0_rgb(0_0_0/0.18)] ${DOT[section]}`} />
              <span className="font-mono text-[12px] font-bold tracking-[.08em] text-mute">{panel.eyebrow}</span>
              <button type="button" onClick={close} aria-label={t.close} className="ml-auto grid h-8 w-8 place-items-center rounded-[9px] bg-soft text-mute hover:text-ink">
                <PiXBold className="text-[14px]" />
              </button>
            </header>
            {panel.title ? <h2 className="text-[30px] font-extrabold leading-[1.15] tracking-[-0.03em]">{panel.title}</h2> : <h2 className="sr-only">{panel.eyebrow}</h2>}
            {panel.body}
          </>
        )}
      </aside>
    </section>
  )
}


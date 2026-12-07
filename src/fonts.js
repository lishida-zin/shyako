export const fonts = {
  default: { label: '標準（BIZ UDPゴシック）', family: 'BIZ UDPGothic' },
  ud: {
    label: 'UDゴシック（文字幅がそろう）', family: 'BIZ UDGothic',
    load: () => Promise.all([import('@fontsource/biz-udgothic/400.css'), import('@fontsource/biz-udgothic/700.css')]),
  },
  noto: {
    label: 'すっきりしたゴシック', family: 'Noto Sans JP',
    load: () => Promise.all([import('@fontsource/noto-sans-jp/400.css'), import('@fontsource/noto-sans-jp/700.css')]),
  },
  mplus: {
    label: 'やわらかいゴシック', family: 'M PLUS 1p',
    load: () => Promise.all([import('@fontsource/m-plus-1p/400.css'), import('@fontsource/m-plus-1p/700.css')]),
  },
  maru: {
    label: '丸ゴシック', family: 'Kosugi Maru',
    load: () => import('@fontsource/kosugi-maru/400.css'),
  },
  textbook: {
    label: '教科書風', family: 'Klee One',
    load: () => Promise.all([import('@fontsource/klee-one/400.css'), import('@fontsource/klee-one/600.css')]),
  },
  serif: {
    label: '明朝体', family: 'Noto Serif JP',
    load: () => Promise.all([import('@fontsource/noto-serif-jp/400.css'), import('@fontsource/noto-serif-jp/700.css')]),
  },
  handwritten: {
    label: '手書き風', family: 'Yomogi',
    load: () => import('@fontsource/yomogi/400.css'),
  },
}

export function isFont(value) {
  return Object.hasOwn(fonts, value)
}

export const themes = {
  classic: '標準',
  pop: 'ポップ',
  pastel: 'パステル',
  sea: '海辺',
  citrus: 'シトラス',
  sakura: 'さくら',
  lavender: 'ラベンダー',
  forest: '森',
  peach: 'ピーチ',
  cafe: 'カフェ',
  mono: 'モノトーン',
  dark: 'ダーク',
}

export function isTheme(value) {
  return Object.hasOwn(themes, value)
}

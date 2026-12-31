/** Copy owned by the Quote interaction plugin. */

/** Quote plugin dictionary namespace. */
export const NS = 'messageQuotes'

/** Simplified Chinese dictionary and key source. */
export const zh = {
  'quote.add': '引用文本',
  'quote.jump': '跳转到原文',
  'quote.notFound': '原文不在当前已加载的对话里',
  'quote.copy': '复制引用',
  'quote.copied': '已复制',
  'quote.back': '↩ 回到刚才',
  'quote.backHint': '回到跳转前的位置（Esc）',
}

/** Supported Quote interaction copy keys. */
export type MessageQuotesKey = keyof typeof zh

/** English dictionary. */
export const en: Record<MessageQuotesKey, string> = {
  'quote.add': 'Quote text',
  'quote.jump': 'Jump to the quoted text',
  'quote.notFound': 'The quoted text is not in the loaded conversation',
  'quote.copy': 'Copy quote',
  'quote.copied': 'Copied',
  'quote.back': '↩ Return',
  'quote.backHint': 'Return to where you were (Esc)',
}

/** Japanese dictionary. */
export const ja = {
  'quote.add': 'テキストを引用',
  'quote.jump': '引用元のテキストへ移動',
  'quote.notFound': '引用元のテキストは読み込まれた会話に見つかりません',
  'quote.copy': '引用をコピー',
  'quote.copied': 'コピーしました',
  'quote.back': '↩ 戻る',
  'quote.backHint': '元の位置に戻る (Esc)',
} satisfies Record<MessageQuotesKey, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'quote.add': 'Texto de cotización',
  'quote.jump': 'Ir al texto citado',
  'quote.notFound': 'El texto citado no está en la conversación cargada',
  'quote.copy': 'Copiar cita',
  'quote.copied': 'Copiado',
  'quote.back': '↩ Volver',
  'quote.backHint': 'Volver a tu posición anterior (Esc)',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'quote.add': 'Texte de citation',
  'quote.jump': 'Aller au texte cité',
  'quote.notFound': 'Le texte cité ne figure pas dans la conversation chargée',
  'quote.copy': 'Copier la citation',
  'quote.copied': 'Copié',
  'quote.back': '↩ Retour',
  'quote.backHint': 'Revenir à la position précédente (Échap)',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'quote.add': 'Zitattext',
  'quote.jump': 'Zum zitierten Text springen',
  'quote.notFound': 'Der zitierte Text befindet sich nicht in der geladenen Unterhaltung',
  'quote.copy': 'Zitat kopieren',
  'quote.copied': 'Kopiert',
  'quote.back': '↩ Zurück',
  'quote.backHint': 'Zur vorherigen Position zurückkehren (Esc)',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'quote.add': 'Цитировать текст',
  'quote.jump': 'Перейти к цитируемому тексту',
  'quote.notFound': 'Цитируемый текст не найден в загруженном диалоге',
  'quote.copy': 'Копировать цитату',
  'quote.copied': 'Скопировано',
  'quote.back': '↩ Назад',
  'quote.backHint': 'Вернуться на прежнюю позицию (Esc)',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'quote.add': 'Citação de texto',
  'quote.jump': 'Ir para o texto citado',
  'quote.notFound': 'O texto citado não está na conversa carregada',
  'quote.copy': 'Copiar citação',
  'quote.copied': 'Copiado',
  'quote.back': '↩ Voltar',
  'quote.backHint': 'Voltar à posição anterior (Esc)',
} satisfies Record<keyof typeof en, string>

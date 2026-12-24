// 只有桌面构建拥有整个文档和验收接口。嵌入包由 vite.chat.mjs 在构建期关闭。
declare const __LITCH_EMBED__: boolean
export const standalone = typeof __LITCH_EMBED__ === 'undefined'

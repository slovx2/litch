package dev.litch.scroll

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// 为嵌套在 Pressable 与竖向列表中的横向 ScrollView 提供原生手势仲裁。
class LitchScrollModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LitchScroll")
    View(NestedHorizontalScrollGuardView::class) {}
  }
}

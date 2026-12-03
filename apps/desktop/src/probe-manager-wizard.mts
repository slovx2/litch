import type { FilesKit } from './probe-files-kit.mjs'

export type ManagerWizard = (harness: string) => Promise<void>

/** 跟文件面板探针一样，在沙箱页面里安装；只观察和操作正式表单。 */
export function installManagerWizard(): boolean {
  const page = window as unknown as { __filesKit: FilesKit; __managerWizard?: ManagerWizard }
  const { one, until, frame } = page.__filesKit
  const runtime = '[data-manager-step="runtime"]'
  page.__managerWizard = async (harness) => {
    const picker = await until('经理 harness 选择项', () => {
      const select = one<HTMLSelectElement>(`${runtime} [data-manager-field="harness"]`)
      return select && [...select.options].some((option) => option.value === harness) && select
    })
    if (picker.value !== harness) {
      picker.value = harness
      picker.dispatchEvent(new Event('change', { bubbles: true }))
      await frame()
    }
    // 两个真实夹具都提供模型。只有“默认”时清单仍可能在途，
    // 此时点下一步只会留下校验错误，回包后不会自动跳到任务分配。
    const next = await until(
      `${harness} 的经理模型清单和下一步按钮`,
      () =>
        one<HTMLSelectElement>(`${runtime} [data-manager-field="harness"]`)?.value === harness &&
        [
          ...(one<HTMLSelectElement>(`${runtime} [data-manager-field="model"]`)?.options ?? []),
        ].some((option) => option.value !== '') &&
        one<HTMLButtonElement>(`${runtime} button[type="submit"]:enabled`),
      90_000,
    )
    next.click()
    await frame()
  }
  return true
}

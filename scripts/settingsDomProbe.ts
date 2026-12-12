/**
 * scripts/settingsDomProbe.ts — adj922 冒烟夹具：在**无头浏览器**里把设置页真的建一遍。
 *
 * 由冒烟的 adj922 一节这样用：生成一个几行的入口（`import { IJipuSettingTab } from '../src/settings'`
 * ＋ `import { runSettingsProbe } from '../scripts/settingsDomProbe'` ＋ 调用），用 esbuild 打成
 * 浏览器包、塞进一个空白 HTML（只有一个 `<pre id="out">`），再用 `--dump-dom` 取回量到的 JSON。
 *
 * 量什么：**按页签点按钮之后**，该页签那个 `.ijipu-settings-panel` 里
 *  · `.setting-item` 的条数（itemCount）与**逐条的 `.setting-item-name` 文本**（names，按 DOM 顺序）；
 *  · 面板的**直接子元素 class 序列**（panelChildren，用来钉"赞赏图必须是最后一个子元素"）；
 *  · `.ijipu-donate-qr` 的个数（qr，证明「说明」真的建出来了、夹具没空跑）。
 *
 * ⚠ 入口要**按页签点一下按钮**再量（`display()` 默认停在「嵌入版」）：用户报的正是**切到「说明」之后**
 *   才出现的多出来的一段，只有点过去才看得到。
 */

/** 只要求"能 new、能 display"——真类是 `src/settings.ts` 的 `IJipuSettingTab`（浏览器包里同一个类） */
type SettingTabCtor = new (app: unknown, plugin: unknown) => { containerEl: HTMLElement; display: () => void }

const TABS = ['设置', '嵌入版', '说明', '诊断']

/** 夹具的假宿主：只给设置页会读到的东西（真值形态照抄 `main.ts` 的字段名） */
function makeHost(showDiagnostics: boolean): {
  app: unknown
  plugin: Record<string, unknown> & { settings: Record<string, unknown>; savedCount: number }
} {
  const plugin: Record<string, unknown> & { settings: Record<string, unknown>; savedCount: number } = {
    manifest: { id: 'ijipu', version: '0.38.0' },
    settings: {
      embedIjuipu: true,
      embedRoot: '',
      embedOpenMode: 'right',
      embedFollowTheme: true,
      exportRange: 'view',
      imageScale: 2,
      /** adj1327：诊断页签由它控制（夹具里显式给值，免得依赖"缺省 undefined"） */
      showDiagnostics,
    },
    allowExternalApi: false,
    /** adj1327：记录"保存过几次"，用来证明点开关真的写回了设置 */
    savedCount: 0,
    saveSettings: async () => {
      plugin.savedCount += 1
    },
    registerSettingsRefresh: () => undefined,
    /** adj1333：设置页新增「语言」项，要读/写插件语言（= 与嵌入版共用的 `ijipu.locale`） */
    getUiLocale: () => 'zh-CN',
    setUiLocale: () => undefined,
    syncEmbedRibbon: () => undefined,
    disposeEmbed: async () => undefined,
    soundfontPath: (id: string) => '.obsidian/plugins/ijipu/soundfonts/' + id + '.sf2',
    readSoundfont: async () => null,
    importSoundfont: async () => ({ ok: true }),
    buildDiagnosticsReport: () => '（夹具）诊断报告',
    lastCropInfo: null,
    lastToolbarInfo: null,
    lastToolbarClick: null,
    lastEmbedError: null,
  }
  const app = { vault: { configDir: '.obsidian' } }
  return { app, plugin }
}

export function runSettingsProbe(IJipuSettingTab: SettingTabCtor): void {
  type ProbeHost = ReturnType<typeof makeHost>
  const buildTab = (tab: string, showDiagnostics: boolean): { containerEl: HTMLElement; host: ProbeHost } => {
    const containerEl = document.createElement('div')
    containerEl.className = 'vertical-tab-content'
    // adj1327：真宿主里设置页是**挂在文档上**的；detached 的 checkbox 点下去只改 checked、
    // Chrome 不派发 change（实测），夹具会误判"开关没接线"。挂上再点，才等价于用户操作。
    document.body.appendChild(containerEl)
    const host = makeHost(showDiagnostics)
    const t = new (IJipuSettingTab as unknown as SettingTabCtor)(host.app, host.plugin)
    t.containerEl = containerEl
    t.display()
    const btns = Array.from(containerEl.querySelectorAll('button.ijipu-settings-tab')) as HTMLElement[]
    const btn = btns.find((b) => (b.textContent ?? '') === tab)
    if (!btn) throw new Error('夹具：找不到页签按钮 ' + tab)
    btn.click()
    return { containerEl, host }
  }
  const measure = async (tab: string, showDiagnostics: boolean): Promise<unknown> => {
    const { containerEl } = buildTab(tab, showDiagnostics)
    /**
     * adj1331：音色库说明是**异步**填的（`readSoundfont` 之后 `setDesc`）。`display()` 里那个
     * async IIFE 在 `await` 处让出，微任务要等本段同步代码跑完才执行 ⇒ 这里必须 `await` 一次
     * 再量，否则量到的是「正在读取…」占位（断言"说明里写了什么"就落空了）。
     */
    await Promise.resolve()
    await Promise.resolve()
    const panel = containerEl.querySelector('.ijipu-settings-panel') as HTMLElement
    const items = Array.from(panel.querySelectorAll('.setting-item')) as HTMLElement[]
    return {
      tab,
      buttons: Array.from(containerEl.querySelectorAll('button.ijipu-settings-tab')).map((b) => b.textContent),
      panelChildren: Array.from(panel.children).map((c) => c.className),
      itemCount: items.length,
      names: items.map((it) => {
        const n = it.querySelector('.setting-item-name')
        return n ? (n.textContent ?? '') : ''
      }),
      /** adj1331：渲染后的说明文字 —— 用来钉"不得再出现 `**` / 反引号"（Obsidian 不渲染 Markdown） */
      descs: items.map((it) => it.querySelector('.setting-item-description')?.textContent ?? ''),
      qr: panel.querySelectorAll('.ijipu-donate-qr').length,
    }
  }
  /**
   * adj1327 实测：在「设置」页把「显示诊断信息」开关**真的点两下**——
   * 第一下 ⇒ 多出「诊断」页签且设置写回；第二下 ⇒ 回到三页。
   * 这条不靠"源码里写了 onChange"，靠 DOM 里点出来的结果。
   */
  const toggleCase = (): unknown => {
    const { containerEl, host } = buildTab('设置', false)
    const buttons = (): (string | null)[] =>
      Array.from(containerEl.querySelectorAll('button.ijipu-settings-tab')).map((b) => b.textContent)
    const checkbox = (): HTMLInputElement | null => {
      const items = Array.from(containerEl.querySelectorAll('.setting-item')) as HTMLElement[]
      const item = items.find((it) => (it.querySelector('.setting-item-name')?.textContent ?? '') === '显示诊断信息')
      return item ? (item.querySelector('input[type="checkbox"]') as HTMLInputElement | null) : null
    }
    const before = buttons()
    const box1 = checkbox()
    if (!box1) throw new Error('夹具：设置页找不到「显示诊断信息」开关')
    box1.click()
    const afterOn = buttons()
    const checkedOn = checkbox()?.checked === true
    const savedOn = host.plugin.savedCount > 0 && host.plugin.settings.showDiagnostics === true
    const box2 = checkbox()
    if (!box2) throw new Error('夹具：打开后开关消失了')
    box2.click()
    const afterOff = buttons()
    const savedOff = host.plugin.settings.showDiagnostics === false
    return { before, afterOn, afterOff, savedOn, savedOff, checkedOn, savedCount: host.plugin.savedCount }
  }
  const out = document.getElementById('out')
  if (out) {
    /**
     * adj1327：两套量法——
     *  · `default`：开关关着（默认）⇒ 按钮应只有「设置」「嵌入版」「说明」；
     *  · `diag`：开关打开 ⇒ 四页都在，原 adj922 的交叉/顺序断言继续用这一套。
     *
     * adj1331：音色库说明是**异步**填的（`readSoundfont` 之后 `setDesc`）⇒ 等一个宏任务再量，
     * 否则量到的是「正在读取…」那句占位、断言"说明里写了什么"就落空了。
     */
    setTimeout(() => {
      void (async () => {
        const def = await Promise.all(['设置', '嵌入版', '说明'].map((tab) => measure(tab, false)))
        const diag = await Promise.all(TABS.map((tab) => measure(tab, true)))
        out.textContent = JSON.stringify({ default: def, diag, toggle: toggleCase() })
      })()
    }, 0)
  }
}

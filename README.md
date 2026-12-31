# 对比图工坊 · Compare Chart Studio

把手机/数码产品的参数表，变成一张可直接分享的高清对比图。支持 **Windows / macOS 桌面版**，也可以作为网页版运行。

![示例成图](samples/sample-huawei-series.png)

## 功能

- **联网添加手机**：输入机型 → 选择配色与图片角度 → 一键填入 8 项标准参数并加入对比图
- **联网换图**：联网添加的机型点击缩略图会直接弹出该机型的全部配色与官方图片（来自联网数据），点击任意一张即可替换当前产品图，无需重新搜索；也支持改用本地上传
- **官网补齐**：华为机型若 ZOL 缺少无线充电 / 卫星通信 / 特色功能，会自动用华为官网规格页补齐
- **先用中关村，没有再官网**：中关村在线没有精确匹配时，自动回退到品牌官网
- **已接入官网备用通道**：vivo / iQOO、华为、荣耀、OPPO、Apple
- **真实示例数据**：默认示例为华为 nova 14 Ultra / nova 15 Ultra / nova 16 / Pura 90，参数与价格来自品牌官方及 ZOL
- **配色与渲染图**：自动抓取配色，白底/透明渲染图自动抠成透明底并压缩
- **自由编辑**：2–6 个产品、1–10 个对比项、0–4 条结论标签；支持排序、增删、选中文字多色高亮
- **主题**：曜石黑、午夜蓝、云母白、雾霭灰；6 种强调色；网格底纹开关
- **导出**：PNG 1× / 2× / 3×（最高 4800×2700）；配置 JSON 导入导出
- **本地优先**：所有编辑与图片处理都在本机完成，不上传服务器；自动保存


## 动效与交互（v1.4）

界面动效移植自 8 个开源动效库的核心思路，全部以原生 CSS / JS 实现（零构建、零依赖）：

| 来源 | 落地内容 |
|---|---|
| [gre/bezier-easing](https://github.com/gre/bezier-easing) | JS 侧 `bezierEasing()` 缓动求解器（二分 + Newton-Raphson），统一 `--ease-spring` / `--ease-out-quint` 等曲线 |
| [motiondivision/motion](https://github.com/motiondivision/motion) | 弹簧曲线、面板/列表错峰入场、弹窗弹簧进出场、画布更新脉冲、行高展开动画、`prefers-reduced-motion` 降级 |
| [barvian/number-flow](https://github.com/barvian/number-flow) | 底部「N 个产品 · N 个对比项」逐位滚动数字 |
| [clauderic/dnd-kit](https://github.com/clauderic/dnd-kit) | 产品/对比项列表拖拽排序（把手拖动、占位让位、弹性落位、触屏支持） |
| [rdev/liquid-glass-react](https://github.com/rdev/liquid-glass-react) | 按钮指针高光跟随、折射内阴影与按压回弹 |
| [imskyleen/animate-ui](https://github.com/imskyleen/animate-ui) | 侧栏滑动标签 pill（弹簧位移）、磁吸导出按钮 |
| [DavidHDev/react-bits](https://github.com/DavidHDev/react-bits) | 标题/结果逐字拆字入场、点击涟漪、背景光斑 |
| [magicuidesign/magicui](https://github.com/magicuidesign/magicui) | 主题卡片边框流光、导出按钮光泽扫过 + 进度条 |

## 下载

- **macOS**：前往 [Releases](../../releases/latest) 下载 `.dmg` 或 `.zip`
  - Intel 芯片：`CompareChartStudio-*-mac-x64.dmg`
  - Apple Silicon（M 系列）：`CompareChartStudio-*-mac-arm64.dmg`
- **Windows**：前往 [Releases](../../releases/latest) 下载 `CompareChartStudio-*-win-x64.exe` 单文件便携版，双击即用；也可用 `npm run dist:win` 本地构建

### macOS 首次打开说明

本项目的 macOS 包未使用 Apple 开发者证书公证，但已做 ad-hoc 签名。首次打开若提示“无法验证开发者”：

1. 打开“应用程序”，右键 `对比图工坊.app` → 选择“打开” → 再点“打开”；或
2. 在终端执行：

```bash
xattr -dr com.apple.quarantine "/Applications/对比图工坊.app"
```

## 本地开发

环境：Node.js 22+（建议），Windows / macOS 均可。

```bash
npm install
npm start          # 启动桌面应用（开发模式）
```

### 打包

```bash
# Windows 单文件便携版（在 Windows 上执行）
npm run dist:win

# macOS dmg + zip（必须在 macOS 上执行，CI 使用 macos-26-intel）
npm run dist:mac
```

Windows 本地构建若 Electron 下载缓慢，可设置镜像：

```bash
set ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/
```

### GitHub Actions 自动构建 macOS

仓库包含 [`.github/workflows/build-macos.yml`](.github/workflows/build-macos.yml)：

- 推送 `v*` 标签（如 `v1.3.0`）或手动触发 `workflow_dispatch`
- 在 `macos-26-intel` 上以矩阵并行构建 Intel x64 与 Apple Silicon arm64 的 `dmg` / `zip`
- 构建失败时自动清理挂载点并重试（规避 runner 上 dmg 偶发 `Resource busy`）
- 自动上传构建产物，并在标签构建时创建 GitHub Release

## 项目结构

```text
.
├── main.js                     # Electron 主进程（内嵌本地服务、窗口、菜单、导出另存为）
├── app/
│   ├── 对比图生成器.html        # 界面 + Canvas 渲染 + 图片处理（单文件）
│   ├── server.js               # 本地服务：ZOL 查询 + 官网调度 + 图片代理
│   └── official.js             # 品牌官网备用解析（华为/荣耀/OPPO/Apple）
├── build/icon.icns             # macOS 图标
├── icon.ico / icon.png         # Windows / 通用图标
├── samples/                    # 示例成图
└── .github/workflows/          # macOS 自动构建
```

## 联网查询顺序

1. **ZOL 中关村在线**：搜索并精确匹配机型，有结果就直接使用
2. **品牌官网备用**：中关村没有精确匹配时依次查询
   - vivo / iQOO：vivo 官网参数页
   - 华为：华为官网规格页 + 产品页价格/卫星通信
   - 荣耀：荣耀官网规格页
   - OPPO：OPPO 官网规格页
   - Apple：Apple 中国官网技术规格页 + 官方动态价格接口
3. 官网也没有时，返回中关村模糊结果供手动选择

### 已知边界

- 荣耀、OPPO 官网静态页不提供价格，官网兜底时“参考价格”会显示“暂无数据”
- 小米/红米、三星、一加、realme、魅族等品牌暂未单独编写官网适配器，仍以中关村为主
- 参数、配色与价格可能随版本、地区和时间变化，请以品牌官方发布为准
- 官网图片与参数版权归各品牌所有，本工具仅用于个人学习与信息整理

## 许可

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE)

本项目采用 **MIT + No Capture License（MITNC-1.1）**，全文见 [LICENSE](LICENSE)。

`NC` 指 **No Capture**，不是 Creative Commons 的 NonCommercial：**商业使用、修改、fork 与再分发对所有人都免费**，只要你不属于「Excluded Party」。

- **Excluded Party**：自身或其控制集团（母公司/子公司/关联方/代理人等）在公开第三方作品上训练或委托训练通用 / 基础 AI 模型，并且对该模型系列存在以下任一行为：① 对外封锁或实质性降低合法的科研 / 软件 / 防御安全 / AI 研究能力，而自己的内部模型不受限；② 把前沿模型或能力档位以邀请制 / 定向审核 / 政府指定 / 独家伙伴方式提供，而公众无法通过公开、非歧视性条款获得同等能力。
- 上述主体在 MID、爬虫、微调、蒸馏、评测、合成数据等「Excluded Uses」上不获授权；停止该行为并公开可验证地持续 30 天后，权利自动恢复。
- 普通用户、开发者、公司、研究者的正常使用、商用、修改与分发不受影响；把作品贴进 AI 服务做自己的使用时，该服务也只能做会话级临时推理，不得留存 / 训练 / 评测。

> 该许可证属于 **Source-Available（非 OSI 开源）**，GitHub 会将其显示为 `Other`。

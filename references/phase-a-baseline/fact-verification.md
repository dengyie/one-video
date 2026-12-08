# A3｜P0 阿波罗十一号事实核对

2026-12-08 核对恢复副本的 `plan/research.json`、剧本、分镜、冻结时间线字幕及旁白转写。选题推进为“登月后何时返地？”→ 发射档案 → 月面靴印 → 任务日历 → 两个日期差及口径说明。简介只承诺用 NASA 档案和任务日期梳理往返，没有另报飞行时长。

| 登记事实 | NASA 原始记录 | 核对结果 |
|---|---|---|
| `launch-date` | [NASA 任务档案](https://www.nasa.gov/mission/apollo-11/)“LAUNCH”；[任务评估团队报告 NASA SP-238](https://ntrs.nasa.gov/citations/19710015566) §1–2 | 1969-07-16 发射。报告给出 13:32:00 GMT 为任务计时零点（起飞前取整到秒）。发射旁白和 NASA 来源条一致；冻结 E-8 画面的 NASA/KSC 署名经[素材来源记录](../../examples/p0-documentary/plan/assets.json)回查至由 Wikimedia 托管的 NASA 摄影，未把托管方当作任务数据出处。 |
| `bootprint-photo` | [NASA 图像档案 AS11-40-5877](https://images.nasa.gov/details/as11-40-5877)／[NASA 原始 JPEG](https://images-assets.nasa.gov/image/as11-40-5877/as11-40-5877~orig.jpg) | 档案说明为月面 EVA 中拍下的宇航员靴印；NASA JPEG 的 SHA-256 与冻结图相同。片中未说这是阿姆斯特朗第一步，也未替档案断言靴印所有者。 |
| `landing-offset` | NASA 任务档案的 1969-07-20 段；SP-238 §1 月面着陆约 102:45:40 g.e.t. | `7/20 − 7/16 = 4 天`，指日历日期差而非 96 小时。图表和字幕标 4 天。 |
| `return-offset` | NASA 任务档案“SPLASHDOWN”；SP-238 图 13-1 前的回收记录，指令舱水上着陆 195:18:35 g.e.t.（16:50 GMT） | `7/24 − 7/16 = 8 天`，指日历日期差而非 192 小时。图表和字幕标 8 天。按 NASA 报告计时，从任务计时零点到溅落约 **195 小时 18 分钟**（报告完整值 195:18:35），不是把日历差换算成小时。 |

核对了 [`dates` 分镜](../../examples/p0-documentary/plan/storyboard.json)两根同零点条形的数据和日期标签，以及冻结时间线中的“日期相差4天”“日期相差8天”“这里比较的是日期，不是精确飞行时长”。冻结 `dates.wav.transcript.json` 也记录了“四天”“八天”和口径说明；转写把“溅落”记成了“见诺”，因此该词的实际发音未凭转写判定通过。未重调 TTS，未把事实核对当作配音听审、发布许可或人工成片验收。

## 机械门禁

对恢复副本直接执行 `numbersGate(script, research, project.config)`，原输入返回 `[]`，见 [结果](numbers-gate.json)。复查命令（仓库根运行，`P0` 为恢复副本绝对路径）：

```sh
P0="$P0" node --input-type=module <<'JS'
import {loadProject} from './cli/lib/core/project.mjs';
import {loadPlan} from './cli/lib/review/check.mjs';
import {numbersGate} from './cli/lib/review/gates-plan.mjs';
const project = loadProject(process.env.P0);
const {script, research} = loadPlan(project);
const issues = numbersGate(script, research, project.config);
console.log(JSON.stringify(issues, null, 2));
if (issues.length) process.exitCode = 1;
JS
```

在内存把溅落句的 `8天` 改为 `99天` 能触发未登记数字错误；改为 `9天` 却不触发：本版 `extractNumbers` 不识别“天”单位，会把它读成门禁忽略的裸个位数。两个改动都没有写入样片。**门禁通过不能替代人工事实核对**，尤其不能证明上述日期差或自动校验图表、引用与实际旁白。

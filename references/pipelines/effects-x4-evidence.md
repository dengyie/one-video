# X4 · 实片交界 A/B

只试两个交界，不改原有分镜默认，也不以转场替代证据。

| 样片 | 切点（30 fps，零起始） | A · 不用 X4 | B · 用 X4 | 为什么在这里试 |
| --- | --- | --- | --- | --- |
| 冻结 P0 · 阿波罗十一号 | 788（26.267 s），`chapter → dates` | 原 14 帧 fade | 同长 14 帧左擦除 | 从章节卡具体切入同一把日期刻度；保留此前档案画面的硬切、淡化、章间擦除及其原音效 |
| 新 V4 证据切版 · 月面档案 | 574（19.133 s），`bootprint → tread` | 硬切 | 24 帧 `evidence-drill` / through | 从 NASA 原始照片切到同一张照片的靴底局部，保留档案编号；不是新史料，也不暗示具体是哪一次脚步 |

P0 只在副本应用 [交界配置](../../examples/p0-documentary/effects-x4.json)。新证据片保留 P0 现成的发射与靴印两段口播、实拍和照片，另接一个无旁白的局部镜头；A/B 仅切换 [分镜中的意图](../../examples/effects-boundary/plan/storyboard.json)。P0 的替换仍是 14 帧，所以不改任何一侧的重叠时钟；显式 `sfx: null` 避免给原本无音效的切点新加擦除音。新切版的意图用编译器既有的纯画面路径，不联动 SFX。两片均保留 `version: 1`；没有新增顶层 `effects`、调色或音轨策略。

## 复现

按 [P0 恢复说明](../../examples/p0-documentary/README.md) 取冻结附件并逐项核对 SHA-256，解开 `launch-film-frames.tar` 到项目根；不要再跑 TTS，也不要用重新抓取的素材替换冻结媒体。需系统 FFmpeg、仓库 Remotion 和 Chromium，以及 `fc-match 'Noto Sans CJK SC:lang=zh-cn'` 可找到的 CJK 字体。

```sh
repo="$PWD"
frozen="$HOME/x4-artifacts/p0-frozen"       # 已恢复的 P0
artifacts="$HOME/x4-replay"                # 新目录，不覆盖已有工程
ov="$repo/cli/onevideo.mjs"
acceptance="$repo/examples/effects-boundary/acceptance.mjs"
node "$acceptance" prepare "$frozen" "$artifacts"
for name in p0-off p0-on evidence-off evidence-on; do (
  cd "$artifacts/$name" || exit
  case "$name" in
    p0-*) node "$ov" approve proposal && node "$ov" approve script && node "$ov" approve storyboard || exit
      at=0.3,0.8,0.907,0.919,0,0.018,0.05; scenes=chapter,dates ;;
    *) at=0.3,0.8,0.956,0.961,0,0.134,0.25; scenes=bootprint,tread ;;
  esac
  node "$ov" preview --at "$at"
  node "$ov" stills --aspect 9:16 --scene "$scenes" --at "$at"
  node "$ov" render --out "$PWD/out/x4-full.mp4" && node "$ov" qc --video out/x4-full.mp4
  node "$ov" render --aspect 9:16 && node "$ov" qc --aspect 9:16
  case "$name" in evidence-*) node "$ov" video-handoff ;; esac
); done
for cut in p0 evidence; do
  for aspect in 16x9 9x16; do
    node "$acceptance" clips "$artifacts" "$cut" "$aspect"
    node "$acceptance" sample "$artifacts" "$cut" "$aspect"
    node "$acceptance" stems "$artifacts" "$cut" "$aspect"
  done
done
```

- `*-AB.mp4`：同一连续区段和单一声轨，左 A、右 B；`clip.json` 记录两条原片 AAC 负载相同及全局帧范围。取片用 `onevideo render --frames`；另保留无损 PNG 的前／首／中／末／后五帧，不从有损 MP4 判断像素相等。
- `comparison.json`：逐字段比对同画幅 A/B 的整份时间线，除选中的一对转场字段外全部相等（含场景范围、镜头、字幕、旁白、SFX、资产、调色）；附 SRT/VTT、PNG、资产及音频输入哈希。逐一比对效果窗外采样，包括每场稳定中段及交界窗前后；不声称检验了未采样的像素。
- `stems.json`：两条全片各自渲染、混音后比对 WAV；`out/qc/x4-full/review.json` 与 `plan/review.9x16.json` 是独立成片 QC，非比较片 QC。横幅使用独立输出而非发布签核，QC 的画面命中按文件帧记；竖幅有当前时间线绑定。
- `*-contrast.json` 与 `*-safety.json`：双方用同一画幅和采样策略记录文字/字幕对比度与安全区探针，包括精确的边界；另留 `preview` 联系表、对比度的 coverage 标注、未测项及画幅 `stills`。不放宽 QC 阈值，不将抽样当作人工可读性结论。

## 初次实测结果

- 四组对照的场景帧范围、字幕、旁白和 SFX 放置均相同。P0 每画幅抽验 7 个窗外帧、证据片各 6 个，像素相同；四组素材与各自的 4 条交付 WAV 均逐字节一致。P0 横幅 A 的时间线亦与冻版完全相同。
- 8 条独立全片 QC 均记录无黑段、无冻结，近乎静止采样比例 35–38%（上限 45%）。静帧探针未报告安全区冲突；P0 A/B 和证据片 A 的文字对比度通过。
- **证据片 B 初次未通过对比度门禁。** 第 574 帧的「档案编号 AS11-40-5877」横幅为 2.76:1、竖幅为 2.73:1，低于 3:1。全片视频 QC 的 PASS 不代表文字对比度通过。保留 A（硬切）作为不用效果的版本。
- 同一切点只复试一次：将 B 换成 6 帧 ease-out 淡化。第 574 帧档案编号的对比度反而降至横幅 1.21:1、竖幅 1.08:1；第 576 帧两画幅也未达标。复试未采用，原 A/B 证据和拒绝结论不变。

同一 VM 上，X4 分支的全量测试中 X0（300 秒）和 X1（240 秒）超时；开启渲染回归的组合测试中两项 F2 均在 240 秒超时。在 `origin/main`（`333423a`）以 `--test-concurrency=1` 按名称单独选中这些测试、保留默认超时时间，均通过：X0 201.65 秒、X1 98.07 秒，F2 后端回归 51.22 秒、F2 字框亮度 54.61 秒。隔离运行未复现，不能据此判定基线全量并发运行的结果。

## 档案标签修正复验

第 574 帧原标签随出场画面放大、模糊并超出画框，入场照片以 50% 不透明度覆盖在上面。修正只在 `evidence-drill` 出场交界把未绑定锚点的来源条保持在画面坐标中，绘制在两层画面之上、字幕之下，保留来源条原定的出现与消退时刻。普通 `through` 和绑定在画面主体上的叠层不变。

| 证据片 B · 第 574 帧档案号 | 修正前 | 修正后 | 门槛 |
| --- | --- | --- | --- |
| 16:9 | 2.76:1 | 5.41:1 | 3:1 |
| 9:16 | 2.73:1 | 5.00:1 | 3:1 |

复用 SHA-256 核对后的冻结输入，两片双画幅的 A/B 对比度及安全区采样均通过。证据片 B 两个画幅修正前后的时间线逐字节相同，不改字幕位置、调色或门槛。四组 A/B 的窗外采样像素与素材一致，各组比较片的 AAC 负载和四条交付 WAV 逐字节一致；八份全片 QC 均通过，无黑段、无冻结，近乎静止采样比例为 35–38%（上限 45%）。以下人工观看与试听不由这些机械检查替代。

## 人工复核

- [ ] 两个画幅都连续观看上述两个交界；逐切点记录接受 A 或 B，检查证据承接、擦除/模糊是否刺眼、运动中字和来源条是否可读。
- [ ] 听原旁白、音乐和音效，判断听感及与切点的关系；视频中的嵌字、过渡中的短暂淡入淡出和未测区间不由静帧对比度替代。

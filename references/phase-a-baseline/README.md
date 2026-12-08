# Phase A｜冻结样本与回归证据

实测源码版本：`aae5553a31cfd02b91c393f5e10a0482caa5a377`（CLI 1.1.0）。冻结附件来自 [P0 PR #103](https://github.com/dengyie/one-video/pull/103)，输入版本和审阅会话见 [冻结清单](frozen-inputs.json)。本包不是发布授权或成片人工验收。

## 环境

| 项目 | 实际值 |
|---|---|
| OS | Ubuntu 22.04.5 LTS，Linux 6.8.0-1060-aws，x86_64 |
| Node / npm | v24.22.3 / 10.8.3 |
| Remotion / 浏览器 | 4.0.541 / Remotion Chrome Headless Shell（Chromium 158.0.8127.2） |
| FFmpeg | Remotion 内置 n7.1（RGB 解码与比较）；系统 4.4.2-0ubuntu0.22.04.1（从冻结 MP4 取帧） |
| Fontconfig | 2.13.1-4.2ubuntu5 |
| Noto CJK | Ubuntu `fonts-noto-cjk` 1:20220127+repack1-1；`fc-match`：Noto Sans CJK SC 131334、Noto Serif CJK SC 131137。Sans Regular TTC SHA-256：`b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a` |

## A1｜恢复与复跑

需要有权限访问原审阅会话（[P0 附件归档](https://app.devin.ai/sessions/086f82b582fe4e7aa81319d5a99374bb)）及共享的 `files/p0-documentary/media.json`。该清单含下载地址；在获授权的会话用 `download_attachment` 下载全部 41 项。如不能访问，请由归档所有者共享原件，不要用在线抓取或新合成替代。此仓库只存 SHA-256 与结果，不复制私有附件地址、媒体、音轨或最终成片。

在仓库根使用 Bash（`DOWNLOADS` 指向下载根，`P0` 为仓库外、尚不存在的绝对路径）：

```bash
set -euo pipefail
repo=$PWD
manifest="$repo/references/phase-a-baseline/frozen-inputs.json"
cp -a "$repo/examples/p0-documentary" "$P0"
while IFS=$'\t' read -r path sha; do
  src=$(find "$DOWNLOADS" -type f -name "${path##*/}" -exec sha256sum {} + |
    awk -v sha="$sha" '$1 == sha && !seen++ {print substr($0, 67)}')
  test -n "$src" || { printf 'Missing or hash mismatch: %s\n' "$path" >&2; exit 1; }
  mkdir -p "$(dirname "$P0/$path")"
  cp -- "$src" "$P0/$path"
  printf '%s  %s\n' "$sha" "$P0/$path" | sha256sum --check
done < <(jq -r '.files[] | [.path, .sha256] | @tsv' "$manifest")
tar -xf "$P0/out/baseline/launch-film-frames.tar" -C "$P0"
(
  cd "$P0/public/assets/launch-film.frames"
  test "$(find . -maxdepth 1 -name '*.jpg' | wc -l)" -eq 780
  expected=$(jq -r '.sequenceVerification.sha256' "$manifest")
  actual=$(export LC_ALL=C; sha256sum *.jpg | sha256sum)
  test "${actual%% *}" = "$expected"
)
```

41/41 SHA-256 与字节数一致；两份音轨清单内容相同，按哈希与文件名配对。解包后 780 个 JPEG 的序列摘要为 `c7623918cbbc68641fcc9bd7b8a9a761c3a049e857715f4a751ce42d440cbe72`。实际与期望逐项见 [frozen-inputs.json](frozen-inputs.json)。没有调用 TTS。

- **16:9**：冻结 MP4 为 1920×1080、30 fps、1191 帧、H.264/AAC、39.7 秒。按 [P0 固定帧清单](../../examples/p0-documentary/plan/baseline.json) 的零起始帧号，用 `ffmpeg -nostdin -v error -i "$P0/out/p0-documentary.mp4" -vf "select=eq(n\\,${frame})" -frames:v 1 -threads:v 1 "$output"` 取出全尺寸 PNG。212、635、744、1012、1110 五张 SHA-256 均等于原清单。当前 CLI 另用 `checkProject(…, {needTimings: true})` 编译恢复副本并以 `template/stills.mjs`（`src/index.ts` / `OneVideo`、PNG、0.25 倍 480×270）验证上述同一组帧位置，无 layout 问题；该独立静帧捕获不要求与 H.264 解码像素相等。
- **9:16**：在恢复副本中分别用 `node "$repo/cli/onevideo.mjs" approve proposal|script|storyboard` 签核（这三个参数分别运行；仅本地前置记录）。在仓库运行 `node template/render-regression.mjs --p0-portrait "$P0" --artifacts "$P0/out/phase-a-portrait"`。该入口用 `reuseOnly: true`，基于冻结旁白派生时序；30 fps、1080×1920 构图，0.25 倍 PNG（270×480），`launch` 366、`bootprint` 658、`dates` 1130（场景 85% 处）。本机保留原 Devin 浏览器字体规则时三帧 RGB 完全相同（∞ dB），叠层位置匹配且无 layout 警告/错误，见 [portrait-results.json](portrait-results.json)。也可用 `ONEVIDEO_P0_ROOT="$P0" npm test`。**不要**套用下节 Postman 的隔离配置来比较这套 P0 PNG：去掉规则后 P0 分别为 31.49、31.73、27.16 dB，基准的字形栅格化条件不同。

机器结果：[16:9](horizontal-results.json)、[9:16](portrait-results.json)。P0 竖幅用下节提到的 `61-devin-browsers.conf`（SHA-256 `ef909ca54bc412c71550bd1cbf1ffc39fc5f569d008f7ee5acfa56fe055ecb8f`）；该规则对两个进程名匹配均赋值 `rgba=none`、`hinting=false`、`hintstyle=hintnone`（Fontconfig `target="font"`，`prgname` 以 `target="pattern"` 测试）。不同环境的字形分数不可直接认作内容回归。

## A2｜Postman：复现 CI 与故障注入

同一提交的 [CI render-example 日志](https://github.com/dengyie/one-video/actions/runs/47894224102/job/146892330434) 使用 Ubuntu 22.04、Node v22.23.5、同一 Chromium 下载版本和同一 `fonts-noto-cjk` 包。保持本机 Node、Chromium 和字体文件不变，分别在默认环境与去掉单条浏览器字体规则的环境运行两次。每组两次实际 PNG 的文件字节均一致：

| 环境 | Postman `hook` 22 | Postman `snow` 472 | 竖幅 `portrait` 15（全图 / 文字区域） |
|---|---:|---:|---:|
| 本机默认，两次 | 33.35 dB | 36.31 dB | 34.79 / 23.42 dB |
| 本机，仅去掉 Devin 浏览器 fontconfig 规则，两次 | 45.70 dB | 46.81 dB | ∞ / ∞ dB |
| 同提交 CI | 45.70 dB | 46.81 dB | ∞ / ∞ dB |
| 受控破坏，隔离字体配置 | 45.70 dB | 46.81 dB | 28.22 / 16.84 dB |

证据：[JSON](postman-results.json)、本机默认相对已有基准的 4 倍绝对 RGB 差图 [hook](postman-hook-vm-diff.png)、[snow](postman-snow-vm-diff.png)、[portrait](postman-portrait-vm-diff.png)，以及[受控破坏差图](portrait-controlled-break-diff.png)。取样为 30 fps、0.25 倍 PNG，Postman 480×270、竖幅夹具 180×320，区域 `[30,125,150,160]`。本机默认 `~/.config/fontconfig/conf.d/61-devin-browsers.conf` 对进程名含 `chrom` 或 `headless` 的字体匹配禁用 hinting 和次像素抗锯齿；排除此规则但保留其他用户规则即恢复 CI 分数，排除了浏览器版本、缺字体、随机渲染及 Node 版本差异作为本次漂移原因。未定位旧的两张 16:9 fixture 的原始渲染环境。

```sh
# 在有 60-devin-konsole.conf 和 61-devin-browsers.conf 的 Devin VM：
clean="$HOME/one-video-postman-fontconfig"
mkdir -p "$clean/fontconfig/conf.d"
cp "$HOME/.config/fontconfig/conf.d/60-devin-konsole.conf" "$clean/fontconfig/conf.d/"
XDG_CONFIG_HOME="$clean" ONEVIDEO_RENDER_REGRESSION=1 \
  ONEVIDEO_REGRESSION_ARTIFACTS="$HOME/one-video-postman-evidence" \
  node --test tests/render-regression.test.mjs
```

另在该环境中临时把 `template/qc-browser-fixture.tsx` 的 CJK 字号从 56 改为 28，再运行 `node template/render-regression.mjs --artifacts <目录>`（同一 `XDG_CONFIG_HOME`）。进程退出 1，报 `Still regression at portrait frame 15`，本地色块仍可见、两个横屏帧通过。实验后撤销字号更改；没有运行 `--write`，没有改基准、门槛或 CI。

## A3｜事实核对

见 [NASA 来源和人工核对](fact-verification.md)及 [numbersGate 原始结果](numbers-gate.json)。

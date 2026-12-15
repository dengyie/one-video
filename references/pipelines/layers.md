# 分层画面管线

分镜的 `layers` 启用独立画面平面，按固定顺序合成：**背景 → 内容 → 动画 → 特效 → 画框信息**。旁白字幕与水印不属于场景；交付时仍由 DeliveryOverlays 单独挂载。场景没有 `layers` 时，保留原来的合成路径和混合顺序。

| 平面 | 输入 | 默认镜头系数 |
| --- | --- | --- |
| background | 现有主题背景、背景素材 | 0.08（有效上限 0.15；0 完全锁定） |
| content | 现有素材和场景组件 | 1 |
| animation | 现有 actors，角色/道具/图标/画内词父子树 | 1 |
| fx | 正时的画内效果 | 0（画框空间） |

每个平面可写 `depth`、`opacity` 和 `blend`（normal / multiply / screen / overlay）。除背景外，深度 0–2 控制镜头视差：0 固定画框，1 跟满镜头。背景只使用缓慢水平漂移，不跟随镜头切换、缩放、抖动或节拍。最大深度下固定放大不超过 0.6%，总位移不超过画宽的 0.45%；短场景不会加快漂移。主题图案不独立动画，照片不做 Ken Burns，背景影片仍正常播放。旧分镜不启用 `layers` 时不改。固定画框的演员仍覆盖镜头内演员，不继承相机。字幕不可进入这组混合层；图内词可由作者在净版交付中省略。

```json
{
  "layers": {
    "background": { "depth": 0.08 },
    "animation": { "depth": 1.15 },
    "fx": { "blend": "screen", "effects": [
      { "id": "trade", "kind": "burst", "at": { "beat": 4 },
        "x": 0.65, "y": 0.64, "size": 0.22, "color": "#ffd56c", "duration": 0.55 }
    ] }
  }
}
```

FX 为 `burst`（环、碎片、星芒）、`streak`（速度线）、`glow`（局部扩散色光）；固定粒子上限。速度线可用 `heading` 设定扇形方向（0° 向右，90° 向下），不写则保持原来的环向分布。可用 `at`（秒、旁白短语、节拍）或 `cue` 定位，可关闭节拍吸附。只动视觉，不自动插入声音。每帧由起始秒数、归一化时间、效果 id 确定；乱序采样结果相同。

角色用肩/肘、髋/膝和头部分组；移动、着地/反应和二级姿势均由场景时钟采样。旁白驱动的 `emote` 独立于位移：`focus` 慢慢收紧眉眼，`surprise` 快速睁眼，`delight` 笑起、耳朵跟摆，然后回到静态姿势。图标的子词贴可以等描边开始后再弹出，并跟随图标的脉冲。作用域不跨场景。任意用户 SVG、轨道遮罩引用和外部预合成暂不开放。

## 参考源码与取舍

兼容旧分镜：背景深度仍可填 0–2；超过 0.15 时编译器会提示并按 0.15 渲染。

- [Motion Canvas Node](https://github.com/motion-canvas/motion-canvas/blob/main/packages/2d/src/lib/components/Node.ts) 和 [Revideo Node](https://github.com/redotvideo/revideo/blob/main/packages/2d/src/lib/components/Node.ts)：`sortedChildren`、`localToWorld` 与离屏合成分别解决层序、父子坐标和混合；这里用固定语义层序、已有父子矩阵和 CSS 合成，不引进自定义画布缓存。
- [Lottie DataManager](https://github.com/airbnb/lottie-web/blob/master/player/js/utils/DataManager.js) 的 `completeLayers` 用 `refId` 展开预合成；[SVGBaseElement](https://github.com/airbnb/lottie-web/blob/master/player/js/elements/svgElements/SVGBaseElement.js) 将遮罩和 matte 放在合成边界。这里一个画面平面是一组可混合节点，但不导入跨组 matte；现有转场裁剪保留在场景边界。
- [Manim Transform](https://github.com/ManimCommunity/manim/blob/main/manim/animation/transform.py) 的 `interpolate_submobject` 在起点和目标之间单独采样子物件；角色的关节和特效寿命使用明确姿势/参数，而不是每帧累积模拟。
- [Remotion Sequence](https://github.com/remotion-dev/remotion/blob/main/packages/core/src/Sequence.tsx) 累加局部时钟和限制有效区间；层继承现有场景时钟，不多嵌一个时间域。[Theatre Sequence](https://github.com/theatre-js/theatre/blob/main/packages/core/src/sequences/TheatreSequence.ts) 把播放位置与播放器隔离；这里也按时间采样姿势，而不依赖上一次渲染的状态。

验收：旧分镜不改变；不同深度在同一镜头下有可测位移差；同一动作的粒子与关节可重复采样；真实画面检查并列仍帧、干净交付、字幕版和原有音轨。

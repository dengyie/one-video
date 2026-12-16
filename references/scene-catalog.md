# 场景目录

31 种场景类型，props 的权威定义在 `schemas/storyboard.schema.json` 的 `props.<type>`；`onevideo validate` 按类型校验。`STATIC_TYPES`（quote、bullets、title、chapter、sources）在整片中占比不超过 40%（`gates.staticRatioMax`），同类型连续不超过 2 个（`gates.maxSameTypeRun`）。

## 何时用哪种

| 类型 | 适合 | 必填 | 关键可选 |
|---|---|---|---|
| `title` | 片头、钩子 | `title` | `kicker`、`subtitle`、`date` |
| `chapter` | 章节转场 | `title` | `index`、`subtitle` |
| `stat-cards` | 1–8 个关键数字 | `cards[{value,label}]` | `columns`、卡片 `from`/`format`/`note`/`noteCue`（注释行随旁白出现）/`color`/`cue`；无 `from` 时数字逐位翻牌落定 |
| `bar-compare` | 同一时点的横向对比 | `items[{label,value}]` | `sort`、`max`、`unit`、`format` |
| `bar-race` | 排名随时间变化 | `periods`、`series[{name,values}]` | `top`、`group`+`groupColors`、`periodCues`、`series[].cue` |
| `line-chart` | 趋势、增长曲线 | `series[{name,points}]` | `annotations`、`drawCue`、`pointCues`（每个点的 cue 名，旁白逐个报数时线逐段画到对应点）、`yMin`/`yMax`、`xScale`（缺省 `auto`：横轴全是日期如 `2024.12`/`2025年3月`/`2024Q3` 时按时间比例排开，间隔不等也不扭曲斜率，挤在一起的刻度自动隐去；`category` 等距） |
| `share` | 构成、占比（环形图） | `segments[{label,value}]` | 每段 `cue`、`unit`、`total{label,cue}`（图例上方的合计大字，旁白先报总数时用） |
| `timeline` | 事件序列 | `events[{date,title}]`（2–10 个） | `note`、`highlight`、`cue` |
| `compare` | A vs B | `left`、`right` | `vs`、`left.cue`/`right.cue`（该侧随旁白出现）、`left.itemCues`/`right.itemCues`（与 `items` 对位，逐条随旁白出现，`null` 跳过） |
| `quote` | 引语 | `text` | `author`、`source`、`asset`；`text` 与旁白逐字相同（忽略标点）时随朗读逐字点亮，并自动关掉该场景字幕（场景级 `captions: true` 可强制保留） |
| `bullets` | 要点总结 | `items` | `title` |
| `media` | 照片、视频素材 | `asset` | `motion`（in/out/left/right/up/none）、`fit`、`dim`、`caption` |
| `sources` | 片尾来源 | — | `auto`（默认从 research + assets 生成） |
| `kinetic` | 钩子、金句、关键结论：逐行动态排字 | `lines[{text}]`（≤6） | 行 `style`（rise/slam/type/blur）、`emphasis`（手绘下划线）、`size`、`cue`；`kicker`、`number{value,format,label}` 计数 |
| `headline` | 新闻标题/报道截图的“证据”镜头 | `items[{outlet,title}]`（≤4） | `date`、`excerpt`、`highlight`（荧光笔标出的子串）、`cue` |
| `unit-grid` | “每 100 人里有 N 人”式比例 | `groups[{count,label}]` | `total`、`columns`、`icon`（Lucide 名）、组 `color`/`cue`、`note` |
| `scale-compare` | 数量级差距（嵌套圆，对数缩放镜头） | `items[{label,value}]`（2–6） | `shape`（circle/square）、`format`、`note`、`cue` |
| `price-chart` | 股价/币价走势，笔尖带实时价格与涨跌幅 | `points[[x,y]]` 或 `candles[[x,o,h,l,c]]` | `events[{x,label,tone}]` 旗标、`drawCue`、`baseline`、`area`、`label` |
| `map` | 地理：国家高亮、地点、航线、飞镜头；`mode:"globe"` 为旋转地球 | — | `views[{center:[lon,lat],zoom,cue}]`、`highlight[{id}]`（ISO 二位码/中文名/英文名/数字码；中国自动含台湾）、`pins`、`routes[{from,to}]`、`spin`、`fly` |
| `focus` | 一张照片里逐个推近细节并手绘圈出 | `asset`、`regions[{x,y,w,h}]`（0–1 坐标） | 区域 `label`、`shape`（box/circle）、`zoom`、`cue`；`hold` 结尾拉回全图。9:16 将原项目取景中的区域投影到素材上，再按区域重构画面，标签放在下方字幕带上方 |
| `split` | 左右（竖屏为上下）对照，或 `mode:"pip"` 画中画 | `left`、`right`（`{asset,title,text,value,format,caption}`） | `ratio`、`corner`、各侧 `cue` |
| `photo-stack` | 多张照片像相纸一样逐张落到桌面 | `items[{asset}]`（≤8） | `caption`、`cue`、`title` |
| `footage` | 实拍做主角：全屏、变速、标题压在主体后面 | `asset` | `startFrom`、`ramp[{at,speed}]`（如 0.35 慢动作再回 1.6 倍；素材是图片——包括生视频失败顶上的静帧——时变速换成镜头：慢放段缓推，超过 3s 分两段，提速处快推，不打断手写 `shots` 正在进行的运动）、`title{text,behind,matte,style,kicker,size}`（`behind` 需先 `onevideo depth`；`size` 是上限，标题或 kicker 超出画宽时自动缩小，标题显示期间 `shots` 推近的部分也算在内，竖版不用另调）、`dim`、`tint`、`screen{asset,corners,t,blend,opacity,occlude,steps}`（把真实界面贴进实拍里的屏幕：四角透视映射，`steps[{at,asset,scroll}]` 让屏里换页（`asset`）或滚动长截图（`scroll` 0–1，配 `capture --full`），不写时间的接在上一步后 1.2s，`blend:"screen"` 保留屏幕反光，`occlude.asset` 黑白遮罩或 `occlude.matte` 深度挡住手指；角点用 `onevideo screen <asset>` 自动找，只适合机位固定的画面）、`windows{asset,count,t,stagger,gap,matte}`（竖条窗口依次打开露出另一张画面，主体按深度压在窗口前，默认 `matte: {mode: "near"}`：阈值取画面自身的远近分界，适合占满画面的人物；细高主体（火箭、塔）用 `subject`） |
| `parallax` | 一张照片做 2.5D 视差推拉 | `asset`（图片） | `move`（dolly-in/dolly-out/truck-left/truck-right/crane-up/orbit）、`amount`、`title`；有深度图时按深度分层，否则按“下近上远”渐变 |
| `canvas` | 无限画布：元素变形 + 镜头连续飞行，代替翻页 | — | `items[{id,type,x,y,w,h,value,label,at,morph[{at,type,…}]}]`（stat/text/bar/dot/image，坐标为布局单位，首屏 0–1920×0–1080）、`path[{at,focus,zoom,cut,fly}]`、`links[{from,to,at}]`、`inherit`（接着上一个 canvas 的世界和镜头；同 `id` 且不写 `type` 的元素接着演：保持上一场的终态在画面上，自己写的字段改它的起始样子，只播新的 `morph`，如灯熄灭后再点燃）、`floor`（随镜头移动的点阵地面，近层 1:1、远层 0.35 视差；有 backdrop 时默认关）。卡片会随镜头速度惯性倾斜，最多 9°；stat 入场分层：底板从强调色边擦开，标签随后滑入，数字最后升起；数字计数时逐位翻牌（里程表式，低位多转几圈、从左到右依次落定，转得快时纵向拖影） |
| `tableau` | 代码绘制的插画场景：叙事、故事片、氛围镜头（纯代码流水线的“实拍”） | `elements[{id,type}]` | 元素 `type`：`sky`（`tone` night/storm/dusk/dawn/day，关键帧换 tone 时整片天色交叉过渡）`stars` `moon` `sun` `clouds`（`cover` `speed`）`sea`（`y` 海平线、`swell` 0 镜面–1 风暴、`reflect` 月光碎影）`cliff`（`side`）`lighthouse`（`lit` 0–1 之间灯会闪烁将熄、`beam` `sweep` 光柱转速）`hut`（`window`）`boat`（骑在对应景深的浪上起伏，`rock` `lantern` `facing`）`shore` `figure`（提灯人剪影，`x` 有变化时迈步）`fire`（篝火、火星）`rain`（`intensity` `wind`）`lightning`（`strikes[{at,x}]`，吸附拍点，带全屏闪白——闪白画在暗角之上、上亮下暗，不会在画面中间留一块亮斑）`title`；内陆世界：`hills`（`layers` 1–6 道山脊由远到近，远处淡入天边雾色；`h` 起伏、`rough` 0 丘陵–1 尖峰、`cap` 山顶积雪；有 `hills` 无 `sea` 时它的 `y` 就是地平线）`fog`（`y` `h` 雾带、`cover` `speed`，放在它的 `depth` 层，前面的东西挡住它）`town`（`x` 居中、`spread` 宽度、`size` 最高楼高、`count` 栋数、`lit` 0–1 亮灯比例——每扇窗各有阈值，关键帧把 `lit` 从 0 推到 1 就是小镇一盏盏亮起来，带一座尖塔和屋顶光晕）`trees`（松林一排：`spread` `count` `size`，随 `wind` 摇摆）`birds`（`count` 只、`speed` 飞行速度、`facing` 方向，振翅）`snow`（`intensity` `wind`，全屏飘雪）；每个元素 `x`/`y`（画面比例）`depth`（0 天空–1 最近，决定视差）`at`/`cue` 入场（`fade` 秒淡入）、`to[{at,cue,dur,…}]` 关键帧（数值缓动插值）；`camera[{at,cue,x,y,zoom,dur,cut,sway}]`（第一项为起始构图，`sway` 风暴手持晃动，各层按景深视差移动）；**按“看谁”写，不手算坐标**：镜头关键帧 `on: "lh"`（或 `["lh","boat"]` 取合框）+ `anchor`（`lighthouse` 有 `base` `gallery` `lamp`，`figure` 有 `head` `lantern`，`boat` 有 `deck` `lantern`，`hut` 有 `window`，所有实体都有 `center` `top`；`town` `trees` 也能当镜头目标，框是整排），编译器穿过视差解出 x/y，`zoom` 不写时按 `fill`（占画面高度，默认 0.5，最多推到 3×）算，`place: [x,y]` 把这个点放到画面任意位置；元素也可以 `on: "lh", anchor: "gallery"`（+`dx`/`dy`）站到另一个元素身上，景深随它；`on: "<hills id>"` 站到山脊上：`anchor: "ridge"`（默认，最近的一道）或 `ridge0`…`ridgeN`（远到近），只给 `x`，y 和景深取那道脊线，沿 `to` 走动时每帧都贴着脊线起伏（示例 `examples/postman`）。实体（灯塔、小屋、船、人、火、日月）在镜头静止时被画框切掉一截，framing 门控会警告，有意出血写 `crop: true`；站在悬崖上的灯塔 / 小屋 / 人 / 火，x 不能越过崖边（左崖 `x ≤ cliff.x`，右崖 `x ≥ cliff.x`），否则悬在海上，grounding 门控会警告并给出崖上的 x（`onevideo fix --apply` 直接改）；同一个世界连着几场 `inherit` 不算场景类型重复（variety）；`figure` 剪影带一圈天光描边，暴风雨夜里也看得清；`inherit` 接着上一个 tableau：元素保持终态，同 `id` 不写 `type` 的元素从终态继续播自己的 `to`，镜头从上一场停下处硬切接上，两场之间默认溶解（fade）——同一个世界的两个机位不要用 whip / zoom / push 这类整画面飞走的转场，rhythm 门控会报；**竖屏 / 方屏**（9:16、1:1、4:5）不压扁世界：画面是一扇窗，开在一块 16:9 的舞台上（高度相同、宽度按 16:9），镜头关键帧按 cue 解析后的时间排序；手写 `x`/`y` 的关键帧按 16:9 构图写，编译窄画幅时自动横移到那一镜里最要紧的实体上（人 > 船 > 火 > 灯塔 > 小屋 > 小镇 > 日月，放得下几个留几个），并一直保持到下一个镜头接手——走动的人不会走出画；`on` 瞄准的关键帧保留目标位置；横移避开把别的实体切一半（要么全进要么全出），y 和 zoom 不变；`title` 在窄画幅里固定在画面居中，字号不超过画宽 90% |
| `device` | 产品演示：真实界面装进一台手机/浏览器/笔记本，同一台设备跨场景不离场 | `screens[{id,asset}]`（`onevideo capture` 截的图） | `device`（phone/browser/laptop，默认竖屏 phone、横屏 browser）、`steps[{at,tap,expand{rect,to,asset},collapse,screen,scroll,focus,camera}]`、`url`（地址栏）、`zoom`、`caption`。`tap`/`rect`/`focus` 可以写坐标，也可以写 capture 时 `--rects` 量出的名字；点按出涟漪，`expand` 让卡片从原位弹开、背后压暗，`collapse` 或换页时收回；镜头自动接力：点按前 0.6s 推到页面，展开时推到结果，收回拉回整机。相邻两个同种设备场景默认硬切、不重复入场。点按吸附拍点，没写时间的步骤在 0.6s 到 75% 时长间均匀排开；结果停留不足 1s 时 deviceGate 警告（`gates.deviceHold`） |
| `match-cut` | 剪影/轮廓匹配剪辑：几张图在同一位置按拍点硬切 | `items[{asset}]`（≥2） | `every`（秒、`"beat"`、`"bar"`，从 `from` 起算；拍点不够会报错）、各项 `t`/`x`/`y`/`scale`/`label`、`size`（默认 0.62）、`background`、`flash`（每切一下白闪）、`title`（收尾标题）；每次切换有 1.06 倍冲击 |
| `paper-explainer` | [纯代码纸片讲解](pipelines/paper-explainer.md) | `title`、`pieces[{label,shape}]` | 每片 `cue` |
| `collage` | [素材拼贴](pipelines/collage.md) | `title`、`pieces[{asset}]` | 每片 `label`、`cue` |
| `data-animation` | [纯代码数据对比](pipelines/data-animation.md) | `title`、`unit`、`series[{label,value}]` | 每项 `cue` |

## 游戏 HUD 与明亮世界

`canvas.props.items` 和通用 `overlays`（`{ "type": "hud", "hud": "<kind>", ... }`）可选游戏面板（画布沿用 `id/x/y/w/h`、`at` / `cue`、`morph` 和镜头定位；`hud` 叠层支持在 `tableau` 常驻世界上直接弹出，配 `narrationTerm` 与自动 `ui-pop` 音效）：

| `type` / `hud` | 面板字段 |
|---|---|
| `route-tree` | `label` 标题、`text` 起点、`entries` 1–4 条分支，连线依次展开 |
| `comment-feed` | `label` 标题、`entries` 1–4 条评论，逐行出现 |
| `progress-bar` | `label` 标题、`text` 说明、`value` 当前值、`max` 总值（默认 100），按百分比填充 |
| `lock` | `label` 标题、`text` 状态文字、`locked: false` 开锁（默认上锁） |
| `choice-card` | `label` 标题、`entries` 2–3 张角色/方案选择卡、`value` 高亮选中序号（0 起） |
| `counter` | `label` 标题、`value` 动态计数、`text` 单位或倍率文字（如 `×2`）、`scan: true` 四角扫描框脉冲 |

面板使用明亮底板，强调色取条目的 `color` 或影片的主题色；文字过长时截断。横竖版都可用，换构图时可用画布镜头对准面板 `id`。

`tableau.props.elements` 可选多种有独立景深的纯代码世界道具。明亮纯代码管线（`code-world`）建议搭配 `{ "id": "sky", "type": "sky", "tone": "bright" }`（或 `"day"`）：

- `city`：彩色城市天际线，`y` 是地面，`spread` 是宽度，`size` 是最大楼高（短边比例），`count` 是楼栋数。
- `stepped-cliff`：分层台地，`y` 是底边，`h` 是高度，`spread` 是宽度，`count` 控制台阶数（限制为 2–8），`side` 指定高处在左或右。可用 `anchor: "ledge"` 瞄准最高台阶。
- `crowd`：两排手绘人物，`count` 是人数，`spread` 控制间距，`size` 控制人高，`seed` 改变颜色、发型、肤色与动作相位；`speed: 0` 静止，默认 1。用 `at` / `cue` 让整组进场。
- `threshold`：横向虚线门槛线，`x`/`y` 中心、`spread` 宽度、`text` 标签文字、`color` 强调色。
- `divider`：竖向分割线或锯齿裂缝，`x`/`y` 中心、`h` 高度、`variant: "line" | "rift"`、`leftLabel` / `rightLabel` 左右标题、`color` 强调色。
- `badge`：随镜头视差移动的世界内引线标签/数字牌，`x`/`y` 锚点、`dx`/`dy` 引线偏移、`text` 主文案、`subtext` 副文案、`status: "ok" | "no" | "warn"` 状态徽章、`color` 强调色。

首尾呼应：在开场关键帧后添加 `{ "at": 8, "returnToOpening": true, "dur": 1.2 }`，或在 `inherit: true` 的后续场景中使用它。它复用这个世界首场的构图（包括竖版调整），不会重置人物或道具状态。可配 `cut: true` 跳回，不能同时指定 `x/y/zoom/sway/on/anchor/place/fill`。

## 场景通用字段

- `header: {title, subtitle}`：图表场景的标题条。subtitle 写口径和日期（“2026-11-04 收盘 · StockTitan”）标题条是画框元素：跟随转场，不跟随 `shots` 和 `camera`，推近时不会被裁出画面。
- `cues: {name: 时间}`：时间可以是秒（负数从结尾倒数；没有按比例的写法，`0.8` 就是 0.8 秒）、旁白里的短语，或 `{phrase, offset}`。props 用 `cue`、`drawCue`、`periodCues`、`pointCues` 引用 cue 名，引用未定义的 cue 会报错。
- `enter` / `exit`：转场类型 `fade`、`slide`、`push`、`whip`、`zoom`、`punch`、`iris`、`wipe`、`clock`、`dip`、`through`（镜头冲进上一镜的主体，糊开后露出下一场景，下一场景从同一点浮出；主体默认取上一镜素材末帧深度图里最近 8% 像素的重心，没有深度图时取画面中心，也可写 `focus: [x, y]` 指定屏幕点；最适合实拍接画布）、`cut`，或 `{type, duration, direction, sfx}`；相邻两场景重叠播放，边界类型取 `next.enter ?? prev.exit ?? theme.transition`。
- `camera`：`static`、`drift`（默认）、`push`、`pull`、`pan-left`、`pan-right`、`rise`、`handheld`，或 `{move, amount}`。
- 图标：任意 props 里的 `icon` 字段写 Lucide 名（`rocket`、`user-round`）或 `flag:<iso2>`（圆形国旗），编译时只内联用到的 SVG；未知名字会报错。
- `background`：`default`、`plain`、`grid`、`stars`、`aurora`（流动光带）、`particles`（漂移星座连线）、`waves`（等高波纹）、`media`。后三种是纯代码绘制、逐帧确定的背景，风格 `vector-flow` 默认 `aurora`。
- **纯代码可用的场景**（`graphics` 流水线 / `drawn: true`）：title、chapter、stat-cards、bar-compare、bar-race、line-chart、share、timeline、compare、quote（不带 `asset`）、bullets、sources、kinetic、headline、unit-grid、scale-compare、price-chart、map、canvas（不含 image 元素）。media、focus、split、photo-stack、footage、parallax、device、match-cut 需要素材，drawn 门控会报错。
- **逐场混剪**：在同一个非纯绘制项目里，每个场景独立选画面。`footage` 和 `media` 的 `props.asset` 都可以指向 `plan/assets.json` 中的实拍视频（`kind: "video"`）、实拍照片（`kind: "image"`）和 AI 插画（`generate`，取回后仍是图片，许可记为 `generated`）。也可以接一个不引用素材的 `canvas` 或 `tableau` 场景。下一场的 `enter: { "type": "fade", "duration": 0.6 }` 会让画面在接缝两侧重叠，旁白和字幕仍按原时间轴播放。实拍片段取回时去掉原声；静帧可通过 `shots` 推拉，使用 `media` 的 `fit: "contain"` 避免画幅裁掉主体。完整示例见 [月面留下的脚印](../examples/mixed-source/README.md)。
- 9:16 构图：`media` 可用 `props.portraitFit` 覆盖 `fit`。`footage` 的 `props.portraitBackdropBlur`（1–40）保留前景原片的完整画宽，背景以同一帧铺满并虚化，避免把横拍旧素材硬放大；其他画幅仍铺满画面。
- 9:16 来源条与图表：`lower-third` 按文字估算宽高后参与 layout 门控；为 16:9 写的位置落进竖屏字幕带或出画时，`--aspect 9:16` 编译自动上移 / 内收（也可用 `aspects["9:16"]` 手写）。`bar-compare` 竖屏下标签过长时整组移到条形上方完整显示。
- `hold`：旁白结束后停留的时间（默认 0.5s）；`duration` / `minDuration` 给无旁白或需要更长停留的场景。
- `sfx: [{sound, at}]`：`at` 同 cue 语法。
- `intent`：一句话写明这个画面要让观众记住什么，方便审稿。
- `shots`：场景的镜头轨，作用于内容和叠层（背景以 0.55 倍弱跟随，产生视差）。`"auto"` = 每句字幕一个机位，推/切交替；或写列表 `[{at, zoom, x, y | focus:[x,y,w,h], rotate, cut, ease}]`。运动帧按镜头速度加方向性动态模糊，硬切帧不加。
- 卡点：有音乐时编译器读取 `public/<music>.beats.json`（`onevideo music` 生成：合成乐按 BPM 出网格，外部音轨用 onset 检测），镜头时间吸附到 0.12s 内最近的拍点，硬切镜头（`cut`）、画布路径的硬切停靠点和 speed>1.3 的变速优先吸附到 0.25s 内的小节重拍（downbeat，4/4 下 onset 能量最大的拍位）；单个镜头/停靠点/变速写 `snap: false` 保持原时间；`onevideo.json` 里 `beats.snap: false` 关闭。`at: {beat: n}` 直接指定场景内第 n 拍（shots、canvas、footage 可用）。
- 配乐对齐：`onevideo.json` 的 `music.offset` 写秒数，或写 `"auto"` 让编译器在一小节内找让场景边界、硬切和 slam 关键词最贴近重拍的音乐起点。
- 深度图：`onevideo depth [asset ids] [--step 2]` 在 VM 上用 Depth Anything V2（ONNX，CPU）生成，图片 → `<file>.depth.png`，视频 → `<file>.depth/NNNN.png`，同时生成亮度网格 `<file>.luma.json`；through 定焦、parallax、footage 的 `title.behind`、关键词避让和自动加底、字幕避让都会读取。`onevideo build` 在 depth 工具可用时自动执行。

## 叠层动效 `overlays`

任意场景都可以挂一组叠层，在旁白说到某句时弹出，给静态画面加“动作”。叠层跟随场景转场和 `shots` 镜头轨，但不跟随 `camera` 漂移。

```json
"overlays": [
  { "type": "stamp", "text": "首次", "at": "成功回收", "x": 0.78, "y": 0.3, "sfx": "auto" },
  { "type": "lottie", "src": "rocket", "at": 1.2, "x": 0.2, "y": 0.3, "size": 200 }
]
```

公共字段：`at`（同 cue 语法）、`duration`（缺省持续到场景结束，最后 0.3s 淡出）、`x`/`y`（画面比例 0–1）、`size`（布局单位，默认 160）、`color`、`sfx`（`"auto"` 取下表默认音效；库 id / 类别名 / `synth:名`；`{sound, volume}`；`null` 静音）。

| type | 用途 | 关键字段 | auto 音效 |
|---|---|---|---|
| `lottie` | 矢量动画贴纸（库 40 个：check/cross/rocket/confetti/trophy/warning/globe…） | `src`（库 id 或类别，或 `public/` 下 .json）、`loop`、`speed`、`tint` | ui-pop |
| `icon` | Lucide 图标弹出 + 脉冲环 | `icon`、`label`、`ring` | ui-pop |
| `burst` | 放射线爆点，配合数字/印章 | `count` | ui-pop |
| `confetti` | 彩带 | `origin: top|point`、`count` | success-sting |
| `arrow` | 手绘弧线箭头 | `from`/`to`（[x,y] 比例）、`curve`、`label` | swish |
| `mark` | 马克笔圈/框/下划线/删除线/高亮 | `kind: circle|box|underline|strike|highlight`、`rect: [x,y,w,h]` | marker |
| `callout` | 圆点 + 引线 + 标签 | `text`、`subtitle`、`side` | click |
| `stamp` | 印章砸下 + 抖动 | `text`、`rotate` | impact |
| `lower-third` | 下三分之一字条（人名/地点） | `text`、`subtitle` | whoosh-soft |
| `spotlight` | 聚光压暗四周 | `x`/`y`、`size` | swell |
| `flash` | 闪白 | — | boom |
| `image` | 图片贴纸 | `asset`、`shape`、`rotate` | ui-pop |
| `word` | 关键词弹字（配 `shots` 做每句一个关键词）；不写 `x` 时按深度图避开主体，背景对比度不足时自动加底，被后一个关键词盖住时提前离场 | `text`、`style: slam|rise|type`、`color`、`scrim`（0–1，`0` 关闭自动加底） | ui-pop |

- 项目级 `sfx.overlays: "auto"`：所有没写 `sfx` 的叠层都配默认音效。
- 项目级 `sfx.motion: "auto"`：画面运动自己出声。canvas 飞行配 whoosh-soft，飞行 ≥1.3s 换成 whoosh-cinematic；硬切和 slam 关键词配 impact（slam 词不再配 ui-pop）；镜头推拉（Δzoom ≥0.12）配 whoosh-soft；footage 变速从慢放提回快速时配 whoosh-cinematic。同一类别的音效变体轮换使用。离已有音效不到 0.2s 的运动音效跳过，运动音效之间至少间隔 0.25s。`onevideo music` 会把这些类别的全部变体都放进 `public/sfx/`。
- 字幕 `captions.style: "kinetic"`：在 karaoke 逐字点亮的基础上，数字和英文词用强调色，刚念到的字轻微弹起，整行上浮入场，底板改成浅色毛玻璃。
- Lottie 里的黑色线性图标会自动着色为主题文字色；`tint: "#rrggbb"` 手动指定。用到 CC BY 素材（Noto 动画表情）时，sources 场景和发布文案会自动加署名。
- `on` 把叠层钉在场景元素上（逐帧量位置，换 9:16/1:1/4:5 也跟着内容走，优先用它代替比例坐标）：stat-cards `card1…` 或该卡的 `cue`；compare `left`/`right`/`left-value`/`right-value`；share `ring`/`seg1…`（图例行）或该段 `cue`、`total`（合计行，或它的 `cue`）；bar-compare `bar1…`（按书写顺序）或该项 `cue`。bar-race `bar1…`（该 series 的条本身，按书写顺序，跟着排名移动）、`rank1…`（固定名次的名字槽，钉“当期第一”用 `rank1`）、`period`（大号期数）；line-chart `point1…`/`last`（第一条线的点，线还没画到也有位置），第 n 条线 `s<n>-point1…`/`s<n>-last`，标注 `note1…` 或该标注的 `cue`；canvas 用元素 `id`（跟着镜头飞行和缩放；`inherit` 的场景也能用上一画布的元素；元素在画外时退回 `x`/`y`）。`place`：`center|top|bottom|left|right|top-left|top-right|bottom-left|bottom-right`，stamp/icon/lottie/image 缺省 `top-right`，callout 缺省 `right`，其余居中。`offset: [dx, dy]`（布局单位）从 place 点再挪开，用于贴在小元素旁边而不是盖住它（如折线点下方 `[0, 160]`）。`mark` 直接圈住元素框，`arrow` 指向元素（`from` 仍是比例）。名字写错或场景没有锚点会编译报错。元素移出画面时，叠层跟着淡出（如镜头飞离的 canvas 卡片）；元素不在时，写了 `x`/`y`/`rect` 就用它们兜底，没写就不显示。
- `aspects: {"9:16": {x?, y?, size?, offset?}}`：只在该画幅生效的位置（钉在元素上的用 `offset`），主画幅不动。`onevideo stills --aspect 9:16` 实测到贴纸挡字后，`onevideo fix` 会写这里（存在 `out/qc/probe.<画幅>.json`，分镜改过就作废）。
- `mark.rect`、`arrow.from/to` 是比例坐标，写完一定跑 `onevideo stills --scene <id> --at 0.7` 核对位置。

## 视觉主题 `theme`

`onevideo.json` 的 `style` 选用 [styles/](../styles/) 中的预设；`theme` 可以只覆盖要改的值，例如只写 `fonts.display`，保留原来的正文和数字字体。显示字体用于片头、章节、引文正文和场景标题条，不改字幕。覆盖 `palette` 时替换整组数据系列颜色，至少保留一色。高亮实底徽标采用不透明十六进制色（`#RGB` 或 `#RRGGBB`）时会自动选用可读的深色或浅色文字；不对照片或动态背景承诺固定对比度。

[潮汐之上](../examples/editorial-documentary/) 是可编辑的无声纪录片片头：`theme.titleLayout: "editorial"` 将横排片头做成档案标题栏，宽屏章节用双栏，窄屏改为上下排。省略此项（或写 `"classic"`）保留原构图。编辑示例的 `plan/storyboard.json` 即可替换文案、日期和章节名。

`theme.chapterTransition` 接受和普通转场相同的类型或对象，在进入带 `chapter` 标记的镜头时使用；显式 `enter` / `exit` 优先，同设备和继承上一场画布或插画的衔接仍沿用原规则。普通镜头衔接继续用 `theme.transition`。

交界转场对象可加 `easing`：`"ease-in-out"`（默认，两头慢）、`"linear"`（等速）、`"ease-out"`（开头快、落点慢）。在 `enter`、`exit`、`theme.transition`、`theme.chapterTransition` 中都可使用；只有胜出的转场提供曲线，不改变切点、重叠长度、字幕或音效时刻。首尾淡入淡出和 `cut` 不使用该字段。

[跟踪一阵风](../examples/field-journal/) 演示可选预设 `style: "field-journal"`：深青底、暖色重点、适配中英的标题与数字字体，以及弱颗粒和暗角。档案片头提出问题，折线先找午间峰值，快速起步再放缓的章节擦除将观众带到空间对比；画布镜头从两个测点总览推近外港，最后用同刻度的两条柱复核结果。字幕、声音和出片模式不用为它改配置。

## 胶片质感 `look`

`onevideo.json` 里 `"look": {"grain": 0.35, "vignette": 0.6, "leak": 0.4}`（0–1）：颗粒噪点、暗角、漏光。纪录片/实拍素材多的片子开，纯数据图表片可只开 vignette。

## 媒体调色 `grade`

在 `onevideo.json` 设置项目默认值，在 `plan/assets.json` 的素材条目校准单个来源，在 `footage`、`media`、`focus`、`split`、`photo-stack`、`parallax` 的 `props.grade` 覆写镜头的媒体，或用 `backdrop.grade` 单独校准底图。

例如，实拍素材可用 `"grade": { "preset": "neutral", "temperature": -0.08 }`，档案镜头可用 `"grade": { "preset": "archival-warm", "exposure": 0.04 }`。参数逐项合并：镜头优先于素材，素材优先于项目；任何适用层的 `false` 或 `{ "preset": "none" }` 都关闭该媒体的调色。调色只作用于媒体，不改变数据图、字幕、来源条和水印；透明文字或底板仍会与调色后的背景混合，需运行 `onevideo preview` 复查对比度。全片 `look` 独立。完整参数见[分素材与分镜调色设计](color-grading-design.md)。

## 场景配方 `lib recipe`

`library/recipes/` 存有可编辑的经典镜头组合（场景、叠层、音效等），直接取用再填空：

```bash
onevideo lib recipe                                   # 列表：hook-slam、stat-reveal、photo-focus、broll-lower-third、price-shock、versus、success-moment…
onevideo lib recipe photo-focus --id s3 --set asset=landing,region_label=栅格翼   # 输出可粘贴的 storyboard 场景 JSON
```

未填的 `{{槽位}}` 会提示。新沉淀的好镜头写成 `library/recipes/<name>.json`（`name/title/description/tags/scenes`），测试会校验它能通过 storyboard schema。

现场档案配方输出普通分镜，可粘贴后独立编辑：

```bash
onevideo lib recipe field-journal-evidence --id evidence --set 'title=风速记录,context=外港·km/h,series=外港风速,note=午间阵风·86'
onevideo lib recipe field-journal-detail --id detail --set 'title=两处读数,context=12:00·km/h,sheltered=背风湾,exposed=外港'
```

先确认镜头传递哪条信息；折线标注应指向真实数据点，画布以元素 ID 对焦以便横竖屏各自拟合。让运动推动从总览到证据的视线变化，落定后留时间阅读，不用装饰代替信息。

### 纪录片证据配方：定位 → 揭示 → 复核

三条配方把纪录片里“这是什么、证据在哪、口径是什么”拆成三个可粘贴的 16:9 分镜，只用已有的 `footage`、`media`、`compare`、`lower-third` 与镜头 `shots`，不新增场景类型。每条都带 `shots[].evidence`，与 `plan/script.json` 的 `claims` 绑定，`onevideo validate` 会检查关键论断有无画面证据。

| 配方 | 场景 | 何时用 | 槽位 |
| --- | --- | --- | --- |
| `documentary-locate` 档案定位 | `footage` + 左下来源条 | 段落第一次出现档案实拍或照片，先交代出处、地点与日期 | `asset` `grade` `source` `place` `date` `claim` `shows` |
| `documentary-reveal` 证据揭示 | `media`（`contain` 保留完整画幅）+ 编号来源条 + cue 推近 | 档案照片里有需要看清的细节；先看全貌和编号，旁白说到细节时推近 1.15× | `asset` `grade` `source` `catalog` `detail_cue` `claim` `shows` |
| `documentary-verify` 口径复核 | `compare` 双栏 + 来源/口径脚注 | 两个容易混淆的量（日期差与精确航时、名义值与实际值）需要并排说清；右栏在口径句出现 | `question` `measure` `measure_basis` `measure_reading` `measure_cue` `other` `other_basis` `other_reading` `caveat_cue` `source` `scope` `claim` `shows` `caveat_claim` `caveat_shows` |

`grade` 填 [调色预设](color-grading-design.md) 名（`archival-clean`、`archival-warm`、`archival-mono`、`documentary-matte`、`neutral`，`none` 关闭）；`*_cue` 填旁白里的原词，镜头和栏位在说到它时出现。以 `examples/p0-documentary` 为例：

```bash
onevideo lib recipe documentary-locate --id launch --set 'asset=launch-film,grade=archival-clean,source=NASA 档案实拍,place=发射台 E-8 摄影机,date=1969-07-16,claim=launch-date,shows=发射档案实拍和 NASA 发射日期来源条。'
onevideo lib recipe documentary-reveal --id bootprint --set 'asset=bootprint-photo,grade=archival-mono,source=NASA 月面照片,catalog=档案编号 AS11-40-5877,detail_cue=靴底的纹路,claim=bootprint-photo,shows=NASA 原始靴印照片及其档案编号。'
onevideo lib recipe documentary-verify --id dates --set 'question=日期差还是飞行时长？,measure=日期差,measure_basis=按日历日计 · 以 7 月 16 日为起点,measure_reading=登月 +4 天 · 溅落 +8 天,measure_cue=日期相差4天,other=精确航时,other_basis=按发射到溅落的时分秒计,other_reading=本片未作比较,caveat_cue=这里比较的是日期,source=数据来源：NASA,scope=口径：日历日期差，不是精确飞行时长,claim=landing-offset,shows=相对发射日，7 月 20 日登月的日期差为 4 天。,caveat_claim=return-offset,caveat_shows=同一日历口径下 7 月 24 日溅落为 +8 天，并注明不是精确航时。'
```

来源条和脚注固定在左下安全区，与 `captionY` 0.85 的字幕分开；三条配方都保留 0.5–1.3 秒 `hold`，让观众读完来源与口径再切走。实拍需要变速时，粘贴后在 `props.ramp` 补上；照片细节不在画面中心时，改推近镜头的 `x`/`y`。

长旁白不要整段压在 `documentary-verify` 一张卡上。先用可选的 `documentary-verify-reveal`（`bar-compare`）按两句口播揭示同口径数值，再切到原 `documentary-verify` 配方，短段落只说明可比性和限制。两场分别写进脚本和分镜，ID 对应一致；把 `first` / `second` 绑到数据揭示时的原词，把 `measure` / `caveat` 绑到复核段的原词。不要把不可比的量画在同一条形图上，也不要拉长 `hold` 代替新的画面信息。默认相邻画面事件超过 4.5 秒，rhythm 仍会提示，按旁白实测时序复核。

```bash
onevideo lib recipe documentary-verify-reveal --id date-values --set 'title=距离发射日多少天？,unit=日历日,bars=[{"label":"登月","value":4,"cue":"first"},{"label":"溅落","value":8,"cue":"second"}],first_cue=登月相差四天,second_cue=溅落相差八天,first_claim=landing-offset,first_shows=相对发射日登月的日期差为四天。,second_claim=return-offset,second_shows=相对发射日溅落的日期差为八天。'
# 在 date-values 后接上面的 dates 复核场景；后者的旁白只保留口径说明。
```

## 实拍视频素材

`plan/assets.json` 里 `{"id": "landing", "kind": "video", "query": "falcon 9 landing", "clip": [5, 8]}`：默认从 NASA、Wikimedia Commons 免 key 检索（有 `PEXELS_API_KEY` 时加 Pexels），下载后裁成无声 ≤1080p H.264 片段。配 `media`、`split`、`focus` 或背景 `backdrop` 使用。

## 数字格式 `format`

`{prefix, suffix, decimals, compact}`。`compact: "zh"` 输出“亿/万亿”，不指定 `decimals` 时取 3 位有效数字并去掉尾零（1187亿、1.85万亿）。

## bar-race 要点

- `values` 和 `periods` 等长，某期不在榜单用 `null`。
- `periodCues` 把某一期对齐到旁白里的 cue：cue 触发时开始换到这一期（念到“2010年”时榜单换到 2010），有 cue 的期是锚点，没 cue 的期在锚点之间均匀插值。最后一期默认在场景 72% 处换入。
- `series[].cue`：念到这根柱子时点名它——柱子发光、名字和数值高亮并轻弹一下，约 2.4s 后退成淡光，后面的点名才显眼。
- 每次换期只有一段很短的交换动画（≤1.6s），之后停住，让观众读清楚排名。用 `maxSwapDuration`（0.3–1.6 秒）可以缩短上限，让榜单在旁白报出数值前停稳。
- 不同时期的数据来源和计价日写进 header subtitle。

## 选型原则

1. 一个场景只讲一件事。两个数字用 stat-cards，十个数字用图表。
2. 能动起来就别静止：用 cue 让卡片、柱子、事件跟着旁白逐个出现；每 2–3 个场景至少一个叠层动作（印章/圈注/箭头/Lottie），关键转折配实拍视频。
3. 图表优先于文字：bullets 是最后的手段，不要用它承载数据。

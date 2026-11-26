# LANraragi 最近删除的 zip 归档记录

- 生成日期：2026-11-11
- 日志来源：`C:\Users\pixiu\AppData\Roaming\LANraragi\lanraragi\log\shinobu.log`
- 内容目录：`Y:/ehviewer`（本次涉及的归档全部位于 `Y:/ehviewer/animated/`）
- 统计口径：Shinobu 文件监视器输出的 `... was deleted from the content folder!` 记录，共 15 条
- 记录范围：`shinobu.log` 当前轮（2026-11-09 14:18:13 起）；`.gz` 轮转文件为更早时间，未纳入

## 一、结论：最近一次删除

**2026-11-10 18:24:26 ~ 18:24:48，共 3 个 zip**：

| 时间 | 文件名 |
|---|---|
| 2026-11-10 18:24:48 | `[ ANIMMORTAL - ANIMATED - 动画 ]   ReZero - Rem -  Animation set [AI Generated].zip` |
| 2026-11-10 18:24:37 | `[ ANIMATED - 動画 ] Dragon Quest - Jade Animation set [AI Generated].zip` |
| 2026-11-10 18:24:26 | `[ ANIMATED - 動画 ] Alice in wonderland - Alice Animation set [AI Generated].zip` |

完整路径分别为 `Y:/ehviewer/animated/` 加上上表文件名。

## 二、完整删除清单（按时间倒序，共 15 条）

| # | 时间 | 文件名（相对 `Y:/ehviewer/animated/`） |
|---:|---|---|
| 1 | 2026-11-10 18:24:48 | `[ ANIMMORTAL - ANIMATED - 动画 ]   ReZero - Rem -  Animation set [AI Generated].zip` |
| 2 | 2026-11-10 18:24:37 | `[ ANIMATED - 動画 ] Dragon Quest - Jade Animation set [AI Generated].zip` |
| 3 | 2026-11-10 18:24:26 | `[ ANIMATED - 動画 ] Alice in wonderland - Alice Animation set [AI Generated].zip` |
| 4 | 2026-11-10 05:10:24 | `[AI Generated] Nyako 2026.01 animation collection 2.zip` |
| 5 | 2026-11-09 15:02:21 | `(18禁ゲームCG) [231124] [ガールズソフトウェア] くりくりクリック ～オレのルネッサンス～  [無修正].zip` |
| 6 | 2026-11-09 15:00:43 | `(18禁ゲームCG) [ぱれっと] 9-nine- Episode 1-4 [Animated] (WebP).zip` |
| 7 | 2026-11-09 14:56:35 | `Black cat GIF therta GIF [AI Generated].zip` |
| 8 | 2026-11-09 14:56:14 | `Misc webp colle part 2 [AI Generated].zip` |
| 9 | 2026-11-09 14:54:56 | `My realistic AI animated 10 [ai generated].zip` |
| 10 | 2026-11-09 14:52:17 | `My realistic AI animated 8 [ai generated].zip` |
| 11 | 2026-11-09 14:52:02 | `omegatest 20251212 クリームヒルト Kriemhild gif [Ai Generated].zip` |
| 12 | 2026-11-09 14:47:30 | `My realistic AI animated 13 [ai generated].zip` |
| 13 | 2026-11-09 14:43:19 | `My realistic AI animated 15 [ai generated].zip` |
| 14 | 2026-11-09 14:42:37 | `My realistic AI cosplay animated [ai generated].zip` |
| 15 | 2026-11-09 14:42:07 | `user id 59161253 [AI Generated].zip` |

按批次看：

- **2026-11-10 18:24**：3 个（最新）
- **2026-11-10 05:10**：1 个
- **2026-11-09 14:42 ~ 15:02**：11 个

## 三、数据来源与复核依据

1. `shinobu.log` 中删除记录位于第 20–30、91、128–130 行，格式统一为：
   `[时间] [Shinobu] [info] <完整路径> was deleted from the content folder!`
2. 其余日志 `lanraragi.log`、`minion.log`、`plugins.log`、`redis.log` 中 `delet` 关键词命中数均为 0，即删除动作只在文件监视器里留痕，主日志未直接记录删除 API 调用。
3. `lanraragi.log` 在 `2026-11-09 14:42~15:02`（11 条）和 `2026-11-10 18:24:26/37/48`（3 条）出现 `Tankoubon ... does not exist in the database` 错误，与删除记录时间点一一对应，为删除后索引清理的残留报错，可交叉印证。
4. `shinobu.log` 第 131–135 行：`2026-11-11 00:01:26` 监视器重启，`00:01:32` 扫描结果为 `0 files were found on the filemap but not on the filesystem`，说明此后没有新的文件消失事件，故 18:24 那 3 个为最新删除。

## 四、说明

- Shinobu 只反映「文件从内容目录消失」，不区分是 LANraragi 界面删除、外部删除还是移动到别处。
- 日志记录的是路径，不代表文件仍可从回收站恢复；`Y:` 为映射盘，恢复可行性需单独确认。
- 若后续日志轮转，`.gz` 归档中可能还有更早期的删除记录，本次未纳入。

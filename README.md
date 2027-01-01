# 词汇消消乐 · 联机版

Cloudflare Workers + Durable Objects + WebSocket 实现的联机对战版；同一个 Worker 也托管单机版，线上地址是：

- 单机版（根路径）：<https://word.589155.xyz/>
- 联机版：<https://word.589155.xyz/online/>
- 单机版源码仓库：<https://github.com/GuangCaiYiYi/vocab-match-game/>

## 功能

- 2–10 人，每人一台设备、各自一块题板，用房间码加入。
- 房主选择人数、词库（基础/人教版初中英语 2024新课标/高中英语）、高中范围、难度和每块题板对数（5/8/12 对）。人教版初中英语基础词库含 2,286 词。
- 玩家准备后由房主开始；服务端生成题板、计时、同步进度并裁定先清空者获胜。
- 房主可在房间里切换「参赛 / 仅观战」；只有房主可以坐观战席，观战时不占玩家名额，仍需至少 2 名玩家才能开始。
- 房主观战时能看到所有玩家完整题板（只读）与实时操作动态；普通玩家仍只看到自己的题板和别人的进度。
- 所有房间成员（含观战房主）都可以通过右下角的浮动表情按钮发送 24 张星布谷地表情包，表情会在发送者附近出现，并进入操作动态。
- 配对正确无需冷却，可以连续作答；配对错误后两张牌闪红并锁定 1.5 秒，期间不能点其他牌；服务端也会拒绝过快上报并回传最新状态。
- 再来一局需要所有在房间成员（参赛玩家和观战房主）确认；未全员确认时停留在等待确认界面，房主可以返回房间重新准备；全员确认后自动开始下一局。
- 房主可以踢出其他成员；对局中踢人后，其余玩家继续本局，若不足 2 名玩家则结束本局回房间。被踢出的客户端和昵称在本房间内无法重新加入。
- 房主可以在房间大厅修改房间人数（2–10），不能少于当前玩家数；对局期间不能修改。
- 自动断线重连（刷新页面即可恢复）；房主离开后自动转交房主。
- 支持再来一局、返回房间；结算后全员确认才自动续局。
- 只使用内置基础、人教版初中英语（2024新课标）和高中英语词库，不支持共享本机自定义词库。

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/worker.js` | Worker 入口，静态资源、`/online/api` 和 WebSocket 路由 |
| `src/room.js` | 每个房间的 Durable Object，房间状态、消息处理、存储与重连 |
| `src/banks.js` | 内置词库元数据与抽题算法（和单机版抽题规则一致） |
| `data/` | 基础词库、人教版初中英语（2024新课标）基础词库与高中英语词库 JSON |
| `public/online/` | 联机版页面、样式和前端逻辑 |
| `public/online/stickers/` | 24 张星布谷地表情包 PNG |
| `public/index.html` | 单机版构建产物副本（由 `vocab-match-game` 仓库构建） |
| `tests/banks.test.mjs` | 词库元数据、抽题唯一性、冷却规则与表情包文件测试 |
| `wrangler.toml` | Workers / Durable Object / Assets 配置 |

## 本地开发

```sh
npx wrangler dev --port 8787
# 打开 http://127.0.0.1:8787/online/
```

本地单元测试：

```sh
node --test tests/banks.test.mjs
```

## 部署

```sh
npx wrangler deploy
```

Worker 名：`vocab-match-online`。Cloudflare 自定义域 `word.589155.xyz` 绑定到这个 Worker（Cloudflare 控制台/API 绑定；如果重新部署后自定义域丢失，请在 Workers & Pages → vocab-match-online → Settings → Domains & Routes 重新绑定）。

DNS 迁移时曾经删除 GitHub Pages 指向的旧 `word` CNAME；Cloudflare 已为这个自定义域创建托管 DNS 记录，GitHub Pages 不再占用 `word.589155.xyz`。

## Worker 路由

- `GET /`：单机版（静态文件）。
- `GET /online/`：联机版页面。
- `GET /online/api/health`、`GET /online/api/meta`：联机版健康检查和词库元数据。
- `WS /online/ws?mode=create|join|resume&code=XXXXX`：房间 WebSocket。
- `GET /api/health`：返回不含词库接口的静态站点健康信息，避免单机版把它当作本地词库服务器。

## WebSocket 消息

连接查询参数：

- 创建：`mode=create&code=房间码&name=昵称&maxPlayers=2..10&settings=<JSON>&clientId=...`
- 加入：`mode=join&code=房间码&name=昵称&clientId=...`
- 恢复：`mode=resume&code=房间码&playerId=...&token=...&clientId=...`

服务端 → 客户端：`session`（含玩家令牌）、`state`（房间快照、`maxPlayers`、每名成员的 `rematch` 标记与最近 30 条操作动态；普通玩家只带自己的题板，房主观战者带 `spectatorBoards`）、`reaction`（表情即时广播）、`error`。

客户端 → 服务端：`ready`、`settings`（仅房主，仅房间阶段）、`maxPlayers`（仅房主，仅大厅，2–10）、`hostRole`（仅房主，仅房间阶段，`player` 或 `spectator`）、`start`（仅房主，仅大厅）、`rematch`（仅结算后，`confirm` 布尔值）、`kick`（仅房主，`playerId`）、`toLobby`（仅房主，仅结算后）、`progress`（`event: match` 带 `matchedKey`，或 `event: miss`）、`reaction`（`sticker` 为 `01`–`24`）、`leave`。

房主观战不会占用 `maxPlayers` 的玩家名额；房主观战者离开、房间结束后断线或显式退出时，房主会转交给在线玩家，原观战席随之消失。表情即时广播每名成员最多每 450 毫秒一次。被踢出的成员会收到 4006 关闭码；使用同一 `clientId` 或被封禁昵称再次加入会收到 `KICKED` 错误。

恢复令牌只保存在浏览器和 Durable Object 中，不会广播给其他玩家；房间 30 分钟无活动会被清理。此版本没有账号系统，适合朋友间使用。

## 说明

- 房间和状态按房间码分配 Durable Object；状态持久化在 Durable Object storage，客户端刷新后按令牌恢复。
- 服务端是回合、进度、冷却和结算的最终裁决者；客户端负责本机卡片操作、冷却倒计时和表情展示。
- 根路径单机版产物可在单机版仓库的源码目录重新构建后，复制到本项目的 `public/index.html`。

# 发布清单（维护者用）

这份文档给要发布这个插件的人。用户只需要 README 里的安装步骤；这里讲的是**怎么把它发出去**。

## 0. 发布前必须确认的三件事

1. **包里没有别人的数据**。用户数据在 `~/.dsh-fund-panel/`（或 `DSH_FUND_PANEL_DIR`），不在包目录；但发之前仍然检查一遍：`git status` / 解压看有没有 `holdings.json`、`brief.json`。
2. **`files` 白名单正确**。`package.json` 的 `files` 已列出 `index.js / client.js / cordis.patch.yml / locale / docs / icon.svg / tools / market / README.md / TECHNICAL.md`。新增文件记得补进去，否则不会被打包。
3. **包名与客户端 id 一致**。`client.js` 第一行 `window.__ModuleLoader__.load({ id: '…' })` 必须等于 `package.json` 的 `name`，否则安装后标签页不出现。

## 1. 发到 npm

```bash
npm login                      # 需要账号，免费注册
npm view dsh-fund-panel        # 确认名字没被占用；占用了就换一个（例如 @your-name/fund-panel）
npm pack --dry-run             # 看一遍会打包哪些文件
npm publish --access public    # 公开包
```

发布后别人装：

```
plugin_manager install_bundle  dsh-fund-panel@0.1.0
```

或在 DSH 的 Plugins 页面输入同样的 spec。升级就是改 `version` 再 `npm publish`，用户重装一次。

## 2. 进「插件市场」（Discover）

DSH 的市场**没有官方提交入口**，它读的是用户自己配置的 index URL（format 1 的 JSON）。所以「让别人能搜到」= 你自己托管一份索引：

1. 按 `market/index.example.json` 的格式写一份真的 `index.json`，把 `homepage`、`publishTimestamp`、版本号改成真实值；
2. 发布前用官方校验器验一遍（它随 DSH 打包，不能直接 import 到你的项目里，最省事的办法是让 DSH 自己去读）：

   把 index.json 放到任意 HTTPS 地址（GitHub raw、jsDelivr、自己的域名），在 DSH 的 Plugins → Discover 里加上这个 URL，能列出来且能安装，就说明格式没问题。

3. 把 URL 发给用户，对方加一次即可。

> 注意：`market/index.example.json` 里的字段是按 format 1 的公开字段写的示例，**发布前必须用真实 index 校验一次**——校验器不检查 name/version 与包是否一致，但会拒绝结构不对的文档。

## 3. 不发 npm 的替代方案

想让朋友直接用，可以把整个目录压缩发过去，让对方：

1. 解压到任意可写目录，例如 `D:\dsh-plugins\dsh-fund-panel`；
2. 在该用户 profile 的 `package.json` 里加依赖 `"dsh-fund-panel": "link:D:/dsh-plugins/dsh-fund-panel"`，并把 `dsh-fund-panel` 加进 `dsh.profile.bundles`；
3. 在该 profile 目录执行 `pnpm install`；
4. 重启 DSH。

代价是每次更新都要重新覆盖文件；`~/.dsh-fund-panel/` 里的账本不受影响。

## 4. 发布前自查

- `node --check index.js`、`node --check client.js` 通过；
- 空账本能打开（显示「还没有基金」引导页），任意只数的账本能正常渲染；
- `/plugin/fund-panel/data.json` 返回 `ok:true`；
- 问答窗能回答一次、`/buy` 能记账、`/del` 能删；
- README 里的安装命令与实际包名一致。

## 5. 版本与兼容

- `engines.dsh` 写的是 `>=0.2.2-0`，DSH 在安装时会校验；装了不兼容的 DSH 会直接拒绝。
- 改 payload 结构时把 `index.js` 里的 `PAYLOAD_VERSION` 加一，客户端据此判断宿主是否过期。

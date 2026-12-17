# 正式接入

适合单台主机上的小团队。需要 Python 3.11+、Node.js 22+、npm、HTTPS 反向代理、启用 IMAP 的企业邮箱、企微自建应用以及兼容 Chat Completions 的模型。程序使用 POSIX 文件锁、文件权限和相对符号链接。Windows 建议使用 WSL 的 Linux 文件系统。

## 1. 创建独立配置

```sh
npm ci --ignore-scripts --no-audit --no-fund
umask 077
cp -n config.example.json config.local.json
```

在 IDE 中编辑 `config.local.json`。也可以通过 `TASKBOARD_CONFIG` 指向仓库外的 JSON 文件。相对数据路径按仓库根目录解析。正式启动不会在缺少配置时降级到演示。

| 配置项 | 填写内容 |
| --- | --- |
| `site.name` · `areas` | 看板标题和业务筛选词，筛选词不含空格。修改业务词后同步用于摘要提示词和校验 |
| `site.origin` · `basePath` | HTTPS 源地址不带路径或末尾斜杠。访问前缀以斜杠开头和结尾，例如 `/board/` |
| `site.port` · `sessionMinutes` | 仅监听 127.0.0.1 的端口和登录有效分钟数 |
| `site.utcOffsetMinutes` | 统一的固定 UTC 偏移分钟数，东八区为 480。不会自动切换夏令时 |
| `dataDir` · `runtimeDir` | 持久化看板与短期处理目录。推荐设在仓库外，使用专用目录和 0700 权限 |
| `teams` | 每组一行，填写 `group`、`leader`、完整 `email`。组名和邮箱各自唯一 |
| `teams[].userIds` | 登录应用识别的该组长成员标识数组，用于本人登录提醒。未绑定时仅展示组别状态 |
| `teams[].aliases` | 已核实的组内姓名映射，例如 `{"小星":"星遥"}`。无映射时用空对象 |
| `mail` | IMAP 主机、TLS 端口、文件夹、完整收件账号、间隔秒数、原始邮件字节上限、正文字符上限及附加主题关键词 |
| `ai` | 完整 HTTPS 请求地址、模型名、请求等待秒数、尝试上限。确认允许相应服务处理员工工作内容后才将 `approved` 改为 `true` |
| `wecom` | 企业编号 `corp`、应用编号字符串 `agent`、准确的应用名 `appName`、手动查收授权成员数组 `ownerIds` |

企微身份应由管理员用实际登录应用核验。手动查收仅限本人时，在 `ownerIds` 中只填写本人确定的应用身份，留空关闭入口。不要按姓名猜测身份。暂不需要登录提醒时 `userIds` 可留空。

配置后执行 `python3 app.py check`。该命令只检查结构，不验证网络、应用权限、密码和 AI 实际响应。默认示例域名仅用于文档，不能直接用于正式接入。

## 2. 分别提供三种凭据

优先使用系统密钥管理器给每个进程单独注入变量。也可以在仓库外准备单行密钥文件，权限设为 0600。每个角色只选择变量或文件中的一种方式。

| 进程 | 环境变量 | 或文件路径变量 |
| --- | --- | --- |
| web | `TASKBOARD_WECOM_SECRET` | `TASKBOARD_WECOM_SECRET_FILE` |
| collect | `TASKBOARD_MAIL_PASSWORD` | `TASKBOARD_MAIL_PASSWORD_FILE` |
| publish | `TASKBOARD_AI_KEY` | `TASKBOARD_AI_KEY_FILE` |

邮箱使用专用客户端密码。模型服务使用 Bearer 鉴权，非流式返回 `choices[0].message.content` 中的 JSON。完整地址以 `/v1` 结尾时补齐 `/chat/completions`。不接受带账号、密码、查询参数或片段的 API 地址。

## 3. 设置企微登录和反向代理

将企微应用的可见范围限制到需要访问内部看板的人。为该应用配置可信域名、网页登录回调与服务器出口 IP。回调由 `site.origin`、`site.basePath`、`auth/callback` 拼接。示例为 `https://board.example.org/board/auth/callback`。

Nginx 示例适用于已配置 TLS 的独立域名。部署时保持访问前缀、Host 和本地端口与配置一致。服务验证来源和会话，代理需保留浏览器的 Origin 请求头。不要把数据目录、仓库或反向代理日志设为公开静态资源。

```nginx
location = /board { return 302 /board/; }
location ^~ /board/ {
    access_log off;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Authorization "";
    proxy_pass http://127.0.0.1:8787;
}
```

## 4. 启动与验收

用同一个专用、无特权系统用户启动三个常驻进程，各使用自己的凭据和同一份非密钥配置。建议由进程管理器分别托管。示例命令分别在三个终端运行，文件路径需要替换。

```sh
TASKBOARD_WECOM_SECRET_FILE=/secure/board/wecom python3 app.py web
TASKBOARD_MAIL_PASSWORD_FILE=/secure/board/imap python3 app.py collect
TASKBOARD_AI_KEY_FILE=/secure/board/ai python3 app.py publish
```

首次试运行建议使用独立测试应用、授权的测试邮箱和虚构数据。正式运行可能产生模型调用费用。

1. 未登录访问应进入企微登录。用有权限的企业账号和普通成员分别确认“重新查收”按钮的可见性。
2. 从登记邮箱发一封测试计划，核对组长、成员、未指定执行人、收件时间、任务数量和部门摘要。邮件标题中的日期不覆盖本地发信日。
3. 再次运行，已收齐时收件进程应跳过邮箱。发送较新的完整修订版，确认只有点击“重新查收”后才替换对应组。
4. 检查 `members.html`、`overview.html` 与日期切换。主页面包含内部明细，应仅向适当人员分享独立导出文件。

## 5. 运行状态与恢复

- `dataDir/seen` 记录收件锁，`private` 存储处理结果。三页在 `automatic/versions` 中生成后，按日切换 `automatic/archive` 链接。保留最近两个自动版本。历史日期不会自动删除。
- `runtimeDir` 包含临时正文队列、收件状态和手动请求。建议使用权限受限的内存文件系统。成功或终止重试后移除临时正文。若主机重启丢失临时正文，已收组不自动重读，需要管理员核对或手动查收。
- 邮箱拒绝登录会写入 `runtimeDir/results/needs-auth` 并暂停。更换授权码并确认权限后，停止收件进程、移除该标记并重启。请勿将排查用的凭据和邮件原文粘贴到公开渠道。
- 旧版人工归档可保存在 `dataDir/archive/YYYY-MM-DD`。手动修订依赖本项目生成的数据结构。恢复归档前先备份，避免覆盖已核验的版本。
- 多机部署、自动识别附件、自动推断同名员工和无人复核的考勤认定都不在当前范围内。

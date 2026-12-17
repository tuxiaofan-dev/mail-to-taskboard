# Mail to Taskboard

把团队每天发来的计划邮件整理为个人任务卡、全员分工和跨部门重点。组长沿用原来的邮件习惯，员工可以按姓名查任务，协作部门可以单独查看业务摘要。

[快速体验](#快速体验) · [正式接入](docs/deployment.md) · [安全边界](SECURITY.md) · [MIT 许可证](LICENSE)

![用虚构的星屿工作室观星夜计划生成的任务看板](docs/dashboard.png)

## 快速体验

需要 macOS、Linux 或 WSL，安装 Python 3.11 及以上、Node.js 22 及以上。Python 只用标准库。演示无需安装 npm 依赖、配置邮箱或提供 AI 密钥。

```sh
git clone https://github.com/tuxiaofan-dev/mail-to-taskboard.git
cd mail-to-taskboard
python3 app.py demo
```

打开 [本地看板](http://127.0.0.1:8787/board/)。端口被占用时可以执行 `python3 app.py demo --port 9090`，按终端显示的地址访问。按 Ctrl+C 停止。

在 VS Code 或 PyCharm 中直接打开仓库根目录，用内置终端执行同一条命令。也可以把 `app.py` 设为运行入口，参数填 `demo`，工作目录选仓库根目录。

演示用虚构的星屿工作室筹备观星夜。所有姓名、邮箱、任务与部门均为合成内容。页面日期随运行当天生成。点击“北墨”能看到月相转盘任务，切到“部门重点”可筛选“设施”。右上角可切换到前一天。演示不登录企微、不读取正式配置、不连接邮箱或模型，手动查收仅在正式模式开放。

## 一封邮件如何变成看板

1. **查收。** 收件程序通过 IMAP over TLS 只读检查收件箱，按登记发件人、发信日期和计划主题匹配。首次查到当日计划后锁定该组，全组收齐后当天不再自动连接邮箱。
2. **提取。** 清理 HTML、常见引用和联系方式，将符合条件的正文提交给配置的模型。发件人标记为组长。任务执行人来自正文，无明确执行人的条目放进“组内任务”，休假单列。
3. **核验。** 校验姓名、原文片段、任务编号和摘要引用。邮件到达但解析未完成时显示待更新，避免误催。出现异常时保留可用结果，重试超过上限后标记待复核。
4. **发布。** 生成个人卡片、全员明细、组员列表和跨部门页面。按日期归档，完整版本生成后切换。员工能单独保存个人页，协作部门可使用独立摘要页。
5. **修订。** 获授权的负责人在邮箱核对时间旁点“重新查收”，只将较新的计划交给解析程序。未变化的组保留原分工，修订版摘要生成失败时保留上版。

示例邮件见 [examples/plan.txt](examples/plan.txt)。建议发完整日计划，标题包含“今日工作计划”，正文按姓名分段并逐项编号。图片、附件内的任务和只含差异的补充邮件需要另行处理。

## 运行模式

| 命令 | 用途 | 所需外部权限 |
| --- | --- | --- |
| `python3 app.py demo` | 在回环地址展示两天的虚构看板 | 无 |
| `python3 app.py check` | 检查本地配置结构，不连接外部服务 | 无 |
| `python3 app.py web` | 企微登录、看板浏览和手动查收入口 | 企微应用 |
| `python3 app.py collect` | 定时收件，响应手动查收 | IMAP |
| `python3 app.py publish` | 提取、校验、渲染并发布 | AI 接口 |

正式使用需要同时运行后三个进程。收件和发布支持 `--once`，方便分步验收。定时器默认为 300 秒，手动请求由常驻进程单独检查。具体参数、身份映射和部署顺序见 [部署说明](docs/deployment.md)。

## 代码结构

| 目录或文件 | 主要职责 |
| --- | --- |
| [app.py](app.py) | 命令行入口、配置校验、角色启动、演示数据准备 |
| [config.example.json](config.example.json) | 站点、组长名册、业务分类、收件规则、模型和企微设置 |
| [worker/inbox.py](worker/inbox.py) · [collect.py](worker/collect.py) · [mail_source.py](worker/mail_source.py) | IMAP 邮件头匹配、每日锁、正文读取和清理 |
| [worker/model.py](worker/model.py) · [prompts](worker/prompts/) | Chat Completions 兼容接口与两份中文提示词 |
| [worker/align.py](worker/align.py) · [validate.py](worker/validate.py) | 原文对应、执行人及业务摘要校验 |
| [worker/run.py](worker/run.py) · [recheck.py](worker/recheck.py) | 发布队列、状态记录、版本切换和修订合并 |
| [web](web/) | Node.js 登录网关、会话、日期选择、未交提醒、负责人权限 |
| [renderer](renderer/) | 将通过校验的数据渲染为静态 HTML，提供筛选、定位和导出 |
| [examples](examples/) | 离线演示数据和示例邮件 |
| [tests](tests/) · [scripts](scripts/) | 邮箱和模型模拟、身份校验、发布回归、Git 暂存区检查 |

## 测试与贡献

```sh
npm test
python3 scripts/check-index.py
```

自动化用例使用临时目录和模拟响应，不需要真实账号。提交前请检查 `git diff --cached`，尤其是新增图片、配置和测试数据。仓库检查脚本只能识别部分敏感信息。

请勿将真实邮件、密钥、成员名单和生成的生产看板提交到仓库或粘贴到 Issue。正式模式会向指定模型发送含姓名和工作内容的文本，请先阅读 [安全说明](SECURITY.md)。

## 许可证

项目源码和虚构示例按 [MIT](LICENSE) 发布。正式登录使用单独安装的 [@wecom/jssdk](https://www.npmjs.com/package/@wecom/jssdk)，第三方依赖和外部服务遵循各自的许可证与服务条款。

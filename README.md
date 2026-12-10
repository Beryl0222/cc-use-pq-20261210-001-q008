# 合成研究索引的引文账本

档案室可以用这套离线命令行工具接收研究作品和引文的交接册，检查收册状态，按学科和机构对账，签发可从原件复核的汇总。示例中的作品、机构和规则均为合成。

## 开始使用

需要 Node.js 22。npm ci 安装锁定的 TypeScript 依赖，npm run build 编译，npm test 运行测试，npm run acceptance 使用独立临时文件完成两期签发与回查。编译后用 npm run ledger -- 操作名运行。tests/sample.ts 提供可生成的输入。

原件清单是 JSON 对象，sources 数组中每项包含唯一 label 和相对清单目录的 file。策略文件包含 ledger、institutions 和 subjects。机构配置 id、name 和可提交的 fields，学科配置 id、name 及签发最低作品数 minimum。时间以交接纪要的整数分钟为单位，与作品发表年相互独立。--cutoff 含这一分钟，--first 和 --last 含两端。--width 指读取原始字节的块长，默认 65536 字节。

## 收册及计算口径

每条记录由 RS 字节 0x1E、单行 UTF-8 JSON 正文、LF 字节组成。单条正文最多 32768 字节。一个文件可依次装若干交接册，相邻册可独立核验。开册字段为 kind=open、schema=1、issuer、issue 和 minute。正文填完后，合册记录含 kind=close、entries 和 digest。digest 是每条正文记录整帧的 32 字节 SHA-256 按原顺序拼接后再取 SHA-256 的十六进制表示。原件引用包括文件标签、册号、提交方、起始偏移、排除末端的结束偏移和整帧 SHA-256。

作品记录为 kind=work，带 id、version、title、field、year 及 affiliations。引用记录为 kind=cite，带 id、version、from、to 及 evidence。撤回记录为 kind=retire，带 target（work 或 cite）、id、version 和 note。交接记录为 kind=transfer，带 target（work 或 cite）、id、version、mode（work 或 cite）和 effective。修订号从 1 连续递增，第一份受理的提交方保有更正权。同一分钟的同号同版本若出现不同内容则隔离。同机构同交接册编号收到不同内容也视为竞争。完全相同的交接册按原件标签及所在位置选择一份，仍可在收册视图检查镜像。损坏的册不发生业务变化。

### 交接册与生效口径

一所研究站停止维护一批对象时，由交出方（retiring）与接任方（successor）各自提交封闭交接册，对同一对象各发一条 kind=transfer 声明。两条声明的 target、id、version、mode 与 effective 全部一致时才配成一对并在 effective 这一分钟生效（含该分钟）；仍在清点（仅一方封册，pending）、范围或口径不一致（mismatch）、对象已撤回（withdrawn）或同一方自相竞争（conflict）都不发生权力转移，且都可在交接视图逐条查得。mode=cite 表示作品连同它发出的引文一起交，mode=work 表示仅交作品；引用对象的交接只能用 mode=cite。

生效后接任方可按移交范围发出更正，交出方对生效前自己已受理的修订仍可回应。接任方在生效分钟之前到达的样稿不会被倒算为当时获准的事实，记为 ahead。作品与引文范围不一致时，仅交作品后原单位仍负责的引文不会被误拒，而已转出的作品不会被放行：作品单独移交时，其引文仍钉在交出方；连同引文移交或单独移交引文时，引文随接任方。到过暂缓（pending/conflict/withdrawn）的项目，签发档案可凭保留的交接册按当时权限与证据确定性复算，重复重放结果一致。

统计仅计入在报告发表年范围内的作品及其发出引用。较早的被引作品仍可作为端点。撤回的作品不构成可连结端点。引文须由发出作品的提交方发出，同一对起止作品只计一条有向关系，保留其他已认可证据。每篇被统计作品对其去重后的机构发出共 10000 个份额单位。每条有效引文在起点和终点分别清算 10000 单位。单位不能整除时，余数按机构编号的稳定顺序分发。每个学科的份额、引用矩阵和汇总应各自平衡。

## 操作

| 操作 | 主要用途 |
| --- | --- |
| preview | 传 --manifest、--policy、--first、--last 和 --cutoff，显示收册状态、指标和未采用的引文。 |
| explain | 同 preview，另用 --ref 给作品编号，回看当前附属机构、交接和引文。 |
| route | 同 explain，可用 --depth 限定从作品查的最长引用链。 |
| field | 同 preview，另用 --field 取得一项学科及关联矩阵。 |
| partners | 同 preview，另用 --institution 取合作量与例证。可用 --field 限定学科，--examples 限定每伙伴附带的最多实例。 |
| edges | 同 explain，列直接关联边和被排除的边及引用。 |
| revisions | 同 preview，可给 --issuer 限定一方，查看各修订的受理、拒绝和来源。 |
| handover | 传 --manifest、--policy 和 --cutoff，列双方封闭交接册的配对状态（matched、pending、mismatch、withdrawn、conflict）。另给 --issuer 时只出该方的交接核对单：本机构声明保留完整原件定位，对方声明仅留编号、范围与生效分钟等对账元数据，不含作品正文或完整引文证据。 |
| balance | 同 preview，检查机构份额和跨学科矩阵与汇总能否分别核对。 |
| issue | 同 preview，另给 --name 和 --out，把汇总和实际使用的出处签发到新路径。 |
| verify | 传 --manifest 和 --archive，按档案原规则及时点重建。 |
| original | 同 verify，另用 --ref 给作品或引用编号，取可由原始范围及摘要复核的记录。 |
| compare | 传 --prior 和 --archive，比对同一账本同一发表期先后签发的工作量、学科总项和来源差异。 |

正常退出 0。当前覆盖不足的预览退出 2，复核结果有差或找不到原始引用时退出 3。输入错误或失败的签发退出 1。签发不覆盖已有文件。按原时点复算需要保留签发时使用的交接册和标签。
